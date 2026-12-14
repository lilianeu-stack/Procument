import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalView } from '../src/routes/workflows.js';
import { buildPurchaseOrderReviewEmail } from '../src/services/email.js';

test('purchase order approval views keep purchase-order amounts for the approver', async () => {
  const rows = [
    [{
      id: 12,
      reference: 'PO-TEST-12',
      type: 'Materials',
      status: 'Pending approval',
      supplierPricingStatus: 'Awarded',
      deliveryDate: '2026-01-15',
      supplierId: 7,
      supplier: 'Test supplier',
      subtotal: 100,
      vatRate: 0,
      vatAmount: 0,
      total: 100,
      amountInWords: 'One hundred',
      approvedAt: null,
      requisition: 'REQ-12',
      requisitionId: 5,
      requisitionDisplayReference: 'REQ-12',
      rfq: 'RFQ-12',
      rfqId: 8,
      preparedBy: 'Procurement',
      approvedBy: null
    }],
    [{ id: 21, itemName: 'Test item', description: '', quantity: 1, unit: 'box', unitPrice: 100, lineTotal: 100 }],
    [],
    [],
    [
      { id: 3, name: 'Procurement', email: 'procurement@example.test', role: 'procurement' },
      { id: 4, name: 'Reviewer', email: 'reviewer@example.test', role: 'admin' }
    ]
  ];
  const executor = {
    async execute(query) {
      if (query.includes('FROM purchase_orders p')) return [rows[0], []];
      if (query.includes('FROM purchase_order_items')) return [rows[1], []];
      if (query.includes('FROM purchase_order_approval_requests')) return [rows[2], []];
      if (query.includes('FROM purchase_order_pricing_requests')) return [rows[3], []];
      if (query.includes('FROM users WHERE id IN')) return [rows[4], []];
      assert.fail(`Unexpected query: ${query}`);
    }
  };
  const approval = await approvalView(executor, {
    id: 9,
    status: 'Pending',
    purchaseOrderId: 12,
    senderUserId: 3,
    senderName: 'Procurement',
    senderEmail: 'procurement@example.test',
    recipientUserId: 4,
    recipientName: 'Reviewer',
    recipientEmail: 'reviewer@example.test',
    recipientRole: 'admin'
  });

  assert.equal(approval.purchaseOrder.subtotal, 100);
  assert.equal(approval.purchaseOrder.total, 100);
  assert.equal(approval.purchaseOrder.amountInWords, 'One hundred');
  assert.equal(approval.purchaseOrder.items[0].unitPrice, 100);
  assert.equal(approval.purchaseOrder.items[0].lineTotal, 100);
});

test('purchase order review email does not include PO amounts', () => {
  const previousBaseUrl = process.env.APP_BASE_URL;
  process.env.APP_BASE_URL = 'https://example.test';
  try {
    const email = buildPurchaseOrderReviewEmail({
      recipientName: 'Reviewer',
      recipientEmail: 'reviewer@example.test',
      reference: 'PO-TEST-12',
      supplier: 'Test supplier',
      totalAmount: 'RWF 100.00',
      deliveryDate: '2026-01-15',
      rawToken: 'test-token'
    });

    assert.match(email.text, /PO-TEST-12/);
    assert.doesNotMatch(email.text, /RWF|Total amount:/);
    assert.doesNotMatch(email.html, /RWF|Total amount:/);
  } finally {
    if (previousBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = previousBaseUrl;
  }
});
