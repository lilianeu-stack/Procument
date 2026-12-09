import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adminPages = readFileSync(new URL('../src/pages/AdminPages.jsx', import.meta.url), 'utf8');

test('Add User offers the requested role labels and department assignments', () => {
  assert.match(adminPages, /'petty_cash'/);
  assert.match(adminPages, /petty_cash:\s*'Petty Cash'/);
  assert.match(adminPages, /'approver'/);
  assert.match(adminPages, /approver:\s*'Approver'/);
  assert.doesNotMatch(adminPages, /'head_of_department'/);
  assert.match(adminPages, /supervisor:\s*'Reviewer \(Supervisor\)'/);
  assert.match(adminPages, /auditor:\s*'Auditors'/);
  assert.match(adminPages, /const ROLES = \['supervisor'/);
  assert.doesNotMatch(adminPages, /const ROLES = \[[^\]]*'requestor'/);
  assert.match(adminPages, /REQUIRED_DEPARTMENT_ROLES = ROLES\.filter\(\(role\) => role !== 'admin'\)/);
  assert.match(adminPages, /Department \/ subdepartment/);
});
