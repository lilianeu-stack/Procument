import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/db.js';
import { procurementReview } from '../src/services/procurement-review.js';

const request = {
  id: 42,
  reference: 'PR-G-42',
  requestType: 'GOODS',
  status: 'Under Procurement Review',
  routingDestination: 'Procurement',
  hodDestination: 'Procurement',
  supervisorDecision: 'Approved',
  supervisorDecisionAt: '2026-12-01T08:00:00Z',
  supervisorNotes: 'Proceed with competitive quotations.',
  supervisorId: 5,
  supervisorName: 'Supervisor One',
  routedAt: '2026-12-01T08:05:00Z',
  routedBySupervisor: 5,
  routedByName: 'Supervisor One',
  forwardedAt: '2026-12-02T08:00:00Z',
  forwardedBySupervisor: null,
  forwardedByName: null,
  hodId: 8,
  hodDecision: 'Approved',
  hodDecisionAt: '2026-12-02T08:30:00Z',
  hodComments: 'Approved for Procurement.',
  hodRejectionReason: null,
  approverName: 'Approver One',
  location: 'Main store'
};

const rfq = {
  id: 90,
  reference: 'RFQ-2026-90',
  requisition_id: 42,
  status: 'Awarded',
  due_date: '2026-12-15T17:00:00Z',
  issued_at: '2026-12-03T08:00:00Z',
  created_at: '2026-12-02T09:00:00Z',
  created_by: 11,
  createdByName: 'Procurement Officer',
  sender_name: 'Procurement Officer',
  instructions: 'Submit sealed quotations.',
  terms: 'Delivery within 30 days.',
  message: 'Please quote all items.'
};

const reqItems = [
  { item: 'Laptop computer', description: '16 GB RAM, 512 GB SSD', quantity: 4, unit: 'unit', remarks: 'New only' }
];

const quoteRecords = [
  {
    id: 101, rfqId: 90, supplierId: 20, amount: '1000.00', deliveryDays: 10,
    validityDays: 30, notes: 'Warranty included', submittedAt: '2026-12-10T09:00:00Z',
    createdAt: '2026-12-10T09:00:00Z', rfqReference: rfq.reference,
    supplierName: 'Supplier One', supplierEmail: 'one@example.test', supplierContact: 'One Contact'
  },
  {
    id: 102, rfqId: 90, supplierId: 21, amount: '1200.00', deliveryDays: 7,
    validityDays: 20, notes: 'Fast delivery', submittedAt: '2026-12-11T09:00:00Z',
    createdAt: '2026-12-11T09:00:00Z', rfqReference: rfq.reference,
    supplierName: 'Supplier Two', supplierEmail: 'two@example.test', supplierContact: 'Two Contact'
  }
];

const committeeSnapshot = {
  suppliers: [
    { supplierId: 20, name: 'Supplier One', quotationId: 101, amount: 1000, qualityScore: 8, ratingScore: 4.5, deliveryDays: 10, items: [{ itemName: 'Laptop computer', quantity: 4, unit: 'unit' }] },
    { supplierId: 21, name: 'Supplier Two', quotationId: 102, amount: 1200, qualityScore: 9, ratingScore: 4.8, deliveryDays: 7, items: [{ itemName: 'Laptop computer', quantity: 4, unit: 'unit' }] }
  ],
  recommendation: { supplierId: 20, supplierName: 'Supplier One', reason: 'Best evaluated fit.' }
};

const financeRequest = {
  id: 700,
  reference: 'PAY-700',
  requisitionId: null,
  purchaseOrderId: 500,
  invoiceId: null,
  amount: '1000.00',
  amountPaid: '400.00',
  currency: 'RWF',
  status: 'Partially Paid',
  financeDecision: 'Approved',
  financeDecisionAt: '2026-12-18T10:00:00Z',
  financeComments: 'First installment paid.',
  paymentMethod: 'Petty Cash',
  bankName: null,
  bankTransferNumber: null,
  completedAt: null,
  createdAt: '2026-12-16T08:00:00Z',
  supplierName: 'Supplier One',
  recipientName: 'Supplier One',
  financeOfficer: 'Finance Officer',
  paymentMethodSelectedBy: 'Finance Officer',
  poReference: 'PO-2026-500',
  poRfqReference: rfq.reference,
  invoiceReference: null,
  invoiceStatus: null,
  invoicePaidAt: null,
  invoicePoReference: null,
  invoiceRfqReference: null
};

async function reviewGoods({ role = 'procurement', roles = [role] } = {}) {
  const originalQuery = pool.query;
  const originalExecute = pool.execute;
  pool.query = async (sql) => {
    assert.match(sql, /FROM \(\s*SELECT 'requisition' AS sourceKey/);
    return [[{
      sourceKey: 'requisition',
      recordId: request.id,
      reference: request.reference,
      title: 'Goods purchase request',
      category: 'Procurement Requests',
      documentType: 'Purchase Requisition',
      department: 'Facility',
      departmentId: 14,
      createdBy: 'Requester One',
      createdAt: '2026-12-01T07:00:00Z',
      status: request.status,
      summary: 'Replace staff laptops',
      amount: null
    }]];
  };
  pool.execute = async (sql) => {
    if (sql.includes('SELECT id AS requisitionId FROM requisitions WHERE id = ?')) return [[{ requisitionId: request.id }]];
    if (sql.includes('r.request_type AS requestType, r.title, r.location')) return [[{ ...request, requestType: 'GOODS' }]];
    if (sql.includes('r.request_type AS requestType, r.status, r.location')) return [[request]];
    if (sql.includes('SELECT r.*, d.name AS departmentName')) {
      return [[{
        id: request.id, reference: request.reference, request_type: 'GOODS',
        status: request.status, title: 'Replace staff laptops', justification: 'Existing units failed.',
        created_at: '2026-12-01T07:00:00Z', submitted_at: '2026-12-01T07:00:00Z',
        required_by: '2026-12-20', priority: 'High', budget_code: 'IT-01',
        departmentName: 'Facility', requesterName: 'Requester One',
        supervisorName: request.supervisorName, supervisor_decision: 'Approved',
        supervisor_decision_at: request.supervisorDecisionAt,
        supervisor_notes: request.supervisorNotes, hodName: request.approverName,
        hod_decision: 'Approved', hod_decision_at: request.hodDecisionAt,
        hod_comments: request.hodComments, hod_destination: 'Procurement'
      }]];
    }
    if (sql.includes('SELECT item_name AS Item')) return [[]];
    if (sql.includes('SELECT a.action AS Action')) return [[]];
    if (sql.includes('SELECT item_name AS item, COALESCE(description, \'\') AS description')) return [reqItems];
    if (sql.includes('FROM requisition_attachments WHERE requisition_id')) {
      return [[{ id: 61, fileName: 'original-pr.pdf', mimeType: 'application/pdf', fileSize: 1024, createdAt: '2026-12-01T07:05:00Z' }]];
    }
    if (sql.includes('SELECT activity.action')) {
      return [[{
        action: 'procurement_review_started',
        details: JSON.stringify({ rfqReference: rfq.reference }),
        previousStatus: 'HOD Approved - Sent to Procurement',
        newStatus: 'Under Procurement Review',
        createdAt: '2026-12-03T08:01:00Z',
        actor: 'Procurement Officer'
      }]];
    }
    if (sql.includes('FROM rfqs f LEFT JOIN users u')) return [[rfq]];
    if (sql.includes('FROM rfq_suppliers rs JOIN suppliers s')) {
      return [[
        { name: 'Supplier One', email: 'one@example.test', contactName: 'One Contact' },
        { name: 'Supplier Two', email: 'two@example.test', contactName: 'Two Contact' }
      ]];
    }
    if (sql.includes('FROM rfqs rfq') && sql.includes('JOIN rfq_suppliers invited')) {
      return [[
        {
          rfqId: 90, rfqReference: rfq.reference, senderName: 'Procurement Officer',
          procurementOfficerName: 'Procurement Officer', supplierId: 20, supplierName: 'Supplier One',
          supplierEmail: 'one@example.test', deliveryId: 1, recipientEmail: 'one@example.test',
          deliveryStatus: 'Delivered', attempts: 1, sentAt: '2026-12-03T08:05:00Z',
          acceptedAt: '2026-12-03T08:05:01Z', deliveredAt: '2026-12-03T08:06:00Z',
          bouncedAt: null, openedAt: '2026-12-04T09:00:00Z', providerMessageId: 'msg-1',
          providerResponse: '250 accepted', errorDetails: null,
          sharedLinkTokenHash: 'opaque-token-hash',
          linkExpiresAt: '2027-01-01T00:00:00Z', linkRevokedAt: null
        },
        {
          rfqId: 90, rfqReference: rfq.reference, senderName: 'Procurement Officer',
          procurementOfficerName: 'Procurement Officer', supplierId: 21, supplierName: 'Supplier Two',
          supplierEmail: 'two@example.test', deliveryId: 2, recipientEmail: 'two@example.test',
          deliveryStatus: 'Failed', attempts: 1, sentAt: '2026-12-03T08:05:00Z',
          acceptedAt: null, deliveredAt: null, bouncedAt: null, openedAt: null,
          providerMessageId: null, providerResponse: null,
          errorDetails: '{"code":"SMTP_ERROR","message":"Mailbox unavailable"}',
          sharedLinkTokenHash: 'opaque-token-hash-2',
          linkExpiresAt: '2027-01-01T00:00:00Z', linkRevokedAt: null
        }
      ]];
    }
    if (sql.includes('FROM quotations q') && sql.includes('q.validity_days AS validityDays')) return [quoteRecords];
    if (sql.includes('FROM quotation_items')) {
      return [[
        { quotationId: 101, item: 'Laptop computer', description: '16 GB RAM', quantity: 4, unit: 'unit', unitPrice: '250.00', lineTotal: '1000.00', comment: 'Warranty' },
        { quotationId: 102, item: 'Laptop computer', description: '16 GB RAM', quantity: 4, unit: 'unit', unitPrice: '300.00', lineTotal: '1200.00', comment: 'Fast delivery' }
      ]];
    }
    if (sql.includes('FROM rfq_committee_reviews review')) {
      return [[{
        id: 300, rfqId: 90, recipientName: 'Member One', recipientEmail: 'member@example.test',
        recommendedSupplierId: 20, reason: 'Best evaluated fit.', reportSnapshot: committeeSnapshot,
        status: 'Accepted', sentAt: '2026-12-12T08:00:00Z', submittedAt: '2026-12-13T10:00:00Z',
        createdAt: '2026-12-12T08:00:00Z', rfqReference: rfq.reference, rfqStatus: 'Awarded',
        selectedQuotationId: 101, memberFirstName: 'Member', memberLastName: 'One',
        createdByName: 'Procurement Officer', recommendedSupplierName: 'Supplier One',
        recommendedQuotationId: 101, recommendedAmount: '1000.00',
        selectedSupplierId: 20, selectedSupplierName: 'Supplier One'
      }]];
    }
    if (sql.includes('FROM rfq_committee_decisions committeeDecision')) {
      return [[{
        decision: 'Accepted', reason: 'Meets requirements.', responderName: 'Member One',
        decidedAt: '2026-12-13T10:00:00Z', supplierName: 'Supplier One'
      }]];
    }
    if (sql.includes('FROM purchase_orders p') && sql.includes('LEFT JOIN suppliers s')) {
      return [[{
        id: 500, reference: 'PO-2026-500', rfq_id: 90, quotation_id: 101, supplier_id: 20,
        type: 'Standard', supplier_contact: 'One Contact', supplier_address: 'Kigali',
        subtotal: '1000.00', vat_rate: '0.00', vat_amount: '0.00', amount_in_words: 'One thousand',
        total: '1000.00', delivery_date: '2026-12-30', status: 'Partially received',
        created_by: 11, reviewed_by: 8, approved_at: '2026-12-14T10:00:00Z',
        created_at: '2026-12-14T08:00:00Z', supplierName: 'Supplier One',
        supplierEmail: 'one@example.test', supplierPhone: '', rfqReference: rfq.reference,
        quotationAmount: '1000.00', createdByName: 'Procurement Officer',
        reviewedByName: 'Approver One'
      }]];
    }
    if (sql.includes('FROM purchase_order_items WHERE purchase_order_id')) {
      return [[{ item: 'Laptop computer', description: '16 GB RAM', quantity: 4, unit: 'unit', unitPrice: '250.00', lineTotal: '1000.00' }]];
    }
    if (sql.includes('FROM purchase_order_approval_requests a')) {
      return [[{
        id: 501, purchase_order_id: 500, po_reference: 'PO-2026-500', total: '1000.00',
        recipient_name: 'Approver One', recipient_role: 'approver', status: 'Approved',
        sent_at: '2026-12-14T09:00:00Z', viewed_at: '2026-12-14T09:30:00Z',
        decided_at: '2026-12-14T10:00:00Z', decision_comment: 'Approved.',
        recipientUserName: 'Approver One'
      }]];
    }
    if (sql.includes('FROM goods_receipts gr')) {
      return [[{
        id: 700, reference: 'GRN-2026-700', purchase_order_id: 500, source: 'Supplier',
        received_by: 15, received_at: '2026-12-20T08:00:00Z', supplier_id: 20,
        supplied_by: 'Supplier One', receiving_department: 'Facility',
        delivery_location: 'Main store', received_by_name: 'Receiver One',
        verified_by_name: 'Verifier One', grn_date: '2026-12-20',
        comments: 'Partial delivery recorded.', poReference: 'PO-2026-500',
        poId: 500, supplierName: 'Supplier One', receivedByUser: 'Receiver One'
      }]];
    }
    if (sql.includes('FROM goods_receipt_items gri')) {
      return [[{
        item: 'Laptop computer', description: '16 GB RAM', orderedQuantity: 4,
        deliveredQuantity: 2, receivedQuantity: 2, damagedQuantity: 0,
        shortageQuantity: 2, unit: 'unit', condition: 'Good', remarks: ''
      }]];
    }
    if (sql.includes('FROM payment_requests request')) return [[financeRequest]];
    if (sql.includes('FROM petty_cash_payments payment')) {
      return [[{
        id: 900, amount: '400.00', paymentMethod: 'Petty Cash',
        paymentDate: '2026-12-18', recipientName: 'Supplier One',
        paymentReference: 'PC-900', remarks: 'First installment',
        handoverDetails: '', paidByName: 'Petty Cash Officer'
      }]];
    }
    if (sql.includes('FROM payment_documents document')) {
      assert.match(sql, /'Payment Proof', 'Receipt', 'Supporting'/);
      return [[{ id: 901, fileName: 'receipt.pdf', mimeType: 'application/pdf', fileSize: 800, documentType: 'Receipt' }]];
    }
    if (sql.includes('SELECT po.id, po.reference, po.status, po.total')) {
      return [[{ id: 500, reference: 'PO-2026-500', status: 'Partially received', total: '1000.00', createdAt: '2026-12-14', rfqReference: rfq.reference }]];
    }
    if (sql.includes('FROM purchase_orders po') && sql.includes('po.status AS poStatus')) {
      return [[{ poReference: 'PO-2026-500', poStatus: 'Partially received' }]];
    }
    if (sql.includes('FROM purchase_orders po') && sql.includes('po.reference AS poReference')) {
      return [[{ id: 500, reference: 'PO-2026-500', status: 'Partially received', total: '1000.00', createdAt: '2026-12-14', rfqReference: rfq.reference }]];
    }
    if (sql.includes('FROM requisition_activity')) return [[]];
    if (sql.includes('FROM requisition_items')) return [[]];
    throw new Error(`Unexpected procurement review query: ${sql}`);
  };
  try {
    return await procurementReview({ id: 4, role, roles }, 'requisition', request.id, 14);
  } finally {
    pool.query = originalQuery;
    pool.execute = originalExecute;
  }
}

test('Procurement Goods PR review returns eight stages tied to the same RFQ and PR', async () => {
  const result = await reviewGoods({ roles: ['procurement', 'finance'] });
  const { review } = result;
  assert.equal(review.workflow, 'procurement-goods-pr');
  assert.deepEqual(review.stages.map((stage) => stage.title), [
    '1. Supervisor Review / Original RFQ',
    '2. RFQ Approval and Forwarding to Procurement',
    '3. Procurement Supplier Invitations and RFQ Emails',
    '4. Supplier Responses and Submitted Quotations',
    '5. Procurement Committee Evaluation and Recommendation',
    '6. Purchase Order (OP/PO)',
    '7. Goods Received Note (GRN)',
    '8. Finance Payment Document'
  ]);
  assert.equal(review.stages.length, 8);
  const allDocuments = review.stages.flatMap((stage) => stage.documents);
  for (const document of allDocuments.filter((entry) => entry.official)) {
    const prReference = document.official.meta.find((field) => field.label === 'Original PR reference');
    assert.equal(prReference?.value, request.reference, `${document.title} must retain the original PR link`);
  }
  assert.equal(review.stages[0].documents[0].official.reference, rfq.reference);
  assert.equal(review.stages[0].documents[0].official.rows.length, 1);
  assert.equal(review.stages[1].documents[0].status, 'APPROVED');
  assert.equal(review.stages[1].documents.some((entry) => entry.status === 'FORWARDED'), true);
  assert.equal(review.stages[1].documents.some((entry) => entry.title === 'Separate RFQ Approval Record' && entry.status === 'Not recorded'), true);
  assert.equal(review.stages[2].documents[0].official.rows.length, 2);
  assert.equal(review.stages[2].documents[0].official.rows[1].emailStatus, 'Failed');
  assert.equal(review.stages[2].documents[0].official.rows[0].supplierRfqLink,
    'Available; secure token not exposed');
  assert.equal(JSON.stringify(review.stages[2]).includes('opaque-token-hash'), false);
  assert.equal(review.stages[3].documents.length, 2, 'all supplier quotations must appear');
  assert.equal(review.stages[3].documents[0].official.meta.find((field) => field.label === 'Currency').value,
    'Not recorded in the quotation record');
  assert.equal(review.stages[4].documents[0].official.rows.length, 2);
  assert.equal(review.stages[5].documents.find((entry) => entry.source?.sourceKey === 'purchaseOrder').official.reference,
    'PO-2026-500');
  assert.equal(review.stages[6].documents[0].status, 'PARTIALLY RECEIVED');
  assert.equal(review.stages[6].documents[0].official.rows[0].receivedQuantity, 2);
  assert.equal(review.stages[7].documents[0].status, 'PARTIALLY PAID');
  assert.equal(review.stages[7].documents[0].official.meta.find((field) => field.label === 'Outstanding balance').value,
    'RWF 600.00');
  assert.equal(review.stages[7].documents[0].attachments[0].downloadUrl, '/payments/documents/901');
});

test('Procurement-only users see a restricted Finance payment stage', async () => {
  const result = await reviewGoods();
  const financeStage = result.review.stages[7];
  assert.equal(financeStage.status, 'Restricted');
  assert.equal(financeStage.documents[0].status, 'Restricted');
  assert.match(financeStage.documents[0].message, /permissions do not allow access/i);
});

