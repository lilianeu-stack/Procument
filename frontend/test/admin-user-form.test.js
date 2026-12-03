import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adminPages = readFileSync(new URL('../src/pages/AdminPages.jsx', import.meta.url), 'utf8');

test('Add User offers Petty Cash and Head of Department with matching department requirements', () => {
  assert.match(adminPages, /'petty_cash'/);
  assert.match(adminPages, /petty_cash:\s*'Petty Cash Officer'/);
  assert.match(adminPages, /'head_of_department'/);
  assert.match(adminPages, /head_of_department:\s*'Head of Department'/);
  assert.match(adminPages, /\['supervisor', 'requestor', 'storekeeper', 'head_of_department'\]\.includes\(form\.role\)/);
});
