import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, canonicalPage, COMMITTEE_REVIEW_PAGES,
  defaultPageForPortal, defaultPageForRole, defaultPageForUser, portalForRole, PORTALS,
  portalForPage, workspacePageGroupsForUser,
  PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PROCESSING_PAGE, RECEIVED_REQUESTS_PAGE, REQUESTER_PAGES, RESPONSE_PAGES,
  PURCHASE_ORDERS_PAGE, SETTINGS_PAGE, STOCKKEEPER_PAGES, SUPPLIER_PRICING_PAGES,
  SUPERVISOR_INCOMING_PAGE, SUPERVISOR_PAGES, PROFILE_PAGE
} from '../src/utils/access.js';
import { parseRoute, readRouteFromLocation } from '../src/utils/routes.js';

const adminSideRoles = ['admin', 'procurement', 'committee'];
const sharedPages = ['Overview', 'RFQs', 'Goods receipts', 'Invoices', 'Suppliers', 'Stock overview', 'Store requests'];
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

test('own-record grants do not expose global workspace pages', () => {
  const requesterOnly = {
    role: 'procurement',
    roles: ['procurement'],
    permissions: [
      { action: 'review', subject: 'ProcurementRequest', ownUserOnly: true },
      { action: 'read', subject: 'Requisition', ownUserOnly: true }
    ]
  };
  assert.equal(canAccessPage(requesterOnly, RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage(requesterOnly, 'My Procurement Requests'), true);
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
  assert.equal(workspacePageGroupsForUser(user).some((group) => group.pages.includes('Payment Records')), true);
  assert.equal(workspacePageGroupsForUser(user).some((group) => group.pages.includes(RECEIVED_REQUESTS_PAGE)), true);
});

test('multi-role users land on one shared dashboard and one unified navigation group', () => {
  const user = {
    role: 'requestor',
    roles: ['requestor', 'finance'],
    permissions: [
      { action: 'read', subject: 'Requisition', ownUserOnly: true },
      { action: 'read', subject: 'Payment' }
    ]
  };
  assert.equal(defaultPageForUser(user), 'Dashboard');
  assert.equal(canAccessPage(user, 'Dashboard'), true);
  assert.equal(portalForPage(user, 'Dashboard', 'requester'), 'requester');
  const groups = workspacePageGroupsForUser(user);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].section, 'WORKSPACE');
  assert.equal(groups[0].pages.filter((page) => page === 'Dashboard').length, 1);
  assert.equal(groups[0].pages.includes('Requester Dashboard'), false);
  assert.equal(groups[0].pages.includes('Finance Dashboard'), false);
  assert.equal(canAccessPage({ ...user, permissions: [] }, 'Dashboard'), false);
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

test('every authenticated role has a personal Profile page', () => {
  for (const role of ['admin', 'procurement', 'approver', 'finance', 'committee', 'supervisor', 'requestor', 'storekeeper']) {
    assert.equal(canAccessPage(role, PROFILE_PAGE), true, `${role} should see Profile`);
  }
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

test('Procurement Committee is restricted to administrators and procurement staff', () => {
  assert.equal(canAccessPage('admin', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('procurement', PROCUREMENT_COMMITTEE_PAGE), true);
  assert.equal(canAccessPage('committee', PROCUREMENT_COMMITTEE_PAGE), false);
  assert.equal(canAccessPage('finance', PROCUREMENT_COMMITTEE_PAGE), false);
  assert.equal(canAccessPage('requestor', PROCUREMENT_COMMITTEE_PAGE), false);
});

test('portal roles can only open pages in their own portal', () => {
  for (const page of REQUESTER_PAGES) assert.equal(canAccessPage('requestor', page), true, `requestor should see ${page}`);
  for (const page of SUPERVISOR_PAGES) assert.equal(canAccessPage('supervisor', page), true, `supervisor should see ${page}`);

  assert.equal(canAccessPage('requestor', 'Overview'), false);
  assert.equal(canAccessPage('requestor', 'Users'), false);
  assert.equal(canAccessPage('requestor', 'Approvals'), false);
  assert.equal(canAccessPage('supervisor', 'Users'), false);
  assert.equal(canAccessPage('supervisor', 'My Procurement Requests'), false);
  assert.equal(canAccessPage('supervisor', 'Department Stock Overview'), true);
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

test('Stock Keepers have a dedicated inventory workspace with all eleven pages', () => {
  assert.equal(portalForRole('storekeeper'), 'stockkeeper');
  assert.equal(defaultPageForPortal('stockkeeper'), 'Dashboard');
  assert.deepEqual(STOCKKEEPER_PAGES, [
    'Dashboard', 'Requests from Supervisors', 'Stock Overview', 'Stock In',
    'Stock Out', 'Display before delivery', 'Bin Card', 'Inventory Reports', 'Messages', 'Notifications', PROFILE_PAGE
  ]);
  for (const page of STOCKKEEPER_PAGES) {
    assert.equal(canAccessPage('storekeeper', page), true, `Stock Keeper should see ${page}`);
  }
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
  assert.equal(canAccessPage('requestor', SUPERVISOR_INCOMING_PAGE), false);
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
  for (const page of sharedPages) assert.equal(canAccessPage('committee', page), true);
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

test('each portal sidebar has one Profile link and Administrator has no Settings link', () => {
  const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
  const admin = read('../src/components/layout/Sidebar.jsx');
  assert.match(admin, /PROFILE_PAGE/);
  assert.doesNotMatch(admin, /SETTINGS_PAGE|icon: Settings/);

  const requester = read('../src/components/portals/RequesterSidebar.jsx');
  const stockkeeper = read('../src/components/portals/StockKeeperSidebar.jsx');
  const supervisor = read('../src/components/portals/SupervisorSidebar.jsx');
  const finance = read('../src/components/portals/FinanceSidebar.jsx');
  const hod = read('../src/components/portals/HODSidebar.jsx');
  const pettyCash = read('../src/components/portals/PettyCashSidebar.jsx');
  assert.match(requester, /PROFILE_PAGE/);
  assert.match(stockkeeper, /Profile: UserRound/);
  assert.match(supervisor, /SUPERVISOR_PAGES\[9\]/);
  assert.match(finance, /FINANCE_PAGES/);
  assert.match(hod, /HOD_PAGES/);
  assert.match(pettyCash, /PETTY_CASH_PAGES/);
  assert.ok(SUPERVISOR_PAGES.includes(PROFILE_PAGE));
  assert.ok(REQUESTER_PAGES.includes(PROFILE_PAGE));
  assert.ok(STOCKKEEPER_PAGES.includes(PROFILE_PAGE));
});
