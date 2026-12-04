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
  assert.match(adminPages, /Review assignments/);
  assert.match(adminPages, /const assignableDepartments = departments;/);
  assert.match(adminPages, /Add users directly to this department or create subdepartments/);
  assert.match(adminPages, /defaultDepartmentId=\{isSubdepartmentView \? selectedSubdepartment : isDepartmentView \? selectedDepartment : null\}/);
  assert.doesNotMatch(adminPages, /disabled=\{currentSubdepartments\.length > 0\}/);
  assert.doesNotMatch(adminPages, /disabled=\{isDirectDepartmentUserView && !isDirectLeafDepartmentUserView\}/);
  assert.match(adminPages, /const parent = department\.parentName \|\| 'Departments'/);
  assert.match(adminPages, /\(result\[parent\] \|\|= \[\]\)\.push\(department\)/);
  assert.match(adminPages, /Object\.entries\(groups\)\.map\(\(\[parent, children\]\) => <div key=\{parent\}>/);
  assert.match(adminPages, /parentName=\{departments\.find/);
  assert.match(adminPages, /parentId: parentId \|\| null/);
  assert.doesNotMatch(adminPages, /Administration Office/);

  assert.match(app, /onCreateDepartment: \(form\) => mutate\('\/admin\/departments', form\)/);
  assert.match(app, /onUpdateDepartment: \(id, form\) => mutate\(`\/admin\/departments\/\$\{id\}`, form, 'PATCH'\)/);
  assert.match(app, /onDeleteDepartment: \(id, reassignTo\) => request\(`\/admin\/departments\/\$\{id\}`/);
});
