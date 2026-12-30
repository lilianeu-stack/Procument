import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('a purchase order is sent to its registered approver before it reaches the supplier', () => {
  const workflows = read('../../backend/src/routes/workflows.js');
  const approvals = read('../../backend/src/routes/purchase-order-approvals.js');
  const pricing = read('../../backend/src/routes/purchase-order-pricing.js');
  const page = read('../src/pages/PurchaseOrdersPage.jsx');
  const app = read('../src/App.jsx');
  const approvalPage = read('../src/components/portals/PurchaseOrderApprovalPage.jsx');

  assert.match(workflows, /const purchaseOrderDecisionRoles = \['admin', 'approver', 'committee'\];/);

  assert.match(workflows, /FROM procurement_committee_members cm\n\s+ORDER BY cm\.first_name, cm\.last_name, cm\.id/);
  assert.match(workflows, /if \(!approval\.recipientUserId\) return;/);
  assert.match(workflows, /const committeeMemberId = Number\(req\.body\.committeeMemberId\);/);

  assert.match(workflows, /FROM procurement_committee_members cm WHERE LOWER\(cm\.email\) = LOWER\(u\.email\)/);
  assert.match(workflows, /Choose an active approver assigned to this purchase order/);
  assert.match(workflows, /`\/po-approval\/\$\{encodeURIComponent\(rawToken\)\}`/);
  assert.match(workflows, /if \(decision === 'Approved' && decidedByRole === 'committee'\)/);
  assert.match(workflows, /u\.role = 'procurement' OR r\.slug = 'procurement'/);
  assert.match(approvals, /An approval reason is required\./);
  assert.match(pricing, /if \(record\.row\.status !== 'Approved'\)/);
  assert.match(page, /return order\?\.status === 'Pending approval';/);
  assert.doesNotMatch(page, /Send to Supplier/);
  assert.doesNotMatch(page, /<Plus size=\{15\} \/>Create PO/);
  assert.doesNotMatch(page, /Send to Suppliers/);
  assert.match(approvalPage, /Approval reason \*/);
});

test('purchase order approval modal only offers registered approvers', () => {
  const modal = read('../src/components/portals/SendForApprovalModal.jsx');
  const workflows = read('../../backend/src/routes/workflows.js');
  const app = read('../src/App.jsx');
  assert.doesNotMatch(modal, /Other \(Procurement Committee member\)/);
  assert.doesNotMatch(modal, /Choose the Committee member|committeeMemberId/);
  assert.match(modal, /Choose the Head of Department \(Approver\)/);
  assert.match(modal, /Head of: \$\{user\.department\}/);
  assert.match(modal, /Department\(s\) headed/);
  assert.match(workflows, /LEFT JOIN hod_department_assignments hda ON hda\.user_id = u\.id/);
  assert.match(workflows, /GROUP_CONCAT\(DISTINCT NULLIF\(assigned_department\.name, d\.name\)/);
  assert.match(modal, /loadApprovers\(order\.id\)/);
  assert.match(app, /getPurchaseOrderApprovers: \(purchaseOrderId\) => api\([\s\S]*?purchase-orders\/approvers\?purchaseOrderId=/);
  assert.match(workflows, /const purchaseOrderId = Number\(req\.query\.purchaseOrderId\)/);
  assert.equal((workflows.match(/matching_hda\.department_id = \?/g) || []).length, 2);
  assert.match(modal, /onSend\(order, \{ recipientId: Number\(recipient\.id\), message: message\.trim\(\) \}\)/);
});
