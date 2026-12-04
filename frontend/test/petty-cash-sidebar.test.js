import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLE_NAVIGATION } from '../src/utils/roleNavigation.js';

const sidebar = readFileSync(new URL('../src/components/portals/PettyCashSidebar.jsx', import.meta.url), 'utf8');

test('Petty Cash sidebar contains only the four approved pages in order', () => {
  const menuItems = ROLE_NAVIGATION.petty_cash[0].links.map(({ name }) => name);
  assert.deepEqual(menuItems, ['Petty Cash Dashboard', 'Instructions', 'Payment Records', 'Ledger']);
  assert.equal(ROLE_NAVIGATION.petty_cash[0].section, 'PETTY CASH WORKSPACE');
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
  assert.match(sidebar, /roleNavigationGroupsForUser/);
});
