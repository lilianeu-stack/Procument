import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, canonicalPage, COMMITTEE_REVIEW_PAGES,
  defaultPageForPortal, defaultPageForRole, defaultPageForUser, portalForRole, PORTALS,
  portalForPage, workspacePageGroupsForUser, FINANCE_PAGES, HOD_PAGES,
  PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PROCESSING_PAGE, RECEIVED_REQUESTS_PAGE, REQUESTER_PAGES, RESPONSE_PAGES,
  PURCHASE_ORDERS_PAGE, SETTINGS_PAGE, STOCKKEEPER_PAGES, SUPPLIER_PRICING_PAGES,
  SUPERVISOR_INCOMING_PAGE, SUPERVISOR_PAGES, PROFILE_PAGE
} from '../src/utils/access.js';
import { parseRoute, readRouteFromLocation } from '../src/utils/routes.js';
import { ROLE_NAVIGATION, roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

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

test('own-record grants do not expose pages outside the assigned portal', () => {
  const requesterOnly = {
    role: 'procurement',
    roles: ['procurement'],
    permissions: [
      { action: 'review', subject: 'ProcurementRequest', ownUserOnly: true },
      { action: 'read', subject: 'Requisition', ownUserOnly: true }
    ]
  };
  assert.equal(canAccessPage(requesterOnly, RECEIVED_REQUESTS_PAGE), false);
  assert.equal(canAccessPage(requesterOnly, 'My Procurement Requests'), false);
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
    role: 'requestor',
    roles: ['requestor', 'finance'],
    permissions: [
      { action: 'read', subject: 'Requisition', ownUserOnly: true },
      { action: 'create', subject: 'Requisition', ownUserOnly: true },
      { action: 'read', subject: 'Payment' }
    ]
  };
  assert.equal(defaultPageForUser(user), 'Requester Dashboard');
  assert.equal(canAccessPage(user, 'Dashboard'), false);
  assert.equal(portalForPage(user, 'Dashboard', 'requester'), null);
  assert.equal(portalForPage(user, 'Finance Dashboard', 'requester'), 'finance');

  const groups = roleNavigationGroupsForUser(user);
  assert.deepEqual(groups.map(({ section }) => section), ['REQUESTER', 'FINANCE WORKSPACE']);
  assert.deepEqual(groups.map(({ links }) => links.map(({ name }) => name)), [
    ['Requester Dashboard', 'My Procurement Requests', 'Create Purchase Request', 'My Request History'],
    ['Finance Dashboard', 'Payment Requests', 'All Documents', 'Reports']
  ]);
  assert.deepEqual(groups.map(({ links }) => new Set(links.map(({ portal }) => portal))), [
    new Set(['requester']),
    new Set(['finance'])
  ]);
  assert.equal(roleNavigationGroupsForUser({ ...user, roles: ['requestor'] }).length, 1);
});

test('Requester, Supervisor, and HOD roles get exactly their separate approved sections', () => {
  const user = {
    role: 'requestor',
    roles: ['requestor', 'supervisor', 'approver'],
    permissions: [
      { action: 'manage', subject: 'Requisition' },
      { action: 'manage', subject: 'DepartmentUser' },
      { action: 'manage', subject: 'Inventory' },
      { action: 'manage', subject: 'Payment' },
      { action: 'manage', subject: 'Message' },
      { action: 'manage', subject: 'Notification' },
      { action: 'create', subject: 'Requisition' }
    ]
  };
  const groups = roleNavigationGroupsForUser(user);
  assert.deepEqual(groups.map(({ section }) => section), [
    'REQUESTER', 'SUPERVISOR WORKSPACE', 'DEPARTMENT WORKSPACE'
  ]);
  assert.deepEqual(groups.map(({ links }) => links.map(({ label, name }) => label || name)), [
    ['Requester Dashboard', 'My Procurement Requests', 'Create Purchase Request', 'My Request History'],
    [
      'Supervisor Dashboard', 'Department Overview', 'My Departments', 'Requesters',
      'Procurement Requests', 'Approvals', 'Stock Overview', 'Department Messages'
    ],
    ['HOD Dashboard', 'Requests from Supervisors', 'Payment Requests', 'Messages', 'Notifications', 'Profile']
  ]);
  assert.ok(groups.every((group) => group.links.every((link) => link.portal === group.portal)));
  assert.deepEqual(groups.map(({ role }) => role), ['requestor', 'supervisor', 'approver']);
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
    ['Finance Dashboard', 'Payment Requests', 'All Documents', 'Reports'],
    ['Petty Cash Dashboard', 'Instructions', 'Payment Records', 'Ledger']
  ]);
  assert.deepEqual(groups.map(({ portal }) => portal), ['finance', 'petty-cash']);
  assert.equal(groups.flatMap(({ links }) => links).some(({ name }) => [
    'Overview', 'Users', 'Requests from Supervisors', 'Approvals', 'Requester Dashboard'
  ].includes(name)), false);
});

test('page URLs resolve only to an assigned portal when a page name is shared', () => {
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
  assert.equal(portalForPage(user, 'Messages', 'requester'), 'requester');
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

test('Requester sidebar has exactly its four authorized navigation pages', () => {
  const requester = ROLE_NAVIGATION.requestor[0];
  const menuPages = requester.links.map(({ name }) => name);
  assert.deepEqual(menuPages, [
    'Requester Dashboard',
    'My Procurement Requests',
    'Create Purchase Request',
    'My Request History'
  ]);
  assert.equal(requester.section, 'REQUESTER');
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

test('Finance sidebar contains only the four approved pages in order', () => {
  const finance = ROLE_NAVIGATION.finance[0];
  const menuItems = finance.links.map(({ name }) => name);
  assert.deepEqual(menuItems, ['Finance Dashboard', 'Payment Requests', 'All Documents', 'Reports']);
  assert.equal(finance.section, 'FINANCE WORKSPACE');
  const sidebar = readFileSync(new URL('../src/components/portals/FinanceSidebar.jsx', import.meta.url), 'utf8');
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
  assert.doesNotMatch(finance.links.map(({ name }) => name).join(' '), /Messages|Notifications|Profile/);
});

test('HOD sidebar contains only the six approved pages under Department Workspace', () => {
  const hod = ROLE_NAVIGATION.approver[0];
  assert.deepEqual(HOD_PAGES, [
    'HOD Dashboard',
    'Requests from Supervisors',
    'Payment Requests',
    'Messages',
    'Notifications',
    PROFILE_PAGE
  ]);
  assert.equal(hod.section, 'DEPARTMENT WORKSPACE');
  assert.deepEqual(hod.links.map(({ name }) => name), HOD_PAGES);
  assert.doesNotMatch(hod.links.map(({ name }) => name).join(' '), /Approvals|Procurement Processing|Purchase Orders|Reports|Stock Overview/);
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

test('restricted portal sidebars omit their unapproved navigation links', () => {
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
  assert.doesNotMatch(requester, /Profile|PROFILE_PAGE/);
  assert.doesNotMatch(stockkeeper, /Messages|Notifications|Profile|Stock Overview/);
  assert.doesNotMatch(supervisor, /SUPERVISOR_PAGES\[9\]/);
  assert.doesNotMatch(finance, /Messages|Notifications|Profile/);
  assert.doesNotMatch(pettyCash, /Reports|All Documents|Messages|Notifications|Profile/);
  assert.match(hod, /roleNavigationGroupsForUser/);
  assert.match(pettyCash, /roleNavigationGroupsForUser/);
  assert.ok(SUPERVISOR_PAGES.includes(PROFILE_PAGE));
  assert.ok(!REQUESTER_PAGES.includes(PROFILE_PAGE));
  assert.ok(STOCKKEEPER_PAGES.includes(PROFILE_PAGE));
});
