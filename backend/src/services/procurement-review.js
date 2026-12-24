import pool from '../config/db.js';
import { archiveDocument, visibleArchiveSources } from './document-archive.js';

const STAGES = {
  request: 'STEP 1: Original Purchase Request and Approval',
  rfq: 'STEP 2: Request for Quotation (RFQ)',
  quotations: 'STEP 3: All Supplier Responses / Quotations',
  recommendation: 'STEP 4: Recommendation and Justification',
  po: 'STEP 5: Purchase Order (PO) and Approval',
  grn: 'STEP 6: Goods Received Note (GRN)'
};

const FINANCE_SERVICE_STAGES = [
  '1. Original Purchase Request (PR)',
  '2. PR Approval Document',
  '3. Finance → Petty Cash Handover and Acceptance Document',
  '4. Petty Cash Payment Confirmation Document'
];

function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function stamp(value) { const v = iso(value); return v ? v.slice(0, 16).replace('T', ' ') : ''; }
function dateOnly(value) { const v = iso(value); return v ? v.slice(0, 10) : ''; }
function money(value, currency = 'RWF') {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const formatted = n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${currency} ${formatted}` : formatted;
}
function safeJson(value) { if (!value) return null; if (typeof value === 'object') return value; try { return JSON.parse(value); } catch { return null; } }

function makeOfficial({ type = 'record', title, subtitle = '', reference = '', status = '', date = null, meta = [], fields = [], columns = [], rows = [], totals = [], notes = '', notesLabel = 'Notes', signatures = [], footerNote = '' }) {
  return { type, title, subtitle, reference, status, date, meta, fields, columns, rows, totals, notes, notesLabel, signatures, footerNote };
}
function meta(pairs) { return pairs.filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '').map(([label, value]) => ({ label, value: String(value) })); }

async function one(sql, params) { const [rows] = await pool.execute(sql, params); return rows[0] || null; }
async function many(sql, params) { const [rows] = await pool.execute(sql, params); return rows; }

async function resolveRoot(sourceKey, recordId) {
  const id = Number(recordId);
  if (!Number.isSafeInteger(id) || id <= 0) return { requisitionId: null, rootSourceKey: sourceKey, rootRecordId: id };
  if (sourceKey === 'archivedDocument') {
    const row = await one(`SELECT related_source_key AS sourceKey, related_record_id AS recordId FROM archived_documents WHERE id = ?`, [id]);
    if (!row?.sourceKey || !row?.recordId) return { requisitionId: null, rootSourceKey: sourceKey, rootRecordId: id };
    return resolveRoot(row.sourceKey, Number(row.recordId));
  }
  const q = {
    requisition: `SELECT id AS requisitionId FROM requisitions WHERE id = ?`,
    storeRequest: `SELECT requisition_id AS requisitionId FROM store_requests WHERE id = ?`,
    rfq: `SELECT requisition_id AS requisitionId FROM rfqs WHERE id = ?`,
    quotation: `SELECT f.requisition_id AS requisitionId FROM quotations q JOIN rfqs f ON f.id = q.rfq_id WHERE q.id = ?`,
    pricingRequest: `SELECT requisition_id AS requisitionId FROM purchase_order_pricing_requests WHERE id = ?`,
    pricingResponse: `SELECT pr.requisition_id AS requisitionId FROM purchase_order_pricing_responses r JOIN purchase_order_pricing_requests pr ON pr.id = r.request_id WHERE r.id = ?`,
    purchaseOrder: `SELECT f.requisition_id AS requisitionId FROM purchase_orders p JOIN rfqs f ON f.id = p.rfq_id WHERE p.id = ?`,
    goodsReceipt: `SELECT f.requisition_id AS requisitionId FROM goods_receipts gr LEFT JOIN purchase_orders p ON p.id = gr.purchase_order_id LEFT JOIN rfqs f ON f.id = p.rfq_id WHERE gr.id = ?`,
    invoice: `SELECT f.requisition_id AS requisitionId FROM invoices i JOIN purchase_orders p ON p.id = i.purchase_order_id JOIN rfqs f ON f.id = p.rfq_id WHERE i.id = ?`,
    paymentRequest: `SELECT requisition_id AS requisitionId FROM payment_requests WHERE id = ?`,
    pettyInstruction: `SELECT pr.requisition_id AS requisitionId FROM petty_cash_instructions pci JOIN payment_requests pr ON pr.id = pci.payment_request_id WHERE pci.id = ?`,
    pettyPayment: `SELECT pr.requisition_id AS requisitionId FROM petty_cash_payments pcp JOIN petty_cash_instructions pci ON pci.id = pcp.instruction_id JOIN payment_requests pr ON pr.id = pci.payment_request_id WHERE pcp.id = ?`,
    purchaseOrderApproval: `SELECT f.requisition_id AS requisitionId FROM purchase_order_approval_requests a JOIN purchase_orders p ON p.id = a.purchase_order_id JOIN rfqs f ON f.id = p.rfq_id WHERE a.id = ?`,
    committeeReview: `SELECT f.requisition_id AS requisitionId FROM rfq_committee_reviews cr JOIN rfqs f ON f.id = cr.rfq_id WHERE cr.id = ?`,
    stockMovement: `SELECT f.requisition_id AS requisitionId FROM inventory_movements im LEFT JOIN purchase_orders p ON p.id = im.purchase_order_id LEFT JOIN rfqs f ON f.id = p.rfq_id WHERE im.id = ?`
  }[sourceKey];
  if (!q) return { requisitionId: null, rootSourceKey: sourceKey, rootRecordId: id };
  const row = await one(q, [id]);
  return { requisitionId: row?.requisitionId ? Number(row.requisitionId) : null, rootSourceKey: sourceKey, rootRecordId: id };
}

function missing(title, message, status = 'Not available', details = {}) {
  return { kind: 'missing', title, status, available: false, message, ...details };
}

async function loadRequisitionStage(requisitionId) {
  const req = await one(
    `SELECT r.*, d.name AS departmentName, u.name AS requesterName, su.name AS supervisorName,
            hod.name AS hodName, fb.name AS financeByName
       FROM requisitions r
       LEFT JOIN departments d ON d.id = r.department_id
       LEFT JOIN users u ON u.id = r.requester_id
       LEFT JOIN users su ON su.id = r.supervisor_id
       LEFT JOIN users hod ON hod.id = r.hod_id
       LEFT JOIN users fb ON fb.id = r.finance_reviewed_by
      WHERE r.id = ?`, [requisitionId]);
  if (!req) return { key: 'request', title: STAGES.request, applicable: true, status: 'Missing', documents: [missing('Original Purchase Request', 'The original purchase request record could not be found.')] };

  const items = await many(
    `SELECT item_name AS item, COALESCE(description,'') AS description, quantity, unit, COALESCE(remarks,'') AS remarks
       FROM requisition_items WHERE requisition_id = ? ORDER BY id`, [requisitionId]);

  const requestDoc = {
    kind: 'record', title: 'Original Purchase Request Form', status: req.status || '', available: true,
    source: { sourceKey: 'requisition', recordId: Number(req.id) },
    official: makeOfficial({
      type: 'requisition', title: 'PURCHASE REQUEST FORM', subtitle: req.title || '', reference: req.reference || '',
      status: req.status || '', date: req.created_at,
      meta: meta([
        ['Request reference', req.reference], ['Request type', req.request_type || 'GOODS'],
        ['Requester / Supervisor', req.requesterName], ['Department', req.departmentName],
        ['Submission date', stamp(req.submitted_at || req.created_at)], ['Required by', dateOnly(req.required_by)],
        ['Priority', req.priority], ['Budget code', req.budget_code]
      ]),
      columns: [
        { key: 'item', label: 'Item', weight: 2.2 }, { key: 'description', label: 'Description', weight: 2.2 },
        { key: 'quantity', label: 'Qty', weight: 0.7, align: 'right' }, { key: 'unit', label: 'Unit', weight: 0.8 },
        { key: 'remarks', label: 'Remarks', weight: 1.4 }
      ],
      rows: items,
      notes: req.justification || '', notesLabel: 'Justification',
      signatures: [
        { label: 'Requested by', name: req.requesterName || '', date: stamp(req.submitted_at || req.created_at) },
        { label: 'Supervisor', name: req.supervisorName || '', date: stamp(req.supervisor_decision_at || req.forwarded_at) }
      ],
      footerNote: `Request type: ${req.request_type || 'GOODS'}`
    })
  };

  const docs = [requestDoc];
  const supActed = req.supervisor_decision || req.forwarded_to_hod_at || req.routed_at || req.forwarded_at;
  docs.push(supActed ? {
    kind: 'record', title: 'Supervisor Review / Routing Record', status: req.supervisor_decision || 'Forwarded', available: true,
    official: makeOfficial({
      type: 'approval', title: 'SUPERVISOR REVIEW / ROUTING RECORD', reference: req.reference || '',
      status: req.supervisor_decision || (req.forwarded_to_hod_at ? 'Forwarded to HOD' : 'Recorded'),
      date: req.supervisor_decision_at || req.forwarded_to_hod_at || req.routed_at || req.forwarded_at,
      meta: meta([
        ['Supervisor', req.supervisorName], ['Decision', req.supervisor_decision || (req.forwarded_to_hod_at ? 'Forwarded for HOD approval' : '')],
        ['Decision date', stamp(req.supervisor_decision_at || req.forwarded_to_hod_at || req.routed_at)],
        ['Routing destination', req.routing_destination || req.requested_destination], ['Comments / notes', req.supervisor_notes]
      ]),
      notes: req.supervisor_notes || '', notesLabel: 'Supervisor comments',
      signatures: [{ label: 'Supervisor', name: req.supervisorName || '', date: stamp(req.supervisor_decision_at || req.forwarded_to_hod_at || req.routed_at) }]
    })
  } : missing('Supervisor Review / Routing Record', 'No supervisor review or routing action has been recorded for this request yet.', 'Pending / not recorded'));

  const hodActed = req.hod_decision || req.hod_decision_at;
  docs.push(hodActed ? {
    kind: 'record', title: "Approver's Approval Record", status: req.hod_decision || 'Recorded', available: true,
    official: makeOfficial({
      type: 'approval', title: 'APPROVER APPROVAL RECORD', reference: req.reference || '', status: req.hod_decision || '',
      date: req.hod_decision_at,
      meta: meta([
        ['Approver (HOD)', req.hodName], ['Decision', req.hod_decision], ['Approval date', stamp(req.hod_decision_at)],
        ['Destination', req.hod_destination], ['Comments', req.hod_comments || req.hod_rejection_reason]
      ]),
      notes: req.hod_comments || req.hod_rejection_reason || '', notesLabel: 'Approver comments',
      signatures: [{ label: 'Head of Department', name: req.hodName || '', date: stamp(req.hod_decision_at) }]
    })
  } : missing("Approver's Approval Record", 'No HOD approval record has been recorded for this request yet.', 'Pending / not recorded'));

  if (String(req.request_type || '').toUpperCase() === 'SERVICE' || req.finance_review_status || req.finance_reviewed_at) {
    const acted = req.finance_review_status || req.finance_reviewed_at;
    docs.push(acted ? {
      kind: 'record', title: 'Finance Review Record', status: req.finance_review_status || 'Reviewed', available: true,
      official: makeOfficial({
        type: 'approval', title: 'FINANCE REVIEW RECORD', reference: req.reference || '', status: req.finance_review_status || '',
        date: req.finance_reviewed_at || req.finance_forwarded_at,
        meta: meta([
          ['Finance reviewer', req.financeByName], ['Review status', req.finance_review_status],
          ['Reviewed at', stamp(req.finance_reviewed_at)], ['Notes', req.finance_notes]
        ]),
        notes: req.finance_notes || '', notesLabel: 'Finance notes',
        signatures: [{ label: 'Finance', name: req.financeByName || '', date: stamp(req.finance_reviewed_at) }]
      })
    } : missing('Finance Review Record', 'Finance review has not been recorded yet.', 'Pending / not recorded'));
  }

  return { key: 'request', title: STAGES.request, applicable: true, status: req.status || '', documents: docs };
}


async function loadRfqStage(requisitionId) {
  const rfqs = await many(
    `SELECT f.*, u.name AS createdByName
       FROM rfqs f LEFT JOIN users u ON u.id = f.created_by
      WHERE f.requisition_id = ? ORDER BY f.id`, [requisitionId]);
  if (!rfqs.length) {
    return { key: 'rfq', title: STAGES.rfq, applicable: true, status: 'Not generated', documents: [missing('Request for Quotation (RFQ)', 'No RFQ has been generated for this purchase request yet.', 'Not yet generated')] };
  }
  const documents = [];
  for (const rfq of rfqs) {
    const suppliers = await many(
      `SELECT s.name, s.email, s.contact_name AS contactName
         FROM rfq_suppliers rs JOIN suppliers s ON s.id = rs.supplier_id
        WHERE rs.rfq_id = ? ORDER BY s.name`, [rfq.id]);
    const supplierNames = suppliers.map((s) => s.name).filter(Boolean).join(', ');
    documents.push({
      kind: 'record', title: 'Original RFQ Document', status: rfq.status || '', available: true,
      source: { sourceKey: 'rfq', recordId: Number(rfq.id) },
      official: makeOfficial({
        type: 'rfq', title: 'REQUEST FOR QUOTATION (RFQ)', subtitle: rfq.reference || '', reference: rfq.reference || '',
        status: rfq.status || '', date: rfq.issued_at || rfq.created_at,
        meta: meta([
          ['RFQ reference', rfq.reference], ['Related Purchase Request', rfq.requisition_id ? `Requisition #${rfq.requisition_id}` : ''],
          ['RFQ creation date', stamp(rfq.created_at)], ['Issued date', stamp(rfq.issued_at)],
          ['Submission deadline', stamp(rfq.due_date)], ['Status', rfq.status],
          ['Suppliers invited', supplierNames || 'None recorded']
        ]),
        columns: [
          { key: 'name', label: 'Supplier', weight: 2 }, { key: 'contactName', label: 'Contact', weight: 1.5 },
          { key: 'email', label: 'Email', weight: 2 }
        ],
        rows: suppliers,
        notes: [rfq.instructions, rfq.terms].filter(Boolean).join('\n\n') || '', notesLabel: 'Instructions / terms',
        signatures: [{ label: 'Prepared by', name: rfq.createdByName || rfq.sender_name || '', date: stamp(rfq.created_at) }],
        footerNote: rfq.message || ''
      })
    });
  }
  return { key: 'rfq', title: STAGES.rfq, applicable: true, status: rfqs[rfqs.length - 1].status || '', documents };
}

async function loadQuotationStage(requisitionId) {
  const quotations = await many(
    `SELECT q.*, s.name AS supplierName, s.email AS supplierEmail, s.contact_name AS contactName,
            f.reference AS rfqReference, f.id AS rfqId
       FROM quotations q
       JOIN rfqs f ON f.id = q.rfq_id
       LEFT JOIN suppliers s ON s.id = q.supplier_id
      WHERE f.requisition_id = ?
      ORDER BY f.id, q.submitted_at, q.id`, [requisitionId]);
  if (!quotations.length) {
    // check if RFQ exists
    const rfq = await one(`SELECT id FROM rfqs WHERE requisition_id = ? LIMIT 1`, [requisitionId]);
    if (!rfq) return { key: 'quotations', title: STAGES.quotations, applicable: false, status: 'Not applicable', documents: [missing('Supplier Responses / Quotations', 'No RFQ was issued for this request, so supplier quotations are not applicable.', 'Not applicable')] };
    return { key: 'quotations', title: STAGES.quotations, applicable: true, status: 'Not yet received', documents: [missing('Supplier Responses / Quotations', 'No supplier quotations have been submitted for this RFQ yet.', 'Not yet received')] };
  }

  const docs = [];
  for (const q of quotations) {
    const items = await many(
      `SELECT item_name AS item, COALESCE(description,'') AS description, quantity, unit,
              unit_price AS unitPrice, line_total AS lineTotal, COALESCE(comment,'') AS comment
         FROM quotation_items WHERE quotation_id = ? ORDER BY id`, [q.id]);
    docs.push({
      kind: 'record', title: `Supplier Quotation ? ${q.supplierName || 'Supplier'}`, status: 'Submitted', available: true,
      source: { sourceKey: 'quotation', recordId: Number(q.id) },
      official: makeOfficial({
        type: 'quotation', title: 'SUPPLIER QUOTATION / RESPONSE', subtitle: q.supplierName || '',
        reference: q.rfqReference ? `${q.rfqReference} / Q-${q.id}` : `Quotation #${q.id}`,
        status: 'Submitted', date: q.submitted_at,
        meta: meta([
          ['Supplier name', q.supplierName], ['Supplier email', q.supplierEmail], ['Supplier contact', q.contactName],
          ['Quotation reference', q.rfqReference ? `${q.rfqReference} / Q-${q.id}` : `Q-${q.id}`],
          ['RFQ reference', q.rfqReference], ['Submission date', stamp(q.submitted_at)],
          ['Quoted amount', money(q.amount)], ['Currency', 'RWF'], ['Delivery days', q.delivery_days], ['Validity days', q.validity_days]
        ]),
        columns: [
          { key: 'item', label: 'Item', weight: 2 }, { key: 'description', label: 'Description', weight: 2 },
          { key: 'quantity', label: 'Qty', weight: 0.7, align: 'right' }, { key: 'unit', label: 'Unit', weight: 0.7 },
          { key: 'unitPrice', label: 'Unit price', weight: 1, align: 'right' }, { key: 'lineTotal', label: 'Line total', weight: 1, align: 'right' },
          { key: 'comment', label: 'Comment', weight: 1.4 }
        ],
        rows: items,
        totals: [{ label: 'Quoted total', value: money(q.amount) }],
        notes: q.notes || '', notesLabel: 'Supplier notes',
        signatures: [{ label: 'Supplier', name: q.supplierName || '', date: stamp(q.submitted_at) }]
      })
    });
  }
  return { key: 'quotations', title: STAGES.quotations, applicable: true, status: `${docs.length} supplier response(s)`, documents: docs };
}


async function loadRecommendationStage(requisitionId) {
  const reviews = await many(
    `SELECT cr.*, f.reference AS rfqReference, s.name AS recommendedSupplierName,
            u.name AS createdByName, cm.name AS committeeMemberName
       FROM rfq_committee_reviews cr
       JOIN rfqs f ON f.id = cr.rfq_id
       LEFT JOIN suppliers s ON s.id = cr.recommended_supplier_id
       LEFT JOIN users u ON u.id = cr.created_by
       LEFT JOIN users cm ON cm.id = cr.committee_member_id
      WHERE f.requisition_id = ?
      ORDER BY cr.id`, [requisitionId]);

  // also capture RFQ award info (selected quotation) as recommendation evidence
  const awarded = await many(
    `SELECT f.id AS rfqId, f.reference AS rfqReference, f.status, f.selected_quotation_id AS selectedQuotationId,
            q.amount, s.name AS supplierName
       FROM rfqs f
       LEFT JOIN quotations q ON q.id = f.selected_quotation_id
       LEFT JOIN suppliers s ON s.id = q.supplier_id
      WHERE f.requisition_id = ? AND f.status = 'Awarded' ORDER BY f.id`, [requisitionId]);

  if (!reviews.length && !awarded.length) {
    const rfq = await one(`SELECT id FROM rfqs WHERE requisition_id = ? LIMIT 1`, [requisitionId]);
    if (!rfq) return { key: 'recommendation', title: STAGES.recommendation, applicable: false, status: 'Not applicable', documents: [missing('Recommendation and Justification', 'No RFQ/recommendation stage applies because no RFQ was issued for this request.', 'Not applicable')] };
    return { key: 'recommendation', title: STAGES.recommendation, applicable: true, status: 'Not yet made', documents: [missing('Recommendation and Justification', 'No recommendation or justification has been recorded for this RFQ yet.', 'Not yet generated')] };
  }

  const docs = [];
  for (const r of reviews) {
    const decisions = await many(
      `SELECT d.decision, d.reason, d.responder_name AS responderName, d.decided_at AS decidedAt, s.name AS supplierName
         FROM rfq_committee_decisions d LEFT JOIN suppliers s ON s.id = d.supplier_id
        WHERE d.review_id = ? ORDER BY d.id`, [r.id]);
    const snapshot = safeJson(r.report_snapshot);
    const snapshotReason = snapshot?.reason || snapshot?.justification || '';
    const reason = r.reason || snapshotReason || '';
    const recommendedQuote = r.recommended_supplier_id
      ? await one(`SELECT amount FROM quotations WHERE rfq_id = ? AND supplier_id = ? LIMIT 1`,
        [r.rfq_id, r.recommended_supplier_id])
      : null;
    docs.push({
      kind: 'record', title: 'Recommendation / Evaluation Decision', status: r.status || 'Recorded', available: true,
      source: { sourceKey: 'committeeReview', recordId: Number(r.id) },
      official: makeOfficial({
        type: 'recommendation', title: 'RECOMMENDATION AND JUSTIFICATION', reference: r.rfqReference || '',
        status: r.status || '', date: r.submitted_at || r.created_at,
        meta: meta([
          ['RFQ reference', r.rfqReference], ['Recommended supplier', r.recommendedSupplierName || snapshot?.recommendedSupplierName],
          ['Recommended amount', money(recommendedQuote?.amount || snapshot?.recommendedAmount || snapshot?.amount)],
          ['Recommendation date', stamp(r.submitted_at || r.created_at)],
          ['Made by', r.committeeMemberName || r.createdByName || r.recipient_name],
          ['Recipient', r.recipient_name], ['Status', r.status]
        ]),
        columns: [
          { key: 'supplierName', label: 'Supplier', weight: 2 }, { key: 'decision', label: 'Decision', weight: 1 },
          { key: 'reason', label: 'Reason', weight: 2.5 }, { key: 'responderName', label: 'Responder', weight: 1.2 },
          { key: 'decidedAt', label: 'Decided at', weight: 1.2, render: (row) => stamp(row.decidedAt) }
        ],
        rows: decisions,
        notes: reason, notesLabel: 'Written reason / justification',
        signatures: [{ label: 'Recommended by', name: r.committeeMemberName || r.createdByName || r.recipient_name || '', date: stamp(r.submitted_at || r.created_at) }],
        footerNote: reason ? '' : 'No written justification text was recorded for this recommendation.'
      })
    });
  }

  for (const a of awarded) {
    // avoid duplicate if a review already represents this; keep as award evidence
    if (docs.some((d) => d.source?.sourceKey === 'committeeReview')) continue;
    docs.push({
      kind: 'record', title: 'RFQ Award / Recommendation Outcome', status: 'Awarded', available: true,
      source: { sourceKey: 'rfq', recordId: Number(a.rfqId) },
      official: makeOfficial({
        type: 'recommendation', title: 'RECOMMENDATION / AWARD OUTCOME', reference: a.rfqReference || '',
        status: 'Awarded', date: null,
        meta: meta([
          ['RFQ reference', a.rfqReference], ['Recommended / awarded supplier', a.supplierName],
          ['Recommended / awarded amount', money(a.amount)], ['Status', a.status]
        ]),
        notes: 'This RFQ was awarded based on the recorded evaluation outcome. See the evaluation records above where available.',
        notesLabel: 'Recommendation outcome',
        signatures: []
      })
    });
  }

  return { key: 'recommendation', title: STAGES.recommendation, applicable: true, status: docs[0]?.status || 'Recorded', documents: docs };
}


async function loadPoStage(requisitionId) {
  const pos = await many(
    `SELECT p.*, s.name AS supplierName, s.email AS supplierEmail, s.phone AS supplierPhone,
            f.reference AS rfqReference, q.amount AS quotationAmount,
            u.name AS createdByName, rv.name AS reviewedByName
       FROM purchase_orders p
       JOIN rfqs f ON f.id = p.rfq_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN quotations q ON q.id = p.quotation_id
       LEFT JOIN users u ON u.id = p.created_by
       LEFT JOIN users rv ON rv.id = p.reviewed_by
      WHERE f.requisition_id = ?
      ORDER BY p.id`, [requisitionId]);
  if (!pos.length) {
    const rfq = await one(`SELECT id FROM rfqs WHERE requisition_id = ? LIMIT 1`, [requisitionId]);
    if (!rfq) return { key: 'po', title: STAGES.po, applicable: false, status: 'Not applicable', documents: [missing('Purchase Order (PO)', 'No purchase order applies because no RFQ/procurement process was recorded for this request.', 'Not applicable')] };
    return { key: 'po', title: STAGES.po, applicable: true, status: 'Not yet generated', documents: [missing('Purchase Order (PO)', 'No purchase order has been generated for this request yet.', 'Not yet generated')] };
  }

  const docs = [];
  for (const po of pos) {
    const items = await many(
      `SELECT item_name AS item, COALESCE(description,'') AS description, quantity, unit, unit_price AS unitPrice, line_total AS lineTotal
         FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`, [po.id]);
    docs.push({
      kind: 'record', title: 'Original Purchase Order', status: po.status || '', available: true,
      source: { sourceKey: 'purchaseOrder', recordId: Number(po.id) },
      official: makeOfficial({
        type: 'po', title: 'PURCHASE ORDER (PO)', subtitle: po.supplierName || '', reference: po.reference || '',
        status: po.status || '', date: po.created_at,
        meta: meta([
          ['PO reference', po.reference], ['Related RFQ', po.rfqReference], ['Selected supplier', po.supplierName],
          ['Supplier contact', po.supplier_contact || po.supplierEmail], ['Supplier address', po.supplier_address],
          ['PO creation date', stamp(po.created_at)], ['Delivery date', dateOnly(po.delivery_date)],
          ['Total amount', money(po.total)], ['Currency', 'RWF']
        ]),
        columns: [
          { key: 'item', label: 'Item', weight: 2 }, { key: 'description', label: 'Description', weight: 2.2 },
          { key: 'quantity', label: 'Qty', weight: 0.7, align: 'right' }, { key: 'unit', label: 'Unit', weight: 0.7 },
          { key: 'unitPrice', label: 'Unit price', weight: 1, align: 'right' }, { key: 'lineTotal', label: 'Line total', weight: 1, align: 'right' }
        ],
        rows: items,
        totals: [
          { label: 'Subtotal', value: money(po.subtotal) },
          { label: `VAT (${Number(po.vat_rate || 0)}%)`, value: money(po.vat_amount) },
          { label: 'Total', value: money(po.total) }
        ],
        notes: po.amount_in_words || '', notesLabel: 'Amount in words',
        signatures: [
          { label: 'Prepared by', name: po.createdByName || '', date: stamp(po.created_at) },
          { label: 'Approved by', name: po.reviewedByName || '', date: stamp(po.approved_at) }
        ]
      })
    });

    // PO approval records (actual table)
    const approvals = await many(
      `SELECT a.*, u.name AS recipientUserName
         FROM purchase_order_approval_requests a
         LEFT JOIN users u ON u.id = a.recipient_user_id
        WHERE a.purchase_order_id = ? ORDER BY a.id`, [po.id]);
    if (approvals.length) {
      for (const a of approvals) {
        const decided = a.status && !['Pending', 'Sent'].includes(a.status);
        docs.push({
          kind: 'record', title: 'Purchase Order Approval Record', status: a.status || 'Pending', available: true,
          source: { sourceKey: 'purchaseOrderApproval', recordId: Number(a.id) },
          official: makeOfficial({
            type: 'approval', title: 'PURCHASE ORDER APPROVAL RECORD', reference: a.po_reference || po.reference || '',
            status: a.status || '', date: a.decided_at || a.sent_at,
            meta: meta([
              ['PO reference', a.po_reference || po.reference], ['Approval status', a.status],
              ['Approver / recipient', a.recipient_name || a.recipientUserName], ['Recipient role', a.recipient_role],
              ['Sent at', stamp(a.sent_at)], ['Viewed at', stamp(a.viewed_at)],
              ['Decision date', stamp(a.decided_at)], ['Decision comment', a.decision_comment],
              ['Amount', money(a.total)]
            ]),
            notes: a.decision_comment || a.message || '',
            notesLabel: 'Approval comment / message',
            signatures: [{ label: 'Approver', name: a.recipient_name || a.recipientUserName || '', date: stamp(a.decided_at) }],
            footerNote: decided ? '' : 'This approval is pending. No approval decision has been recorded yet.'
          })
        });
      }
    } else {
      // fallback to PO status fields
      if (po.reviewed_by || po.approved_at || ['Approved','Rejected'].includes(po.status)) {
        docs.push({
          kind: 'record', title: 'Purchase Order Approval Record', status: po.status || 'Recorded', available: true,
          official: makeOfficial({
            type: 'approval', title: 'PURCHASE ORDER APPROVAL RECORD', reference: po.reference || '',
            status: po.status || '', date: po.approved_at,
            meta: meta([
              ['PO reference', po.reference], ['Approver', po.reviewedByName], ['Decision/status', po.status], ['Approval date', stamp(po.approved_at)]
            ]),
            notes: '', notesLabel: 'Approval comment',
            signatures: [{ label: 'Approver', name: po.reviewedByName || '', date: stamp(po.approved_at) }]
          })
        });
      } else {
        docs.push(missing('Purchase Order Approval Record', 'No PO approval decision has been recorded yet. The purchase order is still pending approval or was not sent for approval.', 'Pending / not recorded'));
      }
    }
  }
  return { key: 'po', title: STAGES.po, applicable: true, status: pos[pos.length - 1].status || '', documents: docs };
}


async function loadGrnStage(requisitionId, requestType) {
  const isService = String(requestType || '').toUpperCase() === 'SERVICE';
  const grns = await many(
    `SELECT gr.*, p.reference AS poReference, p.id AS poId, s.name AS supplierName,
            u.name AS receivedByUser
       FROM goods_receipts gr
       LEFT JOIN purchase_orders p ON p.id = gr.purchase_order_id
       LEFT JOIN rfqs f ON f.id = p.rfq_id
       LEFT JOIN suppliers s ON s.id = gr.supplier_id
       LEFT JOIN users u ON u.id = gr.received_by
      WHERE f.requisition_id = ?
      ORDER BY gr.received_at, gr.id`, [requisitionId]);

  if (!grns.length) {
    if (isService) {
      return { key: 'grn', title: STAGES.grn, applicable: false, status: 'Not applicable', documents: [missing('Goods Received Note (GRN)', 'This is a Service request. A Goods Received Note is not applicable unless goods were physically received.', 'Not applicable for Service request')] };
    }
    const po = await one(`SELECT p.id FROM purchase_orders p JOIN rfqs f ON f.id = p.rfq_id WHERE f.requisition_id = ? LIMIT 1`, [requisitionId]);
    if (!po) return { key: 'grn', title: STAGES.grn, applicable: false, status: 'Not applicable', documents: [missing('Goods Received Note (GRN)', 'No GRN applies because no purchase order was generated for this request.', 'Not applicable')] };
    return { key: 'grn', title: STAGES.grn, applicable: true, status: 'Not yet received', documents: [missing('Goods Received Note (GRN)', 'No Goods Received Note has been recorded for this purchase order yet.', 'Not yet generated')] };
  }

  const docs = [];
  for (const grn of grns) {
    const items = await many(
      `SELECT i.name AS item, COALESCE(gri.description,'') AS description,
              poi.quantity AS orderedQuantity,
              COALESCE(gri.delivered_quantity, gri.quantity + COALESCE(gri.damaged_quantity,0)) AS deliveredQuantity,
              gri.quantity AS receivedQuantity,
              COALESCE(gri.damaged_quantity,0) AS damagedQuantity,
              GREATEST(CAST(COALESCE(poi.quantity,0) AS SIGNED) - CAST(COALESCE(gri.delivered_quantity, gri.quantity + COALESCE(gri.damaged_quantity,0)) AS SIGNED), 0) AS shortageQuantity,
              i.unit AS unit, COALESCE(gri.\`condition\`,'') AS \`condition\`, COALESCE(gri.comments, gri.comment,'') AS remarks
         FROM goods_receipt_items gri
         LEFT JOIN items i ON i.id = gri.item_id
         LEFT JOIN purchase_order_items poi ON poi.id = gri.purchase_order_item_id
        WHERE gri.goods_receipt_id = ? ORDER BY gri.id`, [grn.id]);
    docs.push({
      kind: 'record', title: 'Goods Received Note (GRN)', status: 'Received', available: true,
      source: { sourceKey: 'goodsReceipt', recordId: Number(grn.id) },
      official: makeOfficial({
        type: 'grn', title: 'GOODS RECEIVED NOTE (GRN)', reference: grn.reference || `GRN-${grn.id}`,
        status: 'Received', date: grn.received_at || grn.grn_date,
        meta: meta([
          ['GRN reference', grn.reference || `GRN-${grn.id}`], ['Related Purchase Order', grn.poReference],
          ['Supplier', grn.supplierName || grn.supplied_by], ['Delivery/receiving date', stamp(grn.received_at || grn.grn_date)],
          ['Received by', grn.received_by_name || grn.receivedByUser], ['Verified by', grn.verified_by_name],
          ['Receiving department', grn.receiving_department], ['Delivery location', grn.delivery_location]
        ]),
        columns: [
          { key: 'item', label: 'Item', weight: 2 }, { key: 'description', label: 'Description', weight: 1.8 },
          { key: 'orderedQuantity', label: 'Ordered', weight: 0.7, align: 'right' },
          { key: 'deliveredQuantity', label: 'Delivered', weight: 0.8, align: 'right' },
          { key: 'receivedQuantity', label: 'Received', weight: 0.8, align: 'right' },
          { key: 'damagedQuantity', label: 'Damaged', weight: 0.7, align: 'right' },
          { key: 'shortageQuantity', label: 'Shortage', weight: 0.7, align: 'right' },
          { key: 'unit', label: 'Unit', weight: 0.6 }, { key: 'condition', label: 'Condition', weight: 1 },
          { key: 'remarks', label: 'Remarks', weight: 1.5 }
        ],
        rows: items,
        notes: grn.comments || '', notesLabel: 'Receiving remarks / shortages / damages',
        signatures: [
          { label: 'Received by', name: grn.received_by_name || grn.receivedByUser || '', date: stamp(grn.received_at) },
          { label: 'Verified by', name: grn.verified_by_name || '', date: stamp(grn.received_at) }
        ]
      })
    });
  }
  return { key: 'grn', title: STAGES.grn, applicable: true, status: `${docs.length} GRN(s)`, documents: docs };
}

async function loadFinanceServiceStages(requisitionId, user) {
  const request = await one(
    `SELECT r.id, r.reference, r.request_type AS requestType, r.title, r.location,
        r.justification, r.budget_code AS budgetCode, r.required_by AS requiredBy,
        r.priority, r.status, r.created_at AS createdAt, r.submitted_at AS submittedAt,
        r.hod_id AS hodId, r.hod_decision AS hodDecision,
        r.hod_decision_at AS hodDecisionAt, r.hod_comments AS hodComments,
        r.hod_rejection_reason AS hodRejectionReason, r.hod_destination AS hodDestination,
        r.finance_forwarded_at AS financeForwardedAt,
        department.name AS departmentName, requester.name AS requesterName,
        approver.name AS approverName
       FROM requisitions r
       LEFT JOIN departments department ON department.id = r.department_id
       LEFT JOIN users requester ON requester.id = r.requester_id
       LEFT JOIN users approver ON approver.id = r.hod_id
      WHERE r.id = ?`,
    [requisitionId]
  );
  if (!request || String(request.requestType || '').toUpperCase() !== 'SERVICE'
    || request.hodDestination !== 'Finance' || !request.financeForwardedAt) return null;

  const [items, requestAttachments] = await Promise.all([
    many(
      `SELECT item_name AS item, COALESCE(description, '') AS description,
          quantity, unit, estimated_unit_cost AS estimatedUnitCost,
          COALESCE(remarks, '') AS remarks
         FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [requisitionId]
    ),
    many(
      `SELECT id, file_name AS fileName, mime_type AS mimeType,
          file_size AS fileSize, created_at AS createdAt
         FROM requisition_attachments WHERE requisition_id = ? ORDER BY created_at, id`,
      [requisitionId]
    )
  ]);
  const [paymentRows] = await pool.execute(
    `SELECT pr.id, pr.reference AS paymentReference,
        pr.original_document_ref AS originalDocumentRef, pr.amount AS paymentAmount,
        pr.currency AS paymentCurrency, pr.status AS paymentStatus,
        pr.payment_method AS financePaymentMethod, pr.purpose AS paymentPurpose,
        pr.required_payment_date AS paymentRequiredDate, pr.recipient_name AS paymentRecipient,
        pr.forwarded_to_petty_cash_at AS forwardedToPettyCashAt,
        COALESCE(pr.forwarded_to_petty_cash_by, instruction.forwarded_by) AS forwardedBy,
        finance.name AS forwardedByName,
        instruction.id AS instructionId, instruction.reference AS instructionReference,
        instruction.amount AS instructionAmount, instruction.currency AS instructionCurrency,
        instruction.status AS instructionStatus, instruction.forwarded_at AS instructionForwardedAt,
        instruction.accepted_by AS acceptedBy, instruction.accepted_at AS acceptedAt,
        instruction.assigned_to AS assignedTo, assigned.name AS assignedToName,
        accepter.name AS acceptedByName, instruction.required_payment_date AS instructionRequiredDate,
        instruction.recipient_name AS instructionRecipient, instruction.purpose AS instructionPurpose,
        instruction.notes AS instructionNotes
       FROM payment_requests pr
       LEFT JOIN petty_cash_instructions instruction ON instruction.payment_request_id = pr.id
       LEFT JOIN users finance
         ON finance.id = COALESCE(pr.forwarded_to_petty_cash_by, instruction.forwarded_by)
       LEFT JOIN users assigned ON assigned.id = instruction.assigned_to
       LEFT JOIN users accepter ON accepter.id = instruction.accepted_by
      WHERE pr.requisition_id = ?
      ORDER BY pr.id DESC LIMIT 1`,
    [requisitionId]
  );
  const paymentRequest = paymentRows[0] || null;
  const instructionId = paymentRequest?.instructionId ? Number(paymentRequest.instructionId) : 0;
  const payments = paymentRequest
    ? await many(
      `SELECT payment.id, payment.amount, payment.payment_method AS paymentMethod,
          payment.momo_identification_type AS momoIdentificationType,
          payment.momo_identification_value AS momoIdentificationValue,
          payment.handover_details AS handoverDetails, payment.payment_date AS paymentDate,
          payment.recipient_name AS recipientName, payment.payment_reference AS paymentReference,
          payment.remarks, payment.paid_by AS paidBy, payer.name AS paidByName
         FROM petty_cash_payments payment
         LEFT JOIN users payer ON payer.id = payment.paid_by
        WHERE payment.payment_request_id = ? OR payment.instruction_id = ?
        ORDER BY payment.payment_date, payment.id`,
      [paymentRequest.id, instructionId]
    )
    : [];
  const paymentAttachments = paymentRequest && instructionId
    ? await many(
      `SELECT document.id, document.payment_id AS paymentId,
          document.document_type AS documentType, document.file_name AS fileName,
          document.mime_type AS mimeType, document.file_size AS fileSize
         FROM payment_documents document
         JOIN petty_cash_payments payment ON payment.id = document.payment_id
        WHERE payment.instruction_id = ?
          AND document.source_requisition_attachment_id IS NULL
          AND document.document_type IN ('Payment Proof', 'Receipt')
        ORDER BY document.created_at, document.id`,
      [instructionId]
    )
    : [];

  const estimatedCents = items.reduce((total, item) => (
    total + Math.round(Number(item.quantity || 0) * Number(item.estimatedUnitCost || 0) * 100)
  ), 0);
  const requestReference = request.reference || `PR-${request.id}`;
  const financeRole = rolesOf(user).has('finance');
  const requestDocument = {
    kind: 'record',
    title: 'Original Purchase Request (PR)',
    status: request.status || 'Recorded',
    available: true,
    source: { sourceKey: 'requisition', recordId: Number(request.id) },
    attachments: requestAttachments.map((attachment) => ({
      ...attachment,
      downloadUrl: financeRole
        ? `/requisitions/${request.id}/attachments/${attachment.id}`
        : null
    })),
    official: makeOfficial({
      type: 'requisition',
      title: 'ORIGINAL SERVICE PURCHASE REQUEST',
      subtitle: request.title || '',
      reference: requestReference,
      status: request.status || 'Recorded',
      date: request.submittedAt || request.createdAt,
      meta: meta([
        ['PR reference', requestReference],
        ['Request type', 'Service'],
        ['Requesting department', request.departmentName],
        ['Requester / submitting officer', request.requesterName],
        ['Description of requested service', request.title],
        ['Location', request.location],
        ['Purpose / justification', request.justification],
        ['Requested amount', 'Not recorded on original PR'],
        ['Requested currency', 'Not recorded on original PR'],
        ['Recorded line-item estimate (not the requested amount)', estimatedCents ? money(estimatedCents / 100, '') : 'Not recorded'],
        ['Line-item estimate currency', estimatedCents ? 'Not recorded on original PR' : null],
        ['Budget code', request.budgetCode],
        ['Request date', stamp(request.submittedAt || request.createdAt)],
        ['Required by', dateOnly(request.requiredBy)]
      ]),
      columns: items.length ? [
        { key: 'item', label: 'Service / line item', weight: 1.8 },
        { key: 'description', label: 'Description', weight: 2 },
        { key: 'quantity', label: 'Quantity', weight: 0.7, align: 'right' },
        { key: 'unit', label: 'Unit', weight: 0.7 },
        { key: 'estimatedUnitCost', label: 'Estimated unit cost (currency not recorded)', weight: 1, align: 'right' },
        { key: 'remarks', label: 'Remarks', weight: 1.4 }
      ] : [],
      rows: items,
      notes: request.justification || '',
      notesLabel: 'Original purpose / justification',
      signatures: [{
        label: 'Requested by',
        name: request.requesterName || '',
        date: stamp(request.submittedAt || request.createdAt)
      }],
      footerNote: 'Original requisition record; Finance authorization is shown separately in the handover stage.'
    })
  };

  let approvalDocument;
  if (request.hodDecision || request.hodDecisionAt) {
    const approvalStatus = request.hodDecision === 'Approved' ? 'APPROVED'
      : request.hodDecision || 'Decision recorded';
    approvalDocument = {
      kind: 'record',
      title: 'PR Approval Document',
      status: approvalStatus,
      available: true,
      source: { sourceKey: 'requisition', recordId: Number(request.id) },
      sourceActionLabel: 'Open source PR',
      official: makeOfficial({
        type: 'approval',
        title: 'SERVICE PURCHASE REQUEST APPROVAL',
        reference: requestReference,
        status: approvalStatus,
        date: request.hodDecisionAt,
        meta: meta([
          ['PR reference', requestReference],
          ['Approval status', approvalStatus],
          ['Approver / Head of Department', request.approverName || (request.hodId ? `User #${request.hodId}` : 'Approver record unavailable')],
          ['Approval date', stamp(request.hodDecisionAt)],
          ['Destination', request.hodDestination],
          ['Approver comments / justification', request.hodComments || request.hodRejectionReason]
        ]),
        notes: request.hodComments || request.hodRejectionReason || '',
        notesLabel: 'Approver comments / justification',
        signatures: [{
          label: 'Approver / Head of Department',
          name: request.approverName || '',
          date: stamp(request.hodDecisionAt)
        }]
      })
    };
  } else {
    approvalDocument = missing(
      'PR Approval Document',
      'No HOD approval decision is recorded for this PR.',
      'Pending / not recorded',
      { reference: requestReference }
    );
  }

  let handoverDocument;
  if (paymentRequest?.instructionId) {
    const accepted = Boolean(paymentRequest.acceptedAt && paymentRequest.acceptedBy);
    const acceptanceStatus = accepted ? 'ACCEPTED'
      : String(paymentRequest.instructionStatus || 'Pending').toUpperCase();
    const forwardedAmount = Number(paymentRequest.instructionAmount) > 0
      ? paymentRequest.instructionAmount : paymentRequest.paymentAmount;
    handoverDocument = {
      kind: 'record',
      title: 'Finance → Petty Cash Handover and Acceptance Document',
      status: acceptanceStatus,
      available: true,
      source: { sourceKey: 'paymentRequest', recordId: Number(paymentRequest.id) },
      sourceActionLabel: 'Open linked Finance record',
      official: makeOfficial({
        type: 'handover',
        title: 'FINANCE → PETTY CASH HANDOVER',
        reference: requestReference,
        status: acceptanceStatus,
        date: paymentRequest.instructionForwardedAt || paymentRequest.forwardedToPettyCashAt,
        meta: meta([
          ['PR reference', requestReference],
          ['Petty Cash instruction reference', paymentRequest.instructionReference],
          ['Finance officer who forwarded', paymentRequest.forwardedByName],
          ['Forwarded date', stamp(paymentRequest.instructionForwardedAt || paymentRequest.forwardedToPettyCashAt)],
          ['Amount authorized / forwarded', Number(forwardedAmount) > 0 ? money(forwardedAmount, paymentRequest.instructionCurrency || paymentRequest.paymentCurrency) : 'Not recorded'],
          ['Currency', paymentRequest.instructionCurrency || paymentRequest.paymentCurrency],
          ['Finance-selected payment method', paymentRequest.financePaymentMethod],
          ['Payment instructions / purpose', paymentRequest.instructionPurpose || paymentRequest.paymentPurpose],
          ['Beneficiary', paymentRequest.instructionRecipient || paymentRequest.paymentRecipient],
          ['Assigned Petty Cash officer', paymentRequest.assignedToName],
          ['Petty Cash acceptance status', acceptanceStatus],
          ['Accepted by', accepted ? paymentRequest.acceptedByName : null],
          ['Accepted date', accepted ? stamp(paymentRequest.acceptedAt) : null],
          ['Current Petty Cash instruction status', paymentRequest.instructionStatus]
        ]),
        notes: paymentRequest.instructionNotes || '',
        notesLabel: 'Petty Cash notes',
        signatures: [
          { label: 'Forwarded by Finance', name: paymentRequest.forwardedByName || '', date: stamp(paymentRequest.instructionForwardedAt || paymentRequest.forwardedToPettyCashAt) },
          ...(accepted ? [{ label: 'Accepted by Petty Cash', name: paymentRequest.acceptedByName || '', date: stamp(paymentRequest.acceptedAt) }] : [])
        ],
        footerNote: accepted
          ? 'Petty Cash acceptance is confirmed by the recorded accepted_by and accepted_at fields.'
          : 'Finance forwarding alone is not Petty Cash acceptance.'
      })
    };
  } else {
    handoverDocument = missing(
      'Finance → Petty Cash Handover and Acceptance Document',
      paymentRequest
        ? `No Petty Cash instruction is linked to this PR. Finance payment status: ${paymentRequest.paymentStatus || 'not recorded'}.`
        : 'No Finance payment request or Petty Cash instruction is linked to this PR.',
      paymentRequest?.paymentStatus || 'Not forwarded to Petty Cash',
      { reference: requestReference }
    );
  }

  const currency = paymentRequest?.instructionCurrency || paymentRequest?.paymentCurrency || 'RWF';
  const authorizedAmount = Number(paymentRequest?.instructionAmount) > 0
    ? Number(paymentRequest.instructionAmount) : Number(paymentRequest?.paymentAmount || 0);
  const authorizedCents = Math.round(authorizedAmount * 100);
  const paidCents = payments.reduce((total, payment) => (
    total + Math.round(Number(payment.amount || 0) * 100)
  ), 0);
  const paymentStatus = authorizedCents > 0 && paidCents >= authorizedCents
    ? 'PAID'
    : paidCents > 0 && authorizedCents > paidCents
      ? 'PARTIALLY PAID'
      : payments.length && authorizedCents <= 0
        ? 'Payment recorded; authorized amount unavailable'
        : paymentRequest?.paymentStatus || paymentRequest?.instructionStatus || 'No payment record';

  let paymentDocument;
  if (payments.length) {
    const remainingCents = Math.max(0, authorizedCents - paidCents);
    const paymentRows = payments.map((payment) => ({
      paymentDate: stamp(payment.paymentDate),
      paymentReference: payment.paymentReference || 'Not recorded',
      pettyCashOfficer: payment.paidByName || 'Officer record unavailable',
      recipient: payment.recipientName || paymentRequest?.instructionRecipient || paymentRequest?.paymentRecipient || 'Not recorded',
      amountPaid: money(payment.amount, currency),
      paymentMethod: payment.paymentMethod || 'Not recorded',
      paymentMethodDetails: payment.paymentMethod === 'MoMo'
        ? [payment.momoIdentificationType, payment.momoIdentificationValue].filter(Boolean).join(': ')
        : payment.paymentMethod === 'In hand' ? payment.handoverDetails || '' : '',
      remarks: payment.remarks || ''
    }));
    paymentDocument = {
      kind: 'record',
      title: 'Petty Cash Payment Confirmation Document',
      status: paymentStatus,
      available: true,
      source: { sourceKey: 'paymentRequest', recordId: Number(paymentRequest.id) },
      sourceActionLabel: 'Open linked Finance record',
      attachments: paymentAttachments.map((attachment) => ({
        ...attachment,
        downloadUrl: financeRole ? `/payments/documents/${attachment.id}` : null
      })),
      official: makeOfficial({
        type: 'payment-confirmation',
        title: 'PETTY CASH PAYMENT CONFIRMATION',
        reference: requestReference,
        status: paymentStatus,
        date: payments[payments.length - 1].paymentDate,
        meta: meta([
          ['PR reference', requestReference],
          ['Finance-authorized amount', authorizedCents > 0 ? money(authorizedAmount, currency) : 'Not recorded'],
          ['Amount paid from recorded transactions', money(paidCents / 100, currency)],
          ['Outstanding balance', authorizedCents > 0 ? money(remainingCents / 100, currency) : 'Cannot calculate without an authorized amount'],
          ['Final payment status', paymentStatus]
        ]),
        columns: [
          { key: 'paymentDate', label: 'Payment date', weight: 1.2 },
          { key: 'paymentReference', label: 'Receipt / transaction reference', weight: 1.8 },
          { key: 'pettyCashOfficer', label: 'Petty Cash officer', weight: 1.5 },
          { key: 'recipient', label: 'Recipient / beneficiary', weight: 1.5 },
          { key: 'amountPaid', label: 'Amount paid', weight: 1.1 },
          { key: 'paymentMethod', label: 'Payment method', weight: 1.1 },
          { key: 'paymentMethodDetails', label: 'Method details', weight: 1.5 },
          { key: 'remarks', label: 'Remarks', weight: 1.5 }
        ],
        rows: paymentRows,
        footerNote: authorizedCents <= 0
          ? 'Transactions are displayed from recorded Petty Cash payments; PAID is not shown because no authorized amount is recorded.'
          : paymentStatus === 'PAID'
            ? 'PAID is based on the sum of recorded Petty Cash payment transactions meeting or exceeding the authorized amount.'
            : paymentStatus === 'PARTIALLY PAID'
              ? 'PARTIALLY PAID is based on the recorded transactions and outstanding authorized balance.'
              : ''
      })
    };
  } else {
    paymentDocument = missing(
      'Petty Cash Payment Confirmation Document',
      'No Petty Cash payment transactions are recorded for this PR. A payment confirmation has not been generated.',
      paymentRequest?.paymentStatus || paymentRequest?.instructionStatus || 'No payment record',
      { reference: requestReference }
    );
  }

  return [
    { key: 'financeServiceRequest', title: FINANCE_SERVICE_STAGES[0], applicable: true, status: request.status || 'Recorded', documents: [requestDocument] },
    { key: 'financeServiceApproval', title: FINANCE_SERVICE_STAGES[1], applicable: true, status: approvalDocument.status, documents: [approvalDocument] },
    { key: 'financeServiceHandover', title: FINANCE_SERVICE_STAGES[2], applicable: true, status: handoverDocument.status, documents: [handoverDocument] },
    { key: 'financeServicePayment', title: FINANCE_SERVICE_STAGES[3], applicable: true, status: paymentDocument.status, documents: [paymentDocument] }
  ];
}

function addMeta(document, pairs) {
  if (!document?.official) return;
  document.official.meta = [...(document.official.meta || []), ...meta(pairs)];
}

function linkedRequisitionAttachment(attachment, requisitionId) {
  return {
    ...attachment,
    downloadUrl: `/procurement/received-requests/${requisitionId}/attachments/${attachment.id}`
  };
}

async function loadGoodsQuotationStage(requisitionId, requisitionReference, hasRfqs) {
  const quotations = await many(
    `SELECT q.id, q.rfq_id AS rfqId, q.supplier_id AS supplierId, q.amount,
        q.delivery_days AS deliveryDays, q.validity_days AS validityDays, q.notes,
        q.submitted_at AS submittedAt, q.created_at AS createdAt,
        f.reference AS rfqReference, s.name AS supplierName, s.email AS supplierEmail,
        s.contact_name AS supplierContact
       FROM quotations q
       JOIN rfqs f ON f.id = q.rfq_id
       JOIN suppliers s ON s.id = q.supplier_id
      WHERE f.requisition_id = ?
      ORDER BY f.id, q.submitted_at, q.id`,
    [requisitionId]
  );
  if (!quotations.length) {
    return {
      key: 'goodsQuotations',
      title: '4. Supplier Responses and Submitted Quotations',
      applicable: hasRfqs,
      status: hasRfqs ? 'Not yet received' : 'Not applicable',
      documents: [missing(
        'Supplier Responses and Quotations',
        hasRfqs ? 'No supplier quotation records are linked to this PR yet.' : 'No RFQ exists for this PR, so supplier responses are not applicable.',
        hasRfqs ? 'Not yet received' : 'Not applicable',
        { reference: requisitionReference }
      )]
    };
  }

  const quoteIds = quotations.map((quote) => Number(quote.id));
  const items = await many(
    `SELECT quotation_id AS quotationId, item_name AS item, COALESCE(description, '') AS description,
        quantity, unit, unit_price AS unitPrice, line_total AS lineTotal, COALESCE(comment, '') AS comment
       FROM quotation_items
      WHERE quotation_id IN (${quoteIds.map(() => '?').join(',')})
      ORDER BY quotation_id, id`,
    quoteIds
  );
  const itemsByQuote = new Map();
  for (const item of items) {
    const key = Number(item.quotationId);
    if (!itemsByQuote.has(key)) itemsByQuote.set(key, []);
    itemsByQuote.get(key).push(item);
  }

  const documents = quotations.map((quote) => {
    const quoteItems = itemsByQuote.get(Number(quote.id)) || [];
    const reference = `${quote.rfqReference} / Supplier quotation #${quote.id}`;
    return {
      kind: 'record',
      title: `Supplier Quotation — ${quote.supplierName}`,
      status: quote.submittedAt ? 'Submitted' : 'Submission recorded; date unavailable',
      available: true,
      source: { sourceKey: 'quotation', recordId: Number(quote.id) },
      official: makeOfficial({
        type: 'quotation',
        title: 'SUPPLIER GOODS QUOTATION',
        subtitle: quote.supplierName || '',
        reference,
        status: quote.submittedAt ? 'Submitted' : 'Submission recorded',
        date: quote.submittedAt || quote.createdAt,
        meta: meta([
          ['Original PR reference', requisitionReference],
          ['RFQ reference', quote.rfqReference],
          ['Supplier', quote.supplierName],
          ['Supplier email', quote.supplierEmail],
          ['Supplier contact', quote.supplierContact],
          ['Supplier quotation/reference number', `System quotation #${quote.id}; no separate supplier reference is stored`],
          ['Submission date', stamp(quote.submittedAt || quote.createdAt)],
          ['Total quoted amount', money(quote.amount, '')],
          ['Currency', 'Not recorded in the quotation record'],
          ['Delivery days', quote.deliveryDays],
          ['Validity days', quote.validityDays]
        ]),
        columns: [
          { key: 'item', label: 'Goods / item', weight: 1.8 },
          { key: 'description', label: 'Specification', weight: 2 },
          { key: 'quantity', label: 'Quantity', weight: 0.8, align: 'right' },
          { key: 'unit', label: 'Unit', weight: 0.7 },
          { key: 'unitPrice', label: 'Unit price', weight: 1, align: 'right' },
          { key: 'lineTotal', label: 'Line total', weight: 1, align: 'right' },
          { key: 'comment', label: 'Supplier comment', weight: 1.5 }
        ],
        rows: quoteItems,
        notes: quote.notes || '',
        notesLabel: 'Supplier terms / notes',
        footerNote: 'The quotation record does not store a separate supplier reference, currency, or attachment relationship.'
      })
    };
  });
  return {
    key: 'goodsQuotations',
    title: '4. Supplier Responses and Submitted Quotations',
    applicable: true,
    status: `${documents.length} quotation(s) recorded`,
    documents
  };
}

async function loadGoodsCommitteeStage(requisitionId, requisitionReference) {
  const reviews = await many(
    `SELECT review.id, review.rfq_id AS rfqId, review.recipient_name AS recipientName,
        review.recipient_email AS recipientEmail, review.recommended_supplier_id AS recommendedSupplierId,
        review.reason, review.report_snapshot AS reportSnapshot, review.status,
        review.sent_at AS sentAt, review.submitted_at AS submittedAt, review.created_at AS createdAt,
        rfq.reference AS rfqReference, rfq.status AS rfqStatus,
        rfq.selected_quotation_id AS selectedQuotationId,
        member.first_name AS memberFirstName, member.last_name AS memberLastName,
        creator.name AS createdByName, recommended.name AS recommendedSupplierName,
        quote.id AS recommendedQuotationId, quote.amount AS recommendedAmount,
        selected.supplier_id AS selectedSupplierId, selectedSupplier.name AS selectedSupplierName
       FROM rfq_committee_reviews review
       JOIN rfqs rfq ON rfq.id = review.rfq_id
       LEFT JOIN procurement_committee_members member ON member.id = review.committee_member_id
       LEFT JOIN users creator ON creator.id = review.created_by
       LEFT JOIN suppliers recommended ON recommended.id = review.recommended_supplier_id
       LEFT JOIN quotations quote
         ON quote.rfq_id = review.rfq_id AND quote.supplier_id = review.recommended_supplier_id
       LEFT JOIN quotations selected ON selected.id = rfq.selected_quotation_id
       LEFT JOIN suppliers selectedSupplier ON selectedSupplier.id = selected.supplier_id
      WHERE rfq.requisition_id = ?
      ORDER BY rfq.id, review.id`,
    [requisitionId]
  );
  if (!reviews.length) {
    const awarded = await many(
      `SELECT rfq.id AS rfqId, rfq.reference AS rfqReference, rfq.status,
          quote.id AS quotationId, supplier.name AS supplierName, quote.amount
         FROM rfqs rfq
         LEFT JOIN quotations quote ON quote.id = rfq.selected_quotation_id
         LEFT JOIN suppliers supplier ON supplier.id = quote.supplier_id
        WHERE rfq.requisition_id = ? AND rfq.status = 'Awarded'
        ORDER BY rfq.id`,
      [requisitionId]
    );
    if (awarded.length) {
      return {
        key: 'goodsCommittee',
        title: '5. Procurement Committee Evaluation and Recommendation',
        applicable: true,
        status: 'Award outcome recorded; committee review detail unavailable',
        documents: awarded.map((entry) => ({
          kind: 'record',
          title: 'Recorded RFQ Award Outcome',
          status: 'Awarded',
          available: true,
          source: { sourceKey: 'rfq', recordId: Number(entry.rfqId) },
          official: makeOfficial({
            type: 'recommendation',
            title: 'RECORDED RFQ AWARD OUTCOME',
            reference: entry.rfqReference,
            status: 'Awarded',
            meta: meta([
              ['Original PR reference', requisitionReference],
              ['RFQ reference', entry.rfqReference],
              ['Selected quotation', entry.quotationId ? `Quotation #${entry.quotationId}` : null],
              ['Awarded supplier', entry.supplierName],
              ['Recorded quotation amount', entry.amount === null ? null : money(entry.amount, '')],
              ['Currency', entry.amount === null ? null : 'Not recorded in the quotation record']
            ]),
            footerNote: 'No committee review record is available for this recorded award.'
          })
        }))
      };
    }
    return {
      key: 'goodsCommittee',
      title: '5. Procurement Committee Evaluation and Recommendation',
      applicable: true,
      status: 'Not yet evaluated',
      documents: [missing(
        'Committee Evaluation and Recommendation',
        'No Procurement Committee review or award record is linked to this PR yet.',
        'Not yet recorded',
        { reference: requisitionReference }
      )]
    };
  }

  const documents = [];
  for (const review of reviews) {
    const decisions = await many(
      `SELECT committeeDecision.decision, committeeDecision.reason,
          committeeDecision.responder_name AS responderName, committeeDecision.decided_at AS decidedAt,
          supplier.name AS supplierName
         FROM rfq_committee_decisions committeeDecision
         LEFT JOIN suppliers supplier ON supplier.id = committeeDecision.supplier_id
        WHERE committeeDecision.review_id = ?
        ORDER BY committeeDecision.id`,
      [review.id]
    );
    const snapshot = safeJson(review.reportSnapshot) || {};
    const comparisonRows = (Array.isArray(snapshot.suppliers) ? snapshot.suppliers : []).map((supplier) => ({
      supplier: supplier.name || 'Supplier',
      quotation: supplier.quotationId ? `Quotation #${supplier.quotationId}` : 'No quotation recorded',
      amount: supplier.amount === null || supplier.amount === undefined ? 'Not recorded' : money(supplier.amount, ''),
      currency: supplier.amount === null || supplier.amount === undefined ? '' : 'Not recorded in quotation record',
      delivery: supplier.deliveryDays ? `${supplier.deliveryDays} day(s)` : 'Not recorded',
      qualityScore: supplier.qualityScore ?? 'Not recorded',
      ratingScore: supplier.ratingScore ?? 'Not recorded',
      goods: (supplier.items || []).map((item) =>
        `${item.itemName || item.item || 'Item'} — ${item.quantity ?? ''} ${item.unit || ''}`.trim()
      ).join('; ')
    }));
    const decisionNotes = decisions.map((decision) => [
      `${decision.supplierName || 'Supplier'}: ${decision.decision}`,
      decision.responderName ? `by ${decision.responderName}` : '',
      decision.decidedAt ? `at ${stamp(decision.decidedAt)}` : '',
      decision.reason || ''
    ].filter(Boolean).join(' — ')).join('\n');
    const memberName = [review.memberFirstName, review.memberLastName].filter(Boolean).join(' ')
      || review.createdByName || review.recipientName;
    const recommendedSupplier = review.recommendedSupplierName
      || (snapshot.recommendation && snapshot.recommendation.supplierName);
    const awardStatus = review.rfqStatus === 'Awarded' && review.selectedQuotationId
      ? 'AWARDED'
      : review.status || 'Recorded';
    documents.push({
      kind: 'record',
      title: 'Committee Evaluation / Recommendation',
      status: awardStatus,
      available: true,
      source: { sourceKey: 'committeeReview', recordId: Number(review.id) },
      official: makeOfficial({
        type: 'recommendation',
        title: 'PROCUREMENT COMMITTEE EVALUATION AND RECOMMENDATION',
        reference: review.rfqReference,
        status: awardStatus,
        date: review.submittedAt || review.createdAt,
        meta: meta([
          ['Original PR reference', requisitionReference],
          ['RFQ reference', review.rfqReference],
          ['Committee member / recipient', memberName],
          ['Committee response status', review.status],
          ['Evaluation date', stamp(review.submittedAt || review.createdAt)],
          ['Recommended supplier', recommendedSupplier],
          ['Recommended quotation', review.recommendedQuotationId ? `Quotation #${review.recommendedQuotationId}` : null],
          ['Recommended amount', review.recommendedAmount === null ? null : money(review.recommendedAmount, '')],
          ['Recommendation currency', review.recommendedAmount === null ? null : 'Not recorded in quotation record'],
          ['Awarded supplier', review.rfqStatus === 'Awarded' ? review.selectedSupplierName : null],
          ['Awarded quotation', review.rfqStatus === 'Awarded' && review.selectedQuotationId ? `Quotation #${review.selectedQuotationId}` : null],
          ['Committee recommendation status', review.rfqStatus === 'Awarded' ? 'Awarded' : review.status]
        ]),
        columns: [
          { key: 'supplier', label: 'Supplier considered', weight: 1.5 },
          { key: 'quotation', label: 'Quotation', weight: 1.1 },
          { key: 'amount', label: 'Quoted amount', weight: 1.1 },
          { key: 'currency', label: 'Currency', weight: 1.2 },
          { key: 'delivery', label: 'Delivery', weight: 1 },
          { key: 'qualityScore', label: 'Quality score', weight: 0.9 },
          { key: 'ratingScore', label: 'Rating score', weight: 0.9 },
          { key: 'goods', label: 'Quoted goods', weight: 2 }
        ],
        rows: comparisonRows,
        notes: [
          review.reason || snapshot.recommendation?.reason || '',
          decisions.length ? `Recorded committee decisions:\n${decisionNotes}` : 'No individual committee decision is recorded for this review.'
        ].filter(Boolean).join('\n\n'),
        notesLabel: 'Recommendation justification and recorded decisions',
        footerNote: 'Comparison values and scores are taken from the committee report snapshot; no supplier was selected by price alone. The committee review schema does not store separate meeting-minutes attachments.'
      })
    });
  }
  return {
    key: 'goodsCommittee',
    title: '5. Procurement Committee Evaluation and Recommendation',
    applicable: true,
    status: `${documents.length} committee record(s)`,
    documents
  };
}

async function loadGoodsEmailStage(requisitionId, requisitionReference, rfqDocuments) {
  const rows = await many(
    `SELECT rfq.id AS rfqId, rfq.reference AS rfqReference, rfq.sender_name AS senderName,
        creator.name AS procurementOfficerName,
        supplier.id AS supplierId, supplier.name AS supplierName, supplier.email AS supplierEmail,
        delivery.id AS deliveryId, delivery.recipient_email AS recipientEmail,
        delivery.status AS deliveryStatus, delivery.attempts, delivery.sent_at AS sentAt,
        delivery.accepted_at AS acceptedAt, delivery.delivered_at AS deliveredAt,
        delivery.bounced_at AS bouncedAt, delivery.opened_at AS openedAt,
        delivery.provider_message_id AS providerMessageId,
        delivery.provider_response AS providerResponse, delivery.error_details AS errorDetails,
        (SELECT token.token_hash FROM rfq_shared_link_tokens token
          WHERE token.rfq_id = rfq.id ORDER BY token.created_at DESC LIMIT 1) AS sharedLinkTokenHash,
        (SELECT token.expires_at FROM rfq_shared_link_tokens token
          WHERE token.rfq_id = rfq.id ORDER BY token.created_at DESC LIMIT 1) AS linkExpiresAt,
        (SELECT token.revoked_at FROM rfq_shared_link_tokens token
          WHERE token.rfq_id = rfq.id ORDER BY token.created_at DESC LIMIT 1) AS linkRevokedAt
       FROM rfqs rfq
       JOIN rfq_suppliers invited ON invited.rfq_id = rfq.id
       JOIN suppliers supplier ON supplier.id = invited.supplier_id
       LEFT JOIN users creator ON creator.id = rfq.created_by
       LEFT JOIN rfq_email_deliveries delivery
         ON delivery.rfq_id = rfq.id AND delivery.supplier_id = supplier.id
      WHERE rfq.requisition_id = ?
      ORDER BY rfq.id, supplier.name, delivery.id`,
    [requisitionId]
  );
  const byRfq = new Map();
  for (const row of rows) {
    const key = Number(row.rfqId);
    if (!byRfq.has(key)) byRfq.set(key, []);
    const expires = row.linkExpiresAt ? new Date(row.linkExpiresAt).getTime() : null;
    const linkStatus = !row.sharedLinkTokenHash ? 'Not recorded'
      : row.linkRevokedAt ? 'Revoked'
      : expires !== null && Number.isFinite(expires) && expires <= Date.now() ? 'Expired'
        : 'Available; secure token not exposed';
    byRfq.get(key).push({
      supplier: row.supplierName,
      procurementOfficer: row.procurementOfficerName || row.senderName || 'Not recorded',
      recipientEmail: row.recipientEmail || row.supplierEmail || 'Not recorded',
      emailSubject: 'Not stored in the RFQ delivery record',
      emailStatus: row.deliveryId ? row.deliveryStatus : 'Invitation recorded; no email attempt recorded',
      attempts: row.deliveryId ? row.attempts : 0,
      sentAt: row.sentAt ? stamp(row.sentAt) : 'Not recorded',
      providerAcceptedAt: row.acceptedAt ? stamp(row.acceptedAt) : '',
      deliveredAt: row.deliveredAt ? stamp(row.deliveredAt) : '',
      bouncedAt: row.bouncedAt ? stamp(row.bouncedAt) : '',
      openedAt: row.openedAt ? stamp(row.openedAt) : '',
      providerMessageId: row.providerMessageId || '',
      providerResponse: row.providerResponse || '',
      failureDetails: row.errorDetails || '',
      supplierRfqLink: linkStatus
    });
  }

  const documents = [];
  for (const rfqDocument of rfqDocuments) {
    const rfqId = Number(rfqDocument.source.recordId);
    const emailRows = byRfq.get(rfqId) || [];
    if (!emailRows.length) {
      documents.push(missing(
        'Supplier Invitations and RFQ Email Records',
        'No supplier invitation or RFQ email delivery records are linked to this RFQ.',
        'No delivery records',
        { reference: rfqDocument.official.reference }
      ));
      continue;
    }
    const attemptCount = emailRows.filter((row) => row.attempts > 0).length;
    documents.push({
      kind: 'record',
      title: 'Supplier Invitations and RFQ Email Delivery Records',
      status: `${attemptCount} delivery attempt record(s)`,
      available: true,
      source: rfqDocument.source,
      sourceActionLabel: 'Open RFQ record',
      official: makeOfficial({
        type: 'email-delivery-log',
        title: 'PROCUREMENT RFQ INVITATIONS AND EMAIL DELIVERY LOG',
        reference: rfqDocument.official.reference,
        status: `${attemptCount} delivery attempt record(s)`,
        date: rfqDocument.official.date,
        meta: meta([
          ['Original PR reference', requisitionReference],
          ['RFQ reference', rfqDocument.official.reference],
          ['Procurement officer', emailRows[0]?.procurementOfficer],
          ['Email subject', 'Not persisted with the delivery record'],
          ['Secure RFQ link', 'Link state is shown per supplier; token values are not exposed']
        ]),
        columns: [
          { key: 'supplier', label: 'Invited supplier', weight: 1.4 },
          { key: 'recipientEmail', label: 'Recipient email', weight: 1.8 },
          { key: 'emailSubject', label: 'Email subject', weight: 1.6 },
          { key: 'emailStatus', label: 'Recorded status', weight: 1.1 },
          { key: 'attempts', label: 'Attempts', weight: 0.6 },
          { key: 'sentAt', label: 'Sent at', weight: 1 },
          { key: 'providerAcceptedAt', label: 'Provider accepted', weight: 1 },
          { key: 'deliveredAt', label: 'Delivered at', weight: 1 },
          { key: 'bouncedAt', label: 'Bounced at', weight: 1 },
          { key: 'openedAt', label: 'Opened at', weight: 1 },
          { key: 'supplierRfqLink', label: 'Secure link', weight: 1.7 },
          { key: 'providerMessageId', label: 'Provider message ID', weight: 1.4 },
          { key: 'providerResponse', label: 'Provider response', weight: 1.5 },
          { key: 'failureDetails', label: 'Failure details', weight: 2 }
        ],
        rows: emailRows,
        footerNote: 'A supplier invitation is not treated as a successful send unless the delivery record reports that outcome.'
      })
    });
  }
  if (!rfqDocuments.length) {
    return {
      key: 'goodsEmails',
      title: '3. Procurement Supplier Invitations and RFQ Emails',
      applicable: false,
      status: 'Not applicable',
      documents: [missing('Supplier Invitations and RFQ Email Records', 'No RFQ exists for this PR.', 'Not applicable', { reference: requisitionReference })]
    };
  }
  return {
    key: 'goodsEmails',
    title: '3. Procurement Supplier Invitations and RFQ Emails',
    applicable: true,
    status: `${documents.length} RFQ email record group(s)`,
    documents
  };
}

async function loadGoodsPaymentStage(requisitionId, requisitionReference, user) {
  const allowed = new Set(visibleArchiveSources(user).map((source) => source.key));
  if (!allowed.has('paymentRequest')) {
    return {
      key: 'goodsFinancePayment',
      title: '8. Finance Payment Document',
      applicable: false,
      restricted: true,
      status: 'Restricted',
      documents: [missing(
        'Finance Payment Document',
        'Your current archive permissions do not allow access to Finance payment-request records.',
        'Restricted',
        { reference: requisitionReference }
      )]
    };
  }

  const requests = await many(
    `SELECT request.id, request.reference, request.requisition_id AS requisitionId,
        request.purchase_order_id AS purchaseOrderId, request.invoice_id AS invoiceId,
        request.original_document_ref AS originalDocumentRef, request.amount,
        request.amount_paid AS amountPaid, request.currency, request.status,
        request.finance_decision AS financeDecision, request.finance_decision_at AS financeDecisionAt,
        request.finance_comments AS financeComments, request.finance_reason AS financeReason,
        request.payment_method AS paymentMethod, request.bank_name AS bankName,
        request.bank_transfer_number AS bankTransferNumber,
        request.payment_method_selected_at AS paymentMethodSelectedAt,
        request.completed_at AS completedAt, request.created_at AS createdAt,
        request.supplier_name AS supplierName, request.recipient_name AS recipientName,
        finance.name AS financeOfficer, methodUser.name AS paymentMethodSelectedBy,
        po.reference AS poReference, poRfq.reference AS poRfqReference,
        invoice.reference AS invoiceReference, invoice.status AS invoiceStatus,
        invoice.paid_at AS invoicePaidAt, invoicePo.reference AS invoicePoReference,
        invoiceRfq.reference AS invoiceRfqReference,
        invoiceRfq.requisition_id AS invoiceRequisitionId,
        poRfq.requisition_id AS poRequisitionId
       FROM payment_requests request
       LEFT JOIN purchase_orders po ON po.id = request.purchase_order_id
       LEFT JOIN rfqs poRfq ON poRfq.id = po.rfq_id
       LEFT JOIN invoices invoice ON invoice.id = request.invoice_id
       LEFT JOIN purchase_orders invoicePo ON invoicePo.id = invoice.purchase_order_id
       LEFT JOIN rfqs invoiceRfq ON invoiceRfq.id = invoicePo.rfq_id
       LEFT JOIN users finance ON finance.id = request.finance_decided_by
       LEFT JOIN users methodUser ON methodUser.id = request.payment_method_selected_by
      WHERE (request.requisition_id = ? OR poRfq.requisition_id = ? OR invoiceRfq.requisition_id = ?)
        AND (request.purchase_order_id IS NULL OR poRfq.requisition_id = ?)
        AND (request.invoice_id IS NULL OR invoiceRfq.requisition_id = ?)
      ORDER BY request.created_at, request.id`,
    [requisitionId, requisitionId, requisitionId, requisitionId, requisitionId]
  );
  if (!requests.length) {
    return {
      key: 'goodsFinancePayment',
      title: '8. Finance Payment Document',
      applicable: true,
      status: 'No Finance payment request recorded',
      documents: [missing(
        'Finance Payment Document',
        'No Finance payment request is linked to this PR or to a Purchase Order for this PR.',
        'Not yet recorded',
        { reference: requisitionReference }
      )]
    };
  }

  const documents = [];
  for (const request of requests) {
    const payments = await many(
      `SELECT payment.id, payment.amount, payment.payment_method AS paymentMethod,
          payment.payment_date AS paymentDate, payment.recipient_name AS recipientName,
          payment.payment_reference AS paymentReference, payment.remarks,
          payment.handover_details AS handoverDetails, payer.name AS paidByName
         FROM petty_cash_payments payment
         LEFT JOIN petty_cash_instructions instruction ON instruction.id = payment.instruction_id
         LEFT JOIN users payer ON payer.id = payment.paid_by
        WHERE instruction.payment_request_id = ?
          AND (payment.payment_request_id IS NULL OR payment.payment_request_id = ?)
        ORDER BY payment.payment_date, payment.id`,
      [request.id, request.id]
    );
    const paymentIds = payments.map((payment) => Number(payment.id));
    const paymentDocuments = await many(
      `SELECT document.id, document.file_name AS fileName, document.mime_type AS mimeType,
          document.file_size AS fileSize, document.document_type AS documentType
         FROM payment_documents document
        WHERE document.source_requisition_attachment_id IS NULL
          AND document.document_type IN ('Payment Proof', 'Receipt', 'Supporting')
          AND (document.payment_request_id = ?
            OR document.instruction_id IN (
              SELECT instruction.id FROM petty_cash_instructions instruction
               WHERE instruction.payment_request_id = ?)
            ${paymentIds.length ? `OR document.payment_id IN (${paymentIds.map(() => '?').join(',')})` : ''})
        ORDER BY document.created_at, document.id`,
      [request.id, request.id, ...paymentIds]
    );
    const currency = request.currency || 'Not recorded';
    const authorizedCents = Math.round(Number(request.amount || 0) * 100);
    const transactionCents = payments.reduce((sum, payment) =>
      sum + Math.round(Number(payment.amount || 0) * 100), 0);
    const isRecordedBankCompletion = request.paymentMethod === 'Bank Transfer'
      && request.status === 'Payment Completed'
      && request.completedAt
      && Number(request.amountPaid || 0) >= Number(request.amount || 0)
      && Boolean(request.bankTransferNumber);
    const paidCents = isRecordedBankCompletion
      ? Math.round(Number(request.amountPaid) * 100)
      : transactionCents;
    const confirmedComplete = authorizedCents > 0 && paidCents >= authorizedCents
      && (payments.length > 0 || isRecordedBankCompletion);
    const paymentStatus = confirmedComplete ? 'PAID'
      : paidCents > 0 && authorizedCents > paidCents ? 'PARTIALLY PAID'
        : request.financeDecision === 'Rejected' || request.status === 'Finance Rejected' ? 'REJECTED'
          : request.financeDecision === 'Approved' || request.status === 'Finance Approved' ? 'APPROVED'
            : request.status === 'Partially Paid'
              ? 'Partially Paid recorded; transaction details unavailable'
              : request.status === 'Payment Completed'
              ? 'Payment Completed recorded; transaction confirmation incomplete'
              : request.status || 'PENDING';
    const transactionRows = payments.map((payment) => ({
      paymentDate: stamp(payment.paymentDate),
      transactionReference: payment.paymentReference || 'Not recorded',
      amountPaid: money(payment.amount, currency),
      paymentMethod: payment.paymentMethod || request.paymentMethod || 'Not recorded',
      financeOfficer: payment.paidByName || 'Not recorded',
      beneficiary: payment.recipientName || request.recipientName || request.supplierName || 'Not recorded',
      details: payment.remarks || payment.handoverDetails || ''
    }));
    if (isRecordedBankCompletion && !transactionRows.length) {
      transactionRows.push({
        paymentDate: stamp(request.completedAt),
        transactionReference: request.bankTransferNumber,
        amountPaid: money(request.amountPaid, currency),
        paymentMethod: 'Bank Transfer',
        financeOfficer: request.financeOfficer || 'Finance officer not recorded',
        beneficiary: request.recipientName || request.supplierName || 'Not recorded',
        details: request.bankName ? `Bank: ${request.bankName}` : ''
      });
    }
    const attachmentRows = paymentDocuments.map((attachment) => ({
      ...attachment,
      downloadUrl: rolesOf(user).has('finance') || rolesOf(user).has('petty_cash')
        ? `/payments/documents/${attachment.id}`
        : null
    }));
    const outstandingCents = Math.max(0, authorizedCents - paidCents);
    documents.push({
      kind: 'record',
      title: 'Finance Payment Request / Payment Record',
      status: paymentStatus,
      available: true,
      source: { sourceKey: 'paymentRequest', recordId: Number(request.id) },
      sourceActionLabel: 'Open Finance payment record',
      attachments: attachmentRows,
      official: makeOfficial({
        type: 'finance-payment',
        title: 'FINANCE PAYMENT RECORD',
        reference: request.reference,
        status: paymentStatus,
        date: request.completedAt || request.financeDecisionAt || request.createdAt,
        meta: meta([
          ['Original PR reference', requisitionReference],
          ['Related PO reference', request.poReference || request.invoicePoReference],
          ['Related RFQ reference', request.poRfqReference || request.invoiceRfqReference],
          ['Invoice reference', request.invoiceReference],
          ['Supplier / beneficiary', request.supplierName || request.recipientName],
          ['Payment request/reference', request.reference],
          ['Authorized payment amount', money(request.amount, currency)],
          ['Currency', request.currency || 'Not recorded'],
          ['Finance decision', request.financeDecision],
          ['Finance officer', request.financeOfficer],
          ['Payment method', request.paymentMethod],
          ['Payment method recorded by', request.paymentMethodSelectedBy],
          ['Payment date / completion date', stamp(request.completedAt)],
          ['Bank transfer reference', request.bankTransferNumber],
          ['Recorded payment transactions', money(paidCents / 100, currency)],
          ['Outstanding balance', authorizedCents ? money(outstandingCents / 100, currency) : 'Cannot calculate without an authorized amount'],
          ['Invoice status', request.invoiceStatus],
          ['Invoice paid date', stamp(request.invoicePaidAt)],
          ['Payment status', paymentStatus]
        ]),
        columns: [
          { key: 'paymentDate', label: 'Payment date', weight: 1.1 },
          { key: 'transactionReference', label: 'Transaction / receipt reference', weight: 1.6 },
          { key: 'amountPaid', label: 'Amount paid', weight: 1.1 },
          { key: 'paymentMethod', label: 'Payment method', weight: 1.1 },
          { key: 'financeOfficer', label: 'Officer', weight: 1.4 },
          { key: 'beneficiary', label: 'Beneficiary', weight: 1.5 },
          { key: 'details', label: 'Details', weight: 1.8 }
        ],
        rows: transactionRows,
        notes: request.financeComments || request.financeReason || '',
        notesLabel: 'Finance comments',
        footerNote: confirmedComplete
          ? 'PAID is shown only when recorded Petty Cash transactions or the completed Finance bank-transfer record confirm the full authorized amount.'
          : 'Payment-request status alone is not treated as proof that the full payment was completed.'
      })
    });
  }
  return {
    key: 'goodsFinancePayment',
    title: '8. Finance Payment Document',
    applicable: true,
    status: `${documents.length} Finance payment record(s)`,
    documents
  };
}

async function loadProcurementGoodsStages(requisitionId, user) {
  const request = await one(
    `SELECT r.id, r.reference, r.request_type AS requestType, r.status, r.location,
        r.routing_destination AS routingDestination, r.hod_destination AS hodDestination,
        r.supervisor_decision AS supervisorDecision, r.supervisor_decision_at AS supervisorDecisionAt,
        r.supervisor_notes AS supervisorNotes, r.supervisor_id AS supervisorId,
        r.routed_at AS routedAt, r.routed_by_supervisor AS routedBySupervisor,
        r.forwarded_at AS forwardedAt, r.forwarded_by_supervisor AS forwardedBySupervisor,
        r.hod_id AS hodId, r.hod_decision AS hodDecision,
        r.hod_decision_at AS hodDecisionAt, r.hod_comments AS hodComments,
        r.hod_rejection_reason AS hodRejectionReason,
        supervisor.name AS supervisorName, router.name AS routedByName,
        forwarder.name AS forwardedByName, approver.name AS approverName
       FROM requisitions r
       LEFT JOIN users supervisor ON supervisor.id = r.supervisor_id
       LEFT JOIN users router ON router.id = r.routed_by_supervisor
       LEFT JOIN users forwarder ON forwarder.id = r.forwarded_by_supervisor
       LEFT JOIN users approver ON approver.id = r.hod_id
      WHERE r.id = ?`,
    [requisitionId]
  );
  if (!request || String(request.requestType || '').toUpperCase() !== 'GOODS') return null;
  const routeRecorded = request.hodDestination === 'Procurement'
    || request.routingDestination === 'Procurement'
    || ['Forwarded to Procurement', 'Under Procurement Review', 'HOD Approved - Sent to Procurement', 'In procurement'].includes(request.status);
  if (!routeRecorded) return null;

  const [items, attachments, activities, requisitionStage, rfqStage] = await Promise.all([
    many(
      `SELECT item_name AS item, COALESCE(description, '') AS description, quantity, unit,
          COALESCE(remarks, '') AS remarks
         FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [requisitionId]
    ),
    many(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize,
          created_at AS createdAt
         FROM requisition_attachments WHERE requisition_id = ? ORDER BY created_at, id`,
      [requisitionId]
    ),
    many(
      `SELECT activity.action, activity.details, activity.previous_status AS previousStatus,
          activity.new_status AS newStatus, activity.created_at AS createdAt,
          COALESCE(actor.name, 'System') AS actor
         FROM requisition_activity activity
         LEFT JOIN users actor ON actor.id = activity.user_id
        WHERE activity.requisition_id = ? AND activity.action = 'procurement_review_started'
        ORDER BY activity.created_at, activity.id`,
      [requisitionId]
    ),
    loadRequisitionStage(requisitionId),
    loadRfqStage(requisitionId)
  ]);
  const rfqDocuments = (rfqStage.documents || []).filter((document) =>
    document.source?.sourceKey === 'rfq' && document.official);
  const rfqReferences = rfqDocuments.map((document) => document.official.reference);
  const requestAttachments = attachments.map((attachment) =>
    linkedRequisitionAttachment(attachment, request.id));

  let firstDocuments;
  if (rfqDocuments.length) {
    firstDocuments = rfqDocuments.map((document) => {
      const invitedSuppliers = (document.official.rows || []).map((supplier) =>
        supplier.email ? `${supplier.name || 'Supplier'} <${supplier.email}>` : supplier.name
      ).filter(Boolean).join('; ');
      document.title = 'Original RFQ and Supervisor Review';
      document.official.title = 'ORIGINAL REQUEST FOR QUOTATION';
      document.official.meta = [
        ...meta([
          ['Original PR reference', request.reference],
          ['Supervisor', request.supervisorName],
          ['Supervisor decision', request.supervisorDecision],
          ['Supervisor decision date', stamp(request.supervisorDecisionAt)],
          ['Supervisor routing destination', request.routingDestination],
          ['Supervisor routing officer', request.routedByName],
          ['Supervisor routing date', stamp(request.routedAt)],
          ['Invited suppliers', invitedSuppliers || 'None recorded']
        ]),
        ...(document.official.meta || [])
      ];
      document.official.rows = items;
      document.official.columns = [
        { key: 'item', label: 'Goods / item', weight: 1.8 },
        { key: 'description', label: 'Specification', weight: 2.2 },
        { key: 'quantity', label: 'Requested quantity', weight: 0.9, align: 'right' },
        { key: 'unit', label: 'Unit', weight: 0.7 },
        { key: 'remarks', label: 'Remarks', weight: 1.5 }
      ];
      document.official.notes = [
        request.supervisorNotes ? `Supervisor comments: ${request.supervisorNotes}` : '',
        document.official.notes || ''
      ].filter(Boolean).join('\n\n');
      document.official.notesLabel = 'Supervisor comments / RFQ instructions';
      document.attachments = requestAttachments;
      document.official.footerNote = 'RFQ and supporting PR attachments are retrieved through their original requisition relationship.';
      return document;
    });
  } else {
    firstDocuments = [
      ...(requisitionStage.documents || []).slice(0, 2).map((document) => ({
        ...document,
        attachments: document.source?.sourceKey === 'requisition' ? requestAttachments : document.attachments
      })),
      missing('Original RFQ', 'No RFQ record is linked to this Goods PR yet.', 'Not yet generated', { reference: request.reference })
    ];
  }
  const firstStage = {
    key: 'goodsRfq',
    title: '1. Supervisor Review / Original RFQ',
    applicable: true,
    status: rfqDocuments.length ? `${rfqDocuments.length} RFQ record(s)` : 'RFQ not yet generated',
    documents: firstDocuments
  };

  const approvalDocuments = [];
  if (request.hodDecision || request.hodDecisionAt) {
    const verifiedApproval = request.hodDecision === 'Approved'
      && request.hodDestination === 'Procurement' && request.hodId != null;
    const status = verifiedApproval
      ? 'APPROVED'
      : request.hodDecision === 'Approved'
        ? 'Approval record incomplete'
        : request.hodDecision || 'Decision recorded';
    approvalDocuments.push({
      kind: 'record',
      title: 'Recorded PR Approval for Procurement',
      status,
      available: true,
      source: { sourceKey: 'requisition', recordId: Number(request.id) },
      sourceActionLabel: 'Open source PR',
      official: makeOfficial({
        type: 'approval',
        title: 'GOODS PR APPROVAL AND ROUTING RECORD',
        reference: request.reference,
        status,
        date: request.hodDecisionAt,
        meta: meta([
          ['Original PR reference', request.reference],
          ['Related RFQ references', rfqReferences.join(', ')],
          ['Approval status', verifiedApproval ? 'APPROVED' : status],
          ['Approver / HOD', request.approverName || (request.hodId ? `User #${request.hodId}` : null)],
          ['Approval date', stamp(request.hodDecisionAt)],
          ['Approved destination', request.hodDestination],
          ['Approval comments', request.hodComments || request.hodRejectionReason]
        ]),
        notes: 'This is the stored approval of the Goods PR for Procurement. The current workflow does not record a separate RFQ approval decision.',
        notesLabel: 'Workflow accuracy'
      })
    });
  } else if (request.supervisorDecision || request.forwardedBySupervisor) {
    approvalDocuments.push({
      kind: 'record',
      title: 'Supervisor Procurement Routing Record',
      status: request.supervisorDecision || 'Forwarded',
      available: true,
      source: { sourceKey: 'requisition', recordId: Number(request.id) },
      sourceActionLabel: 'Open source PR',
      official: makeOfficial({
        type: 'approval',
        title: 'SUPERVISOR PROCUREMENT ROUTING RECORD',
        reference: request.reference,
        status: request.supervisorDecision || 'Forwarded',
        date: request.supervisorDecisionAt || request.forwardedAt,
        meta: meta([
          ['Original PR reference', request.reference],
          ['Related RFQ references', rfqReferences.join(', ')],
          ['Supervisor', request.supervisorName],
          ['Decision', request.supervisorDecision],
          ['Comments', request.supervisorNotes],
          ['Forwarded by', request.forwardedByName],
          ['Forwarded date', stamp(request.forwardedAt)]
        ])
      })
    });
  } else {
    approvalDocuments.push(missing(
      'PR Approval / Procurement Routing Record',
      'No Supervisor or HOD approval/routing event is recorded for this PR.',
      'Not recorded',
      { reference: request.reference }
    ));
  }
  approvalDocuments.push(missing(
    'Separate RFQ Approval Record',
    'The existing workflow records Supervisor/HOD approval of the PR and RFQ issue events, but has no separate RFQ-approval record. No RFQ approval is inferred.',
    'Not recorded',
    { reference: rfqReferences.join(', ') || request.reference }
  ));
  for (const rfqDocument of rfqDocuments) {
    const matchingActivity = activities.find((activity) =>
      safeJson(activity.details)?.rfqReference === rfqDocument.official.reference);
    if (!matchingActivity) {
      approvalDocuments.push(missing(
        'RFQ Forwarding to Procurement',
        `No procurement-review-started audit event is linked to RFQ ${rfqDocument.official.reference}.`,
        'Not recorded',
        { reference: rfqDocument.official.reference }
      ));
      continue;
    }
    approvalDocuments.push({
      kind: 'record',
      title: 'RFQ Forwarding to Procurement Audit Record',
      status: 'FORWARDED',
      available: true,
      source: rfqDocument.source,
      sourceActionLabel: 'Open RFQ record',
      official: makeOfficial({
        type: 'routing',
        title: 'RFQ FORWARDING TO PROCUREMENT',
        reference: rfqDocument.official.reference,
        status: 'FORWARDED',
        date: matchingActivity.createdAt,
        meta: meta([
          ['RFQ reference', rfqDocument.official.reference],
          ['Original PR reference', request.reference],
          ['Forwarding / processing officer', matchingActivity.actor],
          ['Forwarding date', stamp(matchingActivity.createdAt)],
          ['Previous PR status', matchingActivity.previousStatus],
          ['Recorded next PR status', matchingActivity.newStatus]
        ])
      })
    });
  }
  const approvalStage = {
    key: 'goodsRfqApproval',
    title: '2. RFQ Approval and Forwarding to Procurement',
    applicable: true,
    status: approvalDocuments.some((document) => document.status === 'APPROVED')
      ? 'PR approval recorded; RFQ approval is not separately recorded'
      : 'RFQ approval status not recorded',
    documents: approvalDocuments
  };

  const [emailStage, quoteStage, committeeStage, poStage, grnStage, paymentStage] = await Promise.all([
    loadGoodsEmailStage(requisitionId, request.reference, rfqDocuments),
    loadGoodsQuotationStage(requisitionId, request.reference, rfqDocuments.length > 0),
    loadGoodsCommitteeStage(requisitionId, request.reference),
    loadPoStage(requisitionId),
    loadGrnStage(requisitionId, 'GOODS'),
    loadGoodsPaymentStage(requisitionId, request.reference, user)
  ]);
  const poRows = await many(
    `SELECT po.id, po.reference, po.status, po.total, po.created_at AS createdAt,
        rfq.reference AS rfqReference
       FROM purchase_orders po
       JOIN rfqs rfq ON rfq.id = po.rfq_id
      WHERE rfq.requisition_id = ?
      ORDER BY po.id`,
    [requisitionId]
  );
  const poByReference = new Map(poRows.map((po) => [po.reference, po]));
  const purchaseOrderDocuments = (poStage.documents || []).map((document) => {
    const poReference = document.official?.reference;
    const po = poByReference.get(poReference);
    if (!document.official || !po) return document;
    addMeta(document, [
      ['Original PR reference', request.reference],
      ['Related RFQ reference', po.rfqReference],
      ['Delivery location', request.location]
    ]);
    if (document.source?.sourceKey === 'purchaseOrder') {
      document.official.meta = (document.official.meta || []).map((field) =>
        field.label === 'Total amount'
          ? { ...field, value: money(po.total, '') }
          : field.label === 'Currency'
            ? { ...field, value: 'Not recorded in the Purchase Order record' }
            : field
      );
      document.official.totals = (document.official.totals || []).map((total) => ({
        ...total,
        value: typeof total.value === 'string' ? total.value.replace(/^RWF\s*/, '') : total.value
      }));
      document.official.footerNote = 'The Purchase Order record has no currency or attachment field; the original PO data is shown without assigning an unstored currency.';
    }
    return document;
  });
  const purchaseOrderStage = {
    ...poStage,
    key: 'goodsPurchaseOrder',
    title: '6. Purchase Order (OP/PO)',
    documents: purchaseOrderDocuments
  };

  const receiptStatuses = await many(
    `SELECT po.reference AS poReference, po.status AS poStatus
       FROM purchase_orders po
       JOIN rfqs rfq ON rfq.id = po.rfq_id
      WHERE rfq.requisition_id = ?`,
    [requisitionId]
  );
  const receiptStatusByPo = new Map(receiptStatuses.map((entry) => [entry.poReference, entry.poStatus]));
  const receiptDocuments = (grnStage.documents || []).map((document) => {
    if (!document.official) return document;
    const poReference = (document.official.meta || []).find((field) => field.label === 'Related Purchase Order')?.value;
    const poStatus = receiptStatusByPo.get(poReference);
    const receiptStatus = poStatus === 'Partially received' ? 'PARTIALLY RECEIVED'
      : poStatus === 'Received' ? 'RECEIVED'
        : 'GRN RECORDED';
    document.status = receiptStatus;
    document.official.status = receiptStatus;
    addMeta(document, [
      ['Original PR reference', request.reference],
      ['Recorded Purchase Order status', poStatus],
      ['GRN receipt status source', poStatus ? 'Current linked Purchase Order status; GRN table has no separate status field' : 'No PO status recorded']
    ]);
    document.official.footerNote = 'The GRN record contains actual receipt lines and quantities. The current linked PO status is used because the GRN table has no separate status column or attachment relationship.';
    return document;
  });
  const goodsReceiptStage = {
    ...grnStage,
    key: 'goodsReceipt',
    title: '7. Goods Received Note (GRN)',
    documents: receiptDocuments,
    status: receiptDocuments.some((document) => document.status === 'PARTIALLY RECEIVED')
      ? 'Partially received'
      : grnStage.status
  };
  emailStage.title = '3. Procurement Supplier Invitations and RFQ Emails';
  return [
    firstStage,
    approvalStage,
    emailStage,
    quoteStage,
    committeeStage,
    purchaseOrderStage,
    goodsReceiptStage,
    paymentStage
  ];
}

const STAGE_SOURCE = {
  rfq: 'rfq',
  quotations: 'quotation',
  recommendation: 'committeeReview',
  po: 'purchaseOrder',
  grn: 'goodsReceipt'
};

function rolesOf(user) {
  const assigned = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
  return new Set(assigned.filter(Boolean));
}

// Admin, Procurement and Finance run the procurement file end-to-end, so a
// Document Archive review they open shows the whole chain. Other roles stay
// limited to the stages their normal document routes already permit.
function canReviewWholeFile(user) {
  const roles = rolesOf(user);
  if (['admin', 'procurement', 'finance'].some((role) => roles.has(role))) return true;
  return roles.has('auditor')
    && Array.isArray(user?.permissions)
    && user.permissions.some((permission) =>
      permission.subject === 'DocumentArchive'
      && ['read', 'review', 'manage'].includes(permission.action)
      && !permission.ownUserOnly);
}

function restrictStage(stage, message) {
  return {
    ...stage,
    applicable: false,
    restricted: true,
    status: 'Restricted',
    documents: [missing('Restricted workflow stage', message || 'You are not authorized to view this stage of the procurement file.', 'Restricted')]
  };
}

// Apply the same per-source authorization the archive uses to every stage, so
// a review never reveals quotations, approvals or receipts the user cannot open
// through the normal document routes.
function authorizeStages(user, stages) {
  if (canReviewWholeFile(user)) return stages;
  const allowed = new Set(visibleArchiveSources(user).map((source) => source.key));
  return stages.map((stage) => {
    if (stage.key === 'request' && !allowed.has('requisition')) {
      return restrictStage(stage, 'You are not authorized to view the original purchase request.');
    }
    const requiredSource = STAGE_SOURCE[stage.key];
    if (requiredSource && !allowed.has(requiredSource)) {
      return restrictStage(stage);
    }
    return {
      ...stage,
      documents: (stage.documents || []).map((entry) => {
        if (entry.source?.sourceKey && !allowed.has(entry.source.sourceKey)) {
          return missing('Restricted document', 'You are not authorized to view this document.', 'Restricted');
        }
        return entry;
      })
    };
  });
}

export async function procurementReview(user, sourceKey, recordId, departmentId) {
  // authorization: reuse archiveDocument which enforces source access/scoping
  const base = await archiveDocument(user, sourceKey, recordId, departmentId);
  if (!base) return null;

  const root = await resolveRoot(sourceKey, recordId);
  if (!root.requisitionId) {
    // No requisition chain (e.g. standalone stock movement/manual record)
    return {
      ...base,
      review: {
        root: { sourceKey, recordId: Number(recordId), requisitionId: null },
        stages: [{
          key: 'selected', title: 'Selected Document', applicable: true, status: base.document?.status || '',
          documents: [{ kind: 'record', title: base.document?.title || 'Selected document', status: base.document?.status || '', available: true, source: { sourceKey, recordId: Number(recordId) }, official: base.official }]
        }],
        notice: 'This document is not linked to a purchase request workflow, so a full procurement chain cannot be assembled.'
      }
    };
  }

  const roles = rolesOf(user);
  if (roles.has('finance') && root.requisitionId) {
    const financeStages = await loadFinanceServiceStages(root.requisitionId, user);
    if (financeStages) {
      return {
        ...base,
        review: {
          workflow: 'finance-service-pr',
          root: {
            sourceKey,
            recordId: Number(recordId),
            requisitionId: root.requisitionId,
            requestReference: financeStages[0]?.documents?.[0]?.official?.reference || ''
          },
          stages: financeStages
        }
      };
    }
  }

  if ((roles.has('procurement') || roles.has('admin')) && root.requisitionId) {
    const goodsStages = await loadProcurementGoodsStages(root.requisitionId, user);
    if (goodsStages) {
      return {
        ...base,
        review: {
          workflow: 'procurement-goods-pr',
          root: {
            sourceKey,
            recordId: Number(recordId),
            requisitionId: root.requisitionId,
            requestReference: goodsStages[0]?.documents?.[0]?.official?.meta
              ?.find((field) => field.label === 'Original PR reference')?.value
              || goodsStages[0]?.documents?.[0]?.official?.reference
              || ''
          },
          stages: goodsStages
        }
      };
    }
  }

  const reqStage = await loadRequisitionStage(root.requisitionId);
  const requestType = reqStage?.documents?.[0]?.official?.meta?.find((m) => m.label === 'Request type')?.value || 'GOODS';
  const [rfqStage, quotationStage, recommendationStage, poStage, grnStage] = await Promise.all([
    loadRfqStage(root.requisitionId),
    loadQuotationStage(root.requisitionId),
    loadRecommendationStage(root.requisitionId),
    loadPoStage(root.requisitionId),
    loadGrnStage(root.requisitionId, requestType)
  ]);

  const stages = authorizeStages(user, [reqStage, rfqStage, quotationStage, recommendationStage, poStage, grnStage]);
  return {
    ...base,
    review: {
      root: { sourceKey, recordId: Number(recordId), requisitionId: root.requisitionId, requestReference: reqStage?.documents?.[0]?.official?.reference || '' },
      stages
    }
  };
}
