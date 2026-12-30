import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canAccessPage, INTERNAL_CONFERENCING_PERMISSION_SUBJECT, INTERNAL_MEETINGS_PAGE
} from './access.js';

test('administrator can open the active admin workspace but not retired or token-only pages', () => {
  for (const page of ['Overview', 'Users', 'Access Control', 'Stock movements']) {
    assert.equal(canAccessPage('admin', page), true, `Administrator should access ${page}`);
  }
  for (const page of ['Requisitions', 'Approvals', 'Audit logs', 'Settings', 'Quote']) {
    assert.equal(canAccessPage('admin', page), false, `Administrator must not open retired or token-only ${page}`);
  }
});

test('procurement and committee roles remain limited to their permitted workspace pages', () => {
  assert.equal(canAccessPage('procurement', 'RFQs'), true);
  for (const page of ['Requisitions', 'Approvals', 'Audit logs', 'Settings', 'Users']) {
    assert.equal(canAccessPage('procurement', page), false, `Procurement should not access ${page}`);
  }

  assert.equal(canAccessPage('committee', 'RFQs'), true);
  assert.equal(canAccessPage('committee', 'Profile'), true);
  for (const page of ['Overview', 'Requisitions', 'Suppliers', 'Users', 'Audit logs', 'Settings']) {
    assert.equal(canAccessPage('committee', page), false, `Committee should not access ${page}`);
  }
});

test('department roles retain their own pages and do not inherit administrator pages', () => {
  assert.equal(canAccessPage('requestor', 'My Procurement Requests'), true);
  assert.equal(canAccessPage('requestor', 'Requisitions'), false);
  assert.equal(canAccessPage('supervisor', 'Approvals'), true);
  assert.equal(canAccessPage('supervisor', 'Settings'), false);
  assert.equal(canAccessPage('auditor', 'Audit logs'), true);
  assert.equal(canAccessPage('auditor', 'Users'), false);
});

test('Stock Management is explicit while scoped stock views use existing Inventory grants', () => {
  const supervisor = {
    role: 'supervisor',
    roles: ['supervisor'],
    permissions: [{ action: 'read', subject: 'Inventory', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(supervisor, 'Stock Overview'), true);
  assert.equal(canAccessPage(supervisor, 'Stock Management'), false);

  const stockManager = {
    ...supervisor,
    permissions: [
      ...supervisor.permissions,
      { action: 'manage', subject: 'Stock Management', ownUserOnly: false }
    ]
  };
  assert.equal(canAccessPage(stockManager, 'Stock Management'), true);

  const reviewer = {
    role: 'approver',
    roles: ['approver'],
    permissions: [{ action: 'read', subject: 'Inventory', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(reviewer, 'Stock Overview'), true);
  assert.equal(canAccessPage(reviewer, 'Stock Management'), false);
});

test('Pending GRNs is an Inventory page available only in the Stock Keeper portal', () => {
  const stockkeeper = {
    role: 'storekeeper',
    roles: ['storekeeper'],
    permissions: [{ action: 'read', subject: 'Inventory', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(stockkeeper, 'Pending GRNs'), true);
  assert.equal(canAccessPage({
    role: 'supervisor',
    roles: ['supervisor'],
    permissions: stockkeeper.permissions
  }, 'Pending GRNs'), false);
});

test('conferencing requires its dedicated grant in addition to meeting access', () => {
  const withoutDedicatedGrant = {
    role: 'supervisor',
    roles: ['supervisor'],
    permissions: [{ action: 'read', subject: 'Meeting', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(withoutDedicatedGrant, INTERNAL_MEETINGS_PAGE), false);
  assert.equal(canAccessPage('supervisor', INTERNAL_MEETINGS_PAGE), false);

  const withDedicatedGrant = {
    ...withoutDedicatedGrant,
    permissions: [
      ...withoutDedicatedGrant.permissions,
      { action: 'read', subject: INTERNAL_CONFERENCING_PERMISSION_SUBJECT, ownUserOnly: false }
    ]
  };
  assert.equal(canAccessPage(withDedicatedGrant, INTERNAL_MEETINGS_PAGE), true);
});
