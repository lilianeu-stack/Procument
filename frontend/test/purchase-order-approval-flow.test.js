import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('a purchase order is approved by a Head of Department or Committee member before it reaches the supplier', () => {
  const workflows = read('../../backend/src/routes/workflows.js');
  const approvals = read('../../backend/src/routes/purchase-order-approvals.js');
  const pricing = read('../../backend/src/routes/purchase-order-pricing.js');
  const page = read('../src/pages/PurchaseOrdersPage.jsx');
  const approvalPage = read('../src/components/portals/PurchaseOrderApprovalPage.jsx');

  assert.match(workflows, /const purchaseOrderDecisionRoles = \['admin', 'approver', 'committee'\];/);
  assert.match(workflows, /const APPROVER_ROLE_SQL = `\(\$\{HOD_ROLE_SQL\} OR \$\{COMMITTEE_SQL\}\)`;/);

  assert.match(workflows, /FROM procurement_committee_members cm\n\s+ORDER BY cm\.first_name, cm\.last_name, cm\.id/);
  assert.match(workflows, /if \(!approval\.recipientUserId\) return;/);
  assert.match(workflows, /const committeeMemberId = Number\(req\.body\.committeeMemberId\);/);

  assert.match(workflows, /FROM procurement_committee_members cm WHERE LOWER\(cm\.email\) = LOWER\(u\.email\)/);
  assert.match(workflows, /Choose an active Head of Department or Procurement Committee member\./);
  const modal = read('../src/components/portals/SendForApprovalModal.jsx');
  assert.match(modal, /<option value="other">Other \(Procurement Committee member\)…<\/option>/);
  assert.match(modal, /const otherMode = recipientId === 'other';/);
  assert.doesNotMatch(modal, /Search Committee members/);
  assert.match(modal, /role="combobox"/);
  assert.match(modal, /<ul role="listbox"/);
  assert.equal(modal.split('<select ').length - 1, 1, 'the Committee picker is a searchable combobox, not a second select');





  assert.match(workflows, /`\/po-approval\/\$\{encodeURIComponent\(rawToken\)\}`/);
  assert.match(workflows, /if \(decision === 'Approved' && decidedByRole === 'committee'\)/);
  assert.match(workflows, /u\.role = 'procurement' OR r\.slug = 'procurement'/);
  assert.match(approvals, /An approval reason is required\./);
  assert.match(pricing, /if \(record\.row\.status !== 'Approved'\)/);
  assert.match(page, /return order\?\.status === 'Pending approval';/);
  assert.match(page, /order\.status === 'Approved' && <button type="button"[\s\S]*?Send to Supplier/);
  assert.doesNotMatch(page, /Send to Suppliers/);
  assert.match(approvalPage, /Approval reason \*/);
});
