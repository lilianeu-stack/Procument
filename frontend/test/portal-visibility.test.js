import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canAccessPage, NAVIGATION_HIDDEN_PAGES, PROCUREMENT_PROCESSING_PAGE, workspacePageGroupsForUser
} from '../src/utils/access.js';
import { roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const grant = (action, subject, ownUserOnly = false) => ({ action, subject, ownUserOnly });
const supervisorGrants = [
  grant('read', 'Requisition', true), grant('create', 'Requisition', true), grant('review', 'Requisition'),
  grant('read', 'DepartmentUser'), grant('read', 'Inventory'), grant('read', 'Message'),
  grant('read', 'Notification', true)
];
const adminGrants = [
  grant('manage', 'PurchaseOrder'), grant('manage', 'Supplier'), grant('manage', 'RFQ'), grant('manage', 'Inventory'),
  grant('manage', 'Users'), grant('manage', 'Roles'), grant('manage', 'Permissions'), grant('review', 'ProcurementRequest'),
  grant('manage', 'Invoice'), grant('read', 'Message'), grant('read', 'Notification', true)
];

test('internal pages never appear in a navigation menu even when the user may open them', () => {
  assert.ok(NAVIGATION_HIDDEN_PAGES.has(PROCUREMENT_PROCESSING_PAGE));
  const admin = { id: 1, role: 'admin', roles: ['admin'], permissions: adminGrants };
  const combined = { id: 2, role: 'admin', roles: ['admin', 'supervisor'], permissions: [...adminGrants, ...supervisorGrants] };
  for (const user of [admin, combined]) {
    assert.equal(canAccessPage(user, PROCUREMENT_PROCESSING_PAGE), true, 'the processing page stays reachable from a document');
    const pages = workspacePageGroupsForUser(user).flatMap((group) => group.pages);
    for (const hidden of NAVIGATION_HIDDEN_PAGES) {
      assert.equal(pages.includes(hidden), false, `${hidden} must not be a menu entry`);
    }
  }
  const procurement = {
    id: 3, role: 'procurement', roles: ['procurement'],
    permissions: [...adminGrants]
  };
  const combinedProcurement = { ...procurement, roles: ['admin', 'procurement'] };
  for (const user of [procurement, combinedProcurement]) {
    assert.equal(canAccessPage(user, PROCUREMENT_PROCESSING_PAGE), true);
    const permissionDerivedPages = roleNavigationGroupsForUser(user)
      .filter((group) => group.role === 'permission-derived')
      .flatMap((group) => group.links.map(({ name }) => name));
    for (const hidden of NAVIGATION_HIDDEN_PAGES) {
      assert.equal(permissionDerivedPages.includes(hidden), false,
        `${hidden} must not be added by permission-derived navigation`);
    }
  }
});

test('a single-role portal sidebar lists only the links its sidebar declares', () => {
  const frame = source('../src/components/portals/PortalSidebarFrame.jsx');
  assert.match(frame, /includeWorkspacePages = true/);
  assert.match(frame, /const additionalGroups = \(!includeWorkspacePages \? \[\] : workspacePageGroupsForUser\(user\)\)/);
  assert.match(frame, /links: group\.links\.filter\(\(link\) => canAccessPage\(user, link\.name\)\)/);
  assert.match(frame, /: \[\.\.\.permittedGroups, \.\.\.additionalGroups\]/);
});

test('every portal shell builds the combined multi-role menu from the same workspace groups', () => {
  const adminSidebar = source('../src/components/layout/Sidebar.jsx');
  const frame = source('../src/components/portals/PortalSidebarFrame.jsx');
  assert.match(adminSidebar, /roleNavigationGroupsForUser\(user\)/);
  assert.match(frame, /roleNavigationGroupsForUser\(user\)/);
  const user = { role: 'finance', roles: ['finance', 'petty_cash'], permissions: [
    { action: 'manage', subject: 'Payment' }, { action: 'manage', subject: 'Message' },
    { action: 'manage', subject: 'Notification' }
  ] };
  assert.ok(workspacePageGroupsForUser(user).length === 0);
  assert.doesNotMatch(adminSidebar, /\.concat\(canAccessPage\(user, 'Dashboard'\)/, 'the Dashboard entry comes from the workspace groups');
});

test('Manage Users navigation opens the Administrator shell without exposing other admin pages', () => {
  const user = {
    role: 'finance',
    roles: ['finance'],
    permissions: [{ action: 'manage', subject: 'Users' }]
  };
  const groups = roleNavigationGroupsForUser(user);
  const userManagement = groups.find((group) => group.section === 'ADMINISTRATION');
  assert.equal(userManagement?.portal, 'admin');
  assert.deepEqual(userManagement?.links.map(({ name }) => name), ['Users']);
  assert.equal(canAccessPage(user, 'Access Control'), false);
});

test('a Committee member opening RFQs never requests the supplier register', () => {
  const app = source('../src/App.jsx');
  assert.match(app, /\(may\('Suppliers'\) \|\| \(needsRelatedRfqData && may\('RFQs'\) && canAccessPermission\(user, 'read', 'Supplier'\)\)\)/);
  const committee = {
    id: 3, role: 'committee', roles: ['committee'],
    permissions: [grant('review', 'Quotation'), grant('read', 'Message'), grant('read', 'Notification', true)]
  };
  assert.equal(canAccessPage(committee, 'RFQs'), true);
  assert.equal(canAccessPage(committee, 'Suppliers'), false);
});

test('dashboard cards and quick actions only lead to pages the user may open', () => {
  const roleDashboard = source('../src/components/portals/RoleBasedDashboard.jsx');
  assert.match(roleDashboard, /const visibleCards = cards\.filter\(\(card\) => canAccessPage\(user, card\.page\)\)/);
  assert.doesNotMatch(roleDashboard, /\{cards\.map\(/);
  assert.match(roleDashboard, /canAccessPage\(user, 'Create Purchase Request'\) && <button/);

  const overview = source('../src/components/portals/SupervisorOverview.jsx');
  assert.match(overview, /const mayOpen = \(page\) => !user \|\| canAccessPage\(user, page\)/);
  assert.match(overview, /\]\.filter\(\(card\) => mayOpen\(card\.page\)\)/);
  assert.match(overview, /\.filter\(\(\{ page \}\) => mayOpen\(page\)\)\.map\(/);
  assert.match(overview, /mayOpen\('Department Users'\) && <div/);
  const app = source('../src/App.jsx');
  assert.match(app, /<SupervisorOverview[\s\S]*?user=\{displayUser\}/);

  const payments = source('../src/components/portals/PaymentWorkspace.jsx');
  assert.match(payments, /const visibleCards = cards\.filter\(\(\[, , , target\]\) => canAccessPage\(user, target\)\)/);
  assert.match(payments, /canAccessPage\(user, workQueuePage\) && <button/);
  assert.match(payments, /canAccessPage\(user, 'Messages'\) && <button/);
  assert.match(payments, /\{visibleCards\.map\(/);
});

test('the portal header shows every assigned role, not only the primary one', () => {
  const header = source('../src/components/portals/SharedHeader.jsx');
  assert.match(header, /\{user\?\.roleLabel \|\| roleLabel\(user\?\.role\)\}/);
});
