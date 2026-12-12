import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';
import { REQUISITION_STATUS } from '../src/utils/requisition-status.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaPortalTest!2026';
let server;
let baseUrl;
let department;
let otherDepartment;
let supervisor;
let requester;
let otherSupervisor;
let hod;
let procurement;
let stockkeeper;
let otherStockkeeper;
let centralStoresStockkeeper;
const itemIds = [];
const requisitionIds = [];
const storeRequestIds = [];
const movementReferenceNos = [];
const movementIds = [];
const userIds = [];
const departmentIds = [];
const supplierIds = [];
const purchaseOrderIds = [];
const rfqIds = [];
const quotationIds = [];
const goodsReceiptIds = [];
let approver;
let reportItem;
let issueItem;
let createdLegacyRequestorRole = false;

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function tokenFor(user) {
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET);
}

async function request(path, { method = 'GET', user, token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${tokenFor(user)}` } : token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function createDepartment(name) {
  const [result] = await pool.execute('INSERT INTO departments (name, description) VALUES (?, ?)', [name, 'Supervisor routing QA']);
  const id = Number(result.insertId);
  departmentIds.push(id);
  return { id, name };
}

async function createUser(name, suffix, role, departmentId) {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const email = `qa.route.${suffix}.${Date.now()}@example.org`;
  const [result] = await pool.execute(
    `INSERT INTO users (name, email, password_hash, role, department_id, active)
     VALUES (?, ?, ?, ?, ?, TRUE)`,
    [name, email, passwordHash, role, departmentId]
  );
  const id = Number(result.insertId);
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  await pool.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, roleRow.id]);
  userIds.push(id);
  return { id, name, role, departmentId, email };
}

async function createItem(name, quantity, departmentId) {
  const sku = `RT-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
  const [result] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level)
     VALUES (?, ?, ?, 'Routing QA', 'unit', ?, 2)`,
    [departmentId, sku, name, quantity]
  );
  const id = Number(result.insertId);
  itemIds.push(id);
  return { id, name, sku, quantity };
}

async function submit(itemName, quantity, suffix, options = {}) {
  const response = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: requester,
    body: {
      action: 'submit',
      title: `Routing QA ${suffix}`,
      location: 'QA store',
      justification: `Routing workflow verification ${suffix}`,
      budgetCode: `RT-${suffix}`,
      requestType: 'GOODS',
      items: [{ itemName, description: 'Routing QA line', quantity, unit: 'unit', estimatedUnitCost: 10 }],
      ...(options.attachments ? { attachments: options.attachments } : {})
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  requisitionIds.push(response.data.id);
  return response.data;
}

async function approve(id) {
  const response = await request(`/portal/supervisor/requisitions/${id}/decision`, {
    method: 'POST',
    user: supervisor,
    body: { decision: 'Approve', reason: 'Approved for routing verification' }
  });
  assert.equal(response.status, 403, 'Supervisors must not approve or reject requisitions');
  return response;
}

async function detail(id) {
  const response = await request(`/portal/supervisor/requisitions/${id}`, { user: supervisor });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data.requisition;
}

async function received(id) {
  const response = await request(`/procurement/received-requests/${id}`, { user: procurement });
  return response;
}

async function route(id, destination, extra = {}) {
  return request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST',
    user: supervisor,
    body: { destination, comments: 'Routing QA decision', ...extra }
  });
}

async function acceptStockRequest(storeRequestId) {
  const current = await request(`/portal/stockkeeper/routed-requests/${storeRequestId}`, { user: stockkeeper });
  if (current.status === 200 && current.data?.request?.stockkeeperDecision === 'Accepted') return;
  const response = await request(`/portal/stockkeeper/requests/${storeRequestId}/decision`, {
    method: 'POST',
    user: stockkeeper,
    body: { decision: 'Accepted', comments: 'QA stock availability acceptance', lines: [] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
}

async function issueStock(storeRequestId, itemId, quantity, suffix) {
  await acceptStockRequest(storeRequestId);
  const referenceNo = `RTISSUE-${suffix}-${Date.now()}`;
  movementReferenceNos.push(referenceNo);
  return request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST',
    user: stockkeeper,
    body: {
      storeRequestId,
      itemId,
      quantity,
      referenceNo,
      date: new Date().toISOString().slice(0, 10),
      receivedBy: requester.name,
      description: 'Physical issue recorded by routing QA',
      idempotencyKey: uniqueKey(`issue-${suffix}`)
    }
  });
}

function uniqueKey(suffix) {
  return `qa-${suffix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function rawRequest(path, user = stockkeeper) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${tokenFor(user)}` }
  });
  return {
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    disposition: response.headers.get('content-disposition') || '',
    buffer: Buffer.from(await response.arrayBuffer())
  };
}

async function createSupplier(suffix) {
  const name = `QA Receiving Supplier ${suffix}`;
  const [result] = await pool.execute(
    `INSERT INTO suppliers (name, contact_name, email, phone, address, status)
     VALUES (?, ?, ?, ?, ?, 'Active')`,
    [name, 'QA Contact', `qa.supplier.${Date.now()}@example.test`, '000000000', 'QA Delivery Address']
  );
  const id = Number(result.insertId);
  supplierIds.push(id);
  return { id, name };
}

async function createApprovedPurchaseOrder(item, quantity, suffix) {
  const requisition = await submit(item.name, quantity, `po-${suffix}`);
  await approve(requisition.id);
  const supplier = await createSupplier(suffix);
  const stamp = Date.now().toString(36).toUpperCase();

  const [rfqResult] = await pool.execute(
    `INSERT INTO rfqs (reference, requisition_id, due_date, status, issued_at, created_by)
     VALUES (?, ?, UTC_TIMESTAMP(), 'Awarded', UTC_TIMESTAMP(), ?)`,
    [`RTQ-${stamp}`, requisition.id, procurement.id]
  );
  const rfqId = Number(rfqResult.insertId);
  rfqIds.push(rfqId);
  const [quoteResult] = await pool.execute(
    `INSERT INTO quotations (rfq_id, supplier_id, amount, delivery_days, submitted_at)
     VALUES (?, ?, ?, 7, UTC_TIMESTAMP())`,
    [rfqId, supplier.id, quantity * 10]
  );
  const quotationId = Number(quoteResult.insertId);
  quotationIds.push(quotationId);

  const [poResult] = await pool.execute(
    `INSERT INTO purchase_orders
       (reference, rfq_id, quotation_id, supplier_id, type, supplier_contact, supplier_address,
        subtotal, vat_rate, vat_amount, total, delivery_date, status, created_by)
     VALUES (?, ?, ?, ?, 'Standard', ?, ?, ?, 0, 0, ?, '2026-12-15', 'Pending approval', ?)`,
    [`RTPO-${stamp}`, rfqId, quotationId, supplier.id, 'QA Contact', 'QA Delivery Address',
      quantity * 10, quantity * 10, procurement.id]
  );
  const id = Number(poResult.insertId);
  purchaseOrderIds.push(id);
  await pool.execute(
    `INSERT INTO purchase_order_items
       (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
     VALUES (?, ?, 'QA expected delivery line', ?, ?, 10, ?)`,
    [id, item.name, quantity, item.sku, quantity * 10]
  );
  const decision = await request(`/purchase-orders/${id}/decision`, {
    method: 'PATCH', user: approver, body: { decision: 'Approved', comment: 'QA approval' }
  });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  return { id, reference: `RTPO-${stamp}` };
}

async function adjustStock(itemId, quantity, direction, suffix) {
  const response = await request('/portal/stockkeeper/transactions/adjustment', {
    method: 'POST',
    user: stockkeeper,
    body: {
      itemId, quantity, direction, reason: `QA stock count adjustment ${suffix}`,
      idempotencyKey: uniqueKey(`adjust-${suffix}`)
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  movementIds.push(Number(response.data.id));
  return response.data;
}

before(async () => {
  await applySchemaMigrations();
  // The Requester role was merged into Supervisor and is no longer seeded, but
  // the legacy role is still accepted by the API. These routing fixtures create
  // legacy Requestor accounts to ensure existing requestor-owned behaviour keeps
  // working, so make sure the role row exists in the test database.
  const [[existingRequestorRole]] = await pool.execute("SELECT id FROM roles WHERE slug = 'requestor' LIMIT 1");
  let requestorRoleId = existingRequestorRole?.id;
  if (!requestorRoleId) {
    const [inserted] = await pool.execute(
      "INSERT INTO roles (slug, name, description) VALUES ('requestor', 'Requester', 'Legacy requester role used by routing QA fixtures.')"
    );
    requestorRoleId = Number(inserted.insertId);
    createdLegacyRequestorRole = true;
  }
  // Give the legacy fixture role the same permissions as a Supervisor so the
  // legacy requestor-owned endpoints keep working in the test environment.
  await pool.execute(
    `INSERT IGNORE INTO role_permissions (role_id, permission_id, granted_by)
     SELECT ?, rp.permission_id, rp.granted_by
       FROM role_permissions rp
       JOIN roles supervisor ON supervisor.id = rp.role_id
      WHERE supervisor.slug = 'supervisor'`,
    [requestorRoleId]
  );
  server = app.listen(await freePort());
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const stamp = Date.now();
  department = await createDepartment(`QA Routing Dept ${stamp}`);
  otherDepartment = await createDepartment(`QA Routing Other ${stamp}`);
  supervisor = await createUser('QA Routing Supervisor', 'supervisor', 'supervisor', department.id);
  hod = await createUser('QA Routing Approver', 'hod', 'approver', department.id);
  requester = await createUser('QA Routing Requester', 'requester', 'requestor', department.id);
  otherSupervisor = await createUser('QA Routing Other Supervisor', 'other-supervisor', 'supervisor', otherDepartment.id);
  procurement = await createUser('QA Routing Procurement', 'procurement', 'procurement', null);
  stockkeeper = await createUser('QA Routing Stock Keeper', 'stockkeeper', 'storekeeper', department.id);
  otherStockkeeper = await createUser('QA Routing Other Stock Keeper', 'other-stockkeeper', 'storekeeper', otherDepartment.id);
  const [[storesDepartment]] = await pool.execute(
    "SELECT id FROM departments WHERE LOWER(name) = 'stores' LIMIT 1"
  );
  assert.ok(storesDepartment, 'central Stores department must exist');
  centralStoresStockkeeper = await createUser(
    'QA Central Stores Stock Keeper', 'central-stores-stockkeeper', 'storekeeper', Number(storesDepartment.id)
  );
  approver = await createUser('QA Routing PO Administrator', 'po-approver', 'admin', null);
});

after(async () => {
  try {
    if (server?.listening) {
    const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await closed;
  }
  if (movementReferenceNos.length) {
    await pool.execute(`DELETE FROM inventory_movements WHERE reference_no IN (${movementReferenceNos.map(() => '?').join(',')})`, movementReferenceNos);
  }
  if (movementIds.length) {
    await pool.execute(`DELETE FROM inventory_movements WHERE id IN (${movementIds.map(() => '?').join(',')})`, movementIds);
  }
  if (goodsReceiptIds.length) {
    await pool.execute(`DELETE FROM goods_receipts WHERE id IN (${goodsReceiptIds.map(() => '?').join(',')})`, goodsReceiptIds);
  }
  if (purchaseOrderIds.length) {
    await pool.execute(`DELETE FROM purchase_orders WHERE id IN (${purchaseOrderIds.map(() => '?').join(',')})`, purchaseOrderIds);
  }
  if (quotationIds.length) {
    await pool.execute(`DELETE FROM quotations WHERE id IN (${quotationIds.map(() => '?').join(',')})`, quotationIds);
  }
  if (rfqIds.length) {
    await pool.execute(`DELETE FROM rfqs WHERE id IN (${rfqIds.map(() => '?').join(',')})`, rfqIds);
  }
  if (supplierIds.length) {
    await pool.execute(`DELETE FROM suppliers WHERE id IN (${supplierIds.map(() => '?').join(',')})`, supplierIds);
  }
  if (requisitionIds.length) {
    const placeholders = requisitionIds.map(() => '?').join(',');
    for (const id of requisitionIds) {
      await pool.execute('DELETE FROM notifications WHERE link LIKE ?', [`%request=${id}%`]);
    }
    await pool.execute(`DELETE FROM requisitions WHERE id IN (${placeholders})`, requisitionIds);
  }
  if (storeRequestIds.length) {
    await pool.execute(`DELETE FROM store_requests WHERE id IN (${storeRequestIds.map(() => '?').join(',')})`, storeRequestIds);
  }
  if (itemIds.length) {
    const placeholders = itemIds.map(() => '?').join(',');
    const [receiptRows] = await pool.execute(
      `SELECT DISTINCT gr.id FROM goods_receipts gr
         JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
        WHERE gri.item_id IN (${placeholders})`, itemIds
    );
    const receiptIds = receiptRows.map((row) => Number(row.id));
    if (receiptIds.length) {
      const receiptPlaceholders = receiptIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM inventory_movements WHERE goods_receipt_id IN (${receiptPlaceholders})`, receiptIds);
      await pool.execute(`DELETE FROM goods_receipt_items WHERE goods_receipt_id IN (${receiptPlaceholders})`, receiptIds);
      await pool.execute(`DELETE FROM goods_receipts WHERE id IN (${receiptPlaceholders})`, receiptIds);
    }
    await pool.execute(`DELETE FROM inventory_movements WHERE item_id IN (${placeholders})`, itemIds);
    await pool.execute(`DELETE FROM items WHERE id IN (${placeholders})`, itemIds);
  }
  if (userIds.length) {
    await pool.execute(`DELETE FROM notifications WHERE user_id IN (${userIds.map(() => '?').join(',')})`, userIds);
    await pool.execute(`DELETE FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`, userIds);
  }
  if (departmentIds.length) {
    await pool.execute(`DELETE FROM departments WHERE id IN (${departmentIds.map(() => '?').join(',')})`, departmentIds);
  }
  if (createdLegacyRequestorRole) {
    await pool.execute(
      "DELETE rp FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.slug = 'requestor'"
    );
    await pool.execute("DELETE FROM roles WHERE slug = 'requestor'");
  }
  } finally {
    await pool.end();
  }
});

test('Scenario A - unavailable stock is routed to the Head of Department without Supervisor approval', async () => {
  const item = await createItem(`QA routing unavailable ${Date.now()}`, 0, department.id);
  const created = await submit(item.name, 3, 'procurement');
  const beforeRoute = await received(created.id);
  assert.equal(beforeRoute.status, 404, 'Approval alone must not reach Procurement');
  const reject = await request(`/portal/supervisor/requisitions/${created.id}/decision`, {
    method: 'POST', user: supervisor, body: { decision: 'Reject', reason: 'Rejected test' }
  });
  assert.equal(reject.status, 403, 'Supervisors must not reject requests');

  const verification = (await detail(created.id)).routingStock;
  assert.equal(verification[0].availableQuantity, 0);
  assert.equal(verification[0].status, 'Unavailable');

  await approve(created.id);
  const routed = await route(created.id, 'Head of Department');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  assert.equal(routed.data.status, REQUISITION_STATUS.PENDING_HOD_REVIEW);

  const [row] = await pool.execute(
    `SELECT routing_destination AS destination, forwarded_by_supervisor AS forwardedBy,
       routing_comments AS comments FROM requisitions WHERE id = ?`, [created.id]
  );
  assert.equal(row[0].destination, 'Head of Department');
  assert.equal(row[0].forwardedBy, null);
  assert.equal(row[0].comments, 'Routing QA decision');

  const afterRoute = await received(created.id);
  assert.equal(afterRoute.status, 404, 'Supervisor routing must not expose requests directly to Procurement');
  const hodQueue = await request('/portal/hod/requisitions', { user: hod });
  assert.ok(hodQueue.data.requisitions.some((row) => Number(row.id) === Number(created.id)));
  const stockQueue = await request('/portal/stockkeeper/routed-requests', { user: stockkeeper });
  assert.ok(!stockQueue.data.requests.some((row) => Number(row.requisitionId) === Number(created.id)),
    'Procurement-only requests must not appear in the Stock Keeper register');

  const [notifications] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND title LIKE '%forwarded to Procurement%'`, [procurement.id]
  );
  assert.equal(notifications.length, 0, 'Procurement must not be notified before HOD approval');
  const [activity] = await pool.execute(
    `SELECT action FROM requisition_activity WHERE requisition_id = ? AND action = 'forwarded_to_hod'`, [created.id]
  );
  assert.equal(activity.length, 1);
  const approval = await request(`/portal/hod/requisitions/${created.id}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', destination: 'Procurement' }
  });
  assert.equal(approval.status, 200, JSON.stringify(approval.data));
  const procurementRequest = await received(created.id);
  assert.equal(procurementRequest.status, 200, JSON.stringify(procurementRequest.data));
  assert.equal(procurementRequest.data.requisition.forwardedBySupervisor, null,
    'HOD approval must not be misattributed to the Supervisor');
  assert.equal(procurementRequest.data.requisition.forwardedByName, hod.name);
});

test('Scenario B - available stock routes to Stock Keeper and reduces stock only on physical issue', async () => {
  const item = await createItem(`QA routing available ${Date.now()}`, 20, department.id);
  const created = await submit(item.name, 10, 'stock');
  const verification = (await detail(created.id)).routingStock;
  assert.equal(verification[0].availableQuantity, 20);
  assert.equal(verification[0].status, 'Available');

  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  assert.equal(routed.data.status, REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION);
  assert.ok(routed.data.storeRequestId);
  storeRequestIds.push(routed.data.storeRequestId);

  const procurementQueue = await request('/procurement/received-requests', { user: procurement });
  assert.ok(!procurementQueue.data.requisitions.some((row) => Number(row.id) === Number(created.id)));

  const issueQueue = await request('/portal/stockkeeper/issue-requests', { user: stockkeeper });
  assert.ok(issueQueue.data.requests.some((row) =>
    Number(row.requisitionId) === Number(created.id) && row.supervisorName === supervisor.name));

  const firstIssue = await issueStock(routed.data.storeRequestId, item.id, 4, 'stock-first');
  assert.equal(firstIssue.status, 201, JSON.stringify(firstIssue.data));
  const [afterFirst] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(afterFirst[0].quantity), 16);
  const partial = await detail(created.id);
  assert.equal(partial.status, REQUISITION_STATUS.PARTIALLY_ISSUED);

  const secondIssue = await issueStock(routed.data.storeRequestId, item.id, 6, 'stock-second');
  assert.equal(secondIssue.status, 201, JSON.stringify(secondIssue.data));
  const [afterSecond] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(afterSecond[0].quantity), 10);
  const completed = await detail(created.id);
  assert.equal(completed.status, REQUISITION_STATUS.COMPLETED);
});

test('Scenario C - insufficient stock cannot be split and forwards to the Stock Keeper for physical verification', async () => {
  const splitItem = await createItem(`QA routing split ${Date.now()}`, 6, department.id);
  const splitRequest = await submit(splitItem.name, 10, 'split');
  const split = await route(splitRequest.id, 'Split');
  assert.equal(split.status, 400);

  const [lines] = await pool.execute(
    `SELECT destination, quantity FROM requisition_routing_lines WHERE requisition_id = ? ORDER BY destination`,
    [splitRequest.id]
  );
  assert.equal(lines.length, 0, 'an invalid route must not create partial routing records');

  const forwarded = await route(splitRequest.id, 'Stock Keeper');
  assert.equal(forwarded.status, 200, JSON.stringify(forwarded.data));
  assert.equal(forwarded.data.status, REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION);
  assert.ok(forwarded.data.storeRequestId);
  storeRequestIds.push(Number(forwarded.data.storeRequestId));
  assert.equal((await received(splitRequest.id)).status, 404);

  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [splitItem.id]);
  assert.equal(Number(unchanged.quantity), 6, 'forwarding must not reduce stock');
});

test('Scenario D - routing is restricted to an active Supervisor of the request Department', async () => {
  const item = await createItem(`QA routing authorization ${Date.now()}`, 5, department.id);
  const created = await submit(item.name, 1, 'authorization');
  await approve(created.id);

  const asRequester = await request(`/portal/supervisor/requisitions/${created.id}/route`, {
    method: 'POST', user: requester, body: { destination: 'Head of Department' }
  });
  assert.equal(asRequester.status, 403);
  const asOtherSupervisor = await request(`/portal/supervisor/requisitions/${created.id}/route`, {
    method: 'POST', user: otherSupervisor, body: { destination: 'Head of Department' }
  });
  assert.equal(asOtherSupervisor.status, 404);
  const asStockkeeper = await request(`/portal/supervisor/requisitions/${created.id}/route`, {
    method: 'POST', user: stockkeeper, body: { destination: 'Head of Department' }
  });
  assert.equal(asStockkeeper.status, 403);
  const asProcurement = await request(`/portal/supervisor/requisitions/${created.id}/route`, {
    method: 'POST', user: procurement, body: { destination: 'Head of Department' }
  });
  assert.equal(asProcurement.status, 403);

  const beforeRouting = await received(created.id);
  assert.equal(beforeRouting.status, 404, 'Denied routing attempts must not expose the request to Procurement');
  const unchanged = await detail(created.id);
  assert.equal(unchanged.status, REQUISITION_STATUS.PENDING);
  assert.equal(unchanged.routedAt, null);
  assert.equal(unchanged.routing.lines.length, 0);
});

test('Scenario E - a Supervisor creates a request and sends it directly to the HOD', async () => {
  const item = await createItem(`QA supervisor self request ${Date.now()}`, 12, department.id);
  const created = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: supervisor,
    body: {
      action: 'submit',
      title: 'Supervisor self-service request',
      location: 'QA store',
      justification: 'The Reviewer creates and sends their own request.',
      budgetCode: 'RT-self',
      destination: 'Head of Department',
      requestType: 'GOODS',
      items: [{ itemName: item.name, description: 'Self-service line', quantity: 2, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  requisitionIds.push(created.data.id);
  assert.equal(created.data.status, REQUISITION_STATUS.PENDING_HOD_REVIEW);

  const [assigned] = await pool.execute(
    'SELECT supervisor_id, routing_destination, requested_destination FROM requisitions WHERE id = ?',
    [created.data.id]
  );
  assert.equal(Number(assigned[0].supervisor_id), Number(supervisor.id),
    'the Supervisor who created the request must be its reviewer');
  assert.equal(assigned[0].routing_destination, 'Head of Department');
  assert.equal(assigned[0].requested_destination, 'Head of Department');

  // The requester detail endpoint must include routing stock for Supervisor
  // callers so the same My Requests view can render the forwarding controls.
  const requesterDetail = await request(`/portal/requester/requisitions/${created.data.id}`, { user: supervisor });
  assert.equal(requesterDetail.status, 200, JSON.stringify(requesterDetail.data));
  assert.equal(requesterDetail.data.requisition.routingStock.length, 1);

  const [forwarded] = await pool.execute(
    'SELECT forwarded_to_hod_at, hod_id FROM requisitions WHERE id = ?',
    [created.data.id]
  );
  assert.ok(forwarded[0].forwarded_to_hod_at, 'forwarding to the HOD must be timestamped');
  assert.equal(Number(forwarded[0].hod_id), Number(hod.id));

  const hodList = await request(`/portal/hod/requisitions?search=${encodeURIComponent(created.data.reference)}`, { user: hod });
  assert.equal(hodList.status, 200, JSON.stringify(hodList.data));
  const listed = hodList.data.requisitions.find((row) => Number(row.id) === Number(created.data.id));
  assert.ok(listed, 'the HOD must see the request sent by the Supervisor');

  const hodDetail = await request(`/portal/hod/requisitions/${created.data.id}`, { user: hod });
  assert.equal(hodDetail.status, 200, JSON.stringify(hodDetail.data));
  assert.equal(Number(hodDetail.data.requisition.requesterId), Number(supervisor.id));
});

test('Scenario F - a Supervisor request sent to the Stock Keeper at creation reaches only the Stock Keeper', async () => {
  const item = await createItem(`QA supervisor stock destination ${Date.now()}`, 20, department.id);
  const created = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: supervisor,
    body: {
      action: 'submit',
      title: 'Supervisor stock destination request',
      location: 'QA store',
      justification: 'Send directly to the Stock Keeper from the creation form.',
      budgetCode: 'RT-stock-destination',
      destination: 'Stock Keeper',
      requestType: 'GOODS',
      items: [{ itemName: item.name, description: 'Direct stock line', quantity: 4, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  requisitionIds.push(created.data.id);
  assert.equal(created.data.status, REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION);
  assert.ok(created.data.storeRequestId);
  const storeRequestId = Number(created.data.storeRequestId);
  storeRequestIds.push(storeRequestId);

  const [row] = await pool.execute(
    `SELECT routing_destination, requested_destination, forwarded_to_hod_at, hod_id
       FROM requisitions WHERE id = ?`,
    [created.data.id]
  );
  assert.equal(row[0].routing_destination, 'Stock Keeper');
  assert.equal(row[0].requested_destination, 'Stock Keeper');
  assert.equal(row[0].forwarded_to_hod_at, null, 'the request must not be forwarded to the HOD');
  assert.equal(row[0].hod_id, null);

  const stockQueue = await request('/portal/stockkeeper/routed-requests', { user: stockkeeper });
  assert.equal(stockQueue.status, 200, JSON.stringify(stockQueue.data));
  assert.ok(stockQueue.data.requests.some((entry) => Number(entry.requestId) === storeRequestId),
    'the request must appear in the Stock Keeper received requests');

  const hodQueue = await request(`/portal/hod/requisitions?search=${encodeURIComponent(created.data.reference)}`, { user: hod });
  assert.equal(hodQueue.status, 200, JSON.stringify(hodQueue.data));
  assert.ok(!hodQueue.data.requisitions.some((entry) => Number(entry.id) === Number(created.data.id)),
    'the request must not appear in the HOD pending requests');

  const [stockNotices] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND title = 'Supervisor request received' AND link LIKE ?`,
    [stockkeeper.id, `%request=${storeRequestId}%`]
  );
  assert.ok(stockNotices.length, 'the Stock Keeper must be notified');
  const [hodNotices] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND title = 'Request from Supervisor' AND body LIKE ?`,
    [hod.id, `%${created.data.reference}%`]
  );
  assert.equal(hodNotices.length, 0, 'the HOD must not be notified');

  const [activity] = await pool.execute(
    `SELECT action FROM requisition_activity WHERE requisition_id = ? ORDER BY id`,
    [created.data.id]
  );
  const actions = activity.map((entry) => entry.action);
  assert.ok(actions.includes('submitted'));
  assert.ok(actions.includes('routed_to_stockkeeper'));
  assert.ok(!actions.includes('forwarded_to_hod'));
});

test('Scenario G - a Supervisor submission without a destination is rejected and creates nothing', async () => {
  const item = await createItem(`QA supervisor missing destination ${Date.now()}`, 10, department.id);
  const created = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: supervisor,
    body: {
      action: 'submit',
      title: 'Supervisor request without destination',
      location: 'QA store',
      justification: 'This submission must be rejected.',
      budgetCode: 'RT-no-destination',
      requestType: 'GOODS',
      items: [{ itemName: item.name, description: 'Missing destination line', quantity: 1, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(created.status, 400, JSON.stringify(created.data));
  assert.match(created.data.message, /Stock Keeper or Head of Department/);

  const [rows] = await pool.execute(
    'SELECT id FROM requisitions WHERE title = ? AND requester_id = ?',
    ['Supervisor request without destination', supervisor.id]
  );
  assert.equal(rows.length, 0, 'the rejected submission must be rolled back');
});

test('Scenario H - a Supervisor draft keeps the chosen destination until it is submitted', async () => {
  const item = await createItem(`QA supervisor draft destination ${Date.now()}`, 10, department.id);
  const draft = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: supervisor,
    body: {
      action: 'draft',
      title: 'Supervisor draft destination request',
      location: 'QA store',
      justification: 'The destination choice must survive saving and reopening the draft.',
      budgetCode: 'RT-draft-destination',
      destination: 'Stock Keeper',
      requestType: 'GOODS',
      items: [{ itemName: item.name, description: 'Draft destination line', quantity: 2, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(draft.status, 201, JSON.stringify(draft.data));
  requisitionIds.push(draft.data.id);
  assert.equal(draft.data.status, REQUISITION_STATUS.DRAFT);

  const detailResponse = await request(`/portal/requester/requisitions/${draft.data.id}`, { user: supervisor });
  assert.equal(detailResponse.status, 200, JSON.stringify(detailResponse.data));
  assert.equal(detailResponse.data.requisition.requestedDestination, 'Stock Keeper');

  const submitted = await request(`/portal/requester/requisitions/${draft.data.id}/submit`, {
    method: 'POST', user: supervisor, body: {}
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.status, REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION);
  storeRequestIds.push(Number(submitted.data.storeRequestId));

  const [row] = await pool.execute(
    'SELECT routing_destination FROM requisitions WHERE id = ?',
    [draft.data.id]
  );
  assert.equal(row[0].routing_destination, 'Stock Keeper');
});

test('QA A - routed requests reach the Stock Keeper before physical issue', async () => {
  const item = await createItem(`QA workspace decision ${Date.now()}`, 20, department.id);
  const created = await submit(item.name, 4, 'qa-decision');
  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const requestId = Number(routed.data.storeRequestId);
  storeRequestIds.push(requestId);

  const list = await request('/portal/stockkeeper/routed-requests', { user: stockkeeper });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const row = list.data.requests.find((entry) => Number(entry.requestId) === requestId);
  assert.ok(row, 'the routed request must appear in the Stock Keeper workspace');
  assert.equal(row.stockkeeperDecision, 'Pending');
  assert.equal(row.requisitionReference, created.reference);
  assert.equal(row.requester, requester.name);
  assert.equal(row.department, department.name);
  assert.equal(row.supervisorName, supervisor.name);
  assert.equal(row.supervisorComments, 'Routing QA decision');
  assert.equal(row.requestedQuantity, 4);
  assert.equal(row.availableBalance, 20);
  assert.ok(row.submittedAt && (row.forwardedAt || row.routedAt), 'the workspace must show submission and forwarding/routing dates');
  assert.ok(Object.hasOwn(row, 'forwardedAt'), 'the forwarded date field must always be exposed');

  const [[line]] = await pool.execute('SELECT id FROM store_request_items WHERE store_request_id = ?', [requestId]);
  const decision = await request(`/portal/stockkeeper/requests/${requestId}/decision`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      decision: 'Accepted',
      comments: 'Three units can be prepared from current stock',
      lines: [{ storeRequestItemId: line.id, quantity: 3 }]
    }
  });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  assert.match(decision.data.message, /only after the items are physically issued/i);

  const detailResponse = await request(`/portal/stockkeeper/routed-requests/${requestId}`, { user: stockkeeper });
  assert.equal(detailResponse.status, 200, JSON.stringify(detailResponse.data));
  assert.equal(detailResponse.data.request.stockkeeperDecision, 'Accepted');
  assert.equal(detailResponse.data.request.stockkeeperName, stockkeeper.name);
  assert.equal(detailResponse.data.request.stockkeeperComments, 'Three units can be prepared from current stock');
  assert.ok(detailResponse.data.request.decisionAt);
  const acceptedQuantity = detailResponse.data.items[0].acceptedQuantity;
  assert.ok(acceptedQuantity === null || Number(acceptedQuantity) === 4,
    'acceptance must not reduce the requested quantity based on available stock');
  assert.equal(detailResponse.data.items[0].issuedQuantity, 0);
  const [[unchangedBalance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchangedBalance.quantity), 20, 'acceptance must not move stock');

  const [notices] = await pool.execute(
    `SELECT id, title, link FROM notifications
      WHERE user_id = ? AND category = 'stock_request_decision' AND link LIKE ?`,
    [supervisor.id, `%request=${created.id}%`]
  );
  assert.ok(notices.length, 'the Supervisor must be notified of the decision');
  assert.match(notices[0].link, /supervisor\/Approvals/);
  const [procurementIssueNotices] = await pool.execute(
    `SELECT id FROM notifications
      WHERE user_id = ? AND category = 'stock_issuance'
        AND notification_type = 'stock_issuance' AND body LIKE ?`,
    [procurement.id, `%${created.reference}%`]
  );
  assert.equal(procurementIssueNotices.length, 0,
    'Procurement must not be notified that items were issued at acceptance time');
  const [activity] = await pool.execute(
    `SELECT id FROM requisition_activity WHERE requisition_id = ? AND action = 'stock_request_accepted'`,
    [created.id]
  );
  assert.equal(activity.length, 1, 'the original request history must remain append-only');

  const rejectItem = await createItem(`QA workspace rejection ${Date.now()}`, 5, department.id);
  const rejectRequest = await submit(rejectItem.name, 2, 'qa-reject');
  await approve(rejectRequest.id);
  const rejectRoute = await route(rejectRequest.id, 'Stock Keeper');
  assert.equal(rejectRoute.status, 200, JSON.stringify(rejectRoute.data));
  const rejectId = Number(rejectRoute.data.storeRequestId);
  storeRequestIds.push(rejectId);
  const [[rejectLine]] = await pool.execute('SELECT id FROM store_request_items WHERE store_request_id = ?', [rejectId]);
  const rejection = await request(`/portal/stockkeeper/requests/${rejectId}/decision`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      decision: 'Rejected',
      reason: 'Catalogue item was substituted',
      comments: 'Please review the requested specification',
      lines: [{ storeRequestItemId: rejectLine.id, quantity: 0 }]
    }
  });
  assert.equal(rejection.status, 200, JSON.stringify(rejection.data));
  const rejectedDetail = await request(`/portal/stockkeeper/routed-requests/${rejectId}`, { user: stockkeeper });
  assert.equal(rejectedDetail.data.request.stockkeeperDecision, 'Rejected');
  assert.equal(rejectedDetail.data.request.rejectionReason, 'Catalogue item was substituted');
  assert.equal(rejectedDetail.data.request.stockkeeperComments, 'Please review the requested specification');
  const [[rejectedBalance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [rejectItem.id]);
  assert.equal(Number(rejectedBalance.quantity), 5, 'rejection must not move stock');
});

test('QA B - Department Stock overview uses real locations, balances and movement totals', async () => {
  const item = await createItem(`QA department stock ${Date.now()}`, 12, otherDepartment.id);
  await pool.execute('UPDATE items SET storage_location = ? WHERE id = ?', ['Shelf B', item.id]);
  const stockIn = await request('/portal/stockkeeper/transactions/stock-in', {
    method: 'POST',
    user: stockkeeper,
    body: {
      itemId: item.id, quantity: 3, date: '2026-11-27', source: 'QA Department Stock',
      description: 'Opening count confirmation', idempotencyKey: uniqueKey('qa-b-stock-in')
    }
  });
  assert.equal(stockIn.status, 201, JSON.stringify(stockIn.data));
  movementIds.push(Number(stockIn.data.id));

  const overview = await request(
    `/portal/stockkeeper/stock-overview?search=${encodeURIComponent(item.name)}`,
    { user: stockkeeper }
  );
  assert.equal(overview.status, 200, JSON.stringify(overview.data));
  const row = overview.data.items.find((entry) => Number(entry.id) === item.id);
  assert.ok(row, 'the item must be visible in the Stock Overview');
  assert.equal(row.itemCode, item.sku);
  assert.equal(row.department, otherDepartment.name);
  assert.equal(row.storageLocation, 'Shelf B');
  assert.equal(row.unitOfMeasure, 'unit');
  assert.equal(row.openingBalance, 12);
  assert.equal(row.totalStockIn, 3);
  assert.equal(row.totalStockOut, 0);
  assert.equal(row.currentBalance, 15);
  assert.equal(row.minimumStock, 2);
  assert.equal(row.status, 'Available');
  assert.ok(row.updatedAt);

  const moved = await request(`/portal/stockkeeper/items/${item.id}/location`, {
    method: 'PATCH',
    user: stockkeeper,
    body: { departmentId: department.id, storageLocation: 'Bin A1' }
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  const afterMove = await request(
    `/portal/stockkeeper/stock-overview?departmentId=${department.id}&search=${encodeURIComponent(item.name)}`,
    { user: stockkeeper }
  );
  const movedRow = afterMove.data.items.find((entry) => Number(entry.id) === item.id);
  assert.equal(movedRow.department, department.name);
  assert.equal(movedRow.storageLocation, 'Bin A1');
  assert.equal(movedRow.currentBalance, 15);
  const [audit] = await pool.execute(
    `SELECT id FROM audit_logs WHERE entity_type = 'item' AND entity_id = ? AND action = 'stock_location_updated'`,
    [String(item.id)]
  );
  assert.equal(audit.length, 1, 'location changes must be audited');
});

test('QA C - receiving goods records partial delivery, damage, Bin Card and notifications', async () => {
  const item = await createItem(`QA receiving goods ${Date.now()}`, 0, department.id);
  reportItem = item;
  const purchaseOrder = await createApprovedPurchaseOrder(item, 10, 'receiving');

  const [[orderLine]] = await pool.execute(
    `SELECT poi.id AS purchaseOrderItemId, poi.item_name AS itemName, poi.description,
        poi.quantity, poi.unit, poi.unit_price AS unitPrice, poi.line_total AS lineTotal,
        p.reference AS poReference, p.delivery_date AS deliveryDate,
        s.name AS supplierName, s.email AS supplierEmail,
        r.id AS requisitionId, r.reference AS requisitionReference
       FROM purchase_order_items poi
       JOIN purchase_orders p ON p.id = poi.purchase_order_id
       JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN rfqs f ON f.id = p.rfq_id
       LEFT JOIN requisitions r ON r.id = f.requisition_id
      WHERE p.id = ?`,
    [purchaseOrder.id]
  );
  const [queued] = await pool.execute(
    `INSERT INTO purchase_order_delivery_items
       (purchase_order_id, purchase_order_item_id, po_reference, supplier_name, supplier_email,
        requisition_id, requisition_reference, department_id, department_name, item_name,
        description, quantity, unit, unit_price, line_total, delivery_date, delivery_location,
        assigned_user_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
    [purchaseOrder.id, orderLine.purchaseOrderItemId, orderLine.poReference,
      orderLine.supplierName, orderLine.supplierEmail, orderLine.requisitionId,
      orderLine.requisitionReference, department.id, department.name, orderLine.itemName,
      orderLine.description, orderLine.quantity, orderLine.unit, orderLine.unitPrice,
      orderLine.lineTotal, orderLine.deliveryDate, 'QA Store', stockkeeper.id]
  );
  const deliveryId = Number(queued.insertId);
  const accepted = await request(`/portal/stockkeeper/deliveries/${deliveryId}/accept`, {
    method: 'POST', user: stockkeeper, body: {}
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const [acknowledgementNotice] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND category = 'purchase_order_delivery'
       AND title = 'Stock Keeper accepted procurement delivery'`,
    [procurement.id]
  );
  assert.ok(acknowledgementNotice.length, 'Procurement must be notified when a delivery is acknowledged');
  const deliveries = await request('/portal/stockkeeper/expected-deliveries', { user: stockkeeper });
  assert.ok(deliveries.data.deliveries.some((entry) => Number(entry.id) === purchaseOrder.id));
  const deliveryDetail = await request(`/portal/stockkeeper/expected-deliveries/${purchaseOrder.id}`, { user: stockkeeper });
  assert.equal(deliveryDetail.status, 200, JSON.stringify(deliveryDetail.data));
  const expectedLine = deliveryDetail.data.delivery.items.find((entry) => Number(entry.itemId) === item.id);
  assert.equal(expectedLine.outstandingQuantity, 10);
  assert.equal(expectedLine.itemCode, item.sku);

  const receiptKey = uniqueKey('qa-c-receipt');
  const partial = await request(`/portal/stockkeeper/expected-deliveries/${purchaseOrder.id}/receive-items`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      idempotencyKey: receiptKey,
      date: '2026-11-27',
      comments: 'Two cartons damaged on arrival',
      lines: [{
        purchaseOrderItemId: orderLine.purchaseOrderItemId,
        itemId: item.id, deliveredQuantity: 8, acceptedQuantity: 6, rejectedQuantity: 2,
        condition: 'Partial', comments: 'Damaged cartons', departmentId: department.id,
        storageLocation: 'Bin C2'
      }]
    }
  });
  assert.equal(partial.status, 201, JSON.stringify(partial.data));
  assert.equal(partial.data.acceptedTotal, 6);
  assert.equal(partial.data.rejectedTotal, 2);
  assert.equal(partial.data.outstanding, 2);
  assert.equal(partial.data.purchaseOrderStatus, 'Partially received');
  goodsReceiptIds.push(Number(partial.data.id));
  for (const movement of partial.data.movements) movementIds.push(Number(movement.id));

  const [[balance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(balance.quantity), 6, 'only accepted units may increase available stock');
  const [receiptLines] = await pool.execute(
    `SELECT quantity, delivered_quantity AS delivered, damaged_quantity AS damaged, storage_location AS location
       FROM goods_receipt_items WHERE goods_receipt_id = ?`,
    [partial.data.id]
  );
  assert.equal(Number(receiptLines[0].quantity), 6);
  assert.equal(Number(receiptLines[0].delivered), 8);
  assert.equal(Number(receiptLines[0].damaged), 2);
  assert.equal(receiptLines[0].location, 'Bin C2');

  const [procurementNotice] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND category = 'goods_receipt' AND link LIKE ?`,
    [procurement.id, `%purchase-orders/${purchaseOrder.id}%`]
  );
  assert.ok(procurementNotice.length, 'Procurement must be told about the delivery discrepancy');
  const [keeperNotice] = await pool.execute(
    `SELECT id FROM notifications WHERE user_id = ? AND category = 'stock_in' AND link LIKE ?`,
    [stockkeeper.id, `%purchaseOrder=${purchaseOrder.id}%`]
  );
  assert.ok(keeperNotice.length);

  const duplicate = await request(`/portal/stockkeeper/expected-deliveries/${purchaseOrder.id}/receive-items`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      idempotencyKey: receiptKey,
      date: '2026-11-27',
      lines: [{
        purchaseOrderItemId: orderLine.purchaseOrderItemId,
        itemId: item.id, deliveredQuantity: 8, acceptedQuantity: 6, rejectedQuantity: 2,
        condition: 'Partial'
      }]
    }
  });
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.data));
  assert.equal(duplicate.data.duplicate, true);
  const [[afterDuplicate]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(afterDuplicate.quantity), 6);

  const remainder = await request(`/portal/stockkeeper/expected-deliveries/${purchaseOrder.id}/receive-all`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      idempotencyKey: uniqueKey('qa-c-remainder'),
      date: '2026-11-28',
      comments: 'Remaining goods received',
      lines: [{
        purchaseOrderItemId: orderLine.purchaseOrderItemId,
        itemId: item.id, deliveredQuantity: 2, acceptedQuantity: 2, rejectedQuantity: 0, condition: 'Good'
      }]
    }
  });
  assert.equal(remainder.status, 201, JSON.stringify(remainder.data));
  assert.equal(remainder.data.outstanding, 0);
  assert.equal(remainder.data.purchaseOrderStatus, 'Received');
  goodsReceiptIds.push(Number(remainder.data.id));
  for (const movement of remainder.data.movements) movementIds.push(Number(movement.id));
  const [[finalBalance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(finalBalance.quantity), 8);
  const card = await request(`/portal/stockkeeper/items/${item.id}`, { user: stockkeeper });
  assert.equal(card.data.movements.length, 2, 'both receipts must be appended to the Bin Card');
  const afterDelivery = await request('/portal/stockkeeper/expected-deliveries', { user: stockkeeper });
  assert.ok(!afterDelivery.data.deliveries.some((entry) => Number(entry.id) === purchaseOrder.id));
});

test('QA D - Stock Out batch issue requires acceptance and never overdraws stock or authorization', async () => {
  const item = await createItem(`QA stock out ${Date.now()}`, 10, department.id);
  issueItem = item;
  const created = await submit(item.name, 8, 'qa-stock-out');
  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const requestId = Number(routed.data.storeRequestId);
  storeRequestIds.push(requestId);
  const [[line]] = await pool.execute('SELECT id FROM store_request_items WHERE store_request_id = ?', [requestId]);

  const issueBody = (quantity, suffix) => ({
    idempotencyKey: uniqueKey(`qa-d-${suffix}`),
    date: '2026-11-27',
    receivedBy: requester.name,
    comments: `QA physical issue ${suffix}`,
    lines: [{ storeRequestItemId: line.id, quantity }]
  });
  const pending = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(1, 'pending')
  });
  assert.equal(pending.status, 409);
  assert.match(pending.data.message, /accepted request/i);

  const decision = await request(`/portal/stockkeeper/requests/${requestId}/decision`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      decision: 'Accepted',
      comments: 'Acceptance does not authorize or reduce quantities',
      lines: [{ storeRequestItemId: line.id, quantity: 6 }]
    }
  });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  const overAuthorized = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(9, 'over-authorized')
  });
  assert.equal(overAuthorized.status, 409);
  assert.match(overAuthorized.data.message, /authorized outstanding quantity/i);

  await adjustStock(item.id, 8, 'Out', 'issue-count');
  const overAvailable = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(3, 'over-available')
  });
  assert.equal(overAvailable.status, 409);
  assert.match(overAvailable.data.message, /insufficient stock/i);
  await adjustStock(item.id, 8, 'In', 'issue-restore');

  const missingReasonBody = issueBody(4, 'missing-reason');
  missingReasonBody.comments = '';
  const missingReason = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: missingReasonBody
  });
  assert.equal(missingReason.status, 400);
  assert.match(missingReason.data.message, /reason/i);

  const firstIssueBody = {
    idempotencyKey: uniqueKey('qa-d-first-single'),
    date: '2026-11-27',
    receivedBy: requester.name,
    comments: 'QA physical issue first',
    storeRequestId: requestId,
    itemId: item.id,
    quantity: 4,
    referenceNo: `SO-QA-${Date.now()}`
  };
  const firstIssue = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: stockkeeper, body: firstIssueBody
  });
  assert.equal(firstIssue.status, 201, JSON.stringify(firstIssue.data));
  assert.equal(firstIssue.data.requestStatus, 'Approved');
  assert.equal(firstIssue.data.balance, 6);
  const duplicateIssue = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: stockkeeper, body: firstIssueBody
  });
  assert.equal(duplicateIssue.status, 200);
  assert.equal(duplicateIssue.data.duplicate, true, 'repeating the confirmation must not issue stock twice');
  const movementLookup = await request(
    `/inventory/movements?reference=${encodeURIComponent(firstIssue.data.referenceNo)}`,
    { user: procurement }
  );
  assert.equal(movementLookup.status, 200, JSON.stringify(movementLookup.data));
  assert.equal(movementLookup.data.movements.length, 1, 'Procurement can open the notification link to the matching issue');
  assert.equal(movementLookup.data.movements[0].referenceNo, firstIssue.data.referenceNo);
  const secondIssue = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(2, 'second')
  });
  assert.equal(secondIssue.status, 201, JSON.stringify(secondIssue.data));
  assert.equal(secondIssue.data.requestStatus, 'Approved');
  assert.equal(secondIssue.data.lines[0].balance, 4);
  const thirdIssue = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(2, 'third')
  });
  assert.equal(thirdIssue.status, 201, JSON.stringify(thirdIssue.data));
  assert.equal(thirdIssue.data.requestStatus, 'Issued');
  assert.equal(thirdIssue.data.lines[0].balance, 2);

  const exhausted = await request(`/portal/stockkeeper/requests/${requestId}/issue`, {
    method: 'POST', user: stockkeeper, body: issueBody(1, 'exhausted')
  });
  assert.equal(exhausted.status, 409);
  assert.match(exhausted.data.message, /authorized outstanding quantity \(0\)/i);

  const [[finalBalance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(finalBalance.quantity), 2);
  const detailResponse = await request(`/portal/stockkeeper/routed-requests/${requestId}`, { user: stockkeeper });
  assert.equal(detailResponse.data.request.stockkeeperDecision, 'Accepted');
  assert.equal(detailResponse.data.request.requestStatus, 'Issued');
  assert.ok(detailResponse.data.request.issuedAt);
  assert.equal(detailResponse.data.items[0].authorizedQuantity, 8,
    'the complete requested quantity remains outstanding after acceptance');
  assert.equal(detailResponse.data.items[0].issuedQuantity, 8);

  for (const [userId, role] of [[requester.id, 'requester'], [supervisor.id, 'supervisor']]) {
    const [notices] = await pool.execute(
      `SELECT id FROM notifications WHERE user_id = ? AND category = 'stock_issuance'`,
      [userId]
    );
    assert.ok(notices.length, `${role} must be notified of the physical issue`);
  }
  const [procurementNotices] = await pool.execute(
    `SELECT id, title, body, link FROM notifications
      WHERE user_id = ? AND category = 'stock_issuance'
        AND notification_type = 'stock_issuance' AND body LIKE ?
      ORDER BY id`,
    [procurement.id, `%${created.reference}%`]
  );
  assert.equal(procurementNotices.length, 3, 'Procurement receives one completion notification per successful issue');
  assert.equal(procurementNotices[0].title, 'Items Issued from Stock');
  assert.match(procurementNotices[0].body, /PARTIAL STOCK ISSUANCE/);
  assert.match(procurementNotices[0].body, /Issuance Reference: SO-/);
  assert.match(procurementNotices[0].body, /Quantity Issued: 4 unit/i);
  assert.match(procurementNotices[0].link, /Stock%20movements\?reference=SO-/);
  assert.match(procurementNotices[0].body, new RegExp(`Destination Department: ${department.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(procurementNotices[0].body, new RegExp(`Requester Name: ${requester.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(procurementNotices[0].body, /Issued From:/);
  assert.match(procurementNotices[0].body, /Issued By: QA Routing Stock Keeper/);
  const [supervisorNotices] = await pool.execute(
    `SELECT id, title, body, link, is_read FROM notifications
      WHERE user_id = ? AND category = 'stock_issuance'
        AND notification_type = 'stock_issuance' AND body LIKE ?
      ORDER BY id`,
    [supervisor.id, `%${created.reference}%`]
  );
  assert.equal(supervisorNotices.length, 3, 'the Supervisor receives one issuance notification per successful issue');
  assert.equal(supervisorNotices[0].title, 'Items Issued from Stock');
  assert.match(supervisorNotices[0].body, /Remaining Item: QA stock out .* 4 unit/i);
  assert.match(supervisorNotices[0].body, /Issuance Reference: SO-/);
  assert.match(supervisorNotices[0].link, /supervisor\/Approvals/);
  assert.match(supervisorNotices[0].link, /issuance=SO-/);
  const supervisorDetail = await request(`/portal/supervisor/requisitions/${created.id}`, { user: supervisor });
  assert.equal(supervisorDetail.status, 200, JSON.stringify(supervisorDetail.data));
  const issueActivity = supervisorDetail.data.requisition.activity.find((entry) =>
    entry.action === 'stock_issued' && entry.details.referenceNo === firstIssue.data.referenceNo);
  assert.ok(issueActivity, 'the notification destination exposes the matching stock-out transaction');
  assert.equal(issueActivity.details.quantity, 4);
  assert.equal(issueActivity.details.unit, 'unit');
  assert.ok(issueActivity.details.sourceDepartment);
  const [requesterNotices] = await pool.execute(
    `SELECT id, is_read FROM notifications
      WHERE user_id = ? AND category = 'stock_issuance' AND body LIKE ? ORDER BY id`,
    [requester.id, `%${created.reference}%`]
  );
  assert.equal(requesterNotices.length, 3, 'the original requester keeps independent issuance notifications');
  const readOne = await request(`/notifications/${supervisorNotices[0].id}/read`, {
    method: 'PATCH', user: supervisor
  });
  assert.equal(readOne.status, 200);
  const [[supervisorRead]] = await pool.execute('SELECT is_read FROM notifications WHERE id = ?', [supervisorNotices[0].id]);
  const [[procurementUnread]] = await pool.execute('SELECT is_read FROM notifications WHERE id = ?', [procurementNotices[0].id]);
  const [[requesterUnread]] = await pool.execute('SELECT is_read FROM notifications WHERE id = ?', [requesterNotices[0].id]);
  assert.equal(Boolean(supervisorRead.is_read), true);
  assert.equal(Boolean(procurementUnread.is_read), false);
  assert.equal(Boolean(requesterUnread.is_read), false);
  const card = await request(`/portal/stockkeeper/items/${item.id}`, { user: stockkeeper });
  assert.equal(card.data.movements.length, 5, 'count corrections and every issue stay in the Bin Card');
});

test('QA E - Inventory Reports and PDF/Excel/CSV exports share filtered rows and totals', async () => {
  const keys = [
    'stockkeeperStockIn', 'stockkeeperStockOut', 'stockkeeperCurrentBalance',
    'stockkeeperDepartmentStock', 'stockkeeperStockMovement', 'stockkeeperLowStock',
    'stockkeeperDamagedGoods', 'stockkeeperSupplierDeliveries'
  ];
  const available = await request('/exports/available', { user: stockkeeper });
  assert.equal(available.status, 200, JSON.stringify(available.data));
  for (const key of keys) {
    assert.ok(available.data.exports.some((entry) => entry.key === key), `${key} must be exportable by a Stock Keeper`);
    const report = await request(
      `/portal/stockkeeper/inventory-report?type=${key}&itemId=${reportItem.id}`,
      { user: stockkeeper }
    );
    assert.equal(report.status, 200, `${key}: ${JSON.stringify(report.data)}`);
    assert.ok(Array.isArray(report.data.rows), `${key} must return full rows`);
    assert.ok(report.data.dateField);
    assert.ok(report.data.filters);
    const workbook = await rawRequest(`/exports/${key}/xlsx?type=${key}&itemId=${reportItem.id}`);
    assert.equal(workbook.status, 200, `${key} Excel export: ${JSON.stringify(workbook.data)}`);
    assert.equal(workbook.buffer.subarray(0, 2).toString(), 'PK', `${key} must produce a valid workbook`);
  }
  const invalid = await request('/portal/stockkeeper/inventory-report?type=not-a-report', { user: stockkeeper });
  assert.equal(invalid.status, 400);
  const forbidden = await request('/exports/requisitions/csv', { user: stockkeeper });
  assert.equal(forbidden.status, 403);

  const query = `type=stockkeeperStockMovement&itemId=${reportItem.id}`;
  const movement = await request(`/portal/stockkeeper/inventory-report?${query}`, { user: stockkeeper });
  assert.ok(movement.data.rows.length >= 2, 'receipt movements must be present');
  assert.ok(movement.data.rows.some((entry) => entry.Item === reportItem.name));
  assert.ok(movement.data.summary.some((total) => total.column === 'Stock in'));

  const pdf = await rawRequest(`/exports/stockkeeperStockMovement/pdf?${query}&reference=Stock%20Movement`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.contentType, /application\/pdf/);
  assert.match(pdf.disposition, /Stock-Movement/);
  assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
  const xlsx = await rawRequest(`/exports/stockkeeperStockMovement/xlsx?${query}&reference=Stock%20Movement`);
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.contentType, /spreadsheetml/);
  assert.equal(xlsx.buffer.subarray(0, 2).toString(), 'PK');
  const csv = await rawRequest(`/exports/stockkeeperStockMovement/csv?${query}&reference=Stock%20Movement`);
  assert.equal(csv.status, 200);
  assert.match(csv.contentType, /text\/csv/);
  const csvText = csv.buffer.toString('utf8');
  assert.ok(csvText.startsWith('\uFEFF'), 'CSV must carry a UTF-8 BOM');
  assert.match(csvText, /Totals: Total Stock in:/);
  assert.match(csvText, new RegExp(reportItem.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const outQuery = `type=stockkeeperStockOut&itemId=${issueItem.id}`;
  const outReport = await request(`/portal/stockkeeper/inventory-report?${outQuery}`, { user: stockkeeper });
  assert.ok(outReport.data.rows.length >= 2, 'issue movements must be present');
  const outCsv = (await rawRequest(`/exports/stockkeeperStockOut/csv?${outQuery}&reference=Stock%20Out`)).buffer.toString('utf8');
  const outOccurrences = outCsv.split(issueItem.name).length - 1;
  assert.ok(outOccurrences >= outReport.data.rows.length, 'print/download output must contain every filtered row');
  assert.match(outCsv, /Totals: Total Quantity:/);

  const damaged = await request(
    `/portal/stockkeeper/inventory-report?type=stockkeeperDamagedGoods&itemId=${reportItem.id}`,
    { user: stockkeeper }
  );
  assert.equal(Number(damaged.data.rows[0]['Damaged/rejected quantity']), 2);
  const damagedCsv = (await rawRequest(
    `/exports/stockkeeperDamagedGoods/csv?type=stockkeeperDamagedGoods&itemId=${reportItem.id}&reference=Damaged%20Goods`
  )).buffer.toString('utf8');
  assert.match(damagedCsv, /Damaged\/rejected quantity/);
  assert.match(damagedCsv, /Total Damaged\/rejected quantity: 2/);
});

test('Critical regression - unmatched free-text request forwards to the Stock Keeper for physical verification', async () => {
  const itemName = `VBCXFG-${Date.now()}`;
  const created = await submit(itemName, 3, 'unmatched-route');
  const verification = (await detail(created.id)).routingStock;
  assert.equal(Boolean(verification[0].matched), false, 'the free-text line must be deliberately unmatched');
  assert.equal(verification[0].availableQuantity, 0);

  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper', { comments: 'Review the free-text line for physical stock' });
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  assert.equal(routed.data.destination, 'Stock Keeper');
  assert.equal(routed.data.status, REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION);
  const storeRequestId = Number(routed.data.storeRequestId);
  assert.ok(storeRequestId);
  storeRequestIds.push(storeRequestId);
  assert.equal((await received(created.id)).status, 404);

  const stockDetail = await request(`/portal/stockkeeper/routed-requests/${storeRequestId}`, { user: stockkeeper });
  assert.equal(stockDetail.status, 200, JSON.stringify(stockDetail.data));
  assert.equal(stockDetail.data.items[0].itemName, itemName);
  assert.equal(stockDetail.data.items[0].itemId, null);

  const [requisitionRows] = await pool.execute(
    `SELECT routing_destination AS destination, routing_comments AS comments,
        routed_by_supervisor AS routedBy, routed_at AS routedAt,
        forwarded_by_supervisor AS forwardedBy, forwarded_at AS forwardedAt,
        supervisor_decision AS supervisorDecision
       FROM requisitions WHERE id = ?`, [created.id]
  );
  assert.equal(requisitionRows[0].destination, 'Stock Keeper');
  assert.equal(requisitionRows[0].comments, 'Review the free-text line for physical stock');
  assert.equal(Number(requisitionRows[0].routedBy), supervisor.id);
  assert.ok(requisitionRows[0].routedAt);
  assert.equal(requisitionRows[0].forwardedBy, null);
  assert.equal(requisitionRows[0].forwardedAt, null, 'Stock Keeper-only routing is not Procurement forwarding');
  assert.equal(requisitionRows[0].supervisorDecision, null);

  const persisted = await detail(created.id);
  assert.equal(persisted.routingDestination, 'Stock Keeper');
  assert.ok(persisted.routedAt);
  assert.equal(persisted.routedByName, supervisor.name);
  assert.equal(persisted.routingComments, 'Review the free-text line for physical stock');
  assert.equal(persisted.activity.some((entry) => entry.action === 'routed_to_stockkeeper'), true);
  const [storeCount] = await pool.execute('SELECT COUNT(*) AS total FROM store_requests WHERE requisition_id = ?', [created.id]);
  assert.equal(Number(storeCount[0].total), 1);
});

test('Stock Keeper routing preserves request details and downloadable attachments', async () => {
  const item = await createItem(`QA routing attachment ${Date.now()}`, 12, department.id);
  const attachmentText = 'Original request attachment remains linked';
  const created = await submit(item.name, 2, 'attachment-preservation', {
    attachments: [{
      fileName: 'routing-proof.txt',
      mimeType: 'text/plain',
      data: Buffer.from(attachmentText).toString('base64')
    }]
  });
  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const storeRequestId = Number(routed.data.storeRequestId);
  storeRequestIds.push(storeRequestId);

  const stockDetail = await request(`/portal/stockkeeper/routed-requests/${storeRequestId}`, { user: stockkeeper });
  assert.equal(stockDetail.status, 200, JSON.stringify(stockDetail.data));
  assert.equal(stockDetail.data.request.requisitionId, created.id);
  assert.equal(stockDetail.data.request.supervisorDecision, null);
  assert.equal(stockDetail.data.request.supervisorName, supervisor.name);
  assert.equal(stockDetail.data.items[0].description, 'Routing QA line');
  assert.equal(stockDetail.data.attachments.length, 1);
  assert.equal(stockDetail.data.attachments[0].fileName, 'routing-proof.txt');

  const attachmentId = stockDetail.data.attachments[0].id;
  const download = await fetch(
    `${baseUrl}/portal/stockkeeper/routed-requests/${storeRequestId}/attachments/${attachmentId}`,
    { headers: { Authorization: `Bearer ${tokenFor(stockkeeper)}` } }
  );
  assert.equal(download.status, 200);
  assert.equal(await download.text(), attachmentText);

  const [originalRequest] = await pool.execute(
    `SELECT COUNT(*) AS total FROM requisitions
      WHERE id = ? AND supervisor_decision IS NULL AND supervisor_id = ?`,
    [created.id, supervisor.id]
  );
  assert.equal(Number(originalRequest[0].total), 1);
  const procurementQueue = await received(created.id);
  assert.equal(procurementQueue.status, 404);
});

test('Critical regression - split routing and direct Procurement routing are rejected for Supervisors', async () => {
  const item = await createItem(`QA critical split ${Date.now()}`, 6, department.id);
  const created = await submit(item.name, 10, 'critical-split');
  await approve(created.id);
  const split = await route(created.id, 'Split');
  assert.equal(split.status, 400);
  const procurementRoute = await route(created.id, 'Procurement');
  assert.equal(procurementRoute.status, 400);
  assert.equal((await received(created.id)).status, 404);
});

test('Critical regression - unrelated Stock Keepers stay blocked and central Stores handles unassigned departments', async () => {
  const item = await createItem(`QA critical scope ${Date.now()}`, 5, department.id);
  const created = await submit(item.name, 2, 'critical-scope');
  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const storeRequestId = Number(routed.data.storeRequestId);
  storeRequestIds.push(storeRequestId);

  const otherList = await request('/portal/stockkeeper/routed-requests', { user: otherStockkeeper });
  assert.equal(otherList.status, 200, JSON.stringify(otherList.data));
  assert.ok(!otherList.data.requests.some((row) => Number(row.requestId) === storeRequestId),
    'an unrelated Stock Keeper must not see the request');

  const otherDetail = await request(`/portal/stockkeeper/routed-requests/${storeRequestId}`, { user: otherStockkeeper });
  assert.equal(otherDetail.status, 404);
  const otherDecision = await request(`/portal/stockkeeper/requests/${storeRequestId}/decision`, {
    method: 'POST',
    user: otherStockkeeper,
    body: { decision: 'Rejected', reason: 'Unauthorized scope test' }
  });
  assert.equal(otherDecision.status, 404);

  const [stillPending] = await pool.execute(
    'SELECT stockkeeper_decision AS decision FROM store_requests WHERE id = ?', [storeRequestId]
  );
  assert.equal(stillPending[0].decision, 'Pending');

  const unassignedDepartment = await createDepartment(`QA Critical Unassigned ${Date.now()}`);
  const unassignedRequester = await createUser('QA Critical Unassigned Requester', 'unassigned-requester', 'requestor', unassignedDepartment.id);
  const unassignedSupervisor = await createUser('QA Critical Unassigned Supervisor', 'unassigned-supervisor', 'supervisor', unassignedDepartment.id);
  await createItem('Unassigned department item', 5, centralStoresStockkeeper.departmentId);
  const submitted = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: unassignedRequester,
    body: {
      action: 'submit',
      title: `Critical unassigned ${Date.now()}`,
      location: 'QA store',
      justification: 'No Stock Keeper is assigned to this department',
      budgetCode: 'QA-UNASSIGNED',
      requestType: 'GOODS',
      items: [{ itemName: 'Unassigned department item', quantity: 1, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  requisitionIds.push(submitted.data.id);
  const approved = await request(`/portal/supervisor/requisitions/${submitted.data.id}/decision`, {
    method: 'POST',
    user: unassignedSupervisor,
    body: { decision: 'Approve', reason: 'Approved for the failed-route test' }
  });
  assert.equal(approved.status, 403, 'the Supervisor must not approve requests before routing');
  const centralRouted = await request(`/portal/supervisor/requisitions/${submitted.data.id}/route`, {
    method: 'POST',
    user: unassignedSupervisor,
    body: { destination: 'Stock Keeper' }
  });
  assert.equal(centralRouted.status, 200, JSON.stringify(centralRouted.data));
  assert.equal(centralRouted.data.destination, 'Stock Keeper');
  storeRequestIds.push(Number(centralRouted.data.storeRequestId));

  const [assignments] = await pool.execute(
    'SELECT user_id AS userId FROM store_request_assignments WHERE store_request_id = ?',
    [centralRouted.data.storeRequestId]
  );
  assert.ok(assignments.some((row) => Number(row.userId) === centralStoresStockkeeper.id));
  const centralDetail = await request(
    `/portal/stockkeeper/routed-requests/${centralRouted.data.storeRequestId}`,
    { user: centralStoresStockkeeper }
  );
  assert.equal(centralDetail.status, 200, JSON.stringify(centralDetail.data));
  const unrelatedDetail = await request(
    `/portal/stockkeeper/routed-requests/${centralRouted.data.storeRequestId}`,
    { user: otherStockkeeper }
  );
  assert.equal(unrelatedDetail.status, 404);
  const procurementQueue = await received(submitted.data.id);
  assert.equal(procurementQueue.status, 404);

  const [routedNotifications] = await pool.execute(
    `SELECT COUNT(*) AS total FROM notifications
      WHERE user_id = ? AND category = 'stock_routing' AND link LIKE ?`,
    [centralStoresStockkeeper.id, `%request=${centralRouted.data.storeRequestId}%`]
  );
  assert.equal(Number(routedNotifications[0].total), 1);
  const [duplicateStoreRequests] = await pool.execute(
    'SELECT COUNT(*) AS total FROM store_requests WHERE requisition_id = ?', [submitted.data.id]
  );
  assert.equal(Number(duplicateStoreRequests[0].total), 1, 'routing must not create duplicate requests');
});

test('Critical regression - routed request persists after login and its badge clears on read', async () => {
  const item = await createItem(`QA critical persistence ${Date.now()}`, 8, department.id);
  const created = await submit(item.name, 2, 'critical-persistence');
  await approve(created.id);
  const routed = await route(created.id, 'Stock Keeper');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const storeRequestId = Number(routed.data.storeRequestId);
  storeRequestIds.push(storeRequestId);

  // A fresh login is a new session; it must resolve the same real database row.
  const login = await request('/auth/login', {
    method: 'POST',
    body: { email: stockkeeper.email, password: PASSWORD }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.user.id, stockkeeper.id);
  assert.ok(login.data.token);

  const afterLogin = await request('/portal/stockkeeper/routed-requests', { token: login.data.token });
  assert.equal(afterLogin.status, 200, JSON.stringify(afterLogin.data));
  const persisted = afterLogin.data.requests.find((row) => Number(row.requestId) === storeRequestId);
  assert.ok(persisted, 'the route must persist after logout/login');
  assert.equal(persisted.requisitionReference, created.reference);
  assert.equal(persisted.stockkeeperDecision, 'Pending');

  const page = 'Requests from Supervisors';
  const badgeBefore = await request('/sidebar-counts', { token: login.data.token });
  assert.equal(badgeBefore.status, 200, JSON.stringify(badgeBefore.data));
  assert.ok(Number(badgeBefore.data.counts[page]) >= 1, 'the route must create a real unread badge');

  const marked = await request('/notifications/read-module', {
    method: 'PATCH',
    token: login.data.token,
    body: { page }
  });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));

  const badgeAfter = await request('/sidebar-counts', { token: login.data.token });
  assert.equal(Number(badgeAfter.data.counts[page] || 0), 0, 'opening the page must clear the route badge');

  const notifications = await request('/notifications', { token: login.data.token });
  assert.equal(notifications.status, 200, JSON.stringify(notifications.data));
  const notice = notifications.data.notifications.find((entry) => String(entry.link).includes(`request=${storeRequestId}`));
  assert.ok(notice);
  assert.equal(Boolean(notice.isRead), true);

  const [receipts] = await pool.execute(
    `SELECT COUNT(*) AS total FROM notification_read_receipts nr
      WHERE nr.notification_id = ? AND nr.user_id = ?`, [notice.id, stockkeeper.id]
  );
  assert.equal(Number(receipts[0].total), 1, 'read state must be persisted for the Stock Keeper');
});
