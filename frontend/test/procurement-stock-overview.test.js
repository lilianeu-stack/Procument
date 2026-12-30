import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canAccessPage } from '../src/utils/access.js';
import { roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

const stockPage = readFileSync(
  new URL('../src/components/portals/StockManagementPage.jsx', import.meta.url),
  'utf8'
).replace(/\r\n/g, '\n');

test('Procurement users can navigate to read-only Stock Overview, not Stock Management', () => {
  const procurement = {
    role: 'procurement',
    roles: ['procurement'],
    permissions: [{ action: 'read', subject: 'Inventory', ownUserOnly: false }]
  };
  assert.equal(canAccessPage(procurement, 'Stock overview'), true);
  assert.equal(canAccessPage(procurement, 'Stock Management'), false);
  // An explicit role or direct "manage Stock Management" grant makes the
  // central Stock Management workspace available to that account.
  assert.equal(canAccessPage({
    ...procurement,
    permissions: [
      ...procurement.permissions,
      { action: 'manage', subject: 'Stock Management', ownUserOnly: false }
    ]
  }, 'Stock Management'), true);
  assert.ok(roleNavigationGroupsForUser(procurement)
    .flatMap((group) => group.links)
    .some((link) => link.name === 'Stock overview' && link.label === 'Stock Overview'));
});

test('read-only Stock Overview hides stock-changing actions and request monitoring', () => {
  assert.match(stockPage, /export default function StockManagementPage\(\{ portalApi, readOnly = false, query = \{\} \}\)/);
  assert.match(stockPage, /onEdit=\{readOnly \? null/);
  assert.match(stockPage, /\{!readOnly && selected\.status === 'Active' && <button[^>]*aria-label=\{`Stock In/);
  assert.match(stockPage, /\{!readOnly && <form onSubmit=\{submitTransfer/);
  assert.match(stockPage, /\{!readOnly && <section className="mt-6">/);
});
