import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAccessPage } from './access.js';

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
