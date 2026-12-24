import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/db.js';
import { procurementReview } from '../src/services/procurement-review.js';

const requestRow = {
  id: 42,
  reference: 'PR-SVC-42',
  requestType: 'SERVICE',
  title: 'Repair the water system',
  location: 'Main building',
  justification: 'Restore the water supply.',
  budgetCode: 'FAC-014',
  requiredBy: '2026-12-30',
  priority: 'High',
  status: 'Payment Completed',
  createdAt: '2026-12-01T08:30:00Z',
  submittedAt: '2026-12-01T09:00:00Z',
  hodId: 7,
  hodDecision: 'Approved',
  hodDecisionAt: '2026-12-02T10:00:00Z',
  hodComments: 'Approved for Finance processing.',
  hodRejectionReason: null,
  hodDestination: 'Finance',
  financeForwardedAt: '2026-12-02T10:01:00Z',
  departmentName: 'Facility',
  requesterName: 'Alex Requester',
  approverName: 'Jordan Approver',
  estimatedAmount: '0.00'
};

const financePaymentRequest = {
  id: 900,
  paymentReference: 'PAY-SVC-900',
  originalDocumentRef: 'PR-SVC-42',
  paymentAmount: '1000.00',
  paymentCurrency: 'RWF',
  paymentStatus: 'Payment Completed',
  financePaymentMethod: 'Petty Cash',
  paymentPurpose: 'Repair the water system.',
  paymentRequiredDate: '2026-12-30',
  paymentRecipient: 'Facility',
  forwardedToPettyCashAt: '2026-12-03T08:00:00Z',
  forwardedBy: 8,
  forwardedByName: 'Finance Officer',
  instructionId: 300,
  instructionReference: 'PCI-2026-ABC123',
  instructionAmount: '1000.00',
  instructionCurrency: 'RWF',
  instructionStatus: 'Awaiting Payment Confirmation',
  instructionForwardedAt: '2026-12-03T08:00:00Z',
  acceptedBy: 17,
  acceptedAt: '2026-12-03T09:00:00Z',
  assignedTo: 17,
  assignedToName: 'Petty Cash Officer',
  acceptedByName: 'Petty Cash Officer',
  instructionRequiredDate: '2026-12-30',
  instructionRecipient: 'Facility',
  instructionPurpose: 'Repair the water system.',
  instructionNotes: 'Instruction accepted.'
};

const paymentRows = [
  {
    id: 1, amount: '600.00', paymentMethod: 'MoMo',
    momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250788000001',
    handoverDetails: null, paymentDate: '2026-12-04', recipientName: 'Facility',
    paymentReference: 'PC-600', remarks: 'First installment', paidBy: 17, paidByName: 'Petty Cash Officer'
  },
  {
    id: 2, amount: '400.00', paymentMethod: 'In hand',
    momoIdentificationType: null, momoIdentificationValue: null,
    handoverDetails: 'Delivered to facility office', paymentDate: '2026-12-05',
    recipientName: 'Facility', paymentReference: 'PC-400', remarks: 'Final installment',
    paidBy: 17, paidByName: 'Petty Cash Officer'
  }
];

async function reviewWithDatabase({
  role = 'finance',
  paymentRequest = financePaymentRequest,
  payments = paymentRows,
  request = requestRow,
  sourceKey = 'requisition'
} = {}) {
  const originalQuery = pool.query;
  const originalExecute = pool.execute;
  pool.query = async (sql) => {
    assert.match(sql, /FROM \(\s*SELECT 'requisition' AS sourceKey/);
    return [[{
      sourceKey: 'requisition',
      recordId: 42,
      reference: request.reference,
      title: 'Repair the water system',
      category: 'Procurement Requests',
      documentType: 'Purchase Requisition',
      department: 'Facility',
      departmentId: 14,
      createdBy: 'Alex Requester',
      createdAt: request.createdAt,
      status: request.status,
      summary: request.justification,
      amount: null
    }]];
  };
  pool.execute = async (sql) => {
    if (sql.includes('SELECT id AS requisitionId FROM requisitions WHERE id = ?')) {
      return [[{ requisitionId: 42 }]];
    }
    if (sql.includes('FROM requisitions r') && sql.includes('r.request_type AS requestType')) {
      return [[request]];
    }
    if (sql.includes('FROM payment_requests pr') && sql.includes('instruction.forwarded_by')) {
      return [paymentRequest ? [paymentRequest] : []];
    }
    if (sql.includes('FROM petty_cash_payments payment')) return [payments];
    if (sql.includes('FROM payment_documents document')) {
      return [[{
        id: 80, paymentId: 1, documentType: 'Payment Proof',
        fileName: 'payment-proof.pdf', mimeType: 'application/pdf', fileSize: 1024
      }]];
    }
    if (sql.includes('FROM requisition_attachments WHERE requisition_id')) {
      return [[{
        id: 60, fileName: 'service-request.pdf', mimeType: 'application/pdf',
        fileSize: 2048, createdAt: '2026-12-01T08:45:00Z'
      }]];
    }
    if (sql.includes('FROM requisition_activity')) return [[]];
    if (sql.includes('FROM requisition_items')) return [[]];
    if (sql.includes('FROM requisitions r')) {
      return [[{
        ...request,
        request_type: 'SERVICE',
        supervisor_decision: 'Approved',
        supervisor_decision_at: '2026-12-02T09:30:00Z'
      }]];
    }
    if (sql.includes('FROM rfqs f')) return [[]];
    if (sql.includes('FROM quotations q')) return [[]];
    if (sql.includes('FROM rfq_committee_reviews cr')) return [[]];
    if (sql.includes('FROM purchase_orders p')) return [[]];
    if (sql.includes('FROM goods_receipts gr')) return [[]];
    return [[]];
  };
  try {
    return await procurementReview({ id: 4, role, roles: [role] }, sourceKey, 42, 14);
  } finally {
    pool.query = originalQuery;
    pool.execute = originalExecute;
  }
}

test('Finance Service PR review returns the four related documents in workflow order', async () => {
  const result = await reviewWithDatabase();
  const { review } = result;
  assert.equal(review.workflow, 'finance-service-pr');
  assert.equal(review.stages.length, 4);
  assert.deepEqual(review.stages.map((stage) => stage.title), [
    '1. Original Purchase Request (PR)',
    '2. PR Approval Document',
    '3. Finance → Petty Cash Handover and Acceptance Document',
    '4. Petty Cash Payment Confirmation Document'
  ]);
  const docs = review.stages.map((stage) => stage.documents[0]);
  assert.deepEqual(docs.map((document) => document.official.reference), [
    'PR-SVC-42', 'PR-SVC-42', 'PR-SVC-42', 'PR-SVC-42'
  ]);
  assert.equal(docs[0].official.title, 'ORIGINAL SERVICE PURCHASE REQUEST');
  assert.equal(docs[0].official.meta.find((field) => field.label === 'Requested amount').value,
    'Not recorded on original PR');
  assert.equal(docs[0].official.meta.find((field) => field.label === 'Requested currency').value,
    'Not recorded on original PR');
  assert.equal(docs[0].attachments[0].downloadUrl,
    '/requisitions/42/attachments/60');
  assert.equal(docs[1].status, 'APPROVED');
  assert.equal(docs[1].official.meta.find((field) => field.label === 'Approver / Head of Department').value,
    'Jordan Approver');
  assert.equal(docs[2].status, 'ACCEPTED',
    'a stored accepted_by/accepted_at record stays accepted after payment starts');
  assert.equal(docs[2].official.meta.find((field) => field.label === 'Petty Cash acceptance status').value,
    'ACCEPTED');
  assert.equal(docs[3].status, 'PAID');
  assert.equal(docs[3].official.rows.length, 2);
  assert.equal(docs[3].official.meta.find((field) => field.label === 'Amount paid from recorded transactions').value,
    'RWF 1,000.00');
  assert.equal(docs[3].attachments[0].downloadUrl, '/payments/documents/80');
});

test('Finance Service PR review reports partial transactions and the actual outstanding balance', async () => {
  const partialPaymentRequest = {
    ...financePaymentRequest,
    paymentStatus: 'Partially Paid',
    instructionStatus: 'Partially Paid',
    acceptedAt: '2026-12-03T09:00:00Z',
    acceptedBy: 17
  };
  const result = await reviewWithDatabase({
    paymentRequest: partialPaymentRequest,
    payments: [paymentRows[0]]
  });
  const paymentDocument = result.review.stages[3].documents[0];
  assert.equal(paymentDocument.status, 'PARTIALLY PAID');
  assert.equal(paymentDocument.official.meta.find((field) => field.label === 'Amount paid from recorded transactions').value,
    'RWF 600.00');
  assert.equal(paymentDocument.official.meta.find((field) => field.label === 'Outstanding balance').value,
    'RWF 400.00');
});

test('Finance Service PR review does not invent acceptance or payment records', async () => {
  const pendingRequest = {
    ...financePaymentRequest,
    paymentStatus: 'Pending Petty Cash Acceptance',
    instructionStatus: 'Pending',
    acceptedBy: null,
    acceptedAt: null
  };
  const result = await reviewWithDatabase({
    paymentRequest: pendingRequest,
    payments: []
  });
  const handover = result.review.stages[2].documents[0];
  const payment = result.review.stages[3].documents[0];
  assert.equal(handover.status, 'PENDING');
  assert.equal(handover.official.meta.find((field) => field.label === 'Petty Cash acceptance status').value,
    'PENDING');
  assert.equal(payment.kind, 'missing');
  assert.equal(payment.status, 'Pending Petty Cash Acceptance');
  assert.doesNotMatch(payment.status, /PAID/);
});

test('Finance Service PR review preserves a recorded rejection instead of labeling it approved', async () => {
  const result = await reviewWithDatabase({
    request: { ...requestRow, hodDecision: 'Rejected', hodComments: 'Insufficient justification.' }
  });
  const approval = result.review.stages[1].documents[0];
  assert.equal(approval.status, 'Rejected');
  assert.notEqual(approval.status, 'APPROVED');
  assert.equal(approval.official.meta.find((field) => field.label === 'Approver comments / justification').value,
    'Insufficient justification.');
});

test('Procurement users retain the existing generic review for Finance-routed Service PRs', async () => {
  const result = await reviewWithDatabase({ role: 'procurement' });
  assert.equal(result.review.workflow, undefined);
  assert.equal(result.review.stages.length, 6);
  assert.equal(result.review.stages[0].key, 'request');
});

