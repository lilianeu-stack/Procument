import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { portalForRole, roleLabel } from '../utils/roles.js';

// ---------------------------------------------------------------------------
// Document Archive
//
// Every stored business document is grouped by its stored department
// relationship and its own creation timestamp. The archive is a read-only
// projection over existing document tables, so references, attachments and
// workflow records stay attached to the record that produced them.
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// These labels are the controlled values saved in archived_documents. Keeping
// the same labels in the frontend options makes filters and printed documents
// readable without a second lookup table.
export const ARCHIVE_DOCUMENT_TYPES = [
  'RFQ',
  'Purchase Order (PO)',
  'Supplier Response / Quotation',
  'Recommendation',
  'Recommendation Justification / Reason',
  'Goods / Supplies Delivery Document',
  'Service Document',
  'Other Procurement Document'
];

export const ARCHIVE_METADATA_LABELS = {
  rfqReference: 'RFQ Reference',
  relatedPurchaseRequest: 'Related Purchase Request',
  rfqDate: 'RFQ Date',
  submissionDeadline: 'Submission Deadline',
  invitedSuppliers: 'Invited Suppliers',
  poReference: 'PO Reference',
  relatedRfq: 'Related RFQ',
  supplier: 'Supplier',
  poDate: 'PO Date',
  totalAmount: 'Total Amount',
  currency: 'Currency',
  supplierName: 'Supplier Name',
  quotationReference: 'Quotation Reference',
  submissionDate: 'Submission Date',
  quotedAmount: 'Quoted Amount',
  recommendationTitle: 'Recommendation Title',
  relatedReference: 'Related RFQ or Purchase Request',
  recommendedSupplier: 'Recommended Supplier',
  recommendedAmount: 'Recommended Amount',
  relatedRecommendation: 'Related Recommendation',
  reason: 'Reason / Justification',
  preparedBy: 'Prepared By',
  recommendationDate: 'Date',
  relatedPurchaseOrder: 'Related Purchase Order',
  deliveryDate: 'Delivery Date',
  itemsDelivered: 'Items Delivered',
  deliveredQuantities: 'Delivered Quantities',
  serviceProvider: 'Service Provider',
  serviceDescription: 'Service Description',
  serviceDatePeriod: 'Service Date or Period',
  serviceAcceptanceEvidence: 'Service Completion / Acceptance Evidence',
  documentTitle: 'Document Title',
  documentCategory: 'Document Category',
  descriptionOther: 'Description'
};

export const ARCHIVE_METADATA_FIELDS = {
  RFQ: ['rfqReference', 'relatedPurchaseRequest', 'rfqDate', 'submissionDeadline', 'invitedSuppliers'],
  'Purchase Order (PO)': ['poReference', 'relatedRfq', 'supplier', 'poDate', 'totalAmount', 'currency'],
  'Supplier Response / Quotation': ['supplierName', 'relatedRfq', 'quotationReference', 'submissionDate', 'quotedAmount', 'currency'],
  Recommendation: ['recommendationTitle', 'relatedReference', 'recommendedSupplier', 'recommendedAmount', 'currency'],
  'Recommendation Justification / Reason': ['relatedRecommendation', 'reason', 'preparedBy', 'recommendationDate'],
  'Goods / Supplies Delivery Document': ['relatedPurchaseOrder', 'supplier', 'deliveryDate', 'itemsDelivered', 'deliveredQuantities'],
  'Service Document': ['relatedReference', 'serviceProvider', 'serviceDescription', 'serviceDatePeriod', 'serviceAcceptanceEvidence'],
  'Other Procurement Document': ['documentTitle', 'documentCategory', 'relatedReference', 'descriptionOther']
};

export const ARCHIVE_REQUIRED_METADATA = {
  RFQ: ['rfqReference'],
  'Purchase Order (PO)': ['poReference'],
  'Supplier Response / Quotation': ['supplierName', 'quotationReference'],
  Recommendation: ['recommendationTitle'],
  'Recommendation Justification / Reason': ['relatedRecommendation', 'reason'],
  'Goods / Supplies Delivery Document': ['relatedPurchaseOrder'],
  'Service Document': ['relatedReference', 'serviceDescription'],
  'Other Procurement Document': ['documentTitle', 'documentCategory']
};

const ARCHIVE_ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg',
  'image/png'
]);
const MAX_ARCHIVE_ATTACHMENTS = 5;
const MAX_ARCHIVE_ATTACHMENT_BYTES = 5 * 1024 * 1024;

// For these types the linked procurement record *is* the archived document, so
// archiving the same RFQ, PO, quotation or recommendation twice under the same
// type would only duplicate it. Delivery, service and other documents may
// legitimately refer to one PO or request several times.
const ONE_ARCHIVE_PER_LINKED_RECORD = new Set([
  'RFQ',
  'Purchase Order (PO)',
  'Supplier Response / Quotation',
  'Recommendation',
  'Recommendation Justification / Reason'
]);

function rolesOf(user) {
  const assigned = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
  return new Set(assigned.filter(Boolean));
}

function hasRole(user, ...roles) {
  const assigned = rolesOf(user);
  return roles.some((role) => assigned.has(role));
}

function all() {
  return { sql: '1 = 1', params: [] };
}

// An explicit archive grant lets Auditors review every source; other roles
// remain constrained by each source's role and record scope.
function canReadEntireArchive(user) {
  return rolesOf(user).has('auditor')
    && Array.isArray(user?.permissions)
    && user.permissions.some((permission) =>
      permission.subject === 'DocumentArchive'
      && ['read', 'review', 'manage'].includes(permission.action)
      && !permission.ownUserOnly
    );
}

function hodDepartmentScope(user, departmentColumn) {
  const clauses = [];
  const params = [];
  if (user?.departmentId) {
    clauses.push(`${departmentColumn} = ?`);
    params.push(user.departmentId);
  }
  clauses.push(`EXISTS (
    SELECT 1 FROM hod_department_assignments hda
     WHERE hda.user_id = ? AND hda.department_id = ${departmentColumn})`);
  params.push(user.id);
  return { sql: `(${clauses.join(' OR ')})`, params };
}

function requisitionScope(user) {
  const assigned = rolesOf(user);
  if (assigned.has('admin') || assigned.has('procurement')) return all();
  if (assigned.has('approver')) {
    const department = hodDepartmentScope(user, 'r.department_id');
    return {
      sql: `(${department.sql} OR r.hod_id = ? OR r.supervisor_id = ?)`,
      params: [...department.params, user.id, user.id]
    };
  }
  if (assigned.has('supervisor')) {
    return {
      sql: '(r.requester_id = ? OR r.department_id = ? OR r.supervisor_id = ?)',
      params: [user.id, user.departmentId || 0, user.id]
    };
  }
  if (assigned.has('requestor')) {
    return { sql: 'r.requester_id = ?', params: [user.id] };
  }
  return null;
}

function paymentRequestScope(user) {
  const assigned = rolesOf(user);
  if (assigned.has('admin')) return all();
  if (assigned.has('finance')) {
    return { sql: "(r.finance_forwarded_at IS NOT NULL)", params: [] };
  }
  if (assigned.has('approver')) {
    const department = hodDepartmentScope(user, 'pr.department_id');
    return {
      sql: `(${department.sql} OR pr.hod_id = ?)`,
      params: [...department.params, user.id]
    };
  }
  if (assigned.has('petty_cash')) {
    return {
      sql: `EXISTS (SELECT 1 FROM petty_cash_instructions pci
        WHERE pci.payment_request_id = pr.id AND pci.assigned_to = ?)`,
      params: [user.id]
    };
  }
  return null;
}

function pettyInstructionScope(user) {
  const assigned = rolesOf(user);
  if (assigned.has('admin')) return all();
  if (assigned.has('petty_cash')) return { sql: 'i.assigned_to = ?', params: [user.id] };
  if (assigned.has('approver')) {
    const department = hodDepartmentScope(user, 'i.department_id');
    return { sql: department.sql, params: department.params };
  }
  return null;
}

function stockMovementScope(user) {
  const assigned = rolesOf(user);
  if (assigned.has('admin') || assigned.has('storekeeper') || assigned.has('procurement')) return all();
  if (assigned.has('supervisor') || assigned.has('requestor')) {
    return {
      sql: '(im.department_id = ? OR im.requester_id = ?)',
      params: [user.departmentId || 0, user.id]
    };
  }
  return null;
}

// Each source describes one existing document table. `select` must expose the
// same columns as the first source; `{{scope}}` is replaced with the caller's
// authorization filter so a user can never see an unauthorized record.
const ARCHIVED_DOCUMENT_REQUISITION_LINKS = `(
  SELECT 'requisition' AS sourceKey, r.id AS recordId, r.id AS requisitionId
    FROM requisitions r
  UNION ALL
  SELECT 'storeRequest', sr.id, sr.requisition_id FROM store_requests sr
  UNION ALL
  SELECT 'rfq', f.id, f.requisition_id FROM rfqs f
  UNION ALL
  SELECT 'quotation', q.id, f.requisition_id
    FROM quotations q JOIN rfqs f ON f.id = q.rfq_id
  UNION ALL
  SELECT 'pricingRequest', pr.id, pr.requisition_id FROM purchase_order_pricing_requests pr
  UNION ALL
  SELECT 'pricingResponse', res.id, pr.requisition_id
    FROM purchase_order_pricing_responses res
    JOIN purchase_order_pricing_requests pr ON pr.id = res.request_id
  UNION ALL
  SELECT 'purchaseOrder', p.id, f.requisition_id
    FROM purchase_orders p JOIN rfqs f ON f.id = p.rfq_id
  UNION ALL
  SELECT 'goodsReceipt', g.id, f.requisition_id
    FROM goods_receipts g
    LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
    LEFT JOIN rfqs f ON f.id = p.rfq_id
  UNION ALL
  SELECT 'invoice', i.id, f.requisition_id
    FROM invoices i
    JOIN purchase_orders p ON p.id = i.purchase_order_id
    JOIN rfqs f ON f.id = p.rfq_id
  UNION ALL
  SELECT 'paymentRequest', pr.id, pr.requisition_id FROM payment_requests pr
  UNION ALL
  SELECT 'pettyInstruction', i.id, i.requisition_id FROM petty_cash_instructions i
  UNION ALL
  SELECT 'pettyPayment', pp.id, i.requisition_id
    FROM petty_cash_payments pp
    JOIN petty_cash_instructions i ON i.id = pp.instruction_id
  UNION ALL
  SELECT 'purchaseOrderApproval', par.id, f.requisition_id
    FROM purchase_order_approval_requests par
    JOIN purchase_orders p ON p.id = par.purchase_order_id
    JOIN rfqs f ON f.id = p.rfq_id
  UNION ALL
  SELECT 'committeeReview', rv.id, f.requisition_id
    FROM rfq_committee_reviews rv JOIN rfqs f ON f.id = rv.rfq_id
)`;

const SOURCES = [
  {
    key: 'requisition',
    idColumn: 'r.id',
    dateColumn: 'r.created_at',
    roles: ['admin', 'procurement', 'approver', 'supervisor', 'requestor', 'finance'],
    scope: requisitionScope,
    select: `
      SELECT 'requisition' AS sourceKey, r.id AS recordId,
        r.reference AS reference,
        COALESCE(NULLIF(r.title, ''), 'Purchase requisition') AS title,
        'Procurement Requests' AS category,
        'Purchase Requisition' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        r.created_at AS createdAt,
        r.status AS status,
        LEFT(CONCAT(COALESCE(r.request_type, ''),
          CASE WHEN r.request_type IS NULL THEN '' ELSE ' · ' END,
          COALESCE(r.justification, '')), 500) AS summary,
        NULL AS amount
      FROM requisitions r
      JOIN users u ON u.id = r.requester_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'storeRequest',
    idColumn: 'sr.id',
    dateColumn: 'sr.created_at',
    roles: ['admin', 'storekeeper'],
    scope: all,
    select: `
      SELECT 'storeRequest' AS sourceKey, sr.id AS recordId,
        sr.reference AS reference,
        COALESCE(NULLIF(sr.purpose, ''), 'Store request') AS title,
        'Other Documents' AS category,
        'Store Request' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        sr.department_id AS departmentId,
        sr.requisition_id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        sr.created_at AS createdAt,
        sr.status AS status,
        LEFT(COALESCE(sr.purpose, ''), 500) AS summary,
        NULL AS amount
      FROM store_requests sr
      JOIN users u ON u.id = sr.requester_id
      LEFT JOIN departments d ON d.id = sr.department_id
      WHERE {{scope}}`
  },
  {
    key: 'rfq',
    idColumn: 'f.id',
    dateColumn: 'f.created_at',
    roles: ['admin', 'procurement', 'committee', 'finance'],
    scope: all,
    select: `
      SELECT 'rfq' AS sourceKey, f.id AS recordId,
        f.reference AS reference,
        CONCAT('Request for quotation · ', r.reference) AS title,
        'RFQs' AS category,
        'Request for Quotation' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        f.created_at AS createdAt,
        f.status AS status,
        LEFT(COALESCE(f.message, f.instructions, ''), 500) AS summary,
        NULL AS amount
      FROM rfqs f
      JOIN requisitions r ON r.id = f.requisition_id
      JOIN users u ON u.id = f.created_by
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'quotation',
    idColumn: 'q.id',
    dateColumn: 'q.created_at',
    roles: ['admin', 'procurement', 'committee', 'finance'],
    scope: all,
    select: `
      SELECT 'quotation' AS sourceKey, q.id AS recordId,
        CONCAT(f.reference, '/Q/', q.id) AS reference,
        CONCAT('Supplier quotation · ', s.name) AS title,
        'Supplier Quotations' AS category,
        'RFQ Quotation' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(s.name, 'Supplier') AS createdBy,
        q.created_at AS createdAt,
        CASE WHEN q.submitted_at IS NULL THEN 'Pending' ELSE 'Submitted' END AS status,
        LEFT(COALESCE(q.notes, ''), 500) AS summary,
        q.amount AS amount
      FROM quotations q
      JOIN suppliers s ON s.id = q.supplier_id
      JOIN rfqs f ON f.id = q.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'pricingRequest',
    idColumn: 'req.id',
    dateColumn: 'req.created_at',
    roles: ['admin', 'procurement', 'committee', 'finance'],
    scope: all,
    select: `
      SELECT 'pricingRequest' AS sourceKey, req.id AS recordId,
        req.reference AS reference,
        CONCAT('Supplier pricing request · ', req.po_reference) AS title,
        'Supplier Quotations' AS category,
        'Supplier Pricing Request' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        req.created_at AS createdAt,
        req.status AS status,
        LEFT(COALESCE(req.message, ''), 500) AS summary,
        NULL AS amount
      FROM purchase_order_pricing_requests req
      LEFT JOIN requisitions r ON r.id = req.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN users u ON u.id = req.created_by
      WHERE {{scope}}`
  },
  {
    key: 'pricingResponse',
    idColumn: 'res.id',
    dateColumn: 'res.created_at',
    roles: ['admin', 'procurement', 'committee', 'finance'],
    scope: all,
    select: `
      SELECT 'pricingResponse' AS sourceKey, res.id AS recordId,
        CONCAT(req.reference, '/R/', res.id) AS reference,
        CONCAT('Supplier pricing response · ', res.supplier_name) AS title,
        'Supplier Quotations' AS category,
        'Supplier Pricing Response' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(res.supplier_name, 'Supplier') AS createdBy,
        res.created_at AS createdAt,
        res.status AS status,
        LEFT(COALESCE(res.comments, res.technical_remarks, ''), 500) AS summary,
        res.total AS amount
      FROM purchase_order_pricing_responses res
      JOIN purchase_order_pricing_requests req ON req.id = res.request_id
      LEFT JOIN requisitions r ON r.id = req.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'purchaseOrder',
    idColumn: 'p.id',
    dateColumn: 'p.created_at',
    roles: ['admin', 'procurement', 'finance'],
    scope: all,
    select: `
      SELECT 'purchaseOrder' AS sourceKey, p.id AS recordId,
        p.reference AS reference,
        CONCAT('Purchase order · ', s.name) AS title,
        'Purchase Orders' AS category,
        'Purchase Order' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        p.created_at AS createdAt,
        p.status AS status,
        LEFT(COALESCE(p.type, ''), 500) AS summary,
        p.total AS amount
      FROM purchase_orders p
      JOIN suppliers s ON s.id = p.supplier_id
      JOIN users u ON u.id = p.created_by
      JOIN rfqs f ON f.id = p.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'goodsReceipt',
    idColumn: 'g.id',
    dateColumn: 'g.received_at',
    roles: ['admin', 'procurement', 'storekeeper', 'finance'],
    scope: all,
    select: `
      SELECT 'goodsReceipt' AS sourceKey, g.id AS recordId,
        g.reference AS reference,
        CONCAT('Goods received note · ', COALESCE(g.source, 'Delivery')) AS title,
        'Goods Received Notes' AS category,
        'Goods Received Note' AS documentType,
        COALESCE(receiving_department.name,
          CASE WHEN g.receiving_department IS NULL THEN d.name END, 'Unassigned') AS department,
        COALESCE(receiving_department.id,
          CASE WHEN g.receiving_department IS NULL THEN r.department_id END) AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(g.received_by_name, u.name, 'System') AS createdBy,
        g.received_at AS createdAt,
        COALESCE(g.receipt_method, 'supplier_grn') AS status,
        LEFT(COALESCE(g.comments, ''), 500) AS summary,
        NULL AS amount
      FROM goods_receipts g
      LEFT JOIN users u ON u.id = g.received_by
      LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
      LEFT JOIN rfqs f ON f.id = p.rfq_id
      LEFT JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN departments receiving_department
        ON BINARY receiving_department.name = BINARY g.receiving_department
      WHERE {{scope}}`
  },
  {
    key: 'invoice',
    idColumn: 'i.id',
    dateColumn: 'i.created_at',
    roles: ['admin', 'finance', 'procurement'],
    scope: all,
    select: `
      SELECT 'invoice' AS sourceKey, i.id AS recordId,
        i.reference AS reference,
        CONCAT('Invoice · ', s.name) AS title,
        'Payment Documents' AS category,
        'Invoice' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        i.created_at AS createdAt,
        i.status AS status,
        LEFT(COALESCE(p.reference, ''), 500) AS summary,
        i.amount AS amount
      FROM invoices i
      JOIN purchase_orders p ON p.id = i.purchase_order_id
      JOIN suppliers s ON s.id = p.supplier_id
      JOIN users u ON u.id = i.submitted_by
      JOIN rfqs f ON f.id = p.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'paymentRequest',
    idColumn: 'pr.id',
    dateColumn: 'pr.created_at',
    roles: ['admin', 'finance', 'approver', 'petty_cash'],
    scope: paymentRequestScope,
    select: `
      SELECT 'paymentRequest' AS sourceKey, pr.id AS recordId,
        pr.reference AS reference,
        COALESCE(NULLIF(pr.title, ''), 'Payment request') AS title,
        'Payment Documents' AS category,
        'Payment Request' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        pr.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(requester.name, 'System') AS createdBy,
        pr.created_at AS createdAt,
        pr.status AS status,
        LEFT(COALESCE(pr.purpose, ''), 500) AS summary,
        pr.amount AS amount
      FROM payment_requests pr
      JOIN requisitions r ON r.id = pr.requisition_id
      LEFT JOIN departments d ON d.id = pr.department_id
      LEFT JOIN users requester ON requester.id = pr.requester_id
      WHERE {{scope}}`
  },
  {
    key: 'pettyInstruction',
    idColumn: 'i.id',
    dateColumn: 'i.created_at',
    roles: ['admin', 'petty_cash', 'approver'],
    scope: pettyInstructionScope,
    select: `
      SELECT 'pettyInstruction' AS sourceKey, i.id AS recordId,
        i.reference AS reference,
        'Petty Cash instruction' AS title,
        'Petty Cash Documents' AS category,
        'Petty Cash Instruction' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        i.department_id AS departmentId,
        i.requisition_id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        i.created_at AS createdAt,
        i.status AS status,
        LEFT(COALESCE(i.purpose, ''), 500) AS summary,
        i.amount AS amount
      FROM petty_cash_instructions i
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN users u ON u.id = i.forwarded_by
      WHERE {{scope}}`
  },
  {
    key: 'pettyPayment',
    idColumn: 'pp.id',
    dateColumn: 'pp.created_at',
    roles: ['admin', 'petty_cash'],
    scope: (user) => (hasRole(user, 'admin') ? all() : {
      sql: `EXISTS (SELECT 1 FROM petty_cash_instructions pci
        WHERE pci.id = pp.instruction_id AND pci.assigned_to = ?)`,
      params: [user.id]
    }),
    select: `
      SELECT 'pettyPayment' AS sourceKey, pp.id AS recordId,
        COALESCE(NULLIF(pp.payment_reference, ''), CONCAT('PAY-', pp.id)) AS reference,
        CONCAT('Petty Cash payment · ', COALESCE(i.reference, pp.id)) AS title,
        'Petty Cash Documents' AS category,
        'Petty Cash Payment' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        i.department_id AS departmentId,
        i.requisition_id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        pp.created_at AS createdAt,
        'Paid' AS status,
        LEFT(COALESCE(pp.remarks, pp.purpose, ''), 500) AS summary,
        pp.amount AS amount
      FROM petty_cash_payments pp
      LEFT JOIN petty_cash_instructions i ON i.id = pp.instruction_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN users u ON u.id = pp.paid_by
      WHERE {{scope}}`
  },
  {
    key: 'stockMovement',
    idColumn: 'im.id',
    dateColumn: 'im.created_at',
    roles: ['admin', 'procurement', 'storekeeper', 'supervisor', 'requestor'],
    scope: stockMovementScope,
    select: `
      SELECT 'stockMovement' AS sourceKey, im.id AS recordId,
        COALESCE(NULLIF(im.reference_no, ''), CONCAT('MOV-', im.id)) AS reference,
        CONCAT(im.movement_type, ' · ', i.name) AS title,
        CASE WHEN im.direction = 'In' THEN 'Stock In Documents' ELSE 'Stock Out Documents' END AS category,
        CASE WHEN im.direction = 'In' THEN 'Stock In Document' ELSE 'Stock Out Document' END AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        im.department_id AS departmentId,
        NULL AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(u.name, im.received_by, 'System') AS createdBy,
        im.created_at AS createdAt,
        im.movement_type AS status,
        LEFT(COALESCE(im.description, im.source, ''), 500) AS summary,
        NULL AS amount
      FROM inventory_movements im
      JOIN items i ON i.id = im.item_id
      LEFT JOIN departments d ON d.id = im.department_id
      LEFT JOIN users u ON u.id = im.user_id
      WHERE {{scope}}`
  },
  {
    key: 'purchaseOrderApproval',
    idColumn: 'par.id',
    dateColumn: 'par.created_at',
    roles: ['admin', 'procurement', 'approver', 'finance'],
    scope: all,
    select: `
      SELECT 'purchaseOrderApproval' AS sourceKey, par.id AS recordId,
        par.po_reference AS reference,
        CONCAT('Purchase order approval · ', par.recipient_name) AS title,
        'Approval Documents' AS category,
        'Purchase Order Approval' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(par.sender_name, 'System') AS createdBy,
        par.created_at AS createdAt,
        par.status AS status,
        LEFT(COALESCE(par.message, ''), 500) AS summary,
        par.total AS amount
      FROM purchase_order_approval_requests par
      JOIN purchase_orders p ON p.id = par.purchase_order_id
      JOIN rfqs f ON f.id = p.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'committeeReview',
    idColumn: 'rv.id',
    dateColumn: 'rv.created_at',
    roles: ['admin', 'procurement', 'committee', 'finance'],
    scope: all,
    select: `
      SELECT 'committeeReview' AS sourceKey, rv.id AS recordId,
        CONCAT('CR-', rv.id) AS reference,
        CONCAT('Committee review · ', f.reference) AS title,
        'Approval Documents' AS category,
        'Committee Review' AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        r.department_id AS departmentId,
        r.id AS rootRequisitionId,
        NULL AS relatedSourceKey,
        NULL AS relatedRecordId,
        COALESCE(rv.recipient_name, 'Committee') AS createdBy,
        rv.created_at AS createdAt,
        rv.status AS status,
        LEFT(COALESCE(rv.reason, ''), 500) AS summary,
        NULL AS amount
      FROM rfq_committee_reviews rv
      JOIN rfqs f ON f.id = rv.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE {{scope}}`
  },
  {
    key: 'archivedDocument',
    idColumn: 'ad.id',
    dateColumn: 'COALESCE(ad.document_date, ad.archived_at)',
    roles: ['admin', 'procurement', 'approver', 'supervisor', 'requestor',
      'storekeeper', 'finance', 'petty_cash', 'committee'],
    scope: all,
    select: `
      SELECT 'archivedDocument' AS sourceKey, ad.id AS recordId,
        ad.reference AS reference,
        ad.title AS title,
        ad.document_type AS category,
        ad.document_type AS documentType,
        COALESCE(d.name, 'Unassigned') AS department,
        ad.department_id AS departmentId,
        NULL AS rootRequisitionId,
        ad.related_source_key AS relatedSourceKey,
        ad.related_record_id AS relatedRecordId,
        COALESCE(u.name, 'System') AS createdBy,
        CAST(COALESCE(ad.document_date, ad.archived_at) AS DATETIME) AS createdAt,
        ad.status AS status,
        LEFT(COALESCE(ad.justification, ad.description, ''), 500) AS summary,
        NULL AS amount
      FROM archived_documents ad
      LEFT JOIN departments d ON d.id = ad.department_id
      LEFT JOIN users u ON u.id = ad.archived_by
      WHERE {{scope}}`
  }
];

function sourceForUser(source, user) {
  if (canReadEntireArchive(user)) return { ...source, scope: all() };
  const roles = rolesOf(user);
  if (roles.has('finance') && !roles.has('admin') && !roles.has('procurement')
    && ['requisition', 'rfq', 'quotation', 'goodsReceipt', 'purchaseOrderApproval', 'committeeReview'].includes(source.key)) {
    return { ...source, scope: { sql: 'r.finance_forwarded_at IS NOT NULL', params: [] } };
  }
  if (!source.roles.some((role) => roles.has(role))) return null;
  const scope = source.scope(user);
  if (!scope) return null;
  return { ...source, scope };
}

export function visibleArchiveSources(user) {
  return SOURCES.map((source) => sourceForUser(source, user)).filter(Boolean);
}

function departmentFilter(value) {
  if (value === undefined || value === null || value === '') {
    return { specified: false, id: null };
  }
  if (String(value) === 'unassigned') return { specified: true, id: null };
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { specified: true, id };
}

function departmentWhere(filter, column = 'departmentId') {
  if (!filter.specified) return { sql: '', params: [] };
  if (filter.id === null) return { sql: ` WHERE ${column} IS NULL`, params: [] };
  return { sql: ` WHERE ${column} = ?`, params: [filter.id] };
}

function unionSql(sources, range = null) {
  const params = [];
  const branches = sources.map((source) => {
    let scope = source.scope.sql;
    params.push(...source.scope.params);
    if (range) {
      scope = `(${scope}) AND ${source.dateColumn} >= ? AND ${source.dateColumn} < ?`;
      params.push(range.start, range.end);
    }
    return source.select.replace('{{scope}}', scope);
  });
  return { sql: branches.join('\nUNION ALL\n'), params };
}

function monthRange(year, month) {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  const format = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
  return { start: format(start), end: format(end) };
}

function dayRange(year, month, day) {
  const start = new Date(Date.UTC(year, month - 1, day));
  const end = new Date(Date.UTC(year, month - 1, day + 1));
  const format = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
  return { start: format(start), end: format(end) };
}

function calendarWeekRange(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  first.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  const last = new Date(Date.UTC(year, month, 0));
  last.setUTCDate(last.getUTCDate() + ((7 - last.getUTCDay()) % 7));
  const end = new Date(last);
  end.setUTCDate(end.getUTCDate() + 1);
  const format = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
  return {
    start: format(first),
    end: format(end),
    firstDate: first.toISOString().slice(0, 10),
    lastDate: last.toISOString().slice(0, 10)
  };
}

function yearRange(year) {
  return { start: `${year}-01-01 00:00:00`, end: `${year + 1}-01-01 00:00:00` };
}

// Build a UNION that filters one source by its record id. The id placeholder is
// appended after that source's own scope parameters.
function unionForRecord(source, user, recordId) {
  const scopeSql = `(${source.scope.sql}) AND ${source.idColumn} = ?`;
  return {
    sql: source.select.replace('{{scope}}', scopeSql),
    params: [...source.scope.params, recordId]
  };
}

function yearValue(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1900 && year <= 9999 ? year : null;
}

function monthValue(value) {
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
}

function dayValue(value, year, month) {
  const day = Number(value);
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? day : null;
}

const ARCHIVE_DESTINATIONS = ['Finance', 'Procurement'];
const ARCHIVE_DESTINATION_SQL = `CASE
  WHEN destination_requisition.finance_forwarded_at IS NOT NULL
    OR (destination_requisition.hod_decision = 'Approved'
      AND destination_requisition.hod_destination = 'Finance'
      AND destination_requisition.hod_id IS NOT NULL) THEN 'Finance'
  WHEN (destination_requisition.forwarded_by_supervisor IS NOT NULL
      AND destination_requisition.forwarded_at IS NOT NULL)
    OR (destination_requisition.hod_decision = 'Approved'
      AND destination_requisition.hod_destination = 'Procurement'
      AND destination_requisition.hod_id IS NOT NULL) THEN 'Procurement'
  ELSE NULL
END`;

function unionWithDestinationSql(union) {
  return `SELECT archive_documents.*, ${ARCHIVE_DESTINATION_SQL} AS archiveDestination
    FROM (${union.sql}) archive_documents
    LEFT JOIN ${ARCHIVED_DOCUMENT_REQUISITION_LINKS} linked_requisition
      ON archive_documents.sourceKey = 'archivedDocument'
      AND linked_requisition.sourceKey = archive_documents.relatedSourceKey
      AND linked_requisition.recordId = archive_documents.relatedRecordId
    LEFT JOIN requisitions destination_requisition
      ON destination_requisition.id = COALESCE(
        linked_requisition.requisitionId, archive_documents.rootRequisitionId
      )`;
}

function destinationValue(value) {
  return ARCHIVE_DESTINATIONS.includes(value) ? value : null;
}

export async function archiveDepartments(user) {
  const [registeredDepartments] = await pool.query(
    'SELECT id, name FROM departments ORDER BY name, id'
  );
  const sources = visibleArchiveSources(user);
  const documentCounts = new Map();
  if (sources.length) {
    const union = unionSql(sources);
    const [countRows] = await pool.query(
      `SELECT departmentId,
          COUNT(DISTINCT CONCAT(sourceKey, ':', recordId)) AS total
         FROM (${union.sql}) archive_documents
        GROUP BY departmentId`,
      union.params
    );
    for (const row of countRows) {
      documentCounts.set(row.departmentId === null ? null : Number(row.departmentId), Number(row.total) || 0);
    }
  }

  const departments = registeredDepartments.map((row) => ({
    id: Number(row.id),
    name: row.name,
    total: documentCounts.get(Number(row.id)) || 0
  }));
  const unassignedCount = documentCounts.get(null) || 0;
  if (unassignedCount) departments.push({ id: 'unassigned', name: 'Unassigned', total: unassignedCount });
  return departments;
}

export async function archiveYears(user, departmentIdInput) {
  const department = departmentFilter(departmentIdInput);
  if (!department) return null;
  const sources = visibleArchiveSources(user);
  const currentYear = new Date().getUTCFullYear();
  const years = new Map([[currentYear, {
    year: currentYear,
    total: 0,
    monthsWithDocuments: 0,
    current: true,
    registered: false
  }]]);
  if (hasRole(user, 'admin')) {
    const [registryRows] = await pool.query(
      'SELECT year, created_at AS createdAt, created_by AS createdBy FROM document_archive_years ORDER BY year DESC'
    );
    for (const row of registryRows) years.set(Number(row.year), {
      year: Number(row.year),
      total: 0,
      monthsWithDocuments: 0,
      current: Number(row.year) === currentYear,
      registered: true,
      createdAt: row.createdAt
    });
  }
  if (sources.length) {
    const union = unionSql(sources);
    const filter = departmentWhere(department);
    const [rows] = await pool.query(
      `SELECT YEAR(createdAt) AS archiveYear,
          COUNT(DISTINCT CONCAT(sourceKey, ':', recordId)) AS total,
          COUNT(DISTINCT MONTH(createdAt)) AS monthsWithDocuments
         FROM (${union.sql}) archive_documents${filter.sql}
        GROUP BY YEAR(createdAt)
        ORDER BY archiveYear DESC`,
      [...union.params, ...filter.params]
    );
    for (const row of rows) {
      const year = Number(row.archiveYear);
      years.set(year, {
        ...(years.get(year) || { year, registered: false }),
        year,
        total: Number(row.total) || 0,
        monthsWithDocuments: Number(row.monthsWithDocuments) || 0,
        current: year === currentYear
      });
    }
  }
  return [...years.values()].sort((left, right) => right.year - left.year);
}

export async function archiveMonths(user, yearInput, departmentIdInput) {
  const year = yearValue(yearInput);
  const department = departmentFilter(departmentIdInput);
  if (!year || !department) return null;
  const sources = visibleArchiveSources(user);
  const counts = new Map();
  if (sources.length) {
    const union = unionSql(sources, yearRange(year));
    const filter = departmentWhere(department);
    const [rows] = await pool.query(
      `SELECT MONTH(createdAt) AS archiveMonth,
          COUNT(DISTINCT CONCAT(sourceKey, ':', recordId)) AS total
         FROM (${union.sql}) archive_documents${filter.sql}
        GROUP BY MONTH(createdAt)
        ORDER BY archiveMonth`,
      [...union.params, ...filter.params]
    );
    for (const row of rows) counts.set(Number(row.archiveMonth), Number(row.total) || 0);
  }
  const months = MONTH_NAMES.map((name, index) => {
    const month = index + 1;
    return { month, name, year, total: counts.get(month) || 0 };
  });
  return { year, months, total: months.reduce((sum, month) => sum + month.total, 0) };
}

export async function archiveDays(user, yearInput, monthInput, departmentIdInput) {
  const year = yearValue(yearInput);
  const month = monthValue(monthInput);
  const department = departmentFilter(departmentIdInput);
  if (!year || !month || !department) return null;
  const sources = visibleArchiveSources(user);
  const counts = new Map();
  const range = calendarWeekRange(year, month);
  if (sources.length) {
    const union = unionSql(sources, range);
    const filter = departmentWhere(department);
    const [rows] = await pool.query(
      `SELECT YEAR(createdAt) AS archiveYear, MONTH(createdAt) AS archiveMonth,
          DAY(createdAt) AS archiveDay,
          COUNT(DISTINCT CONCAT(sourceKey, ':', recordId)) AS total
         FROM (${union.sql}) archive_documents${filter.sql}
        GROUP BY YEAR(createdAt), MONTH(createdAt), DAY(createdAt)
        ORDER BY archiveYear, archiveMonth, archiveDay`,
      [...union.params, ...filter.params]
    );
    for (const row of rows) {
      const date = `${String(row.archiveYear).padStart(4, '0')}-${String(row.archiveMonth).padStart(2, '0')}-${String(row.archiveDay).padStart(2, '0')}`;
      counts.set(date, Number(row.total) || 0);
    }
  }
  const days = [];
  const cursor = new Date(`${range.firstDate}T00:00:00Z`);
  const last = new Date(`${range.lastDate}T00:00:00Z`);
  while (cursor <= last) {
    const date = cursor.toISOString().slice(0, 10);
    const dayYear = cursor.getUTCFullYear();
    const dayMonth = cursor.getUTCMonth() + 1;
    days.push({
      day: cursor.getUTCDate(),
      date,
      year: dayYear,
      month: dayMonth,
      total: counts.get(date) || 0
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const total = days.reduce((sum, day) => (
    day.year === year && day.month === month ? sum + day.total : sum
  ), 0);
  return { year, month, monthName: MONTH_NAMES[month - 1], days, total };
}

function text(value, limit = 200) {
  return String(value ?? '').trim().slice(0, limit);
}

export async function archiveDestinations(user, yearInput, monthInput, dayInput, departmentIdInput) {
  const year = yearValue(yearInput);
  const month = monthValue(monthInput);
  const day = year && month ? dayValue(dayInput, year, month) : null;
  const departmentSelection = departmentFilter(departmentIdInput);
  if (!year || !month || !day || !departmentSelection?.specified) return null;
  const sources = visibleArchiveSources(user);
  const totals = new Map(ARCHIVE_DESTINATIONS.map((destination) => [destination, 0]));
  if (sources.length) {
    const union = unionSql(sources, dayRange(year, month, day));
    const department = departmentWhere(departmentSelection, 'departmentId');
    const where = department.sql ? department.sql.replace(/^\s*WHERE\s+/i, '') : '1 = 1';
    const [rows] = await pool.query(
      `SELECT archiveDestination, COUNT(*) AS total
         FROM (${unionWithDestinationSql(union)}) archive_documents
        WHERE ${where} AND archiveDestination IS NOT NULL
        GROUP BY archiveDestination`,
      [...union.params, ...department.params]
    );
    for (const row of rows) {
      if (totals.has(row.archiveDestination)) totals.set(row.archiveDestination, Number(row.total) || 0);
    }
  }
  return {
    year, month, day,
    destinations: ARCHIVE_DESTINATIONS.map((destination) => ({
      destination, total: totals.get(destination)
    }))
  };
}

export async function archiveDocuments(user, yearInput, monthInput, filters = {}) {
  const year = yearValue(yearInput);
  const month = monthValue(monthInput);
  const departmentSelection = departmentFilter(filters.departmentId);
  if (!year || !month || !departmentSelection) return null;
  const requestedDay = filters.day === undefined || filters.day === null || filters.day === '' ? null : filters.day;
  const day = requestedDay === null ? null : dayValue(requestedDay, year, month);
  if (requestedDay !== null && (!day || !departmentSelection.specified)) return null;
  const destination = day ? destinationValue(filters.destination) : null;
  if (day && !destination) return null;
  const sources = visibleArchiveSources(user);
  if (!sources.length) {
    return {
      year, month, day, monthName: MONTH_NAMES[month - 1], documents: [], total: 0,
      destination, page: 1, pageSize: 25,
      filters: { categories: [], departments: [], creators: [], statuses: [] }
    };
  }
  const union = unionSql(sources, day ? dayRange(year, month, day) : monthRange(year, month));
  const archiveSql = destination ? unionWithDestinationSql(union) : union.sql;
  const params = [...union.params];
  const filter = departmentWhere(departmentSelection, 'departmentId');
  const conditions = [filter.sql ? filter.sql.replace(/^\s*WHERE\s+/i, '') : '1 = 1'];
  params.push(...filter.params);
  if (destination) {
    conditions.push('archiveDestination = ?');
    params.push(destination);
  }

  const category = text(filters.category, 80);
  const departmentName = text(filters.department, 180);
  const creator = text(filters.createdBy, 150);
  const status = text(filters.status, 80);
  const search = text(filters.search, 120);
  if (category) { conditions.push('category = ?'); params.push(category); }
  if (departmentName) { conditions.push('department = ?'); params.push(departmentName); }
  if (creator) { conditions.push('createdBy = ?'); params.push(creator); }
  if (status) { conditions.push('status = ?'); params.push(status); }
  if (search) {
    const pattern = `%${search}%`;
    conditions.push('(reference LIKE ? OR title LIKE ? OR documentType LIKE ? OR department LIKE ? OR createdBy LIKE ? OR summary LIKE ?)');
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const pageSize = Math.min(100, Math.max(10, Number(filters.pageSize) || 25));
  const page = Math.max(1, Number(filters.page) || 1);
  const offset = (page - 1) * pageSize;
  const where = conditions.join(' AND ');
  const baseWhere = conditions.slice(0, destination ? 2 : 1).join(' AND ');
  const baseParams = params.slice(0, union.params.length + filter.params.length + (destination ? 1 : 0));

  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM (${archiveSql}) archive_documents WHERE ${where}`,
    params
  );
  const [documents] = await pool.query(
    `SELECT sourceKey, recordId, reference, title, category, documentType,
        department, createdBy, createdAt, status, summary, amount
       FROM (${archiveSql}) archive_documents
      WHERE ${where}
      ORDER BY createdAt DESC, sourceKey, recordId DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const [categoryRows, departmentRows, creatorRows, statusRows] = await Promise.all([
    pool.query(`SELECT DISTINCT category FROM (${archiveSql}) archive_documents WHERE ${baseWhere}`, baseParams),
    pool.query(`SELECT DISTINCT department FROM (${archiveSql}) archive_documents WHERE ${baseWhere}`, baseParams),
    pool.query(`SELECT DISTINCT createdBy FROM (${archiveSql}) archive_documents WHERE ${baseWhere}`, baseParams),
    pool.query(`SELECT DISTINCT status FROM (${archiveSql}) archive_documents WHERE ${baseWhere}`, baseParams)
  ]);
  const distinct = (result, key) => (result[0] || []).map((row) => row[key]).filter((value) => value !== null && value !== '');

  return {
    year,
    month,
    day,
    destination,
    monthName: MONTH_NAMES[month - 1],
    documents: documents.map((row) => ({
      ...row,
      recordId: Number(row.recordId),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt
    })),
    total: Number(countRow?.total) || 0,
    page,
    pageSize,
    filters: {
      categories: distinct(categoryRows, 'category'),
      departments: distinct(departmentRows, 'department'),
      creators: distinct(creatorRows, 'createdBy'),
      statuses: distinct(statusRows, 'status')
    }
  };
}

function archiveDocumentModel(row) {
  const created = row.createdAt ? new Date(row.createdAt) : null;
  const dateText = created && !Number.isNaN(created.getTime())
    ? created.toISOString().slice(0, 16).replace('T', ' ') : '';
  return {
    type: row.sourceKey,
    title: String(row.documentType || 'BUSINESS DOCUMENT').toUpperCase(),
    subtitle: row.title || '',
    reference: row.reference || '',
    status: row.status || '',
    date: row.createdAt,
    meta: [
      { label: 'Document reference', value: row.reference || '—' },
      { label: 'Document type', value: row.documentType || '—' },
      { label: 'Category', value: row.category || '—' },
      { label: 'Department', value: row.department || '—' },
      { label: 'Created by', value: row.createdBy || '—' },
      { label: 'Creation date', value: dateText || '—' },
      { label: 'Status', value: row.status || '—' }
    ],
    fields: [],
    columns: [],
    rows: [],
    totals: Number(row.amount) ? [{ label: 'Recorded amount', value: Number(row.amount).toFixed(2) }] : [],
    notes: row.summary || '',
    notesLabel: 'Summary',
    signatures: [
      { label: 'Prepared by', name: row.createdBy || '', date: dateText },
      { label: 'Archived / reviewed by', name: row.department ? `${row.department} records office` : 'Records office', date: dateText }
    ],
    footerNote: `Archived by creation date: ${dateText || 'unknown'}`
  };
}

function itemQueryFor(sourceKey, recordId) {
  switch (sourceKey) {
    case 'requisition':
      return {
        sql: `SELECT item_name AS Item, COALESCE(description, '') AS Description,
            quantity AS Quantity, unit AS Unit, COALESCE(remarks, '') AS Remarks
          FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
        params: [recordId]
      };
    case 'storeRequest':
      return {
        sql: `SELECT COALESCE(i.name, sri.requested_item_name) AS Item, sri.quantity AS Requested,
            sri.issued_quantity AS Issued, COALESCE(i.unit, sri.requested_unit) AS Unit
          FROM store_request_items sri LEFT JOIN items i ON i.id = sri.item_id
          WHERE sri.store_request_id = ? ORDER BY sri.id`,
        params: [recordId]
      };
    case 'rfq':
      return {
        sql: `SELECT s.name AS Supplier, COALESCE(s.email, '') AS Email,
            COALESCE(q.amount, 0) AS Amount, COALESCE(q.delivery_days, 0) AS 'Delivery days'
          FROM rfq_suppliers fs JOIN suppliers s ON s.id = fs.supplier_id
          LEFT JOIN quotations q ON q.rfq_id = fs.rfq_id AND q.supplier_id = s.id
          WHERE fs.rfq_id = ? ORDER BY s.name`,
        params: [recordId]
      };
    case 'quotation':
      return {
        sql: `SELECT item_name AS Item, COALESCE(description, '') AS Description, quantity AS Quantity,
            unit AS Unit, unit_price AS 'Unit price', line_total AS 'Line total'
          FROM quotation_items WHERE quotation_id = ? ORDER BY id`,
        params: [recordId]
      };
    case 'purchaseOrder':
      return {
        sql: `SELECT item_name AS Item, COALESCE(description, '') AS Description, quantity AS Quantity,
            unit AS Unit, unit_price AS 'Unit price', line_total AS 'Line total'
          FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`,
        params: [recordId]
      };
    case 'pricingResponse':
      return {
        sql: `SELECT item_name AS Item, quantity AS Quantity, unit AS Unit,
            unit_price AS 'Unit price', line_total AS 'Line total'
          FROM purchase_order_pricing_response_items WHERE response_id = ? ORDER BY item_no, id`,
        params: [recordId]
      };
    case 'goodsReceipt':
      return {
        sql: `SELECT i.name AS Item, gi.quantity AS Quantity, i.unit AS Unit,
            COALESCE(gi.comment, '') AS Comment
          FROM goods_receipt_items gi JOIN items i ON i.id = gi.item_id
          WHERE gi.goods_receipt_id = ? ORDER BY gi.id`,
        params: [recordId]
      };
    case 'paymentRequest':
      return {
        sql: `SELECT action AS Action, COALESCE(comments, '') AS Comments, new_status AS Status,
            created_at AS Timestamp FROM payment_activity
          WHERE payment_request_id = ? ORDER BY created_at, id`,
        params: [recordId]
      };
    case 'pettyInstruction':
      return {
        sql: `SELECT payment_date AS Date, COALESCE(payment_reference, '') AS Reference,
            COALESCE(recipient_name, '') AS Recipient, amount AS Amount
          FROM petty_cash_payments WHERE instruction_id = ? ORDER BY payment_date, id`,
        params: [recordId]
      };
    case 'stockMovement':
      return {
        sql: `SELECT i.name AS Item, i.sku AS SKU, im.quantity AS Quantity, i.unit AS Unit,
            im.balance_after AS 'Balance after', COALESCE(im.source, '') AS Source,
            COALESCE(im.description, '') AS Description
          FROM inventory_movements im JOIN items i ON i.id = im.item_id
          WHERE im.id = ?`,
        params: [recordId]
      };
    case 'committeeReview':
      return {
        sql: `SELECT s.name AS Supplier, decision AS Decision, COALESCE(reason, '') AS Reason,
            COALESCE(responder_name, '') AS Responder, decided_at AS 'Decided at'
          FROM rfq_committee_decisions d JOIN suppliers s ON s.id = d.supplier_id
          WHERE d.review_id = ? ORDER BY d.id`,
        params: [recordId]
      };
    case 'purchaseOrderApproval':
      return {
        sql: `SELECT po_reference AS 'Purchase order', total AS Amount, status AS Status,
            recipient_name AS Recipient, sent_at AS Sent, COALESCE(decision_comment, '') AS Comment
          FROM purchase_order_approval_requests WHERE id = ?`,
        params: [recordId]
      };
    case 'invoice':
      return {
        sql: `SELECT p.reference AS 'Purchase order', i.amount AS Amount, i.status AS Status,
            i.invoice_date AS 'Invoice date', i.due_date AS 'Due date'
          FROM invoices i JOIN purchase_orders p ON p.id = i.purchase_order_id WHERE i.id = ?`,
        params: [recordId]
      };
    default:
      return null;
  }
}

function activityQueryFor(sourceKey, recordId) {
  if (sourceKey === 'requisition') {
    return {
      sql: `SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
          a.created_at AS Timestamp, COALESCE(a.previous_status, '') AS 'Previous status',
          COALESCE(a.new_status, '') AS 'New status'
        FROM requisition_activity a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.requisition_id = ? ORDER BY a.created_at, a.id`,
      params: [recordId]
    };
  }
  if (sourceKey === 'paymentRequest' || sourceKey === 'pettyInstruction') {
    return {
      sql: `SELECT action AS Action, COALESCE(u.name, 'System') AS Actor, a.created_at AS Timestamp,
          COALESCE(a.previous_status, '') AS 'Previous status', COALESCE(a.new_status, '') AS 'New status'
        FROM payment_activity a LEFT JOIN users u ON u.id = a.user_id
        WHERE ${sourceKey === 'paymentRequest' ? 'a.payment_request_id' : 'a.instruction_id'} = ?
        ORDER BY a.created_at, a.id`,
      params: [recordId]
    };
  }
  return null;
}

async function queryRows(query) {
  if (!query) return [];
  const [rows] = await pool.execute(query.sql, query.params);
  return rows;
}

export async function archiveDocument(user, sourceKey, recordIdInput, departmentIdInput) {
  const recordId = Number(recordIdInput);
  if (!Number.isSafeInteger(recordId) || recordId <= 0) return null;
  const department = departmentFilter(departmentIdInput);
  if (!department) return null;
  const source = SOURCES.find((entry) => entry.key === sourceKey);
  if (!source) return null;
  const accessible = sourceForUser(source, user);
  if (!accessible) return null;

  const recordQuery = unionForRecord(accessible, user, recordId);
  const filter = departmentWhere(department);
  const [rows] = await pool.query(
    filter.sql
      ? `SELECT * FROM (${recordQuery.sql}) archive_document${filter.sql}`
      : recordQuery.sql,
    [...recordQuery.params, ...filter.params]
  );
  const row = rows[0];
  if (!row) return null;

  const [items, activity] = await Promise.all([
    queryRows(itemQueryFor(sourceKey, recordId)),
    queryRows(activityQueryFor(sourceKey, recordId))
  ]);
  const model = archiveDocumentModel(row);
  if (items.length) {
    const columns = Object.keys(items[0]).map((key, index) => ({
      key,
      label: key,
      weight: index === 0 ? 3 : 1,
      align: /amount|total|price|quantity|balance/i.test(key) ? 'right' : 'left'
    }));
    model.columns = columns;
    model.rows = items;
  }

  let attachments = [];
  let related = null;
  if (sourceKey === 'archivedDocument') {
    const [[entry]] = await pool.execute(
      `SELECT ad.*, d.name AS departmentName, u.name AS archivedByName
         FROM archived_documents ad
         LEFT JOIN departments d ON d.id = ad.department_id
         LEFT JOIN users u ON u.id = ad.archived_by
        WHERE ad.id = ? LIMIT 1`,
      [recordId]
    );
    if (entry) {
      const metadata = parseMetadataObject(entry.metadata);
      const stamped = (value) => value
        ? (value instanceof Date ? value.toISOString().slice(0, 16).replace('T', ' ') : String(value).slice(0, 16).replace('T', ' '))
        : '';
      model.fields = Object.entries(metadata)
        .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
        .map(([key, value]) => ({ label: ARCHIVE_METADATA_LABELS[key] || key, value }));
      if (entry.related_reference) {
        model.fields.push({ label: 'Linked Procurement Record', value: entry.related_reference });
      }
      model.notes = entry.justification || entry.description || '';
      model.notesLabel = entry.justification ? 'Reason / justification' : 'Description';
      model.signatures = [
        { label: 'Prepared by', name: metadata.preparedBy || entry.archivedByName || '', date: metadata.recommendationDate || '' },
        { label: 'Archived by', name: entry.archivedByName || '', date: stamped(entry.archived_at) }
      ];
      related = entry.related_source_key && entry.related_record_id ? {
        sourceKey: entry.related_source_key,
        recordId: Number(entry.related_record_id),
        reference: entry.related_reference || ''
      } : null;
    }
    const [files] = await pool.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize,
          created_at AS createdAt
         FROM archived_document_attachments
        WHERE archived_document_id = ? ORDER BY id`,
      [recordId]
    );
    attachments = files.map((file) => ({
      ...file, id: Number(file.id), fileSize: Number(file.fileSize) || 0
    }));
    if (attachments.length) {
      model.columns = [
        { key: 'fileName', label: 'Attachment', weight: 2.4 },
        { key: 'mimeType', label: 'File type', weight: 1.2 },
        {
          key: 'fileSize', label: 'Size', weight: 0.7, align: 'right',
          render: (file) => `${Math.max(1, Math.round((Number(file.fileSize) || 0) / 1024))} KB`
        }
      ];
      model.rows = attachments;
    }
  }
  return {
    document: {
      sourceKey,
      recordId,
      reference: row.reference,
      title: row.title,
      category: row.category,
      documentType: row.documentType,
      department: row.department,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      status: row.status
    },
    official: model,
    activity,
    attachments,
    related,
    download: { available: true, format: 'pdf' }
  };
}

export async function archiveDocumentRecord(user, sourceKey, recordId, departmentIdInput) {
  const result = await archiveDocument(user, sourceKey, recordId, departmentIdInput);
  if (!result) return null;
  const official = result.official;
  return {
    type: 'archive',
    label: official.title,
    reference: official.reference,
    displayReference: official.reference,
    row: {
      status: official.status,
      createdAt: official.date,
      submittedAt: official.date
    },
    meta: official.meta,
    items: official.rows,
    activity: result.activity,
    notes: official.notes
  };
}

export async function archiveSelection(
  user, yearInput, monthInput = null, dayInput = null, departmentIdInput, destinationInput = null
) {
  const year = yearValue(yearInput);
  const month = monthInput === null || monthInput === undefined || monthInput === ''
    ? null : monthValue(monthInput);
  const department = departmentFilter(departmentIdInput);
  if (!year || !department
    || (monthInput !== null && monthInput !== undefined && monthInput !== '' && !month)) return null;
  const requestedDay = dayInput === null || dayInput === undefined || dayInput === '' ? null : dayInput;
  const day = requestedDay === null ? null : (month ? dayValue(requestedDay, year, month) : null);
  if (requestedDay !== null && (!day || !department.specified)) return null;
  const destination = day ? destinationValue(destinationInput) : null;
  if (day && !destination) return null;
  const sources = visibleArchiveSources(user);
  if (!sources.length) return { year, month, day, destination, documents: [], total: 0 };
  const union = unionSql(sources,
    day ? dayRange(year, month, day) : month ? monthRange(year, month) : yearRange(year));
  const filter = departmentWhere(department);
  const archiveSql = destination ? unionWithDestinationSql(union) : union.sql;
  const where = [filter.sql ? filter.sql.replace(/^\s*WHERE\s+/i, '') : '1 = 1'];
  const params = [...union.params, ...filter.params];
  if (destination) {
    where.push('archiveDestination = ?');
    params.push(destination);
  }
  const [rows] = await pool.query(
    `SELECT sourceKey, recordId, reference, title, category, documentType,
        department, createdBy, createdAt, status, summary, amount
       FROM (${archiveSql}) archive_documents
      WHERE ${where.join(' AND ')}
      ORDER BY createdAt DESC, sourceKey, recordId DESC`,
    params
  );
  return {
    year,
    month,
    day,
    destination,
    documents: rows.map((row) => ({
      ...row,
      recordId: Number(row.recordId),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt
    })),
    total: rows.length
  };
}

function normalizeArchiveType(value) {
  const type = text(value, 80);
  return ARCHIVE_DOCUMENT_TYPES.includes(type) ? type : null;
}

function parseMetadataObject(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function archiveMetadata(type, raw) {
  const allowed = ARCHIVE_METADATA_FIELDS[type] || [];
  const input = parseMetadataObject(raw);
  const metadata = {};
  for (const key of allowed) {
    const value = text(input[key], 2000);
    if (value) metadata[key] = value;
  }
  for (const key of ARCHIVE_REQUIRED_METADATA[type] || []) {
    if (!metadata[key]) throw archiveError(400, `${ARCHIVE_METADATA_LABELS[key] || key} is required for ${type}.`);
  }
  if (metadata.reason && metadata.reason.length < 10) {
    throw archiveError(400, 'Enter a meaningful recommendation justification of at least 10 characters.');
  }
  return metadata;
}

function parseArchiveAttachments(value) {
  if (!value) return [];
  let attachments = value;
  if (typeof attachments === 'string') {
    try { attachments = JSON.parse(attachments); }
    catch { throw archiveError(400, 'Archive attachments are not valid JSON.'); }
  }
  if (!Array.isArray(attachments)) throw archiveError(400, 'Archive attachments must be a list.');
  if (attachments.length > MAX_ARCHIVE_ATTACHMENTS) {
    throw archiveError(400, `A maximum of ${MAX_ARCHIVE_ATTACHMENTS} archive attachments is supported.`);
  }
  return attachments.map((attachment) => {
    const fileName = text(attachment.fileName || attachment.name, 255);
    const mimeType = text(attachment.mimeType || attachment.type, 150) || 'application/octet-stream';
    const data = String(attachment.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!fileName || !data) throw archiveError(400, 'An archive attachment is missing its file name or contents.');
    if (!ARCHIVE_ALLOWED_MIME_TYPES.has(mimeType)) {
      throw archiveError(400, `Unsupported archive attachment type: ${mimeType}. Upload PDF, DOC, DOCX, XLS, XLSX, JPG, JPEG or PNG.`);
    }
    let buffer;
    try { buffer = Buffer.from(data, 'base64'); }
    catch { throw archiveError(400, 'An archive attachment could not be decoded.'); }
    if (!buffer.length || buffer.length > MAX_ARCHIVE_ATTACHMENT_BYTES) {
      throw archiveError(400, 'Each archive attachment must be smaller than 5 MB.');
    }
    return { fileName, mimeType, buffer };
  });
}

function archiveDate(value) {
  const raw = text(value, 10);
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw archiveError(400, 'Document date must be a valid date.');
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw archiveError(400, 'Document date must be a valid date.');
  }
  return raw;
}

export async function searchLinkableDocuments(user, sourceKeysInput, searchInput = '', limitInput = 25) {
  const requested = Array.isArray(sourceKeysInput)
    ? sourceKeysInput : String(sourceKeysInput || '').split(',');
  const keys = [...new Set(requested.map((key) => String(key || '').trim()).filter(Boolean))];
  const sources = keys
    .map((key) => {
      const source = SOURCES.find((entry) => entry.key === key);
      return source ? sourceForUser(source, user) : null;
    })
    .filter(Boolean);
  if (!sources.length) return [];
  const union = unionSql(sources);
  const search = text(searchInput, 120);
  const limit = Math.min(50, Math.max(1, Number(limitInput) || 25));
  const params = [...union.params];
  let where = '1 = 1';
  if (search) {
    const pattern = `%${search}%`;
    where = '(reference LIKE ? OR title LIKE ? OR department LIKE ? OR documentType LIKE ? OR createdBy LIKE ?)';
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  const [rows] = await pool.query(
    `SELECT sourceKey, recordId, reference, title, category, documentType,
        department, createdBy, createdAt, status, summary, amount
       FROM (${union.sql}) archive_documents
      WHERE ${where}
      ORDER BY createdAt DESC, sourceKey, recordId DESC
      LIMIT ?`,
    [...params, limit]
  );
  return rows.map((row) => ({
    ...row,
    recordId: Number(row.recordId),
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt
  }));
}

// Validates and normalizes one archive submission without touching the
// database, so every document type's rules can be exercised on their own.
// Throws a 400 archiveError describing the first problem found.
export function prepareArchivedDocument(payload = {}) {
  const documentType = normalizeArchiveType(payload.documentType);
  if (!documentType) throw archiveError(400, 'Select a valid Document Type.');
  const title = text(payload.title, 255);
  const reference = text(payload.reference, 190);
  if (!title) throw archiveError(400, 'Document Title is required.');
  if (!reference) throw archiveError(400, 'Document Reference is required.');
  const metadata = archiveMetadata(documentType, payload.metadata);
  return {
    documentType,
    title,
    reference,
    description: text(payload.description, 5000),
    remarks: text(payload.remarks, 2000),
    metadata,
    justification: text(metadata.reason || payload.justification, 5000),
    documentDate: archiveDate(payload.documentDate),
    attachments: parseArchiveAttachments(payload.attachments),
    relatedReference: text(payload.relatedReference, 190)
  };
}

export async function createArchivedDocument(user, payload = {}) {
  const input = prepareArchivedDocument(payload);
  const {
    documentType, title, reference, description, remarks, metadata, justification, documentDate, attachments
  } = input;

  let related = null;
  if (payload.relatedSourceKey && payload.relatedRecordId) {
    const resolved = await resolveArchiveDocuments(user, [{
      sourceKey: payload.relatedSourceKey,
      recordId: payload.relatedRecordId
    }]);
    related = resolved[0] || null;
    if (!related) throw archiveError(403, 'The linked procurement record is not available in your archive scope.');
    if (ONE_ARCHIVE_PER_LINKED_RECORD.has(documentType)) {
      const [[existing]] = await pool.execute(
        `SELECT id, reference FROM archived_documents
          WHERE document_type = ? AND related_source_key = ? AND related_record_id = ? LIMIT 1`,
        [documentType, related.sourceKey, related.recordId]
      );
      if (existing) {
        throw archiveError(409, `${related.reference} is already archived as ${documentType} ${existing.reference}. Open that archive entry instead of creating a duplicate.`);
      }
    }
  }
  const relatedReference = text(related?.reference || input.relatedReference, 190);
  const departmentId = Number(payload.departmentId) > 0
    ? Number(payload.departmentId) : (Number(user.departmentId) || null);

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `INSERT INTO archived_documents
         (document_type, title, reference, description, justification, department_id,
          document_date, related_source_key, related_record_id, related_reference,
          remarks, metadata, archived_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [documentType, title, reference, description || null, justification || null, departmentId,
        documentDate, related?.sourceKey || null, related?.recordId || null, relatedReference || null,
        remarks || null, JSON.stringify(metadata), user.id]
    );
    const archivedId = Number(result.insertId);
    for (const attachment of attachments) {
      await connection.execute(
        `INSERT INTO archived_document_attachments
           (archived_document_id, uploaded_by, file_name, mime_type, file_size, file_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [archivedId, user.id, attachment.fileName, attachment.mimeType,
          attachment.buffer.length, attachment.buffer]
      );
    }
    await writeAudit(connection, user.id, 'document_archived', 'archived_document', archivedId, {
      documentType, reference, documentDate, attachmentCount: attachments.length,
      relatedSourceKey: related?.sourceKey || null, relatedRecordId: related?.recordId || null
    }, { newStatus: 'Archived' });
    await connection.commit();
    return {
      id: archivedId, reference, documentType, documentDate,
      attachmentCount: attachments.length,
      relatedReference: relatedReference || null
    };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw archiveError(409, `An archived ${documentType} with reference ${reference} already exists.`);
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

export async function archivedDocumentAttachment(
  user, documentIdInput, attachmentIdInput, inline = false, departmentIdInput
) {
  const documentId = Number(documentIdInput);
  const attachmentId = Number(attachmentIdInput);
  if (!Number.isSafeInteger(documentId) || documentId <= 0
    || !Number.isSafeInteger(attachmentId) || attachmentId <= 0) return null;
  const department = departmentFilter(departmentIdInput);
  if (!department) return null;
  const resolved = await resolveArchiveDocuments(user, [{ sourceKey: 'archivedDocument', recordId: documentId }]);
  if (!resolved.length) return null;
  if (department.specified && (department.id === null
    ? resolved[0].departmentId !== null
    : Number(resolved[0].departmentId) !== department.id)) return null;
  const [[attachment]] = await pool.execute(
    `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, file_data AS fileData
       FROM archived_document_attachments
      WHERE id = ? AND archived_document_id = ? LIMIT 1`,
    [attachmentId, documentId]
  );
  if (!attachment) return null;
  return { ...attachment, inline };
}

export async function createArchiveYear(user, yearInput) {
  const year = yearValue(yearInput);
  if (!year) throw archiveError(400, 'Enter a valid four-digit archive year.');
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT year FROM document_archive_years WHERE year = ? FOR UPDATE', [year]
    );
    if (existing.length) {
      throw archiveError(409, `The ${year} archive year already exists.`);
    }
    await connection.execute(
      'INSERT INTO document_archive_years (year, created_by) VALUES (?, ?)', [year, user.id]
    );
    await writeAudit(connection, user.id, 'document_archive_year_created',
      'document_archive_year', year, { year }, { newStatus: 'Created' });
    await connection.commit();
    return { year, createdBy: user.id };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    if (error.code === 'ER_DUP_ENTRY') throw archiveError(409, `The ${year} archive year already exists.`);
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

export async function deleteArchiveYear(user, yearInput) {
  const year = yearValue(yearInput);
  if (!year) throw archiveError(400, 'Enter a valid four-digit archive year.');
  const sources = visibleArchiveSources(user);
  if (sources.length) {
    const union = unionSql(sources, yearRange(year));
    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total FROM (${union.sql}) archive_documents`, union.params
    );
    const total = Number(countRow?.total) || 0;
    if (total > 0) {
      throw archiveError(409,
        `The ${year} archive contains ${total} document${total === 1 ? '' : 's'}. Move or resolve those documents before deleting the year.`);
    }
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT year FROM document_archive_years WHERE year = ? FOR UPDATE', [year]
    );
    if (!existing.length) throw archiveError(404, `The ${year} archive year is not registered.`);
    await connection.execute('DELETE FROM document_archive_years WHERE year = ?', [year]);
    await writeAudit(connection, user.id, 'document_archive_year_deleted',
      'document_archive_year', year, { year, documentCount: 0 },
      { previousStatus: 'Registered', newStatus: 'Deleted' });
    await connection.commit();
    return { year, deleted: true };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

function requestedDocumentKeys(documents) {
  const unique = new Map();
  for (const entry of Array.isArray(documents) ? documents : []) {
    const sourceKey = String(entry?.sourceKey || entry?.source || '').trim();
    const recordId = Number(entry?.recordId ?? entry?.id);
    if (!sourceKey || !Number.isSafeInteger(recordId) || recordId <= 0) continue;
    unique.set(`${sourceKey}:${recordId}`, { sourceKey, recordId });
  }
  return [...unique.values()];
}

// Resolves a mixed list of document keys against the caller's own archive
// scope in one query per source table. This is also the authorization check for
// shared documents: an item that is not returned here may not be opened.
export async function resolveArchiveDocuments(user, documents = []) {
  const requested = requestedDocumentKeys(documents);
  if (!requested.length) return [];
  const bySource = new Map();
  for (const entry of requested) {
    if (!bySource.has(entry.sourceKey)) bySource.set(entry.sourceKey, []);
    bySource.get(entry.sourceKey).push(entry);
  }
  const found = new Map();
  for (const [sourceKey, entries] of bySource) {
    const source = SOURCES.find((candidate) => candidate.key === sourceKey);
    const accessible = source ? sourceForUser(source, user) : null;
    if (!accessible) continue;
    const ids = entries.map((entry) => entry.recordId);
    const placeholders = ids.map(() => '?').join(', ');
    const sql = accessible.select.replace('{{scope}}',
      `(${accessible.scope.sql}) AND ${accessible.idColumn} IN (${placeholders})`);
    const [rows] = await pool.query(sql, [...accessible.scope.params, ...ids]);
    for (const row of rows) {
      found.set(`${sourceKey}:${Number(row.recordId)}`, { ...row, recordId: Number(row.recordId) });
    }
  }
  return requested.map((entry) => found.get(`${entry.sourceKey}:${entry.recordId}`)).filter(Boolean);
}

const SHARE_RECIPIENT_ROLES = new Set([
  'admin', 'procurement', 'supervisor', 'requestor', 'approver',
  'storekeeper', 'finance', 'petty_cash', 'committee', 'auditor'
]);

const RECIPIENT_SQL = `
  SELECT u.id, u.name, u.email, u.role, d.name AS department,
    GROUP_CONCAT(DISTINCT r.slug ORDER BY r.slug) AS roleSlugs
  FROM users u
  LEFT JOIN departments d ON d.id = u.department_id
  LEFT JOIN user_roles ur ON ur.user_id = u.id
  LEFT JOIN roles r ON r.id = ur.role_id
  WHERE u.active = TRUE AND u.id <> ?
    AND (
      EXISTS (SELECT 1 FROM user_roles ur2
        JOIN role_permissions rp2 ON rp2.role_id = ur2.role_id
        JOIN permissions p2 ON p2.id = rp2.permission_id
        WHERE ur2.user_id = u.id AND p2.action_slug = 'read_document_archive')
      OR EXISTS (SELECT 1 FROM user_permissions up2
        JOIN permissions p2 ON p2.id = up2.permission_id
        WHERE up2.user_id = u.id AND p2.action_slug = 'read_document_archive')
    )
  GROUP BY u.id, u.name, u.email, u.role, d.name`;

function recipientFromRow(row) {
  const roles = [...new Set([
    ...String(row.roleSlugs || '').split(',').filter(Boolean),
    ...(row.role ? [row.role] : [])
  ])].filter((role) => SHARE_RECIPIENT_ROLES.has(role));
  if (!roles.length) return null;
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email,
    department: row.department || 'Unassigned',
    roles,
    roleLabel: roles.map(roleLabel).join(' · ')
  };
}

export async function shareRecipients(user) {
  const [rows] = await pool.execute(`${RECIPIENT_SQL} ORDER BY u.name`, [user.id]);
  return rows.map(recipientFromRow).filter(Boolean);
}

async function findShareRecipient(database, recipientId, senderId) {
  const [rows] = await database.execute(`${RECIPIENT_SQL} HAVING u.id = ?`, [senderId, recipientId]);
  return recipientFromRow(rows[0]);
}

function archiveError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

export async function createDocumentShare(user, { recipientId, message = '', documents = [] } = {}) {
  const recipientUserId = Number(recipientId);
  if (!Number.isSafeInteger(recipientUserId) || recipientUserId <= 0) {
    throw archiveError(400, 'Select a registered recipient for the documents.');
  }
  const requested = requestedDocumentKeys(documents);
  if (!requested.length) throw archiveError(400, 'Select at least one document to share.');
  const resolved = await resolveArchiveDocuments(user, requested);
  if (resolved.length !== requested.length) {
    throw archiveError(403, 'One or more selected documents are no longer available in your archive scope.');
  }
  const note = String(message || '').trim().slice(0, 2000);
  let connection;
  try {
    connection = await pool.getConnection();
    const recipient = await findShareRecipient(connection, recipientUserId, user.id);
    if (!recipient) throw archiveError(403, 'This recipient is not authorized to receive shared documents.');
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `INSERT INTO document_shares (sender_id, recipient_id, message, document_count)
       VALUES (?, ?, ?, ?)`,
      [user.id, recipientUserId, note || null, resolved.length]
    );
    const shareId = result.insertId;
    for (const row of resolved) {
      await connection.execute(
        `INSERT INTO document_share_items
           (share_id, source_key, record_id, document_reference, document_title,
            document_type, document_department, document_created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [shareId, row.sourceKey, row.recordId, row.reference || 'Document',
          row.title || null, row.documentType || null, row.department || null,
          row.createdAt ? new Date(row.createdAt) : null]
      );
    }
    await writeAudit(connection, user.id, 'document_shared', 'document_share', shareId, {
      recipientId: recipientUserId,
      recipientName: recipient.name,
      documentCount: resolved.length,
      documentKeys: resolved.map((row) => `${row.sourceKey}:${row.recordId}`)
    }, { newStatus: 'Shared' });
    const recipientPortal = portalForRole(
      recipient.roles.find((role) => portalForRole(role)) || recipient.roles[0]
    ) || 'admin';
    await createNotification(
      connection, recipientUserId, 'Documents shared with you',
      `${user.name} shared ${resolved.length} document${resolved.length === 1 ? '' : 's'} with you.`,
      `#/${recipientPortal}/Document%20Archive?shared=${shareId}`,
      'document',
      {
        module: 'Document Archive',
        relatedRecordId: String(shareId),
        dedupeKey: `document-share:${shareId}:recipient:${recipientUserId}`.slice(0, 191)
      }
    );
    await connection.commit();
    return { id: Number(shareId), documentCount: resolved.length, recipient, message: note };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

export async function listDocumentShares(user, box = 'received') {
  const sent = box === 'sent';
  const [rows] = await pool.execute(
    `SELECT ds.id, ds.message, ds.document_count AS documentCount,
        ds.created_at AS createdAt, ds.viewed_at AS viewedAt, ds.downloaded_at AS downloadedAt,
        sender.name AS senderName, sender.email AS senderEmail,
        recipient.name AS recipientName, recipient.email AS recipientEmail,
        recipient.role AS recipientRole, rd.name AS recipientDepartment,
        sd.name AS senderDepartment
       FROM document_shares ds
       JOIN users sender ON sender.id = ds.sender_id
       JOIN users recipient ON recipient.id = ds.recipient_id
       LEFT JOIN departments rd ON rd.id = recipient.department_id
       LEFT JOIN departments sd ON sd.id = sender.department_id
      WHERE ${sent ? 'ds.sender_id' : 'ds.recipient_id'} = ?
      ORDER BY ds.created_at DESC, ds.id DESC
      LIMIT 200`,
    [user.id]
  );
  return rows.map((row) => ({ ...row, id: Number(row.id), documentCount: Number(row.documentCount) || 0 }));
}

export async function documentShareDetail(user, shareIdInput) {
  const shareId = Number(shareIdInput);
  if (!Number.isSafeInteger(shareId) || shareId <= 0) return null;
  const [rows] = await pool.execute(
    `SELECT ds.id, ds.message, ds.document_count AS documentCount,
        ds.created_at AS createdAt, ds.viewed_at AS viewedAt, ds.downloaded_at AS downloadedAt,
        ds.sender_id AS senderId, ds.recipient_id AS recipientId,
        sender.name AS senderName, sender.email AS senderEmail,
        recipient.name AS recipientName, recipient.email AS recipientEmail,
        recipient.role AS recipientRole, rd.name AS recipientDepartment,
        sd.name AS senderDepartment
       FROM document_shares ds
       JOIN users sender ON sender.id = ds.sender_id
       JOIN users recipient ON recipient.id = ds.recipient_id
       LEFT JOIN departments rd ON rd.id = recipient.department_id
       LEFT JOIN departments sd ON sd.id = sender.department_id
      WHERE ds.id = ? AND (ds.recipient_id = ? OR ds.sender_id = ?)
      LIMIT 1`,
    [shareId, user.id, user.id]
  );
  const share = rows[0];
  if (!share) return null;
  const [items] = await pool.execute(
    `SELECT id, source_key AS sourceKey, record_id AS recordId,
        document_reference AS reference, document_title AS title,
        document_type AS documentType, document_department AS department,
        document_created_at AS createdAt
       FROM document_share_items WHERE share_id = ? ORDER BY id`,
    [shareId]
  );
  const authorized = await resolveArchiveDocuments(user, items.map((item) => ({
    sourceKey: item.sourceKey, recordId: item.recordId
  })));
  const authorizedKeys = new Set(authorized.map((row) => `${row.sourceKey}:${row.recordId}`));
  if (Number(share.recipientId) === Number(user.id) && !share.viewedAt) {
    await pool.execute('UPDATE document_shares SET viewed_at = UTC_TIMESTAMP() WHERE id = ? AND viewed_at IS NULL', [shareId]);
    share.viewedAt = new Date().toISOString();
  }
  return {
    share: {
      ...share,
      id: Number(share.id),
      senderId: Number(share.senderId),
      recipientId: Number(share.recipientId),
      documentCount: Number(share.documentCount) || 0,
      mine: Number(share.recipientId) === Number(user.id)
    },
    items: items.map((item) => ({
      ...item,
      id: Number(item.id),
      recordId: Number(item.recordId),
      authorized: authorizedKeys.has(`${item.sourceKey}:${item.recordId}`)
    }))
  };
}

export { MONTH_NAMES, SOURCES };
