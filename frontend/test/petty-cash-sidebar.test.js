import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sidebar = readFileSync(new URL('../src/components/portals/PettyCashSidebar.jsx', import.meta.url), 'utf8');

test('Petty Cash Reports sidebar link has a renderable icon', () => {
  assert.match(sidebar, /FileBarChart/);
  assert.match(sidebar, /Reports:\s*FileBarChart/);
});
