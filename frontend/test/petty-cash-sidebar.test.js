import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLE_NAVIGATION } from '../src/utils/roleNavigation.js';
import { canAccessPage } from '../src/utils/access.js';

const sidebar = readFileSync(new URL('../src/components/portals/PettyCashSidebar.jsx', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../src/components/portals/PaymentWorkspace.jsx', import.meta.url), 'utf8');

test('Petty Cash sidebar lists the dashboard, Finance requests, Emergency requests, Notifications and Profile', () => {
  const menuItems = ROLE_NAVIGATION.petty_cash[0].links.map(({ name }) => name);
  assert.deepEqual(menuItems, [
    'Petty Cash Dashboard', 'Instructions', 'Emergency Requests',
    'Internal Video & Audio Conferencing', 'Notifications', 'Profile'
  ]);
  assert.equal(ROLE_NAVIGATION.petty_cash[0].links[1].label, 'Requests from Finance');
  assert.equal(ROLE_NAVIGATION.petty_cash[0].section, 'PETTY CASH WORKSPACE');
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
  assert.match(sidebar, /roleNavigationGroupsForUser/);
});

test('Emergency payment request form is isolated from Requests from Finance', () => {
  assert.match(workspace, /isEmergencyRequestPage/);
  assert.match(workspace, /page === 'Emergency Requests'/);
  assert.match(workspace, /Approver name/);
  assert.match(workspace, /Approver email/);
  assert.match(workspace, /Send for approval/);
  assert.match(workspace, /Payment method used/);
  assert.doesNotMatch(workspace, /Message to approver/);
  assert.doesNotMatch(workspace, /isPettyInstructionQueue \? <button type="button"/);
  assert.doesNotMatch(workspace, /isPettyInstructionQueue && extras\.emergencyRequests/);
  assert.doesNotMatch(workspace, /Finance Committee approver|financeReviewerId|emergencyApprovers/);
});

test('Emergency requests can be searched, filtered, exported and opened for details', () => {
  assert.match(workspace, /pettyCashEmergencyRequests/);
  assert.match(workspace, /Filter by approval status/);
  assert.match(workspace, /value="Approved">Approved/);
  assert.match(workspace, /value="Rejected">Rejected/);
  assert.match(workspace, /setEmergencyDetail\(item\)/);
  assert.match(workspace, /Emergency request \$\{emergencyDetail\.displayReference \|\| emergencyDetail\.reference\}.*?size="xl"/);
  assert.match(workspace, /label: 'Payment method used', value: emergencyDetail\.paymentMethodUsed/);
  assert.match(workspace, /Approved date and time/);
  assert.doesNotMatch(workspace, /label: 'Finance decision', value: emergencyDetail\.financeDecision/);
  assert.doesNotMatch(workspace, /label: 'Finance reason', value: emergencyDetail\.financeReason/);
});

test('Petty Cash emergency requests require the EmergencyPayment permission', () => {
  const authorized = {
    role: 'petty_cash',
    permissions: [{ action: 'read', subject: 'EmergencyPayment', ownUserOnly: false }]
  };
  const unauthorized = {
    role: 'petty_cash',
    permissions: [{ action: 'read', subject: 'Payment', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(authorized, 'Emergency Requests'), true);
  assert.equal(canAccessPage(unauthorized, 'Emergency Requests'), false);
});
