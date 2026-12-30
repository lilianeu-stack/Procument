import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('admin users page manages departments as a two-level hierarchy', () => {
  const adminPages = source('../src/pages/AdminPages.jsx');
  const app = source('../src/App.jsx');

  assert.doesNotMatch(adminPages, /Portal role/);
  assert.match(adminPages, /Permissions from every assigned role are combined/);
  assert.match(adminPages, /topLevelDepartments = departments\.filter\(\(department\) => department\.parentId === null \|\| department\.parentId === undefined\)/);
  assert.match(adminPages, /subdepartments = departments\.filter\(\(department\) => department\.parentId !== null && department\.parentId !== undefined\)/);
  assert.match(adminPages, /const activeUsers = Number\(department\.activeUserCount \|\| 0\)/);
  assert.match(adminPages, /currentSubdepartments\.map/);
  assert.match(adminPages, /Directly assigned users/);
  assert.doesNotMatch(adminPages, /Review assignments/);
  assert.match(adminPages, /const directlyAssignedUsers = isDepartmentView\s+\? users\.filter\(\(person\) => Number\(person\.departmentId\) === Number\(selectedDepartment\)\)/);
  const directUsersTable = adminPages.indexOf('<div className="mb-5 overflow-x-auto rounded-lg border border-subtle">');
  const subdepartmentTable = adminPages.indexOf('<th className="px-4 py-3">Subdepartment</th>');
  assert.ok(directUsersTable >= 0 && directUsersTable < subdepartmentTable, 'Direct accounts must appear above subdepartments.');
  assert.match(adminPages, /aria-label=\{`Edit \$\{person\.name\}`\}/);
  assert.match(adminPages, /aria-label=\{`Delete \$\{person\.name\}`\}/);
  assert.match(adminPages, /const assignableDepartments = departments;/);
  assert.match(adminPages, /Add users directly to this department or create subdepartments/);
  assert.match(adminPages, /<th className="px-4 py-3">Approver<\/th>/);
  assert.match(adminPages, /department\.approverNames \|\| \(department\.parentApproverNames/);
  assert.match(adminPages, /inherited from \$\{parentOfSelected\?\.name\}/);
  assert.match(adminPages, /defaultDepartmentId=\{isSubdepartmentView \? selectedSubdepartment : isDepartmentView \? selectedDepartment : null\}/);
  assert.match(adminPages, /function openDepartment\(id, \{ showSubdepartments = false \} = \{\}\)/);
  assert.match(adminPages, /if \(!id && payload\.parentId\) \{\s*openDepartment\(Number\(payload\.parentId\), \{ showSubdepartments: true \}\);/);
  assert.doesNotMatch(adminPages, /disabled=\{currentSubdepartments\.length > 0\}/);
  assert.doesNotMatch(adminPages, /disabled=\{isDirectDepartmentUserView && !isDirectLeafDepartmentUserView\}/);
  assert.match(adminPages, /const parent = department\.parentName \|\| 'Departments'/);
  assert.match(adminPages, /\(result\[parent\] \|\|= \[\]\)\.push\(department\)/);
  assert.match(adminPages, /Object\.entries\(groups\)\.map\(\(\[parent, children\]\) => <div key=\{parent\}>/);
  assert.match(adminPages, /parentName=\{departments\.find/);
  assert.match(adminPages, /parentId: parentId \|\| null/);
  assert.doesNotMatch(adminPages, /Administration Office/);
  assert.match(adminPages, /department\.supervisorNames \|\| 'No active supervisor'/);
  assert.match(adminPages, /department\.supervisorNames \|\| \(department\.parentSupervisorNames/);

  assert.match(app, /onCreateDepartment: async \(form\) => \{\s*const result = await mutate\('\/admin\/departments', form\);\s*await loadData\(\);/);
  assert.match(app, /onUpdateDepartment: async \(id, form\) => \{\s*const result = await mutate\(`\/admin\/departments\/\$\{id\}`, form, 'PATCH'\);\s*await loadData\(\);/);
  assert.match(app, /onDeleteDepartment: \(id\) => request\(`\/admin\/departments\/\$\{id\}`, \{\}, 'DELETE'\)/);
});
