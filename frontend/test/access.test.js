import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, canAccessPermission, canonicalPage, COMMITTEE_REVIEW_PAGES,
  defaultPageForPortal, defaultPageForRole, defaultPageForUser, permissionDerivedPortalsForUser,
  portalForRole, PORTALS,
  portalForPage, portalsForUser, resolvePageForUser, workspacePageGroupsForUser,
  FINANCE_PAGES, HOD_PAGES,
  PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PROCESSING_PAGE, RECEIVED_REQUESTS_PAGE, REQUESTER_PAGES, RESPONSE_PAGES,
  PETTY_CASH_PAYMENT_CONFIRMATION_PAGES, PURCHASE_ORDERS_PAGE, SETTINGS_PAGE,
  STOCKKEEPER_PAGES, STOCK_MANAGEMENT_PAGE, SUPPLIER_PRICING_PAGES,
  SUPERVISOR_INCOMING_PAGE, INTERNAL_MEETINGS_PAGE, SUPERVISOR_PAGES, PROFILE_PAGE
} from '../src/utils/access.js';
import { parseRoute, readRouteFromLocation } from '../src/utils/routes.js';
import { ROLE_NAVIGATION, roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

const adminSideRoles = ['admin', 'procurement'];
const sharedPages = ['Overview', 'RFQs', 'Goods receipts', 'Suppliers', 'Stock overview', 'Store requests'];
const adminPortalRoles = ['admin', 'procurement'];
const hiddenAdminPages = ['Requisitions', 'Approvals', 'Audit logs'];

test('administrator-side roles can access shared procurement pages', () => {
  for (const role of adminSideRoles) {
    for (const page of sharedPages) assert.equal(canAccessPage(role, page), true, `${role} should see ${page}`);
  }
});

test('assigned permissions filter pages and determine a safe default route', () => {
  const procurement = {
    role: 'procurement',
    permissions: [{ action: 'manage', subject: 'PurchaseOrder' }]
  };
  assert.equal(canAccessPage(procurement, PURCHASE_ORDERS_PAGE), true);
  assert.equal(canAccessPage(procurement, 'Suppliers'), false);
  assert.equal(canAccessPage({ ...procurement, permissions: [] }, PURCHASE_ORDERS_PAGE), false);

  const committee = {
    role: 'committee',
    permissions: [{ action: 'review', subject: 'Quotation' }]
  };
  assert.equal(canAccessPage(committee, 'RFQs'), true);
  assert.equal(canAccessPage(committee, PURCHASE_ORDERS_PAGE), false);
  assert.equal(defaultPageForUser(committee), 'RFQs');
  assert.equal(defaultPageForUser({ ...committee, permissions: [] }), PROFILE_PAGE);
});

test('Manage Users grants expose only the user manager in the Administrator shell', () => {
  const financeUser = {
    role: 'finance',
    roles: ['finance'],
    permissions: [{ action: 'manage', subject: 'Users' }]
  };
  assert.equal(canAccessPage(financeUser, 'Users'), true);
  assert.equal(canAccessPage(financeUser, 'Access Control'), false);
  assert.equal(portalsForUser(financeUser).includes(PORTALS.ADMIN), true);
  assert.equal(portalForPage(financeUser, 'Users'), PORTALS.ADMIN);
  assert.equal(canAccessPage({
    ...financeUser,
    permissions: []
  }, 'Users'), false);
});

test('Committee users with Payment approval permission get a Finance review workspace', () => {
  const committeeApprover = {
    role: 'committee',
    roles: ['committee'],
    permissions: [
      { action: 'review', subject: 'Quotation' },
      { action: 'approve', subject: 'Payment' }
    ]
  };
  assert.equal(canAccessPage(committeeApprover, 'Payment Requests'), true);
  assert.equal(portalsForUser(committeeApprover).includes(PORTALS.FINANCE), true);
  assert.equal(portalForPage(committeeApprover, 'Payment Requests'), PORTALS.FINANCE);
  const financeLinks = roleNavigationGroupsForUser(committeeApprover)
    .find((group) => group.portal === PORTALS.FINANCE);
  // Committee members have no Payment read grant, so only the Finance dashboard
  // is available alongside their approval permission.
  assert.deepEqual(financeLinks.links.map((link) => link.name), ['Finance Dashboard']);
  assert.equal(canAccessPage({
    ...committeeApprover,
    permissions: committeeApprover.permissions.filter((permission) => permission.subject !== 'Payment')
  }, 'Payment Requests'), false);
});

test('Procurement request pages require the dedicated Procurement permission', () => {
  const procurementRequestAccess = {
    role: 'procurement',
    permissions: [{ action: 'review', subject: 'ProcurementRequest' }]
  };
  const departmentReviewOnly = {
    role: 'procurement',
    permissions: [{ action: 'review', subject: 'Requisition' }]
  };
  assert.equal(canAccessPage(procurementRequestAccess, RECEIVED_REQUESTS_PAGE), true);
  assert.equal(canAccessPage(departmentReviewOnly, RECEIVED_REQUESTS_PAGE), false);
});

test('own-record grants stay inside the assigned role portals', () => {
  const requester = {
    role: 'requestor',
    roles: ['requestor'],
    permissions: [
      { action: 'read', subject: 'Requisition', ownUserOnly: true },
      { action: 'read', subject: 'Message' },
      { action: 'read', subject: 'Notification', ownUserOnly: true }
    ]
  };
  assert.equal(canAccessPage(requester, 'My Procurement Requests'), true);
  assert.equal(canAccessPage(requester, RECEIVED_REQUESTS_PAGE), false);

  const procurement = {
    role: 'procurement',
    roles: ['procurement'],
    permissions: [
      { action: 'review', subject: 'ProcurementRequest', ownUserOnly: true },
      { action: 'read', subject: 'Requisition', ownUserOnly: true }
    ]
  };
  assert.equal(canAccessPage(procurement, RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage(procurement, 'My Procurement Requests'), false);
});

test('Read Inventory does not leak another portal’s inventory pages', () => {
  // Reported case: a Requester + Reviewer account whose Reviewer role has only
  // three permissions, one of them Read Inventory. It may open the Reviewer
  // Stock Overview page, but not the Stock Keeper or Procurement inventory navs.
  const reviewer = {
    role: 'supervisor',
    roles: ['supervisor', 'requestor'],
    permissions: [
      { action: 'read', subject: 'Inventory' },
      { action: 'read', subject: 'Message' },
      { action: 'read', subject: 'Notification', ownUserOnly: true }
    ]
  };
  assert.equal(canAccessPage(reviewer, 'Stock Overview'), true);
  assert.equal(canAccessPage(reviewer, 'Department Messages'), true);
  assert.equal(canAccessPage(reviewer, 'Notifications'), true);
  assert.equal(canAccessPage(reviewer, 'Dashboard'), false);
  for (const page of [
    'Stock In', 'Stock Out', 'Bin Card', 'Inventory Reports',
    'Display before delivery', 'Stock overview', 'Stock movements',
    'Store requests', 'Goods receipts', 'RFQs', 'Purchase orders', 'Users'
  ]) {
    assert.equal(canAccessPage(reviewer, page), false, `${page} must not leak from Read Inventory`);
  }
});

test('Reviewers can access and navigate to Good Received Notes only with the review grant', () => {
  const reviewer = {
    role: 'supervisor',
    roles: ['supervisor'],
    permissions: [{ action: 'review', subject: 'GoodsReceipt' }]
  };
  assert.equal(canAccessPage(reviewer, 'Good Received Notes'), true);
  assert.equal(canAccessPage({ ...reviewer, permissions: [] }, 'Good Received Notes'), false);
  const navigation = roleNavigationGroupsForUser(reviewer)
    .find((group) => group.role === 'supervisor');
  assert.ok(navigation.links.some((link) => link.name === 'Good Received Notes'));
});

test('Administrator keeps its shared pages while other portals stay isolated', () => {
  const admin = {
    role: 'admin',
    roles: ['admin'],
    permissions: [
      { action: 'manage', subject: 'PurchaseOrder' },
      { action: 'manage', subject: 'Supplier' },
      { action: 'manage', subject: 'RFQ' },
      { action: 'review', subject: 'Quotation' },
      { action: 'manage', subject: 'Inventory' },
      { action: 'manage', subject: 'Users' },
      { action: 'manage', subject: 'Roles' },
      { action: 'manage', subject: 'Permissions' },
      { action: 'read', subject: 'Message' },
      { action: 'read', subject: 'Notification', ownUserOnly: true },
      { action: 'review', subject: 'ProcurementRequest' },
      { action: 'manage', subject: 'Invoice' }
    ]
  };
  // Messages and Notifications are shared with the department portals, but the
  // Administrator's own copy must remain visible.
  for (const page of [
    'Overview', 'RFQs', 'Email Inbox', 'Messages', 'Notifications',
    PURCHASE_ORDERS_PAGE, 'Goods receipts', 'Suppliers',

    'Stock overview', 'Users', ACCESS_CONTROL_PAGE
  ]) {
    assert.equal(canAccessPage(admin, page), true, `Administrator should keep ${page}`);
  }
  for (const page of [
    'Supervisor Dashboard', 'Requester Dashboard', 'Dashboard',
    'Stock Overview', 'Stock In', 'Payment Requests'
  ]) {
    assert.equal(canAccessPage(admin, page), false, `Administrator must not inherit ${page}`);
  }
  // Audit logs are intentionally hidden from the Administrator shell.
  assert.equal(canAccessPage(admin, 'Audit logs'), false);
});

test('multiple assigned roles expose the union of their permitted workspaces', () => {
  const user = {
    role: 'petty_cash',
    roles: ['petty_cash', 'procurement'],
    permissions: [
      { action: 'read', subject: 'Payment' },
      { action: 'review', subject: 'ProcurementRequest' },
      { action: 'manage', subject: 'RFQ' }
    ]
  };
  assert.equal(canAccessPage(user, 'Payment Records'), true);
  assert.equal(canAccessPage(user, RECEIVED_REQUESTS_PAGE), true);
  assert.equal(canAccessPage(user, 'RFQs'), true);
  assert.equal(canAccessPage(user, 'Users'), false);
  assert.equal(portalForPage(user, RECEIVED_REQUESTS_PAGE, 'petty-cash'), 'admin');
  assert.equal(portalForPage(user, 'Payment Records', 'admin'), 'petty-cash');
  assert.deepEqual(workspacePageGroupsForUser(user), []);
  const groups = roleNavigationGroupsForUser(user);
  assert.deepEqual(groups.map(({ role }) => role), ['procurement', 'petty_cash']);
  assert.ok(groups.every((group) => group.links.every((link) => link.portal === group.portal)));
});

test('multi-role navigation keeps approved links grouped by assigned portal', () => {
  const user = {
    role: 'supervisor',
    roles: ['supervisor', 'finance'],
    permissions: [
      { action: 'read', subject: 'Requisition', ownUserOnly: true },
      { action: 'create', subject: 'Requisition', ownUserOnly: true },
      { action: 'read', subject: 'Payment' }
    ]
  };
  assert.equal(canAccessPage(user, 'Dashboard'), false);
  assert.equal(portalForPage(user, 'Dashboard', 'requester'), null);
  assert.equal(portalForPage(user, 'Finance Dashboard', 'requester'), null);

  const groups = roleNavigationGroupsForUser(user);
  assert.deepEqual(groups.map(({ role }) => role), ['supervisor', 'finance']);
  assert.ok(groups.flatMap(({ links }) => links).some(({ name }) => name === 'My Procurement Requests'));
  assert.ok(groups.flatMap(({ links }) => links).some(({ name }) => name === 'Payment Requests'));
  assert.equal(groups.flatMap(({ links }) => links).some(({ name }) => name === 'Create Purchase Request'), false);
  assert.equal(defaultPageForUser(user), 'My Procurement Requests');
});

test('legacy Requester and Supervisor roles resolve to Supervisor navigation', () => {
  const user = {
    role: 'requestor',
    roles: ['requestor', 'supervisor', 'approver'],
    permissions: [
      { action: 'manage', subject: 'Requisition' },
      { action: 'manage', subject: 'DepartmentUser' },
      { action: 'manage', subject: 'Inventory' },
      { action: 'manage', subject: 'Payment' },
      { action: 'manage', subject: 'EmergencyPayment' },
      { action: 'manage', subject: 'Message' },
      { action: 'manage', subject: 'Notification' },
      { action: 'create', subject: 'Requisition' }
    ]
  };
  const groups = roleNavigationGroupsForUser(user);
  assert.deepEqual(groups.map(({ role }) => role), ['supervisor', 'approver']);
  assert.equal(groups.some(({ links }) => links.some(({ name }) => name === 'Create Purchase Request')), false);
  assert.ok(groups.every((group) => group.links.every((link) => link.portal === group.portal)));
});

test('Finance and Petty Cash multi-role navigation excludes every unassigned portal', () => {
  const groups = roleNavigationGroupsForUser({
    role: 'finance',
    roles: ['finance', 'petty_cash'],
    permissions: [
      { action: 'manage', subject: 'Payment' },
      { action: 'manage', subject: 'Message' },
      { action: 'manage', subject: 'Notification' }
    ]
  });
  assert.deepEqual(groups.map(({ section }) => section), ['FINANCE WORKSPACE', 'PETTY CASH WORKSPACE']);
  assert.deepEqual(groups.map(({ links }) => links.map(({ name }) => name)), [
    ['Finance Dashboard', 'Payment Requests', 'Documents for payment', 'Messages', 'Notifications', 'Profile', 'Reports'],
    ['Petty Cash Dashboard', 'Instructions', 'Notifications', 'Profile', 'Reports']
  ]);
  assert.deepEqual(groups.map(({ portal }) => portal), ['finance', 'petty-cash']);
  assert.equal(groups.flatMap(({ links }) => links).some(({ name }) => [
    'Overview', 'Users', 'Requests from Supervisors', 'Approvals', 'Requester Dashboard'
  ].includes(name)), false);
});

test('legacy Requester page URLs resolve only into the merged Supervisor portal', () => {
  const user = {
    role: 'requestor',
    roles: ['requestor', 'approver'],
    permissions: [
      { action: 'manage', subject: 'Requisition' },
      { action: 'manage', subject: 'Payment' },
      { action: 'manage', subject: 'Message' },
      { action: 'manage', subject: 'Notification' }
    ]
  };
  assert.equal(portalForPage(user, 'Payment Requests', 'finance'), null);
  assert.equal(portalForPage(user, 'Payment Requests', 'hod'), 'hod');
  assert.equal(portalForPage(user, 'Department Messages', 'supervisor'), 'supervisor');
  assert.equal(portalForPage(user, 'Requests from Supervisors', 'stockkeeper'), null);
  assert.equal(portalForPage({ role: 'admin', roles: ['admin', 'finance'] }, 'Messages', 'admin'), 'admin');
  assert.equal(canAccessPage({
    role: 'finance',
    roles: ['finance'],
    permissions: [{ action: 'review', subject: 'Requisition' }]
  }, 'Approvals'), false);
});

test('restricted pages match the backend role policy', () => {
  assert.equal(canAccessPage('approver', 'Approvals'), false);
  assert.equal(canAccessPage('storekeeper', 'Stock movements'), false);
  assert.equal(canAccessPage('finance', 'Stock movements'), false);
  assert.equal(canAccessPage('admin', 'Users'), true);
  assert.equal(canAccessPage('admin', ACCESS_CONTROL_PAGE), true);
  for (const role of ['procurement', 'approver', 'finance', 'supervisor', 'requestor', 'storekeeper']) {
    assert.equal(canAccessPage(role, ACCESS_CONTROL_PAGE), false);
  }
});

test('the Administrator Settings page is no longer a user-facing route', () => {
  for (const role of ['admin', 'procurement', 'approver', 'requestor', 'supervisor', 'storekeeper']) {
    assert.equal(canAccessPage(role, SETTINGS_PAGE), false, `${role} must not open the retired Settings page`);
  }
});

test('only roles with profile access can open the personal Profile page', () => {
  for (const role of ['admin', 'procurement', 'approver', 'finance', 'committee', 'supervisor', 'storekeeper']) {
    assert.equal(canAccessPage(role, PROFILE_PAGE), true, `${role} should see Profile`);
  }
  assert.equal(canAccessPage('requestor', PROFILE_PAGE), false);
  assert.equal(canAccessPage({ role: 'requestor', roles: ['requestor'] }, PROFILE_PAGE), false);
  assert.equal(canAccessPage({ role: 'requestor', roles: ['requestor', 'finance'] }, PROFILE_PAGE), true);
  assert.equal(canonicalPage('My Profile'), PROFILE_PAGE);
});

test('removed administrator pages cannot be reached through direct routes', () => {
  for (const role of adminPortalRoles) {
    for (const page of hiddenAdminPages) {
      assert.equal(canAccessPage(role, page), false, `${role} must not reach ${page}`);
    }
  }
  // Department portals still own their own approval queue.
  assert.equal(canAccessPage('supervisor', 'Approvals'), true);
});

test('Overview can open the existing global purchase orders workspace', () => {
  assert.equal(canAccessPage('admin', PURCHASE_ORDERS_PAGE), true);
  assert.equal(canAccessPage('procurement', PURCHASE_ORDERS_PAGE), true);
  assert.equal(canAccessPage('approver', PURCHASE_ORDERS_PAGE), false);
  assert.equal(canAccessPage('finance', PURCHASE_ORDERS_PAGE), false);
});

test('public supplier pricing and purchase-order approval portals stay token-gated', () => {
  assert.equal(defaultPageForPortal(PORTALS.SUPPLIER_PRICING), 'Quote');
  for (const page of SUPPLIER_PRICING_PAGES) {
    assert.equal(canAccessPage(PORTALS.SUPPLIER_PRICING, page), true);
    assert.equal(canAccessPage('admin', page), false);
  }
  assert.equal(defaultPageForPortal(PORTALS.PURCHASE_ORDER_APPROVAL), 'Approval');
  assert.equal(canAccessPage(PORTALS.PURCHASE_ORDER_APPROVAL, 'Approval'), true);
  assert.equal(canAccessPage(PORTALS.PURCHASE_ORDER_APPROVAL, 'Overview'), false);
});

test('procurement processing is an internal workflow page opened by the admin shell', () => {
  assert.equal(canAccessPage('admin', PROCUREMENT_PROCESSING_PAGE), true);
  assert.equal(canAccessPage('procurement', PROCUREMENT_PROCESSING_PAGE), true);
  assert.equal(canAccessPage('approver', PROCUREMENT_PROCESSING_PAGE), false);
  assert.equal(canAccessPage('supervisor', PROCUREMENT_PROCESSING_PAGE), false);
  assert.equal(canAccessPage('requestor', PROCUREMENT_PROCESSING_PAGE), false);
});

test('Procurement Committee is available to administrators, procurement, committee and Finance', () => {
  assert.equal(canAccessPage('admin', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('procurement', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('committee', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('finance', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('requestor', PROCUREMENT_COMMITTEE_PAGE), false);
  assert.equal(canAccessPage('supervisor', PROCUREMENT_COMMITTEE_PAGE), false);
});

test('portal roles can only open pages in their own portal', () => {
  // Stock Management and Internal Video & Audio Conferencing require dedicated
  // permissions and are not granted by a role name alone.
  const legacyPages = SUPERVISOR_PAGES.filter((page) =>
    page !== PROFILE_PAGE && page !== STOCK_MANAGEMENT_PAGE && page !== INTERNAL_MEETINGS_PAGE
  );
  for (const page of legacyPages) {
    assert.equal(canAccessPage('requestor', page), true, `legacy requestor should see ${page}`);
  }
  for (const page of SUPERVISOR_PAGES.filter((page) =>
    page !== STOCK_MANAGEMENT_PAGE && page !== INTERNAL_MEETINGS_PAGE
  )) assert.equal(canAccessPage('supervisor', page), true, `supervisor should see ${page}`);
  assert.equal(canAccessPage('supervisor', STOCK_MANAGEMENT_PAGE), false);
  assert.equal(canAccessPage('supervisor', INTERNAL_MEETINGS_PAGE), false);

  assert.equal(canAccessPage('requestor', 'Overview'), false);
  assert.equal(canAccessPage('requestor', 'Users'), false);
  assert.equal(canAccessPage('requestor', 'Approvals'), true);
  assert.equal(canAccessPage('supervisor', 'Users'), false);
  assert.equal(canAccessPage('supervisor', 'My Procurement Requests'), true);
  assert.equal(canAccessPage('supervisor', 'Department Stock Overview'), true);
});

test('legacy Requester navigation uses the merged Supervisor links without a create link', () => {
  const supervisorLinks = ROLE_NAVIGATION.supervisor[0].links.map(({ name }) => name);
  assert.equal(ROLE_NAVIGATION.requestor, undefined);
  assert.ok(supervisorLinks.includes('My Procurement Requests'));
  assert.equal(supervisorLinks.includes('Create Purchase Request'), false);
  assert.ok(supervisorLinks.includes('Document Archive'));
  for (const removed of [
    'Department Overview',
    'My Department',
    'Department Users',
    'Procurement Requests',
    'Approvals',
    'Department Messages'
  ]) {
    assert.equal(supervisorLinks.includes(removed), false, `${removed} must not appear in the Supervisor sidebar`);
  }
  assert.ok(!REQUESTER_PAGES.includes(PROFILE_PAGE));
  const sidebarFrame = readFileSync(new URL('../src/components/portals/PortalSidebarFrame.jsx', import.meta.url), 'utf8');
  assert.match(sidebarFrame, /roleNavigationGroupsForUser\(user\)/);
  const portalLayout = readFileSync(new URL('../src/components/portals/PortalLayout.jsx', import.meta.url), 'utf8');
  assert.match(portalLayout, /onProfile=\{canAccessPage\(user, PROFILE_PAGE\)/);
});

test('public requisition response links remain outside the staff portals', () => {
  const token = 'a'.repeat(32);
  const legacyRoute = parseRoute(`#/response?token=${token}`);
  assert.equal(legacyRoute.portal, PORTALS.RESPONSE);
  assert.equal(legacyRoute.query.token, token);

  const route = readRouteFromLocation({ pathname: `/response/${token}`, search: '', hash: '' });
  assert.equal(route.portal, PORTALS.RESPONSE);
  assert.equal(route.query.token, token);
  assert.equal(defaultPageForPortal(PORTALS.RESPONSE), 'Response');
  for (const page of RESPONSE_PAGES) assert.equal(canAccessPage('response', page), true);
  assert.equal(canAccessPage('response', 'Overview'), false);
  assert.equal(portalForRole('response'), null);
});

test('public committee decision links remain outside the staff portals', () => {
  const token = 'b'.repeat(64);
  const route = parseRoute(`#/committee-review/Review?token=${token}`);
  assert.equal(route.portal, PORTALS.COMMITTEE_REVIEW);
  assert.equal(route.query.token, token);
  assert.equal(defaultPageForPortal(PORTALS.COMMITTEE_REVIEW), 'Review');
  for (const page of COMMITTEE_REVIEW_PAGES) {
    assert.equal(canAccessPage(PORTALS.COMMITTEE_REVIEW, page), true);
  }
  assert.equal(canAccessPage(PORTALS.COMMITTEE_REVIEW, 'Overview'), false);
  assert.equal(portalForRole(PORTALS.COMMITTEE_REVIEW), null);

  const pathRoute = readRouteFromLocation({
    hash: '',
    pathname: '/committee-review',
    search: `?token=${token}`
  });
  assert.equal(pathRoute.portal, PORTALS.COMMITTEE_REVIEW);
  assert.equal(pathRoute.page, 'Review');
  assert.equal(pathRoute.query.token, token);

  const tokenPathRoute = readRouteFromLocation({
    hash: '',
    pathname: `/committee-review/${token}`,
    search: ''
  });
  assert.equal(tokenPathRoute.portal, PORTALS.COMMITTEE_REVIEW);
  assert.equal(tokenPathRoute.page, 'Review');
  assert.equal(tokenPathRoute.query.token, token);
});

test('public Petty Cash confirmation links remain outside the staff portals', () => {
  const token = 'c'.repeat(64);
  const route = readRouteFromLocation({
    pathname: `/petty-cash-payment-confirmation/${token}`,
    search: '',
    hash: ''
  });
  assert.equal(route.portal, PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION);
  assert.equal(route.page, 'Payment Confirmation');
  assert.equal(route.query.token, token);

  const queryRoute = readRouteFromLocation({
    pathname: '/petty-cash-payment-confirmation',
    search: `?token=${token}`,
    hash: ''
  });
  assert.equal(queryRoute.portal, PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION);
  assert.equal(queryRoute.page, 'Payment Confirmation');
  assert.equal(queryRoute.query.token, token);

  const legacyRoute = parseRoute(`#/petty-cash-payment-confirmation?token=${token}`);
  assert.equal(legacyRoute.portal, PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION);
  assert.equal(legacyRoute.query.token, token);
  assert.equal(defaultPageForPortal(PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION), 'Payment Confirmation');
  for (const page of PETTY_CASH_PAYMENT_CONFIRMATION_PAGES) {
    assert.equal(canAccessPage(PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION, page), true);
  }
  assert.equal(canAccessPage(PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION, 'Overview'), false);
  for (const role of ['admin', 'procurement', 'finance', 'petty_cash', 'supervisor']) {
    assert.equal(canAccessPage(role, 'Payment Confirmation'), false, `${role} must not reach the public form`);
  }
  assert.equal(portalForRole(PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION), null);

  const appSource = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSource, /activePortal === PORTALS\.PETTY_CASH_PAYMENT_CONFIRMATION/);
  assert.match(appSource, /<PettyCashPaymentConfirmationPage token=\{route\.query\?\.token \|\| ''\} \/>/);
  assert.ok(appSource.includes('/petty-cash-payment-confirmation(\\/|\\?)/i.test(link)'));
});

test('Stock Keepers have a dedicated inventory workspace with their approved pages', () => {
  assert.equal(portalForRole('storekeeper'), 'stockkeeper');
  assert.equal(defaultPageForPortal('stockkeeper'), 'Dashboard');
  assert.deepEqual(STOCKKEEPER_PAGES, [
    'Dashboard', 'Requests from Supervisors', 'Stock Overview', STOCK_MANAGEMENT_PAGE,
    'Stock In', 'Pending GRNs', 'Stock Out', 'Display before delivery', 'Bin Card',
    'Inventory Reports', 'Messages', INTERNAL_MEETINGS_PAGE, 'Notifications',
    'Document Archive', PROFILE_PAGE
  ]);
  for (const page of STOCKKEEPER_PAGES.filter((page) =>
    page !== STOCK_MANAGEMENT_PAGE && page !== INTERNAL_MEETINGS_PAGE
  )) {
    assert.equal(canAccessPage('storekeeper', page), true, `Stock Keeper should see ${page}`);
  }
  assert.equal(canAccessPage('storekeeper', STOCK_MANAGEMENT_PAGE), false);
  assert.equal(canAccessPage('storekeeper', INTERNAL_MEETINGS_PAGE), false);
  for (const page of ['Overview', 'Users', 'Approvals', 'Stock movements', 'Requesters', SETTINGS_PAGE]) {
    assert.equal(canAccessPage('storekeeper', page), false, `Stock Keeper must not access ${page}`);
  }
});

test('Finance, HOD and Petty Cash users have isolated payment workspaces', () => {
  for (const [role, portal, page] of [
    ['finance', 'finance', 'Payment Requests'],
    ['approver', 'hod', 'Department Requests'],
    ['petty_cash', 'petty-cash', 'Instructions']
  ]) {
    assert.equal(portalForRole(role), portal);
    assert.equal(canAccessPage(role, page), true);
    assert.equal(canAccessPage(role, 'Overview'), false);
    assert.equal(canAccessPage(role, 'Users'), false);
  }
  assert.equal(defaultPageForPortal('finance'), 'Finance Dashboard');
  assert.equal(defaultPageForPortal('hod'), 'HOD Dashboard');
  assert.equal(defaultPageForPortal('petty-cash'), 'Petty Cash Dashboard');
  assert.equal(canAccessPage('finance', 'Instructions'), false);
  assert.equal(canAccessPage('petty_cash', 'Payment Requests'), false);
});

test('Finance sidebar lists its workspace pages, Messages, Notifications, archive and Profile in order', () => {
  const finance = ROLE_NAVIGATION.finance[0];
  const menuItems = finance.links.map(({ name }) => name);
  assert.deepEqual(menuItems, [
    'Finance Dashboard', STOCK_MANAGEMENT_PAGE, 'Payment Requests', 'Documents for payment',
    'Procurement Committee', 'Messages', INTERNAL_MEETINGS_PAGE, 'Notifications',
    'Document Archive', 'Profile', 'Reports'
  ]);
  assert.equal(finance.section, 'FINANCE WORKSPACE');
  const sidebar = readFileSync(new URL('../src/components/portals/FinanceSidebar.jsx', import.meta.url), 'utf8');
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
});

test('HOD sidebar contains only the approved pages under Department Workspace', () => {
  const hod = ROLE_NAVIGATION.approver[0];
  assert.deepEqual(HOD_PAGES, [
    'HOD Dashboard',
    STOCK_MANAGEMENT_PAGE,
    'Requests from Supervisors',
    'Payment Requests',
    'PO Approvals',
    'Messages',
    INTERNAL_MEETINGS_PAGE,
    'Notifications',
    'Document Archive',
    PROFILE_PAGE,
    'Stock Overview',
    'My Stock Requests'
  ]);
  assert.equal(hod.section, 'DEPARTMENT WORKSPACE');
  assert.deepEqual(hod.links.map(({ name }) => name), [
    'HOD Dashboard',
    'Stock Overview',
    'My Stock Requests',
    STOCK_MANAGEMENT_PAGE,
    'Requests from Supervisors',
    'Payment Requests',
    'PO Approvals',
    'Messages',
    INTERNAL_MEETINGS_PAGE,
    'Notifications',
    'Document Archive',
    PROFILE_PAGE
  ]);
  assert.doesNotMatch(hod.links.map(({ name }) => name).join(' '), /Procurement Processing|Purchase Orders|Reports/);

  const sidebar = readFileSync(new URL('../src/components/portals/HODSidebar.jsx', import.meta.url), 'utf8');
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
});

test('old Stock Keeper links open the redesigned pages without duplicate sidebar entries', () => {
  assert.equal(canonicalPage('Requests to Issue'), 'Requests from Supervisors');
  assert.equal(canonicalPage('List of Requesters'), 'Requests from Supervisors');
  assert.equal(canonicalPage('Notification'), 'Notifications');
  for (const oldPage of ['Requests to Issue', 'List of Requesters', 'Notification']) {
    assert.equal(canAccessPage('storekeeper', oldPage), true, `${oldPage} should still open`);
  }
  assert.equal(STOCKKEEPER_PAGES.filter((page) => page === PROFILE_PAGE).length, 1);
});

test('supervisor incoming requests label resolves to the existing review queue', () => {
  assert.equal(canonicalPage(SUPERVISOR_INCOMING_PAGE), 'Approvals');
  assert.equal(canonicalPage('Supervisor Incoming Requests'), 'Approvals');
  assert.equal(canAccessPage('supervisor', SUPERVISOR_INCOMING_PAGE), true);
  assert.equal(canAccessPage('requestor', SUPERVISOR_INCOMING_PAGE), true);
});

test('legacy requester links open the Supervisor create, view, and review workspace', () => {
  const route = parseRoute('#/requester/My%20Procurement%20Requests?request=42');
  assert.equal(route.portal, 'supervisor');
  assert.equal(route.page, 'My Procurement Requests');
  assert.equal(route.query.request, '42');

  for (const page of ['My Procurement Requests', 'Create Purchase Request', 'Approvals']) {
    assert.equal(SUPERVISOR_PAGES.includes(page), true);
    assert.equal(canAccessPage('supervisor', page), true);
  }
});

test('procurement opens the administrator shell but only its permitted pages', () => {
  assert.equal(portalForRole('procurement'), 'admin');
  assert.equal(canAccessPage('procurement', RECEIVED_REQUESTS_PAGE), true);
  assert.equal(canAccessPage('admin', RECEIVED_REQUESTS_PAGE), true);
  assert.equal(canAccessPage('supervisor', RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage('requestor', RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage('procurement', 'Users'), false);
  assert.equal(canAccessPage('procurement', 'Audit logs'), false);
  assert.equal(canAccessPage('procurement', 'Approvals'), false);
});

test('Auditors open the read-only audit log and profile only', () => {
  assert.equal(portalForRole('auditor'), 'admin');
  assert.equal(defaultPageForRole('auditor'), 'Audit logs');
  assert.equal(canAccessPage('auditor', 'Audit logs'), true);
  assert.equal(canAccessPage('auditor', PROFILE_PAGE), true);
  assert.equal(canAccessPage('auditor', 'Users'), false);
  assert.equal(canAccessPage('auditor', ACCESS_CONTROL_PAGE), false);
});

test('Auditor navigation follows assigned Admin workspace permissions', () => {
  const auditor = {
    role: 'auditor',
    roles: ['auditor'],
    permissions: [
      { action: 'read', subject: 'AuditLog', ownUserOnly: false },
      { action: 'manage', subject: 'RFQ', ownUserOnly: false },
      { action: 'read', subject: 'Supplier', ownUserOnly: false }
    ]
  };
  const pages = roleNavigationGroupsForUser(auditor).flatMap((group) =>
    group.links.map(({ name }) => name)
  );

  assert.ok(pages.includes('Audit logs'));
  assert.ok(pages.includes('RFQs'));
  assert.ok(pages.includes('Suppliers'));
  assert.ok(pages.includes('Profile'));
  assert.equal(canAccessPage(auditor, 'Users'), false);
  assert.equal(canAccessPage(auditor, 'Stock Overview'), false);
});

test('Approver is the department approval role and cannot access procurement approvals', () => {
  assert.equal(portalForRole('approver'), 'hod');
  assert.equal(defaultPageForRole('approver'), 'HOD Dashboard');
  assert.equal(canAccessPage('approver', 'Department Requests'), true);
  assert.equal(canAccessPage('approver', 'Users'), false);
  assert.equal(canAccessPage('approver', SETTINGS_PAGE), false);
  assert.equal(canAccessPage('approver', RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage('approver', PURCHASE_ORDERS_PAGE), false);
  assert.equal(portalForRole('head_of_department'), null);
  assert.equal(portalForRole('committee'), 'admin');
  for (const page of ['RFQs', PROCUREMENT_COMMITTEE_PAGE, 'Messages']) {
    assert.equal(canAccessPage('committee', page), true);
  }
  // Conferencing needs its dedicated permission even for built-in roles.
  assert.equal(canAccessPage('committee', INTERNAL_MEETINGS_PAGE), false);
  for (const page of ['Overview', 'Goods receipts', 'Suppliers', 'Stock overview', 'Store requests']) {
    assert.equal(canAccessPage('committee', page), false);
  }
  assert.equal(canAccessPage('committee', 'Users'), false);
  assert.equal(canAccessPage('committee', SETTINGS_PAGE), false);
  assert.equal(canAccessPage('committee', RECEIVED_REQUESTS_PAGE), false);
  assert.equal(portalForRole('finance'), 'finance');
  assert.equal(canAccessPage('finance', 'Payment Requests'), true);
  assert.equal(canAccessPage('finance', 'RFQs'), false);
  assert.equal(canAccessPage('approver', 'Approvals'), false);
  assert.equal(canAccessPage('finance', 'Approvals'), false);
  assert.equal(canAccessPage('committee', 'Approvals'), false);
});

test('navigation helpers tolerate a missing user during startup', () => {
  // The app computes the active route before /auth/me resolves, so a reload on
  // a saved page route must not throw when the session user is still null.
  assert.equal(canAccessPage(null, 'Overview'), false);
  assert.equal(portalForPage(null, 'Dashboard'), null);
  assert.deepEqual(portalsForUser(null), []);
  assert.equal(defaultPageForUser(null), null);
  assert.equal(workspacePageGroupsForUser(null).length, 0);
});

test('each portal sidebar has one Profile link and Administrator has no Settings link', () => {
  const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
  const admin = read('../src/components/layout/Sidebar.jsx');
  assert.match(admin, /PROFILE_PAGE/);
  assert.doesNotMatch(admin, /SETTINGS_PAGE|icon: Settings/);

  const stockkeeper = read('../src/components/portals/StockKeeperSidebar.jsx');
  const supervisor = read('../src/components/portals/SupervisorSidebar.jsx');
  const finance = read('../src/components/portals/FinanceSidebar.jsx');
  const hod = read('../src/components/portals/HODSidebar.jsx');
  const pettyCash = read('../src/components/portals/PettyCashSidebar.jsx');
  assert.match(stockkeeper, /roleNavigationGroupsForUser/);
  assert.match(supervisor, /roleNavigationGroupsForUser/);
  assert.doesNotMatch(supervisor, /Create Purchase Request/);
  assert.match(hod, /roleNavigationGroupsForUser/);
  assert.match(pettyCash, /roleNavigationGroupsForUser/);
  assert.ok(SUPERVISOR_PAGES.includes(PROFILE_PAGE));
  assert.ok(!REQUESTER_PAGES.includes(PROFILE_PAGE));
  assert.ok(STOCKKEEPER_PAGES.includes(PROFILE_PAGE));
});

const permission = (action, subject, ownUserOnly = false, addedByAdmin = false) => ({
  action, subject, ownUserOnly, addedByAdmin
});

test('a permission assigned to a role immediately shows its pages and removing it hides them', () => {
  const baseline = [
    permission('read', 'Inventory'), permission('read', 'DepartmentUser'),
    permission('read', 'Message'), permission('read', 'Notification', true)
  ];
  const user = { id: 7, role: 'storekeeper', roles: ['storekeeper'], permissions: [...baseline] };
  const navPages = () => roleNavigationGroupsForUser(user).flatMap((group) =>
    group.links.map(({ name }) => name)
  );

  assert.equal(canAccessPage(user, PURCHASE_ORDERS_PAGE), false);
  assert.equal(navPages().includes(PURCHASE_ORDERS_PAGE), false);

  // An administrator assigns Manage Purchase Orders to this role.
  user.permissions.push(permission('manage', 'PurchaseOrder', false, true));
  assert.equal(canAccessPage(user, PURCHASE_ORDERS_PAGE), true);
  assert.ok(navPages().includes(PURCHASE_ORDERS_PAGE));
  assert.ok(portalsForUser(user).includes(PORTALS.ADMIN));

  // Removing that permission takes the page away again.
  user.permissions = [...baseline];
  assert.equal(canAccessPage(user, PURCHASE_ORDERS_PAGE), false);
  assert.equal(navPages().includes(PURCHASE_ORDERS_PAGE), false);
  assert.equal(portalsForUser(user).includes(PORTALS.ADMIN), false);
});

test('baseline role permissions never leak another portal, while added grants open their own pages', () => {
  const supervisor = {
    id: 8, role: 'supervisor', roles: ['supervisor'],
    permissions: [
      permission('read', 'Requisition', true), permission('review', 'Requisition'),
      permission('read', 'DepartmentUser'), permission('read', 'Inventory'),
      permission('read', 'Message'), permission('read', 'Notification', true)
    ]
  };
  assert.deepEqual(portalsForUser(supervisor), [PORTALS.SUPERVISOR]);
  assert.deepEqual(permissionDerivedPortalsForUser(supervisor), []);
  assert.equal(canAccessPage(supervisor, 'Bin Card'), false);
  assert.equal(canAccessPage(supervisor, 'Dashboard'), false);

  // Read Inventory was already part of the Supervisor baseline; adding the
  // Payment approval permission unlocks the Finance review pages instead.
  supervisor.permissions.push(permission('approve', 'Payment', false, true));
  assert.ok(portalsForUser(supervisor).includes(PORTALS.FINANCE));
  assert.equal(canAccessPage(supervisor, 'Finance Dashboard'), true);
  assert.equal(canAccessPage(supervisor, 'Bin Card'), false);
});

test('custom role permissions derive only the workspaces granted to that custom role', () => {
  const customGrants = [permission('read', 'Payment', false, true)];
  const user = {
    id: 9, role: 'supervisor', roles: ['supervisor', 'finance_reviewer'],
    permissions: [
      permission('review', 'Requisition'), permission('read', 'DepartmentUser'),
      ...customGrants
    ],
    rolePermissions: {
      supervisor: [permission('review', 'Requisition'), permission('read', 'DepartmentUser')],
      finance_reviewer: customGrants
    }
  };
  assert.ok(permissionDerivedPortalsForUser(user).includes(PORTALS.FINANCE));
  assert.ok(portalsForUser(user).includes(PORTALS.FINANCE));
  assert.equal(canAccessPage(user, 'Finance Dashboard'), true);
  assert.equal(canAccessPage(user, PURCHASE_ORDERS_PAGE), false);
  assert.ok(roleNavigationGroupsForUser(user).flatMap((group) =>
    group.links.map(({ name }) => name)
  ).includes('Finance Dashboard'));
});

test('Audit logs stay auditor-only even when another role holds the read permission', () => {
  const admin = {
    id: 10, role: 'admin', roles: ['admin'],
    permissions: [
      permission('manage', 'Roles'), permission('manage', 'Permissions'),
      permission('read', 'AuditLog')
    ]
  };
  assert.equal(canAccessPermission(admin, 'read', 'AuditLog'), true);
  assert.equal(canAccessPage(admin, 'Audit logs'), false);
  assert.equal(roleNavigationGroupsForUser(admin).flatMap((group) =>
    group.links.map(({ name }) => name)
  ).includes('Audit logs'), false);

  const auditor = {
    id: 11, role: 'auditor', roles: ['auditor'],
    permissions: [permission('read', 'AuditLog')]
  };
  assert.equal(canAccessPage(auditor, 'Audit logs'), true);
});
