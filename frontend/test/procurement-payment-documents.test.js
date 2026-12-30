import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessPage, PROCUREMENT_PAGES } from '../src/utils/access.js';
import { roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Procurement navigation places payment documents below purchase orders', () => {
  const purchaseOrdersIndex = PROCUREMENT_PAGES.indexOf('Purchase orders');
  assert.equal(PROCUREMENT_PAGES[purchaseOrdersIndex + 1], 'Documents for payment');
  const requestedOrder = [
    'Overview',
    'Requests Received from Departments',
    'RFQs',
    'Purchase orders',
    'Documents for payment',
    'Internal Video & Audio Conferencing',
    'Email Inbox',
    'Suppliers',
    'Notifications',
    'Messages'
  ];
  assert.deepEqual(PROCUREMENT_PAGES.filter((page) => requestedOrder.includes(page)), requestedOrder);
  assert.ok(PROCUREMENT_PAGES.includes('Goods receipts'));

  const user = {
    role: 'procurement',
    permissions: [
      { action: 'manage', subject: 'PurchaseOrder' },
      { action: 'manage', subject: 'GoodsReceipt' }
    ]
  };
  const groups = roleNavigationGroupsForUser(user);
  const procurementLinks = groups.find((group) => group.section === 'PROCUREMENT WORKSPACE').links.map((link) => link.name);
  const inventoryLinks = groups.find((group) => group.section === 'INVENTORY').links.map((link) => link.name);
  assert.ok(procurementLinks.indexOf('Documents for payment') === procurementLinks.indexOf('Purchase orders') + 1);
  assert.ok(!procurementLinks.includes('Goods receipts'));
  assert.ok(!procurementLinks.includes('Procurement Processing'));
  assert.ok(inventoryLinks.includes('Goods receipts'));
  assert.equal(canAccessPage(user, 'Documents for payment'), true);

  const sidebar = source('../src/components/layout/Sidebar.jsx');
  assert.match(sidebar, /const useRoleNavigation = isMultiRole \|\| assignedRoles\.includes\('auditor'\)/);
  assert.match(sidebar, /name: PURCHASE_ORDERS_PAGE, icon: ShoppingCart \},\s*\{ name: 'Documents for payment', icon: FileText \},\s*\{ name: INTERNAL_MEETINGS_PAGE, icon: Video \},\s*\{ name: 'Email Inbox', icon: Mail \},\s*\{ name: 'Suppliers', icon: Truck \},\s*\{ name: 'Notifications', icon: Bell \},\s*\{ name: 'Messages', icon: MessageSquare/);
  assert.match(sidebar, /section: 'INVENTORY', links: \[[\s\S]*?\{ name: 'Goods receipts', icon: ArrowDownToLine \}/);
  const adminNavigation = source('../src/utils/roleNavigation.js');
  assert.match(adminNavigation, /\['Purchase orders', ShoppingCart\],\s*\['Documents for payment', FileText\],\s*\[INTERNAL_MEETINGS_PAGE, Video\],\s*\['Email Inbox', Mail\],\s*\['Suppliers', Truck\],\s*\['Notifications', Bell\],\s*\['Messages', MessageSquare\]/);
  assert.match(adminNavigation, /section: 'INVENTORY', links: links\([\s\S]*?\['Goods receipts', ArrowDownToLine\]/);
});

test('the payment-document navigation opens the existing package manager for a selected PO', () => {
  const page = source('../src/pages/ProcurementPaymentDocumentsPage.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const financePage = source('../src/pages/SendToFinancePage.jsx');
  const goodsReceiptsPage = source('../src/pages/GoodsReceiptsPage.jsx');

  assert.match(pageContent, /page === 'Documents for payment'[\s\S]*<ProcurementPaymentDocumentsPage orders=\{data\.purchaseOrders\}/);
  assert.match(page, /Manage documents/);
  assert.match(page, /<SendToFinancePage/);
  assert.match(page, /parentLabel="Documents for payment"/);
  assert.match(financePage, /parentLabel = 'Goods receipts'/);
  assert.doesNotMatch(goodsReceiptsPage, /Send to Finance|openSendToFinance|SendToFinancePage/);
});
