import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessPage, FINANCE_PAGES } from '../src/utils/access.js';
import { roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Finance can open the incoming supplier payment documents workspace', () => {
  const financeUser = {
    role: 'finance',
    permissions: [{ action: 'read', subject: 'Payment' }]
  };
  const procurementUser = {
    role: 'procurement',
    permissions: [{ action: 'manage', subject: 'PurchaseOrder' }]
  };
  const financeLinks = roleNavigationGroupsForUser(financeUser)
    .find((group) => group.section === 'FINANCE WORKSPACE').links.map((link) => link.name);

  assert.ok(FINANCE_PAGES.includes('Documents for payment'));
  assert.ok(financeLinks.indexOf('Documents for payment') === financeLinks.indexOf('Payment Requests') + 1);
  assert.equal(canAccessPage(financeUser, 'Documents for payment'), true);
  assert.equal(canAccessPage(procurementUser, 'Documents for payment'), true);

  const app = source('../src/App.jsx');
  const page = source('../src/pages/FinancePaymentDocumentsPage.jsx');
  const packageView = source('../src/pages/SendToFinancePage.jsx');
  assert.match(app, /portal === 'finance' && activePage === PAYMENT_DOCUMENTS_PAGE[\s\S]*<FinancePaymentDocumentsPage/);
  assert.match(page, /api\('\/goods-receipts\/finance-packages'\)/);
  assert.match(page, /<StatusBadge value={item\.status} \/>/);
  assert.match(page, /supplierName[\s\S]*View documents/);
  assert.match(page, /readOnly/);
  assert.match(packageView, /readOnly = false/);
  assert.match(packageView, /A reason is required for both approval and rejection/);
  assert.match(packageView, /decidePayment\('Approved'\)/);
  assert.match(packageView, /decidePayment\('Rejected'\)/);
  assert.match(packageView, /JSON\.stringify\(\{ decision, reason \}\)/);
  assert.match(packageView, /!decisionReason\.trim\(\)/);
});
