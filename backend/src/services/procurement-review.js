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
  return `${currency} ${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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

function missing(title, message, status = 'Not available') {
  return { kind: 'missing', title, status, available: false, message };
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

export async function procurementReview(user, sourceKey, recordId) {
  // authorization: reuse archiveDocument which enforces source access/scoping
  const base = await archiveDocument(user, sourceKey, recordId);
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
