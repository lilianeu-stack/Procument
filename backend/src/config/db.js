import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { errorCode, log } from '../lib/logger.js';
import { USER_ROLES } from '../utils/roles.js';

// One shared pool for the whole process. ESM module caching means server.js,
// app.js and every route module all receive this exact same instance.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3307),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  maxIdle: 10,
  idleTimeout: 60000,
  queueLimit: 100,
  connectTimeout: 10000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  decimalNumbers: true
});

pool.on('connection', (connection) => {
  // TIMESTAMP and DATETIME values must mean one thing throughout the system.
  // The API stores UTC and the frontend converts to the configured display
  // timezone, so pin each pooled session to UTC before it runs application SQL.
  // The pool forwards the core connection here, which uses the callback API.
  connection.query("SET time_zone = '+00:00'", (error) => {
    if (error) log('WARN', `Could not set the MySQL session timezone (${errorCode(error)}).`);
  });
  connection.on('error', (error) => {
    log('WARN', `A MySQL connection was interrupted (${errorCode(error)}); the pool will reconnect on demand.`);
  });
});

// Real connectivity + authentication check: mysql2 authenticates when a
// connection is acquired, and SELECT 1 proves the connection can run queries.
export async function verifyDatabaseConnection() {
  const connection = await pool.getConnection();
  try {
    await connection.query('SELECT 1');
    return true;
  } finally {
    connection.release();
  }
}

// Idempotent schema extensions for existing installations. Fresh installs get
// these columns from backend/database/schema.sql as well.
const REQUISITION_STATUSES = [
  'Draft', 'Submitted', 'Pending Supervisor Review', 'Pending Supervisor Approval', 'Information Required',
  'Approved by Supervisor', 'Rejected by Supervisor',
  'Forwarded to Head of Department', 'Pending HOD Review',
  'Returned by HOD for Clarification',
  'HOD Approved - Sent to Procurement', 'HOD Approved - Sent to Finance',
  'HOD Rejected',
  'Forwarded to Procurement',
  'Under Procurement Review', 'Under Finance Review',
  'Pending Finance Review', 'Returned for Clarification',
  'Finance Approved', 'Finance Rejected',
  'Sent to Petty Cash', 'Pending Petty Cash Acceptance', 'Petty Cash Accepted',
  'Payment in Progress', 'Partially Paid', 'Payment Completed', 'Petty Cash Rejected',
  'Awaiting Payment Confirmation', 'Payment Disputed',
  'Procurement Approved', 'Procurement Rejected',
  'Processing', 'Awaiting Stock Verification',
  'Stock Fully Available', 'Stock Partially Available', 'Stock Not Available', 'Clarification Requested',
  'Awaiting Stock Issue', 'Partially Issued', 'Returned to Supervisor',
  'Completed', 'Cancelled',
  // Legacy statuses are retained so existing procurement records keep working.
  'Pending', 'Approved', 'Rejected', 'In procurement'
];

async function columnExists(table, column) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Boolean(rows[0]?.total);
}

async function tableExists(table) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return Boolean(rows[0]?.total);
}

async function constraintExists(table, constraint) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
    [table, constraint]
  );
  return Boolean(rows[0]?.total);
}

async function indexExists(table, index) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  return Boolean(rows[0]?.total);
}

// The only departments and subdepartments the application should expose.
export const DEPARTMENT_HIERARCHY = Object.freeze({
  Facility: ['IT'],
  Education: [],
  Finance: ['Procurement', 'Procurement Committee', 'Petty Cash', 'Stores'],
  Family: [],
  'Leadership Institute': [],
  HHR: [],
  Administration: []
});

const LEGACY_DEPARTMENT_NAMES = Object.freeze({
  Facilities: 'Facility',
  'IT Department': 'IT',
  'Store Keeper': 'Stores',
  Storekeeper: 'Stores',
  StoreKeeper: 'Stores',
  Procument: 'Procurement',
  'Procument Committee': 'Procurement Committee',
  'Procument Commitee': 'Procurement Committee',
  'Procurement Commitee': 'Procurement Committee',
  'Petty Chash': 'Petty Cash'
});
const DEFAULT_DEPARTMENT_REASSIGNMENT = 'Procurement';
const DEPARTMENT_REFERENCE_TABLES = [
  'users', 'requisitions', 'store_requests', 'items', 'inventory_movements', 'messages'
];

async function reassignDepartmentReferences(fromId, toId) {
  if (!toId || fromId === toId) return;
  for (const table of DEPARTMENT_REFERENCE_TABLES) {
    await pool.execute(`UPDATE ${table} SET department_id = ? WHERE department_id = ?`, [toId, fromId]);
  }
}

// Departments form a two-level hierarchy: department -> subdepartment. This
// seeder is idempotent and prunes departments outside the approved structure.
// Linked users and historical records are reassigned to Procurement, never
// deleted. Existing Procurement Committee departments are retained and placed
// under Finance as part of the approved hierarchy.
export async function seedDepartmentHierarchy() {
  const currentRows = async () => (await pool.execute(
    'SELECT id, name, parent_id AS parentId FROM departments ORDER BY id'
  ))[0];
  const named = (list, name) => list.find((row) => row.name === name);

  let departments = await currentRows();

  // Keep existing records by renaming known legacy departments to their
  // canonical names instead of creating duplicates.
  for (const [legacyName, canonicalName] of Object.entries(LEGACY_DEPARTMENT_NAMES)) {
    const legacy = named(departments, legacyName);
    if (!legacy) continue;
    const canonical = named(departments, canonicalName);
    if (canonical && canonical.id !== legacy.id) {
      await reassignDepartmentReferences(legacy.id, canonical.id);
      await pool.execute('UPDATE departments SET parent_id = NULL WHERE parent_id = ?', [legacy.id]);
      await pool.execute('DELETE FROM departments WHERE id = ?', [legacy.id]);
    } else if (!canonical) {
      await pool.execute('UPDATE departments SET name = ? WHERE id = ?', [canonicalName, legacy.id]);
    }
    departments = await currentRows();
  }

  // Ensure exactly the requested departments and subdepartments exist.
  for (const [departmentName, subdepartments] of Object.entries(DEPARTMENT_HIERARCHY)) {
    let department = named(departments, departmentName);
    if (!department) {
      const [result] = await pool.execute(
        'INSERT INTO departments (name, parent_id) VALUES (?, NULL)', [departmentName]
      );
      department = { id: result.insertId, name: departmentName, parentId: null };
    } else if (department.parentId !== null) {
      await pool.execute('UPDATE departments SET parent_id = NULL WHERE id = ?', [department.id]);
    }

    for (const subdepartmentName of subdepartments) {
      const subdepartment = named(departments, subdepartmentName);
      if (!subdepartment) {
        await pool.execute(
          'INSERT INTO departments (name, parent_id) VALUES (?, ?)', [subdepartmentName, department.id]
        );
      } else if (subdepartment.parentId !== department.id) {
        await pool.execute(
          'UPDATE departments SET parent_id = ? WHERE id = ?', [department.id, subdepartment.id]
        );
      }
    }
    departments = await currentRows();
  }

  // Remove anything else. Records stay attached to Procurement so no
  // requisition, stock movement or message is silently lost.
  const allowedNames = new Set([
    ...Object.keys(DEPARTMENT_HIERARCHY),
    ...Object.values(DEPARTMENT_HIERARCHY).flat()
  ]);
  const fallback = named(departments, DEFAULT_DEPARTMENT_REASSIGNMENT);
  for (const department of departments) {
    if (allowedNames.has(department.name)) continue;
    await reassignDepartmentReferences(department.id, fallback?.id);
    await pool.execute('UPDATE departments SET parent_id = NULL WHERE parent_id = ?', [department.id]);
    await pool.execute('DELETE FROM departments WHERE id = ?', [department.id]);
  }
}

export async function applySchemaMigrations() {
  // Pool connections already set UTC; this also covers callers that use an
  // externally supplied connection during startup or tests.
  await pool.query("SET time_zone = '+00:00'");

  const [quotationItemTables] = await pool.query(
    "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'quotation_items'"
  );
  if (!Number(quotationItemTables[0]?.total)) {
    await pool.query(`
      CREATE TABLE quotation_items (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        quotation_id INT UNSIGNED NOT NULL,
        requisition_item_id INT UNSIGNED NULL,
        item_name VARCHAR(180) NOT NULL,
        description TEXT NULL,
        quantity DECIMAL(12,2) NOT NULL DEFAULT 1,
        unit VARCHAR(30) NOT NULL DEFAULT 'unit',
        unit_price DECIMAL(12,2) NOT NULL,
        line_total DECIMAL(12,2) NOT NULL,
        comment TEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_quotation_item (quotation_id, requisition_item_id),
        CONSTRAINT fk_quotation_item_quote FOREIGN KEY (quotation_id) REFERENCES quotations(id) ON DELETE CASCADE
      )
    `);
  }

  // RFQ deadlines include an hour and minute, so the stored column must keep
  // the time component instead of truncating it to a date.
  const [rfqDueDateColumns] = await pool.query(
    "SELECT DATA_TYPE FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'rfqs' AND column_name = 'due_date'"
  );
  if (rfqDueDateColumns[0]?.DATA_TYPE === 'date') {
    await pool.query('ALTER TABLE rfqs MODIFY due_date DATETIME NULL');
  }

  // Suppliers quote a delivery date and time, so the quotation column keeps
  // the time component as well. Existing date-only values become midnight UTC.
  const [quotationDeliveryColumns] = await pool.query(
    "SELECT DATA_TYPE FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'quotations' AND column_name = 'delivery_date'"
  );
  if (quotationDeliveryColumns[0]?.DATA_TYPE === 'date') {
    await pool.query('ALTER TABLE quotations MODIFY delivery_date DATETIME NULL');
  }

  // In-app conversations can be Department-scoped or global. Relaxing the
  // column preserves every existing message and lets Administrator/Procurement
  // conversations exist without inventing a Department assignment.
  const [messageDepartmentColumns] = await pool.query(
    "SELECT IS_NULLABLE FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'messages' AND column_name = 'department_id'"
  );
  if (messageDepartmentColumns[0]?.IS_NULLABLE === 'NO') {
    await pool.query('ALTER TABLE messages MODIFY department_id INT UNSIGNED NULL');
  }

  // Older installations predate this table but still run the column additions
  // below. Create it first so the ALTERs are safe; the later table bootstrap
  // is idempotent.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS requisition_email_threads (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      token CHAR(32) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      recipient_phone VARCHAR(50) NULL,
      message TEXT NULL,
      sender_name VARCHAR(150) NULL,
      sender_signature MEDIUMTEXT NULL,
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      response_submitted_at DATETIME NULL,
      CONSTRAINT uq_requisition_email_thread_token UNIQUE (token),
      CONSTRAINT fk_requisition_email_thread_req FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_requisition_email_thread_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  const additions = [
    { table: 'departments', column: 'description', ddl: 'ALTER TABLE departments ADD COLUMN description VARCHAR(255) NULL AFTER name' },
    { table: 'departments', column: 'parent_id', ddl: 'ALTER TABLE departments ADD COLUMN parent_id INT UNSIGNED NULL AFTER description' },
    { table: 'users', column: 'phone', ddl: 'ALTER TABLE users ADD COLUMN phone VARCHAR(50) NULL AFTER email' },
    { table: 'items', column: 'department_id', ddl: 'ALTER TABLE items ADD COLUMN department_id INT UNSIGNED NULL AFTER id' },
    { table: 'items', column: 'storage_location', ddl: 'ALTER TABLE items ADD COLUMN storage_location VARCHAR(150) NULL AFTER department_id' },
    { table: 'requisitions', column: 'title', ddl: 'ALTER TABLE requisitions ADD COLUMN title VARCHAR(180) NULL AFTER department_id' },
    { table: 'requisitions', column: 'required_by', ddl: 'ALTER TABLE requisitions ADD COLUMN required_by DATE NULL AFTER budget_code' },
    { table: 'requisitions', column: 'priority', ddl: "ALTER TABLE requisitions ADD COLUMN priority ENUM('Low','Medium','High','Urgent') NOT NULL DEFAULT 'Medium' AFTER budget_code" },
    { table: 'requisitions', column: 'supervisor_id', ddl: 'ALTER TABLE requisitions ADD COLUMN supervisor_id INT UNSIGNED NULL AFTER reviewed_at' },
    { table: 'requisitions', column: 'supervisor_decision', ddl: "ALTER TABLE requisitions ADD COLUMN supervisor_decision ENUM('Approved','Rejected','Information Required') NULL AFTER supervisor_id" },
    { table: 'requisitions', column: 'supervisor_decision_at', ddl: 'ALTER TABLE requisitions ADD COLUMN supervisor_decision_at DATETIME NULL AFTER supervisor_decision' },
    { table: 'requisitions', column: 'supervisor_signature', ddl: 'ALTER TABLE requisitions ADD COLUMN supervisor_signature MEDIUMTEXT NULL AFTER supervisor_decision_at' },
    { table: 'requisitions', column: 'supervisor_notes', ddl: 'ALTER TABLE requisitions ADD COLUMN supervisor_notes TEXT NULL AFTER supervisor_decision_at' },
    { table: 'requisitions', column: 'information_response', ddl: 'ALTER TABLE requisitions ADD COLUMN information_response TEXT NULL AFTER supervisor_notes' },
    { table: 'requisitions', column: 'submitted_at', ddl: 'ALTER TABLE requisitions ADD COLUMN submitted_at DATETIME NULL AFTER information_response' },
    { table: 'requisitions', column: 'forwarded_at', ddl: 'ALTER TABLE requisitions ADD COLUMN forwarded_at DATETIME NULL AFTER submitted_at' },
    // Authoritative marker that the request reached Procurement. A status alone
    // is not enough: this column is what the received-requests queries trust.
    { table: 'requisitions', column: 'forwarded_by_supervisor', ddl: 'ALTER TABLE requisitions ADD COLUMN forwarded_by_supervisor INT UNSIGNED NULL AFTER forwarded_at' },
    // Destination chosen on the request creation form before the request is
    // submitted. `routing_destination` records the destination actually applied.
    { table: 'requisitions', column: 'requested_destination', ddl: "ALTER TABLE requisitions ADD COLUMN requested_destination ENUM('Stock Keeper','Head of Department') NULL AFTER forwarded_by_supervisor" },
    // Goods/Service classification. It is chosen by the Supervisor on the
    // request form and is the only input to the Approver's routing decision:
    // GOODS -> Procurement, SERVICE -> Finance.
    { table: 'requisitions', column: 'request_type', ddl: "ALTER TABLE requisitions ADD COLUMN request_type ENUM('GOODS','SERVICE') NULL AFTER requested_destination" },
    // Supervisor routing decision metadata. The destination is independent of
    // the legacy approval decision; `Split` records a controlled partial issue.
    { table: 'requisitions', column: 'routing_destination', ddl: "ALTER TABLE requisitions ADD COLUMN routing_destination ENUM('Procurement','Stock Keeper','Split','Head of Department') NULL AFTER forwarded_by_supervisor" },
    { table: 'requisitions', column: 'routing_comments', ddl: 'ALTER TABLE requisitions ADD COLUMN routing_comments TEXT NULL AFTER routing_destination' },
    { table: 'requisitions', column: 'routed_by_supervisor', ddl: 'ALTER TABLE requisitions ADD COLUMN routed_by_supervisor INT UNSIGNED NULL AFTER routing_comments' },
    { table: 'requisitions', column: 'routed_at', ddl: 'ALTER TABLE requisitions ADD COLUMN routed_at DATETIME NULL AFTER routed_by_supervisor' },
    // Head of Department approval metadata. These columns are append-only in
    // normal workflow use; the full decision trail is also written to
    // requisition_activity and audit_logs.
    { table: 'requisitions', column: 'forwarded_to_hod_by', ddl: 'ALTER TABLE requisitions ADD COLUMN forwarded_to_hod_by INT UNSIGNED NULL AFTER routed_at' },
    { table: 'requisitions', column: 'forwarded_to_hod_at', ddl: 'ALTER TABLE requisitions ADD COLUMN forwarded_to_hod_at DATETIME NULL AFTER forwarded_to_hod_by' },
    { table: 'requisitions', column: 'hod_id', ddl: 'ALTER TABLE requisitions ADD COLUMN hod_id INT UNSIGNED NULL AFTER forwarded_to_hod_at' },
    { table: 'requisitions', column: 'hod_decision', ddl: "ALTER TABLE requisitions ADD COLUMN hod_decision ENUM('Approved','Rejected','Returned for Clarification') NULL AFTER hod_id" },
    { table: 'requisitions', column: 'hod_decision_at', ddl: 'ALTER TABLE requisitions ADD COLUMN hod_decision_at DATETIME NULL AFTER hod_decision' },
    { table: 'requisitions', column: 'hod_comments', ddl: 'ALTER TABLE requisitions ADD COLUMN hod_comments TEXT NULL AFTER hod_decision_at' },
    { table: 'requisitions', column: 'hod_rejection_reason', ddl: 'ALTER TABLE requisitions ADD COLUMN hod_rejection_reason TEXT NULL AFTER hod_comments' },
    { table: 'requisitions', column: 'hod_destination', ddl: "ALTER TABLE requisitions ADD COLUMN hod_destination ENUM('Procurement','Finance') NULL AFTER hod_rejection_reason" },
    { table: 'requisitions', column: 'finance_forwarded_by', ddl: 'ALTER TABLE requisitions ADD COLUMN finance_forwarded_by INT UNSIGNED NULL AFTER hod_destination' },
    { table: 'requisitions', column: 'finance_forwarded_at', ddl: 'ALTER TABLE requisitions ADD COLUMN finance_forwarded_at DATETIME NULL AFTER finance_forwarded_by' },
    { table: 'requisitions', column: 'finance_review_status', ddl: "ALTER TABLE requisitions ADD COLUMN finance_review_status ENUM('Pending','Under Review','Completed') NULL AFTER finance_forwarded_at" },
    { table: 'requisitions', column: 'finance_reviewed_by', ddl: 'ALTER TABLE requisitions ADD COLUMN finance_reviewed_by INT UNSIGNED NULL AFTER finance_review_status' },
    { table: 'requisitions', column: 'finance_reviewed_at', ddl: 'ALTER TABLE requisitions ADD COLUMN finance_reviewed_at DATETIME NULL AFTER finance_reviewed_by' },
    { table: 'requisitions', column: 'finance_notes', ddl: 'ALTER TABLE requisitions ADD COLUMN finance_notes TEXT NULL AFTER finance_reviewed_at' },
    { table: 'store_requests', column: 'requisition_id', ddl: 'ALTER TABLE store_requests ADD COLUMN requisition_id INT UNSIGNED NULL AFTER department_id' },
    { table: 'store_requests', column: 'destination', ddl: 'ALTER TABLE store_requests ADD COLUMN destination VARCHAR(255) NULL AFTER purpose' },
    { table: 'store_requests', column: 'request_comments', ddl: 'ALTER TABLE store_requests ADD COLUMN request_comments TEXT NULL AFTER destination' },
    { table: 'store_requests', column: 'requester_response', ddl: 'ALTER TABLE store_requests ADD COLUMN requester_response TEXT NULL AFTER request_comments' },
    { table: 'store_requests', column: 'idempotency_key', ddl: 'ALTER TABLE store_requests ADD COLUMN idempotency_key VARCHAR(80) NULL AFTER requester_response' },
    { table: 'store_requests', column: 'routed_by_supervisor', ddl: 'ALTER TABLE store_requests ADD COLUMN routed_by_supervisor INT UNSIGNED NULL AFTER reviewed_by' },
    { table: 'store_requests', column: 'routed_at', ddl: 'ALTER TABLE store_requests ADD COLUMN routed_at DATETIME NULL AFTER routed_by_supervisor' },
    // Stock Keeper decision is separate from the legacy approval status. A
    // Supervisor-routed request is authorized for preparation only after this
    // decision is Accepted; issuing stock remains a later physical transaction.
    { table: 'store_requests', column: 'stockkeeper_decision', ddl: "ALTER TABLE store_requests ADD COLUMN stockkeeper_decision ENUM('Pending','Accepted','Rejected','Clarification') NOT NULL DEFAULT 'Pending' AFTER status" },
    { table: 'store_requests', column: 'stockkeeper_decision_by', ddl: 'ALTER TABLE store_requests ADD COLUMN stockkeeper_decision_by INT UNSIGNED NULL AFTER stockkeeper_decision' },
    { table: 'store_requests', column: 'stockkeeper_decision_at', ddl: 'ALTER TABLE store_requests ADD COLUMN stockkeeper_decision_at DATETIME NULL AFTER stockkeeper_decision_by' },
    { table: 'store_requests', column: 'stockkeeper_comments', ddl: 'ALTER TABLE store_requests ADD COLUMN stockkeeper_comments TEXT NULL AFTER stockkeeper_decision_at' },
    { table: 'store_requests', column: 'rejection_reason', ddl: 'ALTER TABLE store_requests ADD COLUMN rejection_reason TEXT NULL AFTER stockkeeper_comments' },
    // A new Supervisor-routed request stays "New Request" until the assigned
    // Stock Keeper opens it. This is display metadata, not an approval decision.
    { table: 'store_requests', column: 'stockkeeper_viewed_at', ddl: 'ALTER TABLE store_requests ADD COLUMN stockkeeper_viewed_at DATETIME NULL AFTER rejection_reason' },
    { table: 'store_request_items', column: 'accepted_quantity', ddl: 'ALTER TABLE store_request_items ADD COLUMN accepted_quantity INT UNSIGNED NULL AFTER quantity' },
    // A Supervisor can route free-text request lines that have no catalog
    // match. The original requested name/unit and requisition line must survive
    // so the Stock Keeper can review and return a shortage instead of losing
    // the line entirely.
    { table: 'store_request_items', column: 'requisition_item_id', ddl: 'ALTER TABLE store_request_items ADD COLUMN requisition_item_id INT UNSIGNED NULL AFTER quantity' },
    { table: 'store_request_items', column: 'requested_item_name', ddl: 'ALTER TABLE store_request_items ADD COLUMN requested_item_name VARCHAR(180) NULL AFTER requisition_item_id' },
    { table: 'store_request_items', column: 'requested_unit', ddl: 'ALTER TABLE store_request_items ADD COLUMN requested_unit VARCHAR(30) NULL AFTER requested_item_name' },
    { table: 'requisition_items', column: 'description', ddl: 'ALTER TABLE requisition_items ADD COLUMN description TEXT NULL AFTER item_name' },
    { table: 'requisition_items', column: 'unit', ddl: "ALTER TABLE requisition_items ADD COLUMN unit VARCHAR(30) NOT NULL DEFAULT 'unit' AFTER quantity" },

    // Official material-request form fields. The form's purpose maps to the
    // existing justification column; these two columns carry only new data.
    { table: 'requisitions', column: 'location', ddl: 'ALTER TABLE requisitions ADD COLUMN location VARCHAR(255) NULL AFTER title' },
    { table: 'requisition_items', column: 'remarks', ddl: 'ALTER TABLE requisition_items ADD COLUMN remarks TEXT NULL AFTER description' },

    // Registered supplier address used by the official purchase-order form.
    { table: 'suppliers', column: 'address', ddl: 'ALTER TABLE suppliers ADD COLUMN address VARCHAR(255) NULL AFTER phone' },
    { table: 'suppliers', column: 'city', ddl: 'ALTER TABLE suppliers ADD COLUMN city VARCHAR(60) NULL AFTER address' },
    { table: 'suppliers', column: 'district', ddl: 'ALTER TABLE suppliers ADD COLUMN district VARCHAR(60) NULL AFTER city' },
    { table: 'suppliers', column: 'sector', ddl: 'ALTER TABLE suppliers ADD COLUMN sector VARCHAR(60) NULL AFTER district' },
    { table: 'suppliers', column: 'cell', ddl: 'ALTER TABLE suppliers ADD COLUMN cell VARCHAR(60) NULL AFTER sector' },
    // The company the supplier works for; shown on quotations.
    { table: 'suppliers', column: 'company', ddl: 'ALTER TABLE suppliers ADD COLUMN company VARCHAR(180) NULL AFTER name' },

    // Official purchase-order document fields. Existing rows receive safe
    // defaults and keep their historical status, reference and amounts.
    { table: 'purchase_orders', column: 'type', ddl: "ALTER TABLE purchase_orders ADD COLUMN type VARCHAR(50) NOT NULL DEFAULT 'Standard' AFTER supplier_id" },
    { table: 'purchase_orders', column: 'supplier_contact', ddl: 'ALTER TABLE purchase_orders ADD COLUMN supplier_contact VARCHAR(150) NULL AFTER type' },
    { table: 'purchase_orders', column: 'supplier_address', ddl: 'ALTER TABLE purchase_orders ADD COLUMN supplier_address VARCHAR(255) NULL AFTER supplier_contact' },
    // Uploaded signature images are stored as processed WebP data URLs so the
    // official document can print them without a second authenticated request.
    { table: 'purchase_orders', column: 'prepared_signature', ddl: 'ALTER TABLE purchase_orders ADD COLUMN prepared_signature MEDIUMTEXT NULL AFTER supplier_address' },
    { table: 'purchase_orders', column: 'approved_signature', ddl: 'ALTER TABLE purchase_orders ADD COLUMN approved_signature MEDIUMTEXT NULL AFTER prepared_signature' },
    { table: 'purchase_orders', column: 'subtotal', ddl: 'ALTER TABLE purchase_orders ADD COLUMN subtotal DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER approved_signature' },
    { table: 'purchase_orders', column: 'vat_rate', ddl: 'ALTER TABLE purchase_orders ADD COLUMN vat_rate DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER subtotal' },
    { table: 'purchase_orders', column: 'vat_amount', ddl: 'ALTER TABLE purchase_orders ADD COLUMN vat_amount DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER vat_rate' },
    { table: 'purchase_orders', column: 'amount_in_words', ddl: 'ALTER TABLE purchase_orders ADD COLUMN amount_in_words VARCHAR(500) NULL AFTER vat_amount' },
    { table: 'purchase_order_items', column: 'description', ddl: 'ALTER TABLE purchase_order_items ADD COLUMN description TEXT NULL AFTER item_name' },
    { table: 'purchase_order_items', column: 'unit', ddl: "ALTER TABLE purchase_order_items ADD COLUMN unit VARCHAR(30) NOT NULL DEFAULT 'unit' AFTER quantity" },

    // Audit and lifecycle metadata. `updated_at` is maintained by MySQL and is
    // never accepted from a request body.
    { table: 'departments', column: 'updated_at', ddl: 'ALTER TABLE departments ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'users', column: 'updated_at', ddl: 'ALTER TABLE users ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'users', column: 'last_login_at', ddl: 'ALTER TABLE users ADD COLUMN last_login_at DATETIME NULL AFTER updated_at' },
    // Self-service profile photos store only a safe storage reference here.
    { table: 'users', column: 'profile_photo', ddl: 'ALTER TABLE users ADD COLUMN profile_photo VARCHAR(255) NULL AFTER last_login_at' },
    // A user's saved signature image (data URL), uploaded once and reused on the
    // RFQs and documents they send.
    { table: 'users', column: 'signature', ddl: 'ALTER TABLE users ADD COLUMN signature MEDIUMTEXT NULL AFTER profile_photo' },
    { table: 'suppliers', column: 'updated_at', ddl: 'ALTER TABLE suppliers ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'requisitions', column: 'updated_at', ddl: 'ALTER TABLE requisitions ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    // Revision and edit-lock metadata let a Supervisor correct a submitted
    // request while it is still awaiting HOD approval, and make a stale HOD
    // approval fail safely. Once HOD approval succeeds the lock is permanent.
    { table: 'requisitions', column: 'revision', ddl: 'ALTER TABLE requisitions ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 0 AFTER updated_at' },
    { table: 'requisitions', column: 'last_edited_at', ddl: 'ALTER TABLE requisitions ADD COLUMN last_edited_at DATETIME NULL AFTER revision' },
    { table: 'requisitions', column: 'last_edited_by', ddl: 'ALTER TABLE requisitions ADD COLUMN last_edited_by INT UNSIGNED NULL AFTER last_edited_at' },
    { table: 'requisitions', column: 'edit_locked_at', ddl: 'ALTER TABLE requisitions ADD COLUMN edit_locked_at DATETIME NULL AFTER last_edited_by' },
    { table: 'requisitions', column: 'procurement_decision_at', ddl: 'ALTER TABLE requisitions ADD COLUMN procurement_decision_at DATETIME NULL AFTER forwarded_by_supervisor' },
    { table: 'requisitions', column: 'completed_at', ddl: 'ALTER TABLE requisitions ADD COLUMN completed_at DATETIME NULL AFTER procurement_decision_at' },
    { table: 'requisition_attachments', column: 'updated_at', ddl: 'ALTER TABLE requisition_attachments ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'requisition_activity', column: 'previous_status', ddl: 'ALTER TABLE requisition_activity ADD COLUMN previous_status VARCHAR(80) NULL AFTER details' },
    { table: 'requisition_activity', column: 'new_status', ddl: 'ALTER TABLE requisition_activity ADD COLUMN new_status VARCHAR(80) NULL AFTER previous_status' },
    { table: 'messages', column: 'updated_at', ddl: 'ALTER TABLE messages ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'inventory_movements', column: 'movement_at', ddl: 'ALTER TABLE inventory_movements ADD COLUMN movement_at DATETIME NULL AFTER balance_after' },
    { table: 'inventory_movements', column: 'direction', ddl: "ALTER TABLE inventory_movements ADD COLUMN direction ENUM('In','Out') NOT NULL DEFAULT 'In' AFTER movement_type" },
    { table: 'inventory_movements', column: 'reference_no', ddl: 'ALTER TABLE inventory_movements ADD COLUMN reference_no VARCHAR(40) NULL AFTER quantity' },
    { table: 'inventory_movements', column: 'description', ddl: 'ALTER TABLE inventory_movements ADD COLUMN description TEXT NULL AFTER source' },
    { table: 'inventory_movements', column: 'requester_id', ddl: 'ALTER TABLE inventory_movements ADD COLUMN requester_id INT UNSIGNED NULL AFTER description' },
    { table: 'inventory_movements', column: 'received_by', ddl: 'ALTER TABLE inventory_movements ADD COLUMN received_by VARCHAR(150) NULL AFTER requester_id' },
    { table: 'inventory_movements', column: 'department_id', ddl: 'ALTER TABLE inventory_movements ADD COLUMN department_id INT UNSIGNED NULL AFTER requester_id' },
    { table: 'inventory_movements', column: 'store_request_id', ddl: 'ALTER TABLE inventory_movements ADD COLUMN store_request_id INT UNSIGNED NULL AFTER department_id' },
    { table: 'inventory_movements', column: 'idempotency_key', ddl: 'ALTER TABLE inventory_movements ADD COLUMN idempotency_key VARCHAR(80) NULL AFTER store_request_id' },
    { table: 'inventory_movements', column: 'purchase_order_id', ddl: 'ALTER TABLE inventory_movements ADD COLUMN purchase_order_id INT UNSIGNED NULL AFTER idempotency_key' },
    { table: 'inventory_movements', column: 'goods_receipt_id', ddl: 'ALTER TABLE inventory_movements ADD COLUMN goods_receipt_id INT UNSIGNED NULL AFTER purchase_order_id' },
    { table: 'rfqs', column: 'issued_at', ddl: 'ALTER TABLE rfqs ADD COLUMN issued_at DATETIME NULL AFTER selected_quotation_id' },
    { table: 'rfqs', column: 'message', ddl: 'ALTER TABLE rfqs ADD COLUMN message TEXT NULL AFTER issued_at' },
    // The sign-off travels with the RFQ email and the public supplier form.
    // Keeping it on the RFQ means resends and retries use the same signature.
    { table: 'rfqs', column: 'sender_name', ddl: 'ALTER TABLE rfqs ADD COLUMN sender_name VARCHAR(150) NULL AFTER message' },
    { table: 'rfqs', column: 'sender_signature', ddl: 'ALTER TABLE rfqs ADD COLUMN sender_signature MEDIUMTEXT NULL AFTER sender_name' },
    { table: 'rfqs', column: 'instructions', ddl: 'ALTER TABLE rfqs ADD COLUMN instructions TEXT NULL AFTER due_date' },
    { table: 'rfqs', column: 'terms', ddl: 'ALTER TABLE rfqs ADD COLUMN terms TEXT NULL AFTER instructions' },
    // Prevents duplicate RFQs when the administrator double-clicks Send RFQ or
    // retries a request whose first response was lost.
    { table: 'rfqs', column: 'idempotency_key', ddl: 'ALTER TABLE rfqs ADD COLUMN idempotency_key VARCHAR(80) NULL AFTER reference' },
    { table: 'rfqs', column: 'closed_at', ddl: 'ALTER TABLE rfqs ADD COLUMN closed_at DATETIME NULL AFTER issued_at' },
    { table: 'rfqs', column: 'updated_at', ddl: 'ALTER TABLE rfqs ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'quotations', column: 'submitted_at', ddl: 'ALTER TABLE quotations ADD COLUMN submitted_at DATETIME NULL AFTER notes' },
    { table: 'quotations', column: 'updated_at', ddl: 'ALTER TABLE quotations ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    // Each outbound response form keeps its original email metadata so an old
    // link can be resent safely with the current public application address.
    { table: 'requisition_email_threads', column: 'recipient_phone', ddl: 'ALTER TABLE requisition_email_threads ADD COLUMN recipient_phone VARCHAR(50) NULL AFTER recipient_email' },
    { table: 'requisition_email_threads', column: 'message', ddl: 'ALTER TABLE requisition_email_threads ADD COLUMN message TEXT NULL AFTER recipient_phone' },
    // The sender name and signature travel with the sent document and are kept
    // on the thread so resends and old response links show the same sign-off.
    { table: 'requisition_email_threads', column: 'sender_name', ddl: 'ALTER TABLE requisition_email_threads ADD COLUMN sender_name VARCHAR(150) NULL AFTER message' },
    { table: 'requisition_email_threads', column: 'sender_signature', ddl: 'ALTER TABLE requisition_email_threads ADD COLUMN sender_signature MEDIUMTEXT NULL AFTER sender_name' },
    { table: 'requisition_email_threads', column: 'response_submitted_at', ddl: 'ALTER TABLE requisition_email_threads ADD COLUMN response_submitted_at DATETIME NULL AFTER created_at' },
    { table: 'purchase_orders', column: 'approved_at', ddl: 'ALTER TABLE purchase_orders ADD COLUMN approved_at DATETIME NULL AFTER reviewed_by' },
    { table: 'purchase_orders', column: 'updated_at', ddl: 'ALTER TABLE purchase_orders ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'purchase_orders', column: 'supplier_pricing_status', ddl: "ALTER TABLE purchase_orders ADD COLUMN supplier_pricing_status VARCHAR(30) NOT NULL DEFAULT 'Not requested' AFTER status" },
    { table: 'goods_receipts', column: 'expected_at', ddl: 'ALTER TABLE goods_receipts ADD COLUMN expected_at DATETIME NULL AFTER received_by' },
    { table: 'goods_receipts', column: 'updated_at', ddl: 'ALTER TABLE goods_receipts ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER received_at' },
    // Official Good Received Note form fields, populated from a sent PO.
    { table: 'goods_receipts', column: 'supplier_id', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supplier_id INT UNSIGNED NULL AFTER updated_at' },
    { table: 'goods_receipts', column: 'supplied_by', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supplied_by VARCHAR(190) NULL AFTER supplier_id' },
    { table: 'goods_receipts', column: 'receiving_department', ddl: 'ALTER TABLE goods_receipts ADD COLUMN receiving_department VARCHAR(180) NULL AFTER supplied_by' },
    { table: 'goods_receipts', column: 'delivery_location', ddl: 'ALTER TABLE goods_receipts ADD COLUMN delivery_location VARCHAR(500) NULL AFTER receiving_department' },
    { table: 'goods_receipts', column: 'received_by_name', ddl: 'ALTER TABLE goods_receipts ADD COLUMN received_by_name VARCHAR(150) NULL AFTER receiving_department' },
    { table: 'goods_receipts', column: 'verified_by_name', ddl: 'ALTER TABLE goods_receipts ADD COLUMN verified_by_name VARCHAR(150) NULL AFTER received_by_name' },
    // Signature photos are normalised to compact WebP data URLs before storage.
    { table: 'goods_receipts', column: 'received_signature', ddl: 'ALTER TABLE goods_receipts ADD COLUMN received_signature LONGTEXT NULL AFTER verified_by_name' },
    { table: 'goods_receipts', column: 'verified_signature', ddl: 'ALTER TABLE goods_receipts ADD COLUMN verified_signature LONGTEXT NULL AFTER received_signature' },
    { table: 'goods_receipts', column: 'grn_date', ddl: 'ALTER TABLE goods_receipts ADD COLUMN grn_date DATE NULL AFTER verified_signature' },
    { table: 'goods_receipts', column: 'supervisor_id', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supervisor_id INT UNSIGNED NULL AFTER grn_date' },
    { table: 'goods_receipts', column: 'supervisor_signature', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supervisor_signature LONGTEXT NULL AFTER supervisor_id' },
    { table: 'goods_receipts', column: 'supervisor_signed_by', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supervisor_signed_by INT UNSIGNED NULL AFTER supervisor_signature' },
    { table: 'goods_receipts', column: 'supervisor_signed_at', ddl: 'ALTER TABLE goods_receipts ADD COLUMN supervisor_signed_at DATETIME NULL AFTER supervisor_signed_by' },
    { table: 'goods_receipts', column: 'procurement_signature', ddl: 'ALTER TABLE goods_receipts ADD COLUMN procurement_signature LONGTEXT NULL AFTER supervisor_signed_at' },
    { table: 'goods_receipts', column: 'procurement_signed_by', ddl: 'ALTER TABLE goods_receipts ADD COLUMN procurement_signed_by INT UNSIGNED NULL AFTER procurement_signature' },
    { table: 'goods_receipts', column: 'procurement_signed_at', ddl: 'ALTER TABLE goods_receipts ADD COLUMN procurement_signed_at DATETIME NULL AFTER procurement_signed_by' },
    { table: 'goods_receipts', column: 'signature_workflow_status', ddl: "ALTER TABLE goods_receipts ADD COLUMN signature_workflow_status ENUM('Not required','Pending forwarding','Pending supervisor','Pending procurement','Completed') NOT NULL DEFAULT 'Not required' AFTER procurement_signed_at" },
    { table: 'goods_receipts', column: 'stockkeeper_submitted_by', ddl: 'ALTER TABLE goods_receipts ADD COLUMN stockkeeper_submitted_by INT UNSIGNED NULL AFTER signature_workflow_status' },
    { table: 'goods_receipts', column: 'stockkeeper_submitted_at', ddl: 'ALTER TABLE goods_receipts ADD COLUMN stockkeeper_submitted_at DATETIME NULL AFTER stockkeeper_submitted_by' },
    { table: 'goods_receipt_items', column: 'comment', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN comment TEXT NULL AFTER quantity' },
    { table: 'goods_receipt_items', column: 'reported_quantity', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN reported_quantity INT UNSIGNED NULL AFTER quantity' },
    { table: 'goods_receipts', column: 'comments', ddl: 'ALTER TABLE goods_receipts ADD COLUMN comments TEXT NULL AFTER updated_at' },
    { table: 'goods_receipts', column: 'idempotency_key', ddl: 'ALTER TABLE goods_receipts ADD COLUMN idempotency_key VARCHAR(80) NULL AFTER comments' },
    { table: 'goods_receipts', column: 'receipt_method', ddl: "ALTER TABLE goods_receipts ADD COLUMN receipt_method ENUM('supplier_grn','procurement','manual') NOT NULL DEFAULT 'supplier_grn' AFTER idempotency_key" },
    { table: 'goods_receipt_items', column: 'delivered_quantity', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN delivered_quantity INT UNSIGNED NULL AFTER quantity' },
    { table: 'goods_receipt_items', column: 'damaged_quantity', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN damaged_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER delivered_quantity' },
    { table: 'goods_receipt_items', column: 'accepted_quantity', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN accepted_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER damaged_quantity' },
    { table: 'goods_receipt_items', column: 'stockkeeper_rejected_quantity', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN stockkeeper_rejected_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER accepted_quantity' },
    { table: 'goods_receipt_items', column: 'stockkeeper_status', ddl: "ALTER TABLE goods_receipt_items ADD COLUMN stockkeeper_status ENUM('Pending','Partially accepted','Accepted','Rejected','Clarification') NOT NULL DEFAULT 'Pending' AFTER stockkeeper_rejected_quantity" },
    { table: 'goods_receipt_items', column: 'stockkeeper_comments', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN stockkeeper_comments TEXT NULL AFTER stockkeeper_status' },
    { table: 'goods_receipt_items', column: 'stockkeeper_user_id', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN stockkeeper_user_id INT UNSIGNED NULL AFTER stockkeeper_comments' },
    { table: 'goods_receipt_items', column: 'stockkeeper_reviewed_at', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN stockkeeper_reviewed_at DATETIME NULL AFTER stockkeeper_user_id' },
    { table: 'goods_receipt_items', column: 'condition', ddl: "ALTER TABLE goods_receipt_items ADD COLUMN `condition` VARCHAR(40) NULL AFTER damaged_quantity" },
    { table: 'goods_receipt_items', column: 'comments', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN comments TEXT NULL AFTER `condition`' },
    { table: 'goods_receipt_items', column: 'department_id', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN department_id INT UNSIGNED NULL AFTER comments' },
    { table: 'goods_receipt_items', column: 'storage_location', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN storage_location VARCHAR(150) NULL AFTER department_id' },
    { table: 'goods_receipt_items', column: 'purchase_order_item_id', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN purchase_order_item_id INT UNSIGNED NULL AFTER goods_receipt_id' },
    { table: 'goods_receipt_items', column: 'description', ddl: 'ALTER TABLE goods_receipt_items ADD COLUMN description TEXT NULL AFTER item_id' },
    { table: 'invoices', column: 'invoice_date', ddl: 'ALTER TABLE invoices ADD COLUMN invoice_date DATE NULL AFTER status' },
    { table: 'invoices', column: 'due_date', ddl: 'ALTER TABLE invoices ADD COLUMN due_date DATE NULL AFTER invoice_date' },
    { table: 'invoices', column: 'submitted_at', ddl: 'ALTER TABLE invoices ADD COLUMN submitted_at DATETIME NULL AFTER reviewed_by' },
    { table: 'invoices', column: 'approved_at', ddl: 'ALTER TABLE invoices ADD COLUMN approved_at DATETIME NULL AFTER submitted_at' },
    { table: 'invoices', column: 'paid_at', ddl: 'ALTER TABLE invoices ADD COLUMN paid_at DATETIME NULL AFTER approved_at' },
    { table: 'invoices', column: 'updated_at', ddl: 'ALTER TABLE invoices ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'store_requests', column: 'submitted_at', ddl: 'ALTER TABLE store_requests ADD COLUMN submitted_at DATETIME NULL AFTER reviewed_by' },
    { table: 'store_requests', column: 'approved_at', ddl: 'ALTER TABLE store_requests ADD COLUMN approved_at DATETIME NULL AFTER submitted_at' },
    { table: 'store_requests', column: 'issued_at', ddl: 'ALTER TABLE store_requests ADD COLUMN issued_at DATETIME NULL AFTER approved_at' },
    { table: 'store_requests', column: 'required_by', ddl: 'ALTER TABLE store_requests ADD COLUMN required_by DATE NULL AFTER issued_at' },
    { table: 'store_requests', column: 'updated_at', ddl: 'ALTER TABLE store_requests ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'notifications', column: 'updated_at', ddl: 'ALTER TABLE notifications ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at' },
    { table: 'notifications', column: 'category', ddl: "ALTER TABLE notifications ADD COLUMN category VARCHAR(40) NOT NULL DEFAULT 'general' AFTER link" },
    { table: 'notifications', column: 'notification_type', ddl: "ALTER TABLE notifications ADD COLUMN notification_type VARCHAR(20) NOT NULL DEFAULT 'information' AFTER category" },
    { table: 'notifications', column: 'module', ddl: 'ALTER TABLE notifications ADD COLUMN module VARCHAR(120) NULL AFTER notification_type' },
    { table: 'notifications', column: 'related_record_id', ddl: 'ALTER TABLE notifications ADD COLUMN related_record_id VARCHAR(80) NULL AFTER module' },
    { table: 'notifications', column: 'action_url', ddl: 'ALTER TABLE notifications ADD COLUMN action_url VARCHAR(500) NULL AFTER related_record_id' },
    { table: 'notifications', column: 'recommended_action', ddl: 'ALTER TABLE notifications ADD COLUMN recommended_action VARCHAR(200) NULL AFTER action_url' },
    { table: 'notifications', column: 'read_at', ddl: 'ALTER TABLE notifications ADD COLUMN read_at DATETIME NULL AFTER is_read' },
    { table: 'notifications', column: 'dedupe_key', ddl: 'ALTER TABLE notifications ADD COLUMN dedupe_key VARCHAR(191) NULL AFTER recommended_action' },
    { table: 'notifications', column: 'request_id', ddl: 'ALTER TABLE notifications ADD COLUMN request_id VARCHAR(64) NULL AFTER dedupe_key' },
    { table: 'audit_logs', column: 'previous_status', ddl: 'ALTER TABLE audit_logs ADD COLUMN previous_status VARCHAR(80) NULL AFTER details' },
    { table: 'audit_logs', column: 'new_status', ddl: 'ALTER TABLE audit_logs ADD COLUMN new_status VARCHAR(80) NULL AFTER previous_status' },
    // Recommendation details captured when a committee form is emailed. Older
    // installations need these columns; fresh tables create them directly.
    { table: 'rfq_committee_reviews', column: 'recommended_supplier_id', ddl: 'ALTER TABLE rfq_committee_reviews ADD COLUMN recommended_supplier_id INT UNSIGNED NULL AFTER recipient_email' },
    { table: 'rfq_committee_reviews', column: 'reason', ddl: 'ALTER TABLE rfq_committee_reviews ADD COLUMN reason TEXT NULL AFTER recommended_supplier_id' }
  ];
  for (const migration of additions) {
    if (!(await tableExists(migration.table))) continue;
    if (!(await columnExists(migration.table, migration.column))) await pool.query(migration.ddl);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS goods_receipt_item_decisions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      goods_receipt_item_id INT UNSIGNED NOT NULL,
      stockkeeper_user_id INT UNSIGNED NOT NULL,
      decision ENUM('Accept','Reject','Clarification') NOT NULL,
      accepted_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      rejected_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      comments TEXT NULL,
      idempotency_key VARCHAR(80) NOT NULL,
      decided_at DATETIME NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_grn_item_decision_idempotency (idempotency_key),
      INDEX idx_grn_item_decision_history (goods_receipt_item_id, decided_at),
      CONSTRAINT fk_grn_item_decision_line FOREIGN KEY (goods_receipt_item_id) REFERENCES goods_receipt_items(id) ON DELETE CASCADE,
      CONSTRAINT fk_grn_item_decision_user FOREIGN KEY (stockkeeper_user_id) REFERENCES users(id) ON DELETE RESTRICT
    )
  `);

  // Some conversions are deliberately one-time. Without a marker, a restart
  // would turn newly routed Pending requests into historical Accepted ones.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(100) PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const migrationApplied = async (name) => {
    const [[row]] = await pool.query('SELECT name FROM schema_migrations WHERE name = ?', [name]);
    return Boolean(row);
  };

  if (!(await migrationApplied('goods-receipt-signature-workflow-v1'))) {
    await pool.query(
      `ALTER TABLE goods_receipts MODIFY COLUMN signature_workflow_status
       ENUM('Not required','Pending supervisor','Pending procurement','Complete','Completed')
       NOT NULL DEFAULT 'Not required'`
    );
    await pool.query(
      `UPDATE goods_receipts SET signature_workflow_status = 'Completed'
       WHERE signature_workflow_status = 'Complete'`
    );
    await pool.query(
      `ALTER TABLE goods_receipts MODIFY COLUMN signature_workflow_status
       ENUM('Not required','Pending supervisor','Pending procurement','Completed')
       NOT NULL DEFAULT 'Not required'`
    );
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('goods-receipt-signature-workflow-v1')");
  }

  if (!(await migrationApplied('goods-receipt-signature-workflow-v2'))) {
    await pool.query(
      `ALTER TABLE goods_receipts MODIFY COLUMN signature_workflow_status
       ENUM('Not required','Pending forwarding','Pending supervisor','Pending procurement','Complete','Completed')
       NOT NULL DEFAULT 'Not required'`
    );
    await pool.query(
      `UPDATE goods_receipts SET signature_workflow_status = 'Completed'
       WHERE signature_workflow_status = 'Complete'`
    );
    await pool.query(
      `ALTER TABLE goods_receipts MODIFY COLUMN signature_workflow_status
       ENUM('Not required','Pending forwarding','Pending supervisor','Pending procurement','Completed')
       NOT NULL DEFAULT 'Not required'`
    );
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('goods-receipt-signature-workflow-v2')");
  }

  if (!(await migrationApplied('goods-receipt-stockkeeper-intake-v1'))) {
    await pool.query(
      'UPDATE goods_receipt_items SET reported_quantity = quantity WHERE reported_quantity IS NULL'
    );
    await pool.query(
      "INSERT INTO schema_migrations (name) VALUES ('goods-receipt-stockkeeper-intake-v1')"
    );
  }

  if (!(await migrationApplied('goods-receipt-po-line-backfill-v1'))) {
    await pool.query(
      `UPDATE goods_receipt_items gri
       JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
       JOIN (
         SELECT purchase_order_id, inventory_item_id,
             MIN(purchase_order_item_id) AS purchase_order_item_id
           FROM purchase_order_delivery_items
          WHERE inventory_item_id IS NOT NULL
          GROUP BY purchase_order_id, inventory_item_id
         HAVING COUNT(*) = 1
       ) delivery ON delivery.purchase_order_id = gr.purchase_order_id
          AND delivery.inventory_item_id = gri.item_id
          SET gri.purchase_order_item_id = delivery.purchase_order_item_id
        WHERE gri.purchase_order_item_id IS NULL AND gr.purchase_order_id IS NOT NULL`
    );
    await pool.query(
      "INSERT INTO schema_migrations (name) VALUES ('goods-receipt-po-line-backfill-v1')"
    );
  }

  if (!(await migrationApplied('stock-issuance-notification-body-text'))) {
    await pool.query('ALTER TABLE notifications MODIFY COLUMN body TEXT NOT NULL');
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('stock-issuance-notification-body-text')");
  }

  if (!(await migrationApplied('stockkeeper-decision-backfill'))) {
    // Historical routed requests were already accepted by workflow convention.
    // Backfill them once so their Bin Card history remains readable; requests
    // routed after this migration start with an explicit pending decision.
    await pool.query(`
      UPDATE store_requests
         SET stockkeeper_decision = 'Accepted',
             stockkeeper_decision_at = COALESCE(approved_at, routed_at, created_at)
       WHERE stockkeeper_decision = 'Pending' AND status IN ('Approved', 'Issued')
    `);
    await pool.query(`
      UPDATE store_request_items
         SET accepted_quantity = quantity
       WHERE accepted_quantity IS NULL
         AND EXISTS (SELECT 1 FROM store_requests sr
                      WHERE sr.id = store_request_id AND sr.stockkeeper_decision <> 'Pending')
    `);
    await pool.query(`
      UPDATE goods_receipt_items
         SET delivered_quantity = quantity
       WHERE delivered_quantity IS NULL
    `);
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('stockkeeper-decision-backfill')");
  }

  await pool.query("UPDATE inventory_movements SET direction = 'Out' WHERE movement_type = 'Issue'");
  await pool.query("UPDATE inventory_movements SET reference_no = CONCAT('LEGACY-', id) WHERE reference_no IS NULL");

  if (!(await migrationApplied('supervisor-approval-procurement-backfill'))) {
    // Preserve historical approvals made before destination routing existed.
    // New approvals remain unforwarded until a Supervisor explicitly chooses
    // Procurement or Stock Keeper.
    await pool.query(
      `INSERT INTO requisition_activity (requisition_id, user_id, action, details, previous_status, new_status)
       SELECT r.id, r.supervisor_id, 'forwarded_to_procurement',
              JSON_OBJECT('destination', 'Procurement', 'supervisorId', r.supervisor_id),
              r.status, 'Forwarded to Procurement'
         FROM requisitions r
        WHERE r.forwarded_by_supervisor IS NULL
          AND r.forwarded_at IS NULL
          AND r.supervisor_decision = 'Approved'
          AND r.status = 'Approved by Supervisor'
          AND r.supervisor_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM requisition_activity a
             WHERE a.requisition_id = r.id AND a.action = 'forwarded_to_procurement'
          )`
    );
    await pool.query(
      `UPDATE requisitions
          SET forwarded_by_supervisor = supervisor_id,
              forwarded_at = COALESCE(supervisor_decision_at, NOW()),
              status = 'Forwarded to Procurement'
        WHERE forwarded_by_supervisor IS NULL
          AND forwarded_at IS NULL
          AND supervisor_decision = 'Approved'
          AND status = 'Approved by Supervisor'
          AND supervisor_id IS NOT NULL`
    );
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('supervisor-approval-procurement-backfill')");
  }

  if (!(await migrationApplied('requisition-edit-lock-v1'))) {
    // Historical approvals predate the explicit lock column. Mark them once so
    // a Supervisor can never reopen a request that was already approved. The
    // status guard remains in the API for databases with incomplete history.
    await pool.query(`
      UPDATE requisitions
         SET edit_locked_at = COALESCE(hod_decision_at, forwarded_at, updated_at, NOW())
       WHERE edit_locked_at IS NULL
         AND (
           hod_decision = 'Approved'
           OR status IN (
             'HOD Approved - Sent to Procurement', 'HOD Approved - Sent to Finance',
             'Forwarded to Procurement', 'Under Procurement Review', 'Under Finance Review',
             'Pending Finance Review', 'Finance Approved', 'Finance Rejected',
             'Sent to Petty Cash', 'Pending Petty Cash Acceptance', 'Petty Cash Accepted',
             'Payment in Progress', 'Partially Paid', 'Payment Completed', 'Petty Cash Rejected',
             'Procurement Approved', 'Procurement Rejected', 'Processing',
             'Awaiting Stock Issue', 'Partially Issued', 'Completed'
           )
         )
    `);
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('requisition-edit-lock-v1')");
  }

  const foreignKeys = [
    { table: 'rfq_committee_reviews', name: 'fk_rfq_committee_review_supplier', ddl: 'ALTER TABLE rfq_committee_reviews ADD CONSTRAINT fk_rfq_committee_review_supplier FOREIGN KEY (recommended_supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL' },
    { table: 'departments', name: 'fk_departments_parent', ddl: 'ALTER TABLE departments ADD CONSTRAINT fk_departments_parent FOREIGN KEY (parent_id) REFERENCES departments(id) ON DELETE RESTRICT' },
    { table: 'items', name: 'fk_items_department', ddl: 'ALTER TABLE items ADD CONSTRAINT fk_items_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_supervisor', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_supervisor FOREIGN KEY (supervisor_id) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_forwarded_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_forwarded_by FOREIGN KEY (forwarded_by_supervisor) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_routed_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_routed_by FOREIGN KEY (routed_by_supervisor) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_forwarded_to_hod_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_forwarded_to_hod_by FOREIGN KEY (forwarded_to_hod_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_hod', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_hod FOREIGN KEY (hod_id) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_finance_forwarded_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_finance_forwarded_by FOREIGN KEY (finance_forwarded_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_finance_reviewed_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_finance_reviewed_by FOREIGN KEY (finance_reviewed_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'requisitions', name: 'fk_req_last_edited_by', ddl: 'ALTER TABLE requisitions ADD CONSTRAINT fk_req_last_edited_by FOREIGN KEY (last_edited_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'store_requests', name: 'fk_store_request_requisition', ddl: 'ALTER TABLE store_requests ADD CONSTRAINT fk_store_request_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL' },
    { table: 'store_requests', name: 'fk_store_request_routed_by', ddl: 'ALTER TABLE store_requests ADD CONSTRAINT fk_store_request_routed_by FOREIGN KEY (routed_by_supervisor) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'store_requests', name: 'fk_store_request_decided_by', ddl: 'ALTER TABLE store_requests ADD CONSTRAINT fk_store_request_decided_by FOREIGN KEY (stockkeeper_decision_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'store_request_items', name: 'fk_store_item_requisition_line', ddl: 'ALTER TABLE store_request_items ADD CONSTRAINT fk_store_item_requisition_line FOREIGN KEY (requisition_item_id) REFERENCES requisition_items(id) ON DELETE SET NULL' },
    { table: 'goods_receipt_items', name: 'fk_grn_item_department', ddl: 'ALTER TABLE goods_receipt_items ADD CONSTRAINT fk_grn_item_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL' },
    { table: 'goods_receipts', name: 'fk_grn_stockkeeper_submitter', ddl: 'ALTER TABLE goods_receipts ADD CONSTRAINT fk_grn_stockkeeper_submitter FOREIGN KEY (stockkeeper_submitted_by) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'goods_receipt_items', name: 'fk_grn_item_stockkeeper', ddl: 'ALTER TABLE goods_receipt_items ADD CONSTRAINT fk_grn_item_stockkeeper FOREIGN KEY (stockkeeper_user_id) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'inventory_movements', name: 'fk_movement_purchase_order', ddl: 'ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_purchase_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL' },
    { table: 'inventory_movements', name: 'fk_movement_goods_receipt', ddl: 'ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_goods_receipt FOREIGN KEY (goods_receipt_id) REFERENCES goods_receipts(id) ON DELETE SET NULL' },
    { table: 'inventory_movements', name: 'fk_movement_requester', ddl: 'ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_requester FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'inventory_movements', name: 'fk_movement_department', ddl: 'ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL' },
    { table: 'inventory_movements', name: 'fk_movement_store_request', ddl: 'ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_store_request FOREIGN KEY (store_request_id) REFERENCES store_requests(id) ON DELETE SET NULL' },
    { table: 'goods_receipts', name: 'fk_grn_supplier', ddl: 'ALTER TABLE goods_receipts ADD CONSTRAINT fk_grn_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL' }
  ];
  for (const key of foreignKeys) {
    if (!(await tableExists(key.table))) continue;
    if (!(await constraintExists(key.table, key.name))) await pool.query(key.ddl);
  }

  const indexes = [
    { table: 'requisitions', name: 'idx_req_requester_status', ddl: 'CREATE INDEX idx_req_requester_status ON requisitions (requester_id, status)' },
    { table: 'requisitions', name: 'idx_req_department_status', ddl: 'CREATE INDEX idx_req_department_status ON requisitions (department_id, status)' },
    { table: 'requisitions', name: 'idx_req_hod_department_status', ddl: 'CREATE INDEX idx_req_hod_department_status ON requisitions (hod_id, department_id, status)' },
    { table: 'requisition_activity', name: 'idx_req_activity_date', ddl: 'CREATE INDEX idx_req_activity_date ON requisition_activity (requisition_id, created_at)' },
    { table: 'messages', name: 'idx_messages_thread', ddl: 'CREATE INDEX idx_messages_thread ON messages (department_id, sender_id, recipient_id, created_at)' },
    { table: 'message_recipients', name: 'idx_msg_recipient_unread', ddl: 'CREATE INDEX idx_msg_recipient_unread ON message_recipients (user_id, is_read, message_id)' },
    { table: 'notifications', name: 'idx_notifications_user_date', ddl: 'CREATE INDEX idx_notifications_user_date ON notifications (user_id, created_at)' },
    { table: 'notifications', name: 'idx_notifications_type_user_date', ddl: 'CREATE INDEX idx_notifications_type_user_date ON notifications (notification_type, user_id, created_at)' },
    { table: 'notifications', name: 'uq_notifications_dedupe', ddl: 'CREATE UNIQUE INDEX uq_notifications_dedupe ON notifications (user_id, dedupe_key)' },
    { table: 'inventory_movements', name: 'uq_inventory_movement_reference', ddl: 'CREATE UNIQUE INDEX uq_inventory_movement_reference ON inventory_movements (reference_no)' },
    { table: 'inventory_movements', name: 'uq_inventory_movement_idempotency', ddl: 'CREATE UNIQUE INDEX uq_inventory_movement_idempotency ON inventory_movements (idempotency_key)' },
    { table: 'inventory_movements', name: 'idx_inventory_movement_requester_date', ddl: 'CREATE INDEX idx_inventory_movement_requester_date ON inventory_movements (requester_id, movement_at)' },
    { table: 'inventory_movements', name: 'idx_inventory_movement_request', ddl: 'CREATE INDEX idx_inventory_movement_request ON inventory_movements (store_request_id)' },
    { table: 'inventory_movements', name: 'idx_inventory_movement_purchase_order', ddl: 'CREATE INDEX idx_inventory_movement_purchase_order ON inventory_movements (purchase_order_id)' },
    { table: 'inventory_movements', name: 'idx_inventory_movement_receipt', ddl: 'CREATE INDEX idx_inventory_movement_receipt ON inventory_movements (goods_receipt_id)' },
    { table: 'goods_receipts', name: 'uq_goods_receipt_idempotency', ddl: 'CREATE UNIQUE INDEX uq_goods_receipt_idempotency ON goods_receipts (idempotency_key)' },
    { table: 'goods_receipt_items', name: 'idx_grn_item_receipt', ddl: 'CREATE INDEX idx_grn_item_receipt ON goods_receipt_items (goods_receipt_id, item_id)' },
    { table: 'goods_receipt_items', name: 'idx_grn_item_stockkeeper_status', ddl: 'CREATE INDEX idx_grn_item_stockkeeper_status ON goods_receipt_items (stockkeeper_status, goods_receipt_id)' },
    { table: 'items', name: 'idx_items_department', ddl: 'CREATE INDEX idx_items_department ON items (department_id)' },
    // One authoritative Stock Keeper register per Supervisor-routed request.
    // Historical rows with NULL requisition_id remain unrestricted.
    { table: 'store_requests', name: 'uq_store_request_requisition', ddl: 'CREATE UNIQUE INDEX uq_store_request_requisition ON store_requests (requisition_id)' },
    { table: 'store_requests', name: 'uq_store_request_idempotency', ddl: 'CREATE UNIQUE INDEX uq_store_request_idempotency ON store_requests (idempotency_key)' },
    { table: 'store_request_items', name: 'idx_store_item_requisition_line', ddl: 'CREATE INDEX idx_store_item_requisition_line ON store_request_items (requisition_item_id)' },
    { table: 'rfqs', name: 'uq_rfqs_idempotency', ddl: 'CREATE UNIQUE INDEX uq_rfqs_idempotency ON rfqs (idempotency_key)' }
  ];
  for (const index of indexes) {
    if (!(await indexExists(index.table, index.name))) await pool.query(index.ddl);
  }

  const PAYMENT_REQUEST_STATUSES = [
    'Pending Finance Review', 'Returned for Clarification', 'Finance Approved', 'Finance Rejected',
    'Sent to Petty Cash', 'Pending Petty Cash Acceptance', 'Petty Cash Accepted',
    'Payment in Progress', 'Partially Paid', 'Payment Completed', 'Petty Cash Rejected',
    'Cancelled', 'Pending', 'Payment Disputed'
  ];
  const PETTY_INSTRUCTION_STATUSES = [
    'Pending', 'Accepted', 'Rejected', 'Clarification Requested', 'In Progress',
    'Partially Paid', 'Completed', 'Cancelled', 'Awaiting Payment Confirmation', 'Payment Disputed'
  ];
  const enumUpdates = [
    { table: 'users', column: 'role', values: USER_ROLES, required: "'storekeeper'", definition: `ENUM(${USER_ROLES.map((role) => `'${role}'`).join(', ')}) NOT NULL DEFAULT 'supervisor'` },
    { table: 'requisitions', column: 'status', values: REQUISITION_STATUSES, required: "'Awaiting Stock Issue'", definition: `ENUM(${REQUISITION_STATUSES.map((status) => `'${status}'`).join(', ')}) NOT NULL DEFAULT 'Pending'` },
    { table: 'payment_requests', column: 'status', values: PAYMENT_REQUEST_STATUSES, required: "'Payment Completed'", definition: `ENUM(${PAYMENT_REQUEST_STATUSES.map((status) => `'${status}'`).join(', ')}) NOT NULL DEFAULT 'Pending Finance Review'` },
    { table: 'petty_cash_instructions', column: 'status', values: PETTY_INSTRUCTION_STATUSES, required: "'Awaiting Payment Confirmation'", definition: `ENUM(${PETTY_INSTRUCTION_STATUSES.map((status) => `'${status}'`).join(', ')}) NOT NULL DEFAULT 'Pending'` },
    { table: 'requisitions', column: 'routing_destination', values: ['Procurement', 'Stock Keeper', 'Split', 'Head of Department'], required: "'Split'", definition: "ENUM('Procurement','Stock Keeper','Split','Head of Department') NULL" },
    { table: 'store_requests', column: 'stockkeeper_decision', values: ['Pending', 'Accepted', 'Rejected', 'Clarification'], required: "'Clarification'", definition: "ENUM('Pending','Accepted','Rejected','Clarification') NOT NULL DEFAULT 'Pending'" },
    { table: 'requisitions', column: 'request_type', values: ['GOODS', 'SERVICE'], required: "'GOODS'", definition: "ENUM('GOODS','SERVICE') NULL" },
    { table: 'rfqs', column: 'status', values: ['Draft', 'Sent', 'Evaluating', 'Awarded', 'Closed', 'Completed'], required: "'Draft'", definition: "ENUM('Draft','Sent','Evaluating','Awarded','Closed','Completed') NOT NULL DEFAULT 'Sent'" }
  ];
  for (const update of enumUpdates) {
    const [rows] = await pool.query(
      `SELECT COLUMN_TYPE AS columnType FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
      [update.table, update.column]
    );
    const columnType = rows[0]?.columnType || '';
    // Check every declared value, not only one sentinel. New workflow values
    // can be added without silently skipping an existing installation whose
    // ENUM already contains the old sentinel.
    const missingValue = update.values.some((value) => !columnType.includes(`'${value}'`));
    if (columnType && (missingValue || !columnType.includes(update.required))) {
      await pool.query(`ALTER TABLE ${update.table} MODIFY COLUMN ${update.column} ${update.definition}`);
    }
  }

  // Store request lines may now represent a free-text requested item that has
  // no catalog match. Older installations declared item_id NOT NULL with a
  // CASCADE foreign key, which made the earlier routing logic drop those lines.
  const dropColumnForeignKeys = async (table, column) => {
    const [keys] = await pool.query(
      `SELECT CONSTRAINT_NAME AS constraintName
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
          AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [table, column]
    );
    for (const key of keys) {
      const name = String(key.constraintName || '');
      if (!/^[A-Za-z0-9_]+$/.test(name)) continue;
      await pool.query(`ALTER TABLE ${table} DROP FOREIGN KEY \`${name}\``);
    }
  };
  const [itemIdColumn] = await pool.query(
    `SELECT IS_NULLABLE AS nullable FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'store_request_items'
        AND COLUMN_NAME = 'item_id' LIMIT 1`
  );
  const [catalogForeignKeys] = await pool.query(
    `SELECT kcu.CONSTRAINT_NAME AS constraintName, rc.DELETE_RULE AS deleteRule
       FROM information_schema.KEY_COLUMN_USAGE kcu
       LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
         ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
        AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
      WHERE kcu.TABLE_SCHEMA = DATABASE() AND kcu.TABLE_NAME = 'store_request_items'
        AND kcu.COLUMN_NAME = 'item_id' AND kcu.REFERENCED_TABLE_NAME IS NOT NULL`
  );
  const nullableCatalogFk = catalogForeignKeys.find((key) =>
    key.constraintName === 'fk_store_item_catalog' && key.deleteRule === 'SET NULL');
  if (String(itemIdColumn[0]?.nullable || '').toUpperCase() === 'NO' || !nullableCatalogFk) {
    await dropColumnForeignKeys('store_request_items', 'item_id');
    await pool.query('ALTER TABLE store_request_items MODIFY COLUMN item_id INT UNSIGNED NULL');
    await pool.query(`ALTER TABLE store_request_items ADD CONSTRAINT fk_store_item_catalog
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL`);
  }

  await pool.query('ALTER TABLE notifications MODIFY COLUMN link VARCHAR(255) NULL');

  // Committee review records store the Procurement recommendation that was
  // emailed with each signed decision link. Older databases predate these two
  // columns even though the send-to-committee flow writes them.
  const reviewColumns = [
    { column: 'recommended_supplier_id', ddl: 'ALTER TABLE rfq_committee_reviews ADD COLUMN recommended_supplier_id INT UNSIGNED NULL AFTER recipient_email' },
    { column: 'reason', ddl: 'ALTER TABLE rfq_committee_reviews ADD COLUMN reason TEXT NULL AFTER recommended_supplier_id' }
  ];
  for (const reviewColumn of reviewColumns) {
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rfq_committee_reviews'
          AND COLUMN_NAME = ?`,
      [reviewColumn.column]
    );
    if (!Number(rows[0]?.total)) await pool.query(reviewColumn.ddl);
  }
  const [reviewSupplierFk] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rfq_committee_reviews'
        AND CONSTRAINT_NAME = 'fk_rfq_committee_review_supplier'`
  );
  if (!Number(reviewSupplierFk[0]?.total)) {
    await pool.query(`ALTER TABLE rfq_committee_reviews ADD CONSTRAINT fk_rfq_committee_review_supplier
      FOREIGN KEY (recommended_supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL`);
  }

  // Read state for shared/broadcast notifications must be per recipient. The
  // legacy notifications.is_read flag still serves rows addressed to one user;
  // this receipt table prevents one account from clearing another account's
  // view of the same broadcast row.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notification_read_receipts (
      notification_id BIGINT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      read_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      dismissed_at TIMESTAMP NULL DEFAULT NULL,
      PRIMARY KEY (notification_id, user_id),
      CONSTRAINT fk_notification_read_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
      CONSTRAINT fk_notification_read_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  if (!(await columnExists('notification_read_receipts', 'dismissed_at'))) {
    await pool.query('ALTER TABLE notification_read_receipts ADD COLUMN dismissed_at TIMESTAMP NULL DEFAULT NULL AFTER read_at');
  }

  // Explicit recipients of a Supervisor-routed request. Department scope is
  // the default, but an assignment is the authoritative per-request grant and
  // is written in the same transaction as the routing decision.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS store_request_assignments (
      store_request_id INT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (store_request_id, user_id),
      KEY idx_store_request_assignment_user (user_id),
      CONSTRAINT fk_store_request_assignment_request FOREIGN KEY (store_request_id) REFERENCES store_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_store_request_assignment_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  const tables = [
    `CREATE TABLE IF NOT EXISTS application_settings (
      setting_key VARCHAR(80) PRIMARY KEY,
      setting_value JSON NOT NULL,
      updated_by INT UNSIGNED NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_app_settings_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS procurement_committee_members (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      first_name VARCHAR(100) NOT NULL,
      last_name VARCHAR(100) NOT NULL,
      email VARCHAR(190) NOT NULL UNIQUE,
      phone VARCHAR(50) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    // A HOD can be responsible for more than one Department. The user's own
    // department_id remains the default assignment for existing accounts; this
    // table is additive and is used when an Administrator needs an explicit
    // multi-Department scope.
    `CREATE TABLE IF NOT EXISTS hod_department_assignments (
      user_id INT UNSIGNED NOT NULL,
      department_id INT UNSIGNED NOT NULL,
      assigned_by INT UNSIGNED NULL,
      assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, department_id),
      CONSTRAINT fk_hod_assignment_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_hod_assignment_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
      CONSTRAINT fk_hod_assignment_creator FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_hod_assignment_department (department_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_attachments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      uploader_id INT UNSIGNED NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_req_attach_req FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_req_attach_user FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_attachments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      purchase_order_id INT UNSIGNED NOT NULL,
      uploader_id INT UNSIGNED NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_po_attachment_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_attachment_uploader FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_po_attachment_order (purchase_order_id, id)
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_activity (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NULL,
      action VARCHAR(100) NOT NULL,
      details JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_req_activity_req FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_req_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      department_id INT UNSIGNED NULL,
      requisition_id INT UNSIGNED NULL,
      reference_type VARCHAR(40) NULL,
      reference_id BIGINT UNSIGNED NULL,
      reference_label VARCHAR(190) NULL,
      sender_id INT UNSIGNED NOT NULL,
      recipient_id INT UNSIGNED NULL,
      body TEXT NOT NULL,
      is_announcement BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_messages_department FOREIGN KEY (department_id) REFERENCES departments(id),
      CONSTRAINT fk_messages_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL,
      CONSTRAINT fk_messages_sender FOREIGN KEY (sender_id) REFERENCES users(id),
      CONSTRAINT fk_messages_recipient FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS message_recipients (
      message_id BIGINT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      read_at DATETIME NULL,
      PRIMARY KEY (message_id, user_id),
      CONSTRAINT fk_msg_recipient_message FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      CONSTRAINT fk_msg_recipient_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS message_attachments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      message_id BIGINT UNSIGNED NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      CONSTRAINT fk_msg_attach_message FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rfq_email_deliveries (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      rfq_id INT UNSIGNED NOT NULL,
      supplier_id INT UNSIGNED NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      rfq_reference VARCHAR(30) NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'Pending',
      provider_message_id VARCHAR(255) NULL,
      provider_response VARCHAR(255) NULL,
      error_details TEXT NULL,
      attempts INT UNSIGNED NOT NULL DEFAULT 0,
      sent_at DATETIME NULL,
      accepted_at DATETIME NULL,
      delivered_at DATETIME NULL,
      bounced_at DATETIME NULL,
      opened_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_rfq_email_rfq FOREIGN KEY (rfq_id) REFERENCES rfqs(id) ON DELETE CASCADE,
      CONSTRAINT fk_rfq_email_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      INDEX idx_rfq_email_status (rfq_id, status)
    )`,
    // Signed RFQ links are stored by hash so a later JWT_SECRET rotation cannot
    // invalidate links already delivered to suppliers. A token is only recorded
    // after it is generated by this server or verified against sent mail.
    `CREATE TABLE IF NOT EXISTS rfq_link_tokens (
      token_hash CHAR(64) NOT NULL PRIMARY KEY,
      rfq_id INT UNSIGNED NOT NULL,
      supplier_id INT UNSIGNED NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_rfq_link_token_rfq FOREIGN KEY (rfq_id) REFERENCES rfqs(id) ON DELETE CASCADE,
      CONSTRAINT fk_rfq_link_token_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      INDEX idx_rfq_link_token_pair (rfq_id, supplier_id)
    )`,
    `CREATE TABLE IF NOT EXISTS rfq_shared_link_tokens (
      token_hash CHAR(64) NOT NULL PRIMARY KEY,
      rfq_id INT UNSIGNED NOT NULL,
      expires_at DATETIME NULL,
      revoked_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_rfq_shared_link_rfq FOREIGN KEY (rfq_id) REFERENCES rfqs(id) ON DELETE CASCADE,
      INDEX idx_rfq_shared_link_status (rfq_id, revoked_at, expires_at)
    )`,
    `CREATE TABLE IF NOT EXISTS rfq_committee_reviews (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      rfq_id INT UNSIGNED NOT NULL,
      token CHAR(64) NOT NULL UNIQUE,
      committee_member_id INT UNSIGNED NULL,
      created_by INT UNSIGNED NULL,
      recipient_name VARCHAR(200) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      recommended_supplier_id INT UNSIGNED NULL,
      reason TEXT NULL,
      report_snapshot JSON NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'Pending',
      sent_at DATETIME NULL,
      opened_at DATETIME NULL,
      submitted_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT uq_rfq_committee_review_token UNIQUE (token),
      CONSTRAINT fk_rfq_committee_review_rfq FOREIGN KEY (rfq_id) REFERENCES rfqs(id) ON DELETE CASCADE,
      CONSTRAINT fk_rfq_committee_review_member FOREIGN KEY (committee_member_id) REFERENCES procurement_committee_members(id) ON DELETE SET NULL,
      CONSTRAINT fk_rfq_committee_review_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_rfq_committee_review_supplier FOREIGN KEY (recommended_supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
      INDEX idx_rfq_committee_review_rfq (rfq_id, status)
    )`,
    `CREATE TABLE IF NOT EXISTS rfq_committee_decisions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      review_id BIGINT UNSIGNED NOT NULL,
      supplier_id INT UNSIGNED NOT NULL,
      decision ENUM('Accepted','Rejected') NOT NULL,
      reason TEXT NULL,
      responder_name VARCHAR(150) NULL,
      decided_at DATETIME NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_rfq_committee_decision UNIQUE (review_id, supplier_id),
      CONSTRAINT fk_rfq_committee_decision_review FOREIGN KEY (review_id) REFERENCES rfq_committee_reviews(id) ON DELETE CASCADE,
      CONSTRAINT fk_rfq_committee_decision_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
    )`,
    `CREATE TABLE IF NOT EXISTS google_email_connection (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      mailbox VARCHAR(190) NOT NULL,
      refresh_token MEDIUMTEXT NOT NULL,
      token_iv CHAR(24) NOT NULL,
      token_tag CHAR(32) NOT NULL,
      granted_scopes TEXT NOT NULL,
      connected_by INT UNSIGNED NULL,
      connected_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_google_email_connected_by FOREIGN KEY (connected_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS google_email_oauth_states (
      state_hash CHAR(64) NOT NULL PRIMARY KEY,
      created_by INT UNSIGNED NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_google_email_state_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_google_email_state_expiry (expires_at)
    )`,
    `CREATE TABLE IF NOT EXISTS google_email_messages (
      gmail_message_id VARCHAR(190) NOT NULL PRIMARY KEY,
      thread_id VARCHAR(190) NOT NULL,
      sender VARCHAR(500) NOT NULL DEFAULT '',
      recipient VARCHAR(500) NOT NULL DEFAULT '',
      subject VARCHAR(998) NOT NULL DEFAULT '',
      snippet VARCHAR(1000) NOT NULL DEFAULT '',
      body_text MEDIUMTEXT NOT NULL,
      labels JSON NOT NULL,
      unread BOOLEAN NOT NULL DEFAULT FALSE,
      received_at DATETIME NULL,
      synced_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_google_email_received (received_at)
    )`,
    `CREATE TABLE IF NOT EXISTS email_message_read_receipts (
      gmail_message_id VARCHAR(190) NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      read_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (gmail_message_id, user_id),
      CONSTRAINT fk_email_read_message FOREIGN KEY (gmail_message_id) REFERENCES google_email_messages(gmail_message_id) ON DELETE CASCADE,
      CONSTRAINT fk_email_read_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_routing_lines (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      requisition_item_id INT UNSIGNED NOT NULL,
      item_id INT UNSIGNED NULL,
      destination ENUM('Procurement','Stock Keeper') NOT NULL,
      quantity INT UNSIGNED NOT NULL,
      available_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      issued_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      returned_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      status ENUM('Pending','Issued','Returned') NOT NULL DEFAULT 'Pending',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_routing_line_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_routing_line_item_line FOREIGN KEY (requisition_item_id) REFERENCES requisition_items(id) ON DELETE CASCADE,
      CONSTRAINT fk_routing_line_catalog_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL,
      INDEX idx_routing_line_requisition (requisition_id, destination, status)
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_routing_returns (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      store_request_id INT UNSIGNED NOT NULL,
      requisition_item_id INT UNSIGNED NOT NULL,
      item_id INT UNSIGNED NULL,
      available_quantity INT UNSIGNED NOT NULL,
      unavailable_quantity INT UNSIGNED NOT NULL,
      reason TEXT NULL,
      reported_by INT UNSIGNED NULL,
      status ENUM('Awaiting Supervisor Decision','Forwarded to Procurement') NOT NULL DEFAULT 'Awaiting Supervisor Decision',
      forwarded_by INT UNSIGNED NULL,
      forwarded_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_routing_return_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_routing_return_store_request FOREIGN KEY (store_request_id) REFERENCES store_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_routing_return_item_line FOREIGN KEY (requisition_item_id) REFERENCES requisition_items(id) ON DELETE CASCADE,
      CONSTRAINT fk_routing_return_catalog_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL,
      CONSTRAINT fk_routing_return_reporter FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_routing_return_forwarder FOREIGN KEY (forwarded_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_routing_return_requisition (requisition_id, status)
    )`,
    // Stock verification is a distinct, append-only record. It never changes
    // inventory: the Stock Keeper records what was physically seen, and stock
    // is reduced only by the separate issue transaction.
    `CREATE TABLE IF NOT EXISTS stock_verifications (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      store_request_id INT UNSIGNED NOT NULL,
      round INT UNSIGNED NOT NULL DEFAULT 1,
      outcome ENUM('Fully Available','Partially Available','Not Available','Clarification Requested') NOT NULL,
      comments TEXT NULL,
      verified_by INT UNSIGNED NULL,
      verified_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      supervisor_response TEXT NULL,
      supervisor_responded_by INT UNSIGNED NULL,
      supervisor_responded_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_stock_verification_round UNIQUE (store_request_id, round),
      CONSTRAINT fk_stock_verification_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_stock_verification_store_request FOREIGN KEY (store_request_id) REFERENCES store_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_stock_verification_user FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_stock_verification_responder FOREIGN KEY (supervisor_responded_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_stock_verification_requisition (requisition_id, verified_at)
    )`,
    `CREATE TABLE IF NOT EXISTS stock_verification_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      verification_id BIGINT UNSIGNED NOT NULL,
      store_request_item_id INT UNSIGNED NOT NULL,
      requisition_item_id INT UNSIGNED NULL,
      item_id INT UNSIGNED NULL,
      item_name VARCHAR(180) NOT NULL,
      requested_quantity INT UNSIGNED NOT NULL,
      available_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      supplied_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      unavailable_quantity INT UNSIGNED NOT NULL DEFAULT 0,
      unit VARCHAR(30) NOT NULL DEFAULT 'unit',
      stock_location VARCHAR(190) NULL,
      status ENUM('Fully Available','Partially Available','Not Available') NOT NULL,
      comments TEXT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_stock_verification_item UNIQUE (verification_id, store_request_item_id),
      CONSTRAINT fk_stock_verification_item_verification FOREIGN KEY (verification_id) REFERENCES stock_verifications(id) ON DELETE CASCADE,
      CONSTRAINT fk_stock_verification_item_store_line FOREIGN KEY (store_request_item_id) REFERENCES store_request_items(id) ON DELETE CASCADE,
      CONSTRAINT fk_stock_verification_item_requisition_line FOREIGN KEY (requisition_item_id) REFERENCES requisition_items(id) ON DELETE SET NULL,
      CONSTRAINT fk_stock_verification_item_catalog FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_email_threads (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      token CHAR(32) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      recipient_phone VARCHAR(50) NULL,
      message TEXT NULL,
      sender_name VARCHAR(150) NULL,
      sender_signature MEDIUMTEXT NULL,
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      response_submitted_at DATETIME NULL,
      CONSTRAINT uq_requisition_email_thread_token UNIQUE (token),
      CONSTRAINT fk_requisition_email_thread_req FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_requisition_email_thread_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS requisition_email_comments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      requisition_id INT UNSIGNED NOT NULL,
      thread_id BIGINT UNSIGNED NULL,
      gmail_message_id VARCHAR(190) NOT NULL,
      sender VARCHAR(500) NOT NULL DEFAULT '',
      recipient VARCHAR(500) NOT NULL DEFAULT '',
      subject VARCHAR(998) NOT NULL DEFAULT '',
      comment TEXT NOT NULL,
      body_text MEDIUMTEXT NULL,
      received_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_requisition_email_comment_message UNIQUE (gmail_message_id),
      CONSTRAINT fk_requisition_email_comment_req FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE CASCADE,
      CONSTRAINT fk_requisition_email_comment_thread FOREIGN KEY (thread_id) REFERENCES requisition_email_threads(id) ON DELETE SET NULL,
      INDEX idx_requisition_email_comment_req_date (requisition_id, received_at)
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_approval_requests (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      purchase_order_id INT UNSIGNED NOT NULL,
      po_reference VARCHAR(30) NOT NULL,
      total DECIMAL(12,2) NOT NULL DEFAULT 0,
      sender_user_id INT UNSIGNED NULL,
      sender_name VARCHAR(150) NOT NULL,
      sender_email VARCHAR(190) NOT NULL,
      recipient_user_id INT UNSIGNED NULL,
      recipient_name VARCHAR(150) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      recipient_role VARCHAR(40) NOT NULL,
      token_hash CHAR(64) NULL,
      status ENUM('Pending','Approved','Rejected','Revoked','Expired','Superseded') NOT NULL DEFAULT 'Pending',
      message VARCHAR(1000) NULL,
      sent_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      viewed_at DATETIME NULL,
      decided_at DATETIME NULL,
      decision_comment VARCHAR(2000) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_po_approval_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_approval_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_po_approval_recipient FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE KEY uq_po_approval_token_hash (token_hash),
      INDEX idx_po_approval_order (purchase_order_id, created_at),
      INDEX idx_po_approval_status (status, expires_at)
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_pricing_requests (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      reference VARCHAR(30) NOT NULL UNIQUE,
      purchase_order_id INT UNSIGNED NOT NULL,
      po_reference VARCHAR(30) NOT NULL,
      rfq_id INT UNSIGNED NULL,
      rfq_reference VARCHAR(30) NULL,
      requisition_id INT UNSIGNED NULL,
      requisition_reference VARCHAR(190) NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
      submission_deadline DATE NULL,
      message VARCHAR(1000) NULL,
      status ENUM('Open','Closed','Awarded','Cancelled') NOT NULL DEFAULT 'Open',
      created_by INT UNSIGNED NULL,
      awarded_response_id BIGINT UNSIGNED NULL,
      awarded_at DATETIME NULL,
      awarded_by INT UNSIGNED NULL,
      award_comment VARCHAR(2000) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_po_pricing_request_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_pricing_request_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_po_pricing_request_order_status (purchase_order_id, status),
      INDEX idx_po_pricing_request_rfq (rfq_id)
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_pricing_responses (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      request_id BIGINT UNSIGNED NOT NULL,
      purchase_order_id INT UNSIGNED NOT NULL,
      supplier_id INT UNSIGNED NOT NULL,
      supplier_name VARCHAR(190) NOT NULL,
      supplier_email VARCHAR(190) NOT NULL,
      supplier_contact VARCHAR(190) NULL,
      supplier_address VARCHAR(500) NULL,
      token_hash CHAR(64) NOT NULL UNIQUE,
      status ENUM('Pending','Invited','Opened','Draft','Submitted','Revoked','Expired','Email failed') NOT NULL DEFAULT 'Pending',
      email_status VARCHAR(40) NOT NULL DEFAULT 'Pending',
      email_attempts INT UNSIGNED NOT NULL DEFAULT 0,
      provider_message_id VARCHAR(255) NULL,
      provider_response VARCHAR(255) NULL,
      email_error TEXT NULL,
      sent_at DATETIME NULL,
      accepted_at DATETIME NULL,
      delivered_at DATETIME NULL,
      bounced_at DATETIME NULL,
      opened_at DATETIME NULL,
      expires_at DATETIME NOT NULL,
      draft_saved_at DATETIME NULL,
      submitted_at DATETIME NULL,
      revoked_at DATETIME NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
      subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
      vat_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
      vat_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
      other_charges DECIMAL(12,2) NOT NULL DEFAULT 0,
      total DECIMAL(12,2) NOT NULL DEFAULT 0,
      quotation_validity VARCHAR(120) NULL,
      delivery_lead_time VARCHAR(120) NULL,
      comments VARCHAR(2000) NULL,
      technical_remarks VARCHAR(2000) NULL,
      awarded TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_po_pricing_response_request FOREIGN KEY (request_id) REFERENCES purchase_order_pricing_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_pricing_response_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_pricing_response_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      UNIQUE KEY uq_po_pricing_response_supplier (request_id, supplier_id),
      INDEX idx_po_pricing_response_status_expiry (status, expires_at),
      INDEX idx_po_pricing_response_email_status (email_status),
      INDEX idx_po_pricing_response_provider_message (provider_message_id)
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_pricing_response_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      response_id BIGINT UNSIGNED NOT NULL,
      purchase_order_item_id INT UNSIGNED NOT NULL,
      item_no INT UNSIGNED NOT NULL,
      item_name VARCHAR(255) NOT NULL,
      description TEXT NULL,
      quantity DECIMAL(12,2) NOT NULL,
      unit VARCHAR(50) NOT NULL,
      unit_price DECIMAL(12,4) NULL,
      line_total DECIMAL(12,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_po_pricing_item_response FOREIGN KEY (response_id) REFERENCES purchase_order_pricing_responses(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_pricing_item_order_line FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE CASCADE,
      UNIQUE KEY uq_po_pricing_item_line (response_id, purchase_order_item_id)
    )`,
    `CREATE TABLE IF NOT EXISTS inventory_movement_attachments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      movement_id BIGINT UNSIGNED NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_movement_attachment_movement FOREIGN KEY (movement_id) REFERENCES inventory_movements(id) ON DELETE RESTRICT
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_order_delivery_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      purchase_order_id INT UNSIGNED NOT NULL,
      purchase_order_item_id INT UNSIGNED NOT NULL,
      po_reference VARCHAR(30) NOT NULL,
      supplier_name VARCHAR(190) NOT NULL,
      supplier_email VARCHAR(190) NULL,
      requisition_id INT UNSIGNED NULL,
      requisition_reference VARCHAR(190) NULL,
      department_id INT UNSIGNED NULL,
      department_name VARCHAR(180) NULL,
      item_name VARCHAR(180) NOT NULL,
      description TEXT NULL,
      quantity INT UNSIGNED NOT NULL,
      unit VARCHAR(30) NOT NULL DEFAULT 'unit',
      unit_price DECIMAL(12,4) NOT NULL DEFAULT 0,
      line_total DECIMAL(12,2) NOT NULL DEFAULT 0,
      delivery_date DATE NULL,
      status ENUM('Pending','Accepted','Rejected') NOT NULL DEFAULT 'Pending',
      decision_reason TEXT NULL,
      decided_by INT UNSIGNED NULL,
      decided_by_name VARCHAR(150) NULL,
      decided_at DATETIME NULL,
      inventory_item_id INT UNSIGNED NULL,
      inventory_movement_id BIGINT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT uq_po_delivery_item UNIQUE (purchase_order_item_id),
      CONSTRAINT fk_po_delivery_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_delivery_order_item FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE CASCADE,
      CONSTRAINT fk_po_delivery_decided_by FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_po_delivery_inventory_item FOREIGN KEY (inventory_item_id) REFERENCES items(id) ON DELETE SET NULL,
      CONSTRAINT fk_po_delivery_movement FOREIGN KEY (inventory_movement_id) REFERENCES inventory_movements(id) ON DELETE SET NULL,
      INDEX idx_po_delivery_status (status, created_at),
      INDEX idx_po_delivery_order (purchase_order_id)
    )`,
    `CREATE TABLE IF NOT EXISTS grn_supplier_decisions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      purchase_order_id INT UNSIGNED NOT NULL,
      status ENUM('Allowed','Denied') NOT NULL,
      reason TEXT NULL,
      decided_by INT UNSIGNED NULL,
      decided_by_name VARCHAR(150) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT uq_grn_supplier_decision_order UNIQUE (purchase_order_id),
      CONSTRAINT fk_grn_supplier_decision_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      CONSTRAINT fk_grn_supplier_decision_user FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    // A payment request is the Finance-side financial record created when a
    // Head of Department forwards a request to Finance. The original
    // requisition, purchase order and invoice remain the source documents; this
    // table adds the amount, currency, Finance decision and payment method
    // without duplicating the originating record.
    `CREATE TABLE IF NOT EXISTS payment_requests (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      reference VARCHAR(40) NOT NULL UNIQUE,
      requisition_id INT UNSIGNED NULL,
      purchase_order_id INT UNSIGNED NULL,
      invoice_id INT UNSIGNED NULL,
      original_document_ref VARCHAR(190) NULL,
      department_id INT UNSIGNED NULL,
      requester_id INT UNSIGNED NULL,
      supervisor_id INT UNSIGNED NULL,
      hod_id INT UNSIGNED NULL,
      title VARCHAR(180) NULL,
      purpose TEXT NULL,
      amount DECIMAL(14,2) NOT NULL DEFAULT 0,
      currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
      required_payment_date DATE NULL,
      supplier_id INT UNSIGNED NULL,
      supplier_name VARCHAR(190) NULL,
      recipient_name VARCHAR(190) NULL,
      status ENUM('Pending Finance Review','Returned for Clarification','Finance Approved','Finance Rejected','Sent to Petty Cash','Pending Petty Cash Acceptance','Petty Cash Accepted','Payment in Progress','Partially Paid','Payment Completed','Petty Cash Rejected','Cancelled') NOT NULL DEFAULT 'Pending Finance Review',
      finance_decision ENUM('Approved','Rejected','Returned for Clarification') NULL,
      finance_decision_at DATETIME NULL,
      finance_decided_by INT UNSIGNED NULL,
      finance_reason TEXT NULL,
      finance_comments TEXT NULL,
      payment_method VARCHAR(40) NULL,
      payment_method_selected_by INT UNSIGNED NULL,
      payment_method_selected_at DATETIME NULL,
      forwarded_to_petty_cash_by INT UNSIGNED NULL,
      forwarded_to_petty_cash_at DATETIME NULL,
      amount_paid DECIMAL(14,2) NOT NULL DEFAULT 0,
      completed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_payment_req_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_po FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_requester FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_supervisor FOREIGN KEY (supervisor_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_hod FOREIGN KEY (hod_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_finance_by FOREIGN KEY (finance_decided_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_method_by FOREIGN KEY (payment_method_selected_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_req_petty_by FOREIGN KEY (forwarded_to_petty_cash_by) REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE KEY uq_payment_request_requisition (requisition_id),
      INDEX idx_payment_req_status (status, created_at),
      INDEX idx_payment_req_department (department_id, status),
      INDEX idx_payment_req_method (payment_method, status)
    )`,
    `CREATE TABLE IF NOT EXISTS emergency_payment_approval_requests (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      payment_request_id BIGINT UNSIGNED NOT NULL,
      payment_reference VARCHAR(30) NOT NULL,
      sender_user_id INT UNSIGNED NULL,
      sender_name VARCHAR(150) NOT NULL,
      sender_email VARCHAR(190) NOT NULL,
      recipient_name VARCHAR(150) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      payment_method VARCHAR(40) NULL,
      momo_identification_type VARCHAR(20) NULL,
      momo_identification_value VARCHAR(120) NULL,
      token_hash CHAR(64) NULL,
      status ENUM('Pending','Approved','Rejected','Revoked','Expired') NOT NULL DEFAULT 'Pending',
      message VARCHAR(1000) NULL,
      sent_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      viewed_at DATETIME NULL,
      decided_at DATETIME NULL,
      decision_comment VARCHAR(2000) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_emergency_approval_request FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_emergency_approval_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE KEY uq_emergency_approval_token_hash (token_hash),
      INDEX idx_emergency_approval_request_status (payment_request_id, status)
    )`,
    `CREATE TABLE IF NOT EXISTS payment_activity (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      payment_request_id BIGINT UNSIGNED NULL,
      instruction_id BIGINT UNSIGNED NULL,
      payment_id BIGINT UNSIGNED NULL,
      user_id INT UNSIGNED NULL,
      user_role VARCHAR(40) NULL,
      action VARCHAR(100) NOT NULL,
      comments TEXT NULL,
      previous_status VARCHAR(80) NULL,
      new_status VARCHAR(80) NULL,
      destination VARCHAR(40) NULL,
      details JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_payment_activity_request FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_payment_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_payment_activity_request (payment_request_id, created_at)
    )`,
    `CREATE TABLE IF NOT EXISTS payment_documents (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      payment_request_id BIGINT UNSIGNED NULL,
      instruction_id BIGINT UNSIGNED NULL,
      payment_id BIGINT UNSIGNED NULL,
      source_requisition_attachment_id BIGINT UNSIGNED NULL,
      document_type ENUM('Supporting','Payment Proof','Receipt','Other') NOT NULL DEFAULT 'Supporting',
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      uploaded_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_payment_doc_request FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_payment_doc_source_attachment FOREIGN KEY (source_requisition_attachment_id) REFERENCES requisition_attachments(id) ON DELETE SET NULL,
      CONSTRAINT fk_payment_doc_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_payment_doc_request (payment_request_id, document_type)
    )`,
    // A year can be registered before it contains documents. Months and days
    // are never stored here: they are derived from actual document dates.
    `CREATE TABLE IF NOT EXISTS document_archive_years (
      year SMALLINT UNSIGNED NOT NULL PRIMARY KEY,
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_document_archive_year_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    // Manually archived procurement documents. A linked RFQ/PO/quote keeps only
    // its source reference; only genuinely uploaded archive files are stored as
    // attachments here. Metadata holds the type-specific form fields.
    `CREATE TABLE IF NOT EXISTS archived_documents (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      document_type VARCHAR(60) NOT NULL,
      title VARCHAR(255) NOT NULL,
      reference VARCHAR(190) NOT NULL,
      description TEXT NULL,
      justification TEXT NULL,
      department_id INT UNSIGNED NULL,
      document_date DATE NULL,
      related_source_key VARCHAR(60) NULL,
      related_record_id BIGINT UNSIGNED NULL,
      related_reference VARCHAR(190) NULL,
      remarks TEXT NULL,
      metadata JSON NULL,
      archived_by INT UNSIGNED NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'Archived',
      archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_archived_document_type_reference (document_type, reference),
      CONSTRAINT fk_archived_document_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
      CONSTRAINT fk_archived_document_user FOREIGN KEY (archived_by) REFERENCES users(id) ON DELETE RESTRICT,
      INDEX idx_archived_document_date (document_date, archived_at),
      INDEX idx_archived_document_type_date (document_type, document_date),
      INDEX idx_archived_document_related (related_source_key, related_record_id)
    )`,
    `CREATE TABLE IF NOT EXISTS archived_document_attachments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      archived_document_id BIGINT UNSIGNED NOT NULL,
      uploaded_by INT UNSIGNED NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(150) NOT NULL,
      file_size INT UNSIGNED NOT NULL,
      file_data LONGBLOB NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_archived_attachment_document FOREIGN KEY (archived_document_id) REFERENCES archived_documents(id) ON DELETE CASCADE,
      CONSTRAINT fk_archived_attachment_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_archived_attachment_document (archived_document_id)
    )`,
    // A share stores references to existing documents, never another copy of
    // their files. Items keep a small snapshot so the recipient still sees what
    // was shared if a source record is later archived or removed.
    `CREATE TABLE IF NOT EXISTS document_shares (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      sender_id INT UNSIGNED NOT NULL,
      recipient_id INT UNSIGNED NOT NULL,
      message VARCHAR(2000) NULL,
      document_count INT UNSIGNED NOT NULL DEFAULT 0,
      viewed_at DATETIME NULL,
      downloaded_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_document_share_sender FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_document_share_recipient FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_document_share_recipient (recipient_id, created_at),
      INDEX idx_document_share_sender (sender_id, created_at)
    )`,
    `CREATE TABLE IF NOT EXISTS document_share_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      share_id BIGINT UNSIGNED NOT NULL,
      source_key VARCHAR(60) NOT NULL,
      record_id BIGINT UNSIGNED NOT NULL,
      document_reference VARCHAR(190) NOT NULL,
      document_title VARCHAR(255) NULL,
      document_type VARCHAR(120) NULL,
      document_department VARCHAR(180) NULL,
      document_created_at DATETIME NULL,
      UNIQUE KEY uq_document_share_item (share_id, source_key, record_id),
      CONSTRAINT fk_document_share_item_share FOREIGN KEY (share_id) REFERENCES document_shares(id) ON DELETE CASCADE,
      INDEX idx_document_share_item_document (source_key, record_id)
    )`,
    // One instruction per payment request. The unique key is the database-level
    // guard against accidentally forwarding the same approved payment twice.
    `CREATE TABLE IF NOT EXISTS petty_cash_instructions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      reference VARCHAR(40) NOT NULL UNIQUE,
      payment_request_id BIGINT UNSIGNED NOT NULL,
      requisition_id INT UNSIGNED NULL,
      department_id INT UNSIGNED NULL,
      amount DECIMAL(14,2) NOT NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
      required_payment_date DATE NULL,
      recipient_name VARCHAR(190) NULL,
      purpose TEXT NULL,
      status ENUM('Pending','Accepted','Rejected','Clarification Requested','In Progress','Partially Paid','Completed','Cancelled') NOT NULL DEFAULT 'Pending',
      forwarded_by INT UNSIGNED NOT NULL,
      assigned_to INT UNSIGNED NULL,
      forwarded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      accepted_by INT UNSIGNED NULL,
      accepted_at DATETIME NULL,
      rejected_by INT UNSIGNED NULL,
      rejected_at DATETIME NULL,
      rejection_reason TEXT NULL,
      started_by INT UNSIGNED NULL,
      started_at DATETIME NULL,
      notes TEXT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_petty_instruction_payment (payment_request_id),
      CONSTRAINT fk_petty_instruction_payment FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_petty_instruction_requisition FOREIGN KEY (requisition_id) REFERENCES requisitions(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_instruction_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_instruction_forwarded_by FOREIGN KEY (forwarded_by) REFERENCES users(id),
      CONSTRAINT fk_petty_instruction_assigned_to FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_instruction_accepted_by FOREIGN KEY (accepted_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_instruction_rejected_by FOREIGN KEY (rejected_by) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_instruction_started_by FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_petty_instruction_status (status, forwarded_at),
      INDEX idx_petty_instruction_assignee_status (assigned_to, status, forwarded_at)
    )`,
    `CREATE TABLE IF NOT EXISTS petty_cash_payments (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      instruction_id BIGINT UNSIGNED NOT NULL,
      payment_request_id BIGINT UNSIGNED NULL,
      idempotency_key VARCHAR(64) NULL,
      amount DECIMAL(14,2) NOT NULL,
      payment_method VARCHAR(40) NULL,
      momo_identification_type VARCHAR(20) NULL,
      momo_identification_value VARCHAR(120) NULL,
      payment_date DATE NOT NULL,
      recipient_name VARCHAR(190) NULL,
      purpose TEXT NULL,
      payment_reference VARCHAR(120) NULL,
      remarks TEXT NULL,
      handover_details TEXT NULL,
      tin VARCHAR(80) NULL,
      qb_names VARCHAR(190) NULL,
      vendor_name VARCHAR(190) NULL,
      memo_description TEXT NULL,
      paid_by INT UNSIGNED NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_petty_payment_instruction FOREIGN KEY (instruction_id) REFERENCES petty_cash_instructions(id) ON DELETE RESTRICT,
      CONSTRAINT fk_petty_payment_request FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_payment_officer FOREIGN KEY (paid_by) REFERENCES users(id),
      UNIQUE KEY uq_petty_payment_idempotency (idempotency_key),
      UNIQUE KEY uq_petty_payment_reference (instruction_id, payment_reference),
      INDEX idx_petty_payment_instruction (instruction_id, payment_date)
    )`,
    // A disbursement stays pending until the named recipient confirms it from
    // the signed form. Only the hash is stored, exactly like other public links.
    `CREATE TABLE IF NOT EXISTS petty_cash_payment_confirmations (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      payment_id BIGINT UNSIGNED NOT NULL,
      instruction_id BIGINT UNSIGNED NOT NULL,
      payment_request_id BIGINT UNSIGNED NOT NULL,
      payment_reference VARCHAR(120) NOT NULL,
      payment_request_reference VARCHAR(40) NOT NULL,
      sender_user_id INT UNSIGNED NULL,
      sender_name VARCHAR(150) NOT NULL,
      sender_email VARCHAR(190) NOT NULL,
      recipient_user_id INT UNSIGNED NULL,
      recipient_name VARCHAR(150) NOT NULL,
      recipient_email VARCHAR(190) NOT NULL,
      token_hash CHAR(64) NULL,
      status ENUM('Pending','Approved','Rejected','Expired','Revoked') NOT NULL DEFAULT 'Pending',
      message VARCHAR(1000) NULL,
      amount DECIMAL(14,2) NOT NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
      payment_method VARCHAR(40) NOT NULL,
      momo_identification_type VARCHAR(20) NULL,
      momo_identification_value VARCHAR(120) NULL,
      handover_details TEXT NULL,
      sent_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      viewed_at DATETIME NULL,
      decided_at DATETIME NULL,
      decision_comment VARCHAR(2000) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_petty_confirmation_payment FOREIGN KEY (payment_id) REFERENCES petty_cash_payments(id) ON DELETE CASCADE,
      CONSTRAINT fk_petty_confirmation_instruction FOREIGN KEY (instruction_id) REFERENCES petty_cash_instructions(id) ON DELETE CASCADE,
      CONSTRAINT fk_petty_confirmation_request FOREIGN KEY (payment_request_id) REFERENCES payment_requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_petty_confirmation_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_confirmation_recipient FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_petty_confirmation_token (token_hash),
      INDEX idx_petty_confirmation_request_status (payment_request_id, status),
      INDEX idx_petty_confirmation_status_expiry (status, expires_at)
    )`,
    `CREATE TABLE IF NOT EXISTS petty_cash_ledger (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      entry_type ENUM('Fund','Payment','Adjustment','Reversal') NOT NULL,
      direction ENUM('In','Out') NOT NULL,
      amount DECIMAL(14,2) NOT NULL,
      balance_after DECIMAL(14,2) NOT NULL DEFAULT 0,
      instruction_id BIGINT UNSIGNED NULL,
      payment_id BIGINT UNSIGNED NULL,
      reference VARCHAR(120) NULL,
      description TEXT NULL,
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_petty_ledger_instruction FOREIGN KEY (instruction_id) REFERENCES petty_cash_instructions(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_ledger_payment FOREIGN KEY (payment_id) REFERENCES petty_cash_payments(id) ON DELETE SET NULL,
      CONSTRAINT fk_petty_ledger_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_petty_ledger_date (created_at)
    )`
  ];
  for (const ddl of tables) await pool.query(ddl);

  // Conversations can be linked to a Purchase Order, invoice, payment request
  // or Petty Cash instruction in addition to the original requisition.
  const messageReferenceAdditions = [
    { column: 'reference_type', ddl: 'ALTER TABLE messages ADD COLUMN reference_type VARCHAR(40) NULL AFTER requisition_id' },
    { column: 'reference_id', ddl: 'ALTER TABLE messages ADD COLUMN reference_id BIGINT UNSIGNED NULL AFTER reference_type' },
    { column: 'reference_label', ddl: 'ALTER TABLE messages ADD COLUMN reference_label VARCHAR(190) NULL AFTER reference_id' }
  ];
  for (const migration of messageReferenceAdditions) {
    if (!(await columnExists('messages', migration.column))) await pool.query(migration.ddl);
  }
  if (!(await indexExists('messages', 'idx_messages_reference'))) {
    await pool.query('CREATE INDEX idx_messages_reference ON messages (reference_type, reference_id)');
  }

  const paymentColumns = [
    { table: 'payment_documents', column: 'source_requisition_attachment_id', ddl: 'ALTER TABLE payment_documents ADD COLUMN source_requisition_attachment_id BIGINT UNSIGNED NULL AFTER payment_id' },
    { table: 'petty_cash_payments', column: 'idempotency_key', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN idempotency_key VARCHAR(64) NULL AFTER payment_request_id' },
    { table: 'petty_cash_payments', column: 'payment_method', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN payment_method VARCHAR(40) NULL AFTER amount' },
    { table: 'petty_cash_payments', column: 'momo_identification_type', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN momo_identification_type VARCHAR(20) NULL AFTER payment_method' },
    { table: 'petty_cash_payments', column: 'momo_identification_value', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN momo_identification_value VARCHAR(120) NULL AFTER momo_identification_type' },
    { table: 'petty_cash_payments', column: 'handover_details', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN handover_details TEXT NULL AFTER remarks' },
    { table: 'petty_cash_payments', column: 'tin', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN tin VARCHAR(80) NULL AFTER handover_details' },
    { table: 'petty_cash_payments', column: 'qb_names', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN qb_names VARCHAR(190) NULL AFTER tin' },
    { table: 'petty_cash_payments', column: 'vendor_name', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN vendor_name VARCHAR(190) NULL AFTER qb_names' },
    { table: 'petty_cash_payments', column: 'memo_description', ddl: 'ALTER TABLE petty_cash_payments ADD COLUMN memo_description TEXT NULL AFTER vendor_name' },
    { table: 'petty_cash_instructions', column: 'assigned_to', ddl: 'ALTER TABLE petty_cash_instructions ADD COLUMN assigned_to INT UNSIGNED NULL AFTER forwarded_by' },
    { table: 'payment_requests', column: 'bank_name', ddl: 'ALTER TABLE payment_requests ADD COLUMN bank_name VARCHAR(150) NULL AFTER payment_method' },
    { table: 'payment_requests', column: 'bank_transfer_number', ddl: 'ALTER TABLE payment_requests ADD COLUMN bank_transfer_number VARCHAR(100) NULL AFTER bank_name' },
    { table: 'payment_requests', column: 'finance_reviewer_id', ddl: 'ALTER TABLE payment_requests ADD COLUMN finance_reviewer_id INT UNSIGNED NULL AFTER requester_id' },
    { table: 'payment_requests', column: 'is_emergency', ddl: 'ALTER TABLE payment_requests ADD COLUMN is_emergency TINYINT(1) NOT NULL DEFAULT 0 AFTER finance_reviewer_id' }
  ];
  for (const migration of paymentColumns) {
    if (!(await columnExists(migration.table, migration.column))) await pool.query(migration.ddl);
  }
  const emergencyApprovalColumns = [
    { column: 'payment_method', ddl: 'ALTER TABLE emergency_payment_approval_requests ADD COLUMN payment_method VARCHAR(40) NULL AFTER recipient_email' },
    { column: 'momo_identification_type', ddl: 'ALTER TABLE emergency_payment_approval_requests ADD COLUMN momo_identification_type VARCHAR(20) NULL AFTER payment_method' },
    { column: 'momo_identification_value', ddl: 'ALTER TABLE emergency_payment_approval_requests ADD COLUMN momo_identification_value VARCHAR(120) NULL AFTER momo_identification_type' }
  ];
  for (const migration of emergencyApprovalColumns) {
    if (!(await columnExists('emergency_payment_approval_requests', migration.column))) await pool.query(migration.ddl);
  }
  if (!(await migrationApplied('forward-pending-good-received-notes-v1'))) {
    await pool.query(`
      UPDATE goods_receipts
         SET signature_workflow_status = 'Pending supervisor'
       WHERE signature_workflow_status = 'Pending forwarding'
         AND supervisor_id IS NOT NULL
    `);
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('forward-pending-good-received-notes-v1')");
  }
  if (!(await migrationApplied('approved-emergency-payment-status-v1'))) {
    await pool.query(`
      UPDATE payment_requests pr
      JOIN emergency_payment_approval_requests approval
        ON approval.payment_request_id = pr.id AND approval.status = 'Approved'
         SET pr.status = 'Payment Completed',
             pr.completed_at = COALESCE(pr.completed_at, approval.decided_at, UTC_TIMESTAMP())
       WHERE pr.is_emergency = 1 AND pr.status = 'Pending Petty Cash Acceptance'
    `);
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('approved-emergency-payment-status-v1')");
  }
  if (!(await constraintExists('payment_requests', 'fk_payment_req_finance_reviewer'))) {
    await pool.query(
      'ALTER TABLE payment_requests ADD CONSTRAINT fk_payment_req_finance_reviewer FOREIGN KEY (finance_reviewer_id) REFERENCES users(id) ON DELETE SET NULL'
    );
  }
  if (!(await indexExists('payment_requests', 'idx_payment_req_emergency_reviewer'))) {
    await pool.query(
      'CREATE INDEX idx_payment_req_emergency_reviewer ON payment_requests (is_emergency, finance_reviewer_id, status)'
    );
  }
  if (!(await indexExists('petty_cash_payments', 'uq_petty_payment_idempotency'))) {
    await pool.query('CREATE UNIQUE INDEX uq_petty_payment_idempotency ON petty_cash_payments (idempotency_key)');
  }
  await pool.query(
    `UPDATE petty_cash_instructions
        SET assigned_to = (SELECT u.id FROM users u WHERE u.role = 'petty_cash' AND u.active = TRUE ORDER BY u.id LIMIT 1)
      WHERE assigned_to IS NULL
        AND EXISTS (SELECT 1 FROM users u WHERE u.role = 'petty_cash' AND u.active = TRUE)`
  );
  if (!(await indexExists('petty_cash_instructions', 'idx_petty_instruction_assignee_status'))) {
    await pool.query('CREATE INDEX idx_petty_instruction_assignee_status ON petty_cash_instructions (assigned_to, status, forwarded_at)');
  }

  const paymentConstraints = [
    { table: 'payment_documents', name: 'fk_payment_doc_instruction', ddl: 'ALTER TABLE payment_documents ADD CONSTRAINT fk_payment_doc_instruction FOREIGN KEY (instruction_id) REFERENCES petty_cash_instructions(id) ON DELETE CASCADE' },
    { table: 'payment_documents', name: 'fk_payment_doc_payment', ddl: 'ALTER TABLE payment_documents ADD CONSTRAINT fk_payment_doc_payment FOREIGN KEY (payment_id) REFERENCES petty_cash_payments(id) ON DELETE CASCADE' },
    { table: 'payment_documents', name: 'fk_payment_doc_source_attachment', ddl: 'ALTER TABLE payment_documents ADD CONSTRAINT fk_payment_doc_source_attachment FOREIGN KEY (source_requisition_attachment_id) REFERENCES requisition_attachments(id) ON DELETE SET NULL' },
    { table: 'petty_cash_instructions', name: 'fk_petty_instruction_assigned_to', ddl: 'ALTER TABLE petty_cash_instructions ADD CONSTRAINT fk_petty_instruction_assigned_to FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL' },
    { table: 'payment_activity', name: 'fk_payment_activity_instruction', ddl: 'ALTER TABLE payment_activity ADD CONSTRAINT fk_payment_activity_instruction FOREIGN KEY (instruction_id) REFERENCES petty_cash_instructions(id) ON DELETE CASCADE' },
    { table: 'payment_activity', name: 'fk_payment_activity_payment', ddl: 'ALTER TABLE payment_activity ADD CONSTRAINT fk_payment_activity_payment FOREIGN KEY (payment_id) REFERENCES petty_cash_payments(id) ON DELETE CASCADE' }
  ];
  for (const constraint of paymentConstraints) {
    if (!(await constraintExists(constraint.table, constraint.name))) await pool.query(constraint.ddl);
  }

  const publicRfqAdditions = [
    { table: 'quotations', column: 'validity_days', ddl: 'ALTER TABLE quotations ADD COLUMN validity_days INT UNSIGNED NULL AFTER delivery_days' },
    // Suppliers quote a delivery date; delivery_days is derived from it for the existing comparisons.
    { table: 'quotations', column: 'delivery_date', ddl: 'ALTER TABLE quotations ADD COLUMN delivery_date DATE NULL AFTER delivery_days' },
    { table: 'quotations', column: 'company', ddl: 'ALTER TABLE quotations ADD COLUMN company VARCHAR(180) NULL AFTER supplier_id' },

    { table: 'rfq_link_tokens', column: 'expires_at', ddl: 'ALTER TABLE rfq_link_tokens ADD COLUMN expires_at DATETIME NULL AFTER supplier_id' },
    { table: 'rfq_link_tokens', column: 'revoked_at', ddl: 'ALTER TABLE rfq_link_tokens ADD COLUMN revoked_at DATETIME NULL AFTER expires_at' }
  ];
  for (const migration of publicRfqAdditions) {
    if (!(await columnExists(migration.table, migration.column))) await pool.query(migration.ddl);
  }
  if (!(await indexExists('rfq_link_tokens', 'idx_rfq_link_token_status'))) {
    await pool.query(
      'CREATE INDEX idx_rfq_link_token_status ON rfq_link_tokens (rfq_id, supplier_id, revoked_at, expires_at)'
    );
  }
  const deliveryAdditions = [
    { column: 'item_category', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN item_category VARCHAR(100) NULL AFTER item_name' },
    { column: 'delivery_location', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN delivery_location VARCHAR(500) NULL AFTER delivery_date' },
    { column: 'assigned_user_id', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN assigned_user_id INT UNSIGNED NULL AFTER inventory_movement_id' },
    { column: 'procurement_remarks', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN procurement_remarks TEXT NULL AFTER assigned_user_id' },
    { column: 'received_quantity', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN received_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER procurement_remarks' },
    { column: 'rejected_quantity', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN rejected_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER received_quantity' },
    { column: 'last_receipt_reference', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN last_receipt_reference VARCHAR(30) NULL AFTER rejected_quantity' },
    { column: 'last_receipt_at', ddl: 'ALTER TABLE purchase_order_delivery_items ADD COLUMN last_receipt_at DATETIME NULL AFTER last_receipt_reference' }
  ];
  for (const migration of deliveryAdditions) {
    if (!(await columnExists('purchase_order_delivery_items', migration.column))) {
      await pool.query(migration.ddl);
    }
  }
  await pool.query(
    `ALTER TABLE purchase_order_delivery_items
       MODIFY status ENUM('Pending','Accepted','Rejected','Partially received','Received') NOT NULL DEFAULT 'Pending'`
  );
  const newConstraints = [
    {
      table: 'purchase_order_delivery_items',
      name: 'fk_po_delivery_assigned_user',
      ddl: 'ALTER TABLE purchase_order_delivery_items ADD CONSTRAINT fk_po_delivery_assigned_user FOREIGN KEY (assigned_user_id) REFERENCES users(id) ON DELETE SET NULL'
    },
    {
      table: 'goods_receipt_items',
      name: 'fk_grn_item_po_line',
      ddl: 'ALTER TABLE goods_receipt_items ADD CONSTRAINT fk_grn_item_po_line FOREIGN KEY (purchase_order_item_id) REFERENCES purchase_order_items(id) ON DELETE SET NULL'
    }
  ];
  for (const constraint of newConstraints) {
    if (!(await constraintExists(constraint.table, constraint.name))) await pool.query(constraint.ddl);
  }
  if (!(await indexExists('purchase_order_delivery_items', 'idx_po_delivery_assignee_status'))) {
    await pool.query('CREATE INDEX idx_po_delivery_assignee_status ON purchase_order_delivery_items (assigned_user_id, status, created_at)');
  }
  if (!(await indexExists('goods_receipt_items', 'idx_grn_item_po_line'))) {
    await pool.query('CREATE INDEX idx_grn_item_po_line ON goods_receipt_items (purchase_order_item_id, goods_receipt_id)');
  }
  // Document Archive groups every document by its own creation timestamp. A
  // narrow created-at index per source table keeps year/month counts and the
  // monthly listing bounded without duplicating any document data.
  const archiveIndexes = [
    ['requisitions', 'idx_archive_requisitions_created', 'created_at'],
    ['store_requests', 'idx_archive_store_requests_created', 'created_at'],
    ['rfqs', 'idx_archive_rfqs_created', 'created_at'],
    ['quotations', 'idx_archive_quotations_created', 'created_at'],
    ['purchase_order_pricing_requests', 'idx_archive_pricing_requests_created', 'created_at'],
    ['purchase_order_pricing_responses', 'idx_archive_pricing_responses_created', 'created_at'],
    ['purchase_orders', 'idx_archive_purchase_orders_created', 'created_at'],
    ['goods_receipts', 'idx_archive_goods_receipts_received', 'received_at'],
    ['invoices', 'idx_archive_invoices_created', 'created_at'],
    ['payment_requests', 'idx_archive_payment_requests_created', 'created_at'],
    ['petty_cash_instructions', 'idx_archive_petty_instructions_created', 'created_at'],
    ['petty_cash_payments', 'idx_archive_petty_payments_created', 'created_at'],
    ['inventory_movements', 'idx_archive_inventory_movements_created', 'created_at'],
    ['purchase_order_approval_requests', 'idx_archive_po_approvals_created', 'created_at'],
    ['rfq_committee_reviews', 'idx_archive_committee_reviews_created', 'created_at']
  ];
  for (const [table, index, column] of archiveIndexes) {
    if (!(await indexExists(table, index))) {
      await pool.query(`CREATE INDEX ${index} ON ${table} (${column})`);
    }
  }
  await seedDepartmentHierarchy();

  if (!(await migrationApplied('stock-location-backfill'))) {
    // Classify existing unassigned catalogue items once, using their own
    // name/category. This never creates a duplicate item and never overwrites a
    // deliberate department/location set by an administrator or Stock Keeper.
    const [[it]] = await pool.query("SELECT id FROM departments WHERE name = 'IT' LIMIT 1");
    const [[finance]] = await pool.query("SELECT id FROM departments WHERE name = 'Finance' LIMIT 1");
    const [[adminDept]] = await pool.query("SELECT id FROM departments WHERE name = 'Administration' LIMIT 1");
    const [[facilities]] = await pool.query("SELECT id FROM departments WHERE name = 'Facilities' LIMIT 1");
    const classify = async (departmentId, patterns, location) => {
      if (!departmentId) return;
      const clauses = patterns.map(() => '(LOWER(i.name) LIKE ? OR LOWER(i.category) LIKE ?)').join(' OR ');
      const params = patterns.flatMap((pattern) => [`%${pattern}%`, `%${pattern}%`]);
      await pool.query(
        `UPDATE items i SET i.department_id = ?,
            i.storage_location = COALESCE(NULLIF(i.storage_location, ''), ?)
          WHERE i.department_id IS NULL AND (${clauses})`,
        [departmentId, location, ...params]
      );
    };
    await classify(it?.id, ['computer', 'laptop', 'keyboard', 'printer', 'monitor', 'network', 'router', 'server', 'projector'], 'IT store');
    await classify(finance?.id, ['finance', 'account', 'invoice', 'receipt book', 'calculator'], 'Finance store');
    await classify(adminDept?.id, ['office', 'stationery', 'paper', 'pen', 'file', 'folder', 'binder', 'desk'], 'Administration store');
    await classify(facilities?.id, ['clean', 'maintenance', 'tool', 'generator', 'electric', 'plumb', 'cable'], 'Facilities store');
    await pool.query("UPDATE items SET storage_location = 'General storage' WHERE storage_location IS NULL OR storage_location = ''");
    await pool.query("INSERT INTO schema_migrations (name) VALUES ('stock-location-backfill')");
  }

  const { migrateRbac } = await import('../scripts/migrate-rbac.js');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meetings (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(180) NOT NULL,
      description TEXT NULL,
      scheduled_start DATETIME NULL,
      duration_minutes INT UNSIGNED NOT NULL DEFAULT 60,
      organizer_id INT UNSIGNED NOT NULL,
      procurement_type VARCHAR(40) NULL,
      procurement_id BIGINT UNSIGNED NULL,
      procurement_label VARCHAR(190) NULL,
      access_token CHAR(64) NOT NULL UNIQUE,
      invitation_revision INT UNSIGNED NOT NULL DEFAULT 1,
      status ENUM('scheduled','ongoing','ended','cancelled') NOT NULL DEFAULT 'scheduled',
      started_at DATETIME NULL,
      ended_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_meetings_organizer_status (organizer_id, status),
      INDEX idx_meetings_schedule_status (scheduled_start, status),
      CONSTRAINT fk_meetings_organizer FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE RESTRICT
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meeting_participants (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      meeting_id BIGINT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      invitation_status ENUM('invited','accepted','declined','removed') NOT NULL DEFAULT 'invited',
      joined_at DATETIME NULL,
      left_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_meeting_participant (meeting_id, user_id),
      INDEX idx_meeting_participant_user_status (user_id, invitation_status),
      CONSTRAINT fk_meeting_participants_meeting FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      CONSTRAINT fk_meeting_participants_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  const [meetingRevisionColumn] = await pool.execute("SHOW COLUMNS FROM meetings LIKE 'invitation_revision'");
  if (!meetingRevisionColumn.length) {
    await pool.query('ALTER TABLE meetings ADD COLUMN invitation_revision INT UNSIGNED NOT NULL DEFAULT 1');
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meeting_invitation_references (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      participant_id BIGINT UNSIGNED NOT NULL,
      reference_hash CHAR(64) NOT NULL UNIQUE,
      expires_at DATETIME NOT NULL,
      revoked_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_meeting_invite_participant FOREIGN KEY (participant_id) REFERENCES meeting_participants(id) ON DELETE CASCADE,
      UNIQUE KEY uq_meeting_invite_participant (participant_id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meeting_email_deliveries (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      meeting_id BIGINT UNSIGNED NOT NULL,
      participant_id BIGINT UNSIGNED NOT NULL,
      event_type ENUM('invitation','updated','cancelled','resent') NOT NULL,
      revision INT UNSIGNED NOT NULL,
      recipient_email VARCHAR(254) NOT NULL,
      status ENUM('queued','sending','accepted','failed') NOT NULL DEFAULT 'queued',
      attempts INT UNSIGNED NOT NULL DEFAULT 0,
      provider_message_id VARCHAR(255) NULL,
      error_code VARCHAR(64) NULL,
      error_message VARCHAR(400) NULL,
      sent_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_meeting_email_delivery (meeting_id, participant_id, event_type, revision),
      INDEX idx_meeting_email_delivery_status (status, created_at),
      CONSTRAINT fk_meeting_email_meeting FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      CONSTRAINT fk_meeting_email_participant FOREIGN KEY (participant_id) REFERENCES meeting_participants(id) ON DELETE CASCADE
    )
  `);
  const [meetingDeliveryEventType] = await pool.execute("SHOW COLUMNS FROM meeting_email_deliveries LIKE 'event_type'");
  if (meetingDeliveryEventType[0] && !String(meetingDeliveryEventType[0].Type).includes("'resent'")) {
    await pool.query(
      "ALTER TABLE meeting_email_deliveries MODIFY COLUMN event_type ENUM('invitation','updated','cancelled','resent') NOT NULL"
    );
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meeting_chat (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      meeting_id BIGINT UNSIGNED NOT NULL,
      sender_id INT UNSIGNED NOT NULL,
      body TEXT NOT NULL,
      procurement_reference VARCHAR(190) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_meeting_chat_meeting_created (meeting_id, created_at),
      CONSTRAINT fk_meeting_chat_meeting FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
      CONSTRAINT fk_meeting_chat_sender FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  // Committee accounts and the Procurement Committee registry are separate
  // records in older installations. Mirror active Committee users into the
  // registry once so existing accounts remain visible in the committee page.
  await pool.query(`
    INSERT IGNORE INTO procurement_committee_members
      (first_name, last_name, email, phone)
    SELECT
      CASE WHEN LOCATE(' ', COALESCE(NULLIF(TRIM(u.name), ''), 'Committee')) > 0
        THEN LEFT(TRIM(u.name), LOCATE(' ', TRIM(u.name)) - 1)
        ELSE COALESCE(NULLIF(TRIM(u.name), ''), 'Committee') END,
      CASE WHEN LOCATE(' ', COALESCE(NULLIF(TRIM(u.name), ''), 'Committee')) > 0
        THEN SUBSTRING(TRIM(u.name), LOCATE(' ', TRIM(u.name)) + 1)
        ELSE 'Member' END,
      u.email,
      COALESCE(NULLIF(TRIM(u.phone), ''), 'Not provided')
    FROM users u
    WHERE u.active = TRUE
      AND u.role = 'committee'
      AND NOT EXISTS (
        SELECT 1 FROM procurement_committee_members cm
        WHERE LOWER(cm.email) = LOWER(u.email)
      )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sub_stocks (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      code VARCHAR(40) NOT NULL,
      department_id INT UNSIGNED NOT NULL,
      description TEXT NULL,
      status ENUM('Active','Inactive') NOT NULL DEFAULT 'Active',
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_sub_stocks_code (code),
      INDEX idx_sub_stocks_department_status (department_id, status),
      CONSTRAINT fk_sub_stocks_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
      CONSTRAINT fk_sub_stocks_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sub_stock_assignments (
      sub_stock_id INT UNSIGNED NOT NULL,
      user_id INT UNSIGNED NOT NULL,
      assignment_role ENUM('supervisor','storekeeper') NOT NULL,
      assigned_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (sub_stock_id, user_id, assignment_role),
      INDEX idx_sub_stock_assignments_user_role (user_id, assignment_role),
      CONSTRAINT fk_sub_stock_assignments_sub_stock FOREIGN KEY (sub_stock_id) REFERENCES sub_stocks(id) ON DELETE RESTRICT,
      CONSTRAINT fk_sub_stock_assignments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
      CONSTRAINT fk_sub_stock_assignments_assigned_by FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  for (const [table, column, ddl] of [
    ['items', 'sub_stock_id', 'ALTER TABLE items ADD COLUMN sub_stock_id INT UNSIGNED NULL AFTER department_id'],
    ['inventory_movements', 'sub_stock_id', 'ALTER TABLE inventory_movements ADD COLUMN sub_stock_id INT UNSIGNED NULL AFTER item_id']
  ]) {
    if (await tableExists(table) && !(await columnExists(table, column))) await pool.query(ddl);
  }
  if (!(await constraintExists('items', 'fk_items_sub_stock'))) {
    await pool.query('ALTER TABLE items ADD CONSTRAINT fk_items_sub_stock FOREIGN KEY (sub_stock_id) REFERENCES sub_stocks(id) ON DELETE RESTRICT');
  }
  if (!(await constraintExists('inventory_movements', 'fk_movement_sub_stock'))) {
    await pool.query('ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_sub_stock FOREIGN KEY (sub_stock_id) REFERENCES sub_stocks(id) ON DELETE RESTRICT');
  }
  const [legacySkuIndex] = await pool.query(
    `SELECT INDEX_NAME AS indexName
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items'
        AND INDEX_NAME = 'sku' AND NON_UNIQUE = 0
      LIMIT 1`
  );
  if (legacySkuIndex[0]) await pool.query('ALTER TABLE items DROP INDEX sku');
  if (!(await indexExists('items', 'uq_items_sub_stock_sku'))) {
    await pool.query('CREATE UNIQUE INDEX uq_items_sub_stock_sku ON items (sub_stock_id, sku)');
  }
  if (!(await indexExists('items', 'uq_items_id_sub_stock'))) {
    await pool.query('CREATE UNIQUE INDEX uq_items_id_sub_stock ON items (id, sub_stock_id)');
  }
  if (!(await indexExists('items', 'idx_items_sub_stock'))) {
    await pool.query('CREATE INDEX idx_items_sub_stock ON items (sub_stock_id)');
  }
  if (!(await indexExists('inventory_movements', 'idx_movements_sub_stock_date'))) {
    await pool.query('CREATE INDEX idx_movements_sub_stock_date ON inventory_movements (sub_stock_id, created_at)');
  }
  if (!(await constraintExists('inventory_movements', 'fk_movement_item_sub_stock'))) {
    await pool.query('ALTER TABLE inventory_movements ADD CONSTRAINT fk_movement_item_sub_stock FOREIGN KEY (item_id, sub_stock_id) REFERENCES items (id, sub_stock_id) ON DELETE RESTRICT');
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS inventory_transfers (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      reference VARCHAR(40) NOT NULL UNIQUE,
      source_sub_stock_id INT UNSIGNED NOT NULL,
      destination_sub_stock_id INT UNSIGNED NOT NULL,
      source_item_id INT UNSIGNED NOT NULL,
      destination_item_id INT UNSIGNED NOT NULL,
      quantity INT UNSIGNED NOT NULL,
      comments TEXT NULL,
      created_by INT UNSIGNED NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_inventory_transfer_source_sub_stock FOREIGN KEY (source_sub_stock_id) REFERENCES sub_stocks(id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_destination_sub_stock FOREIGN KEY (destination_sub_stock_id) REFERENCES sub_stocks(id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_source_item FOREIGN KEY (source_item_id) REFERENCES items(id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_destination_item FOREIGN KEY (destination_item_id) REFERENCES items(id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_source_item_stock FOREIGN KEY (source_item_id, source_sub_stock_id) REFERENCES items(id, sub_stock_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_destination_item_stock FOREIGN KEY (destination_item_id, destination_sub_stock_id) REFERENCES items(id, sub_stock_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inventory_transfer_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  if (!(await constraintExists('inventory_transfers', 'fk_inventory_transfer_source_item_stock'))) {
    await pool.query('ALTER TABLE inventory_transfers ADD CONSTRAINT fk_inventory_transfer_source_item_stock FOREIGN KEY (source_item_id, source_sub_stock_id) REFERENCES items (id, sub_stock_id) ON DELETE RESTRICT');
  }
  if (!(await constraintExists('inventory_transfers', 'fk_inventory_transfer_destination_item_stock'))) {
    await pool.query('ALTER TABLE inventory_transfers ADD CONSTRAINT fk_inventory_transfer_destination_item_stock FOREIGN KEY (destination_item_id, destination_sub_stock_id) REFERENCES items (id, sub_stock_id) ON DELETE RESTRICT');
  }
  await migrateRbac(pool);
}

export default pool;
