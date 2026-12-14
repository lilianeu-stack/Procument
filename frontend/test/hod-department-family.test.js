import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const portal = read('../../backend/src/routes/portal.js');
const payments = read('../../backend/src/routes/payments.js');
const family = read('../../backend/src/utils/department-family.js');

test('a Head of Department covers the parent Department and its sub-departments', () => {
  assert.match(family, /export async function departmentFamilyIds/);
  assert.match(family, /export async function hodDepartmentIds/);
  assert.match(family, /JOIN up ON d\.id = up\.parent_id/);
  assert.match(family, /JOIN down ON d\.parent_id = down\.id/);
});

test('request routing and the HOD portal use the Department family', () => {
  assert.match(portal, /const family = await departmentFamilyIds\(connection, departmentId\);/);
  assert.match(portal, /u\.department_id IN \(\$\{list\}\)/);
  assert.match(portal, /const ids = await hodDepartmentIds\(pool, userId, primaryDepartmentId\);/);
  assert.match(payments, /const hodIds = await hodDepartmentIds\(connection, user\.id, user\.departmentId\);/);
  assert.ok(!payments.includes('hda.department_id = pr.department_id'));
});

test('Supervisors act for the whole Department family as well', () => {
  assert.match(portal, /familyIds: await departmentFamilyIds\(pool, departmentId\)/);
  assert.match(portal, /u\.department_id IN \(\$\{list\}\)\r?\n\s+ORDER BY FIELD\(u\.department_id, \$\{list\}\), u\.id LIMIT 1/);

  assert.match(portal, /r\.department_id IN \(\$\{placeholderList\(department\.familyIds\)\}\) FOR UPDATE/);
  assert.ok(!portal.includes("where.push('q.departmentId = ?')"));
});
