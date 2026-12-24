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
  assert.match(adminPages, /const ROLES = FALLBACK_ROLE_OPTIONS\.map\(\(role\) => role\.slug\)/);
  assert.doesNotMatch(adminPages, /const ROLES = \[[^\]]*'requestor'/);
  assert.match(adminPages, /REQUIRED_DEPARTMENT_ROLES = ROLES\.filter\(\(role\) => role !== 'admin'\)/);
  assert.match(adminPages, /Department \/ subdepartment/);
});

test('Add User loads roles dynamically from the administrator API', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const pageContent = readFileSync(new URL('../src/pages/PageContent.jsx', import.meta.url), 'utf8');
  assert.match(app, /admin\/users\/assignable-roles/);
  assert.match(pageContent, /onGetAssignableRoles=\{actions\.onGetAssignableRoles\}/);
  assert.match(adminPages, /FALLBACK_ROLE_OPTIONS/);
  assert.match(adminPages, /'storekeeper', 'committee'/);
  assert.match(adminPages, /roleOptions\?\.length \? roleOptions : FALLBACK_ROLE_OPTIONS/);
});
