import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAccessPage } from './access.js';

test('administrator can open the full staff workspace but not token-only pages', () => {
  for (const page of ['Overview', 'Requisitions', 'Approvals', 'Audit logs', 'Settings', 'Users', 'Stock movements']) {
    assert.equal(canAccessPage('admin', page), true, `Administrator should access ${page}`);
  }
  assert.equal(canAccessPage('admin', 'Quote'), false);
});

test('procurement and committee roles remain limited to their permitted workspace pages', () => {
  assert.equal(canAccessPage('procurement', 'RFQs'), true);
  for (const page of ['Requisitions', 'Approvals', 'Audit logs', 'Settings', 'Users']) {
    assert.equal(canAccessPage('procurement', page), false, `Procurement should not access ${page}`);
  }

  assert.equal(canAccessPage('committee', 'RFQs'), true);
  assert.equal(canAccessPage('committee', 'Profile'), true);
  for (const page of ['Overview', 'Requisitions', 'Suppliers', 'Users', 'Audit logs']) {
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
