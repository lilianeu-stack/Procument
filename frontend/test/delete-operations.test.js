import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { departmentDependencyCounts, departmentDependencyText } from '../src/utils/deletePolicy.js';

const adminPages = readFileSync(new URL('../src/pages/AdminPages.jsx', import.meta.url), 'utf8');
const modal = readFileSync(new URL('../src/components/ui/Modal.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const adminRoutes = readFileSync(new URL('../../backend/src/routes/admin.js', import.meta.url), 'utf8');

test('department dependency policy covers every related historical record', () => {
  const department = {
    childCount: 7,
    userCount: 2,
    requisitionCount: 1,
    storeRequestCount: 3,
    itemCount: 4,
    stockMovementCount: 5,
    messageCount: 6
  };
  assert.equal(departmentDependencyCounts(department).length, 7);
  const text = departmentDependencyText(department);
  for (const fragment of ['7 subdepartment(s)', '2 user(s)', '1 requisition(s)', '3 store request(s)', '4 inventory item(s)', '5 stock movement(s)', '6 message(s)']) {
    assert.ok(text.includes(fragment), `${fragment} must be shown before deletion`);
  }
  assert.match(text, /permanently deleted/i);
  assert.match(departmentDependencyText({ childCount: 1 }), /must be moved or deleted first/);
});

test('confirmation dialogs are explicit, error-aware, and single-flight', () => {
  assert.ok(adminPages.includes('role="alertdialog"'));
  assert.ok(adminPages.includes('role="alert"'));
  assert.ok(adminPages.includes('Confirm Delete'));
  assert.ok(adminPages.includes('if (dialogSubmitting.current) return;'));
  assert.ok(adminPages.includes('disabled={busy || disabled}'));
  assert.ok(adminPages.includes('disabled={busy}'));
  assert.ok(adminPages.includes('dismissible={!busy}'));
  assert.ok(modal.includes('dismissible = true'));
});

test('deactivate and activate actions require confirmation', () => {
  assert.ok(adminPages.includes("dialog === 'toggle-user'"));
  assert.ok(adminPages.includes('Confirm Deactivate'));
  assert.ok(adminPages.includes('Confirm Activate'));
  assert.ok(adminPages.includes('onToggleUser(person.id, nextActive)'));
  assert.ok(adminPages.includes('updateDepartmentUser(person.id, { active: nextActive })'));
  assert.ok(adminPages.includes("person.active ? 'Deactivate' : 'Activate'"));
});

test('delete actions call the correct backend endpoints and refresh data', () => {
  assert.ok(app.includes("request(`/admin/departments/${id}`, {}, 'DELETE')"));
  assert.ok(app.includes('loadData().then(() => result)'));
  assert.ok(app.includes("mutate(`/admin/users/${id}`, {}, 'DELETE')"));
  assert.ok(app.includes("mutate(`/admin/users/${id}/status`, { active }, 'PATCH')"));
  assert.ok(app.includes('const userPath = path.match('));
  assert.ok(app.includes('userPath && Number(userPath[1]) === Number(user?.id)'));
  assert.match(adminRoutes, /notSoftDeletedUserSql/);
  assert.ok(adminPages.includes('removeDepartmentUser(person.id, person.active)'));
  assert.ok(adminPages.includes('(wasActive ? 1 : 0)'));
  assert.ok(adminPages.includes('onDeleteDepartment(department.id)'));
  assert.ok(!adminPages.includes('Reassign users and historical records'));
});

test('creating and updating a department refreshes the administrator directory', () => {
  const createAction = app.match(/onCreateDepartment: async \(form\) => \{([\s\S]*?)\n    \},/);
  const updateAction = app.match(/onUpdateDepartment: async \(id, form\) => \{([\s\S]*?)\n    \},/);
  assert.ok(createAction);
  assert.ok(updateAction);
  assert.ok(createAction[1].includes('await loadData()'));
  assert.ok(updateAction[1].includes('await loadData()'));
});

test('backend department deletion removes linked rows and guards administrator accounts', () => {
  const deletionHelper = readFileSync(new URL('../../backend/src/lib/delete-linked-rows.js', import.meta.url), 'utf8');
  assert.ok(adminRoutes.includes('Move or delete the subdepartments before deleting this department.'));
  assert.ok(adminRoutes.includes('collectDepartmentDeletionPlan(connection, id)'));
  assert.ok(adminRoutes.includes('deleteDepartmentDeletionPlan(connection, plan)'));
  assert.ok(adminRoutes.includes('The last active administrator cannot be deleted with this department.'));
  assert.ok(deletionHelper.includes('department_id'));
  assert.ok(deletionHelper.includes('REFERENCED_TABLE_NAME'));
  assert.ok(adminRoutes.includes("'department_deleted'"));
});

test('backend user deletion is a soft delete with an audit record', () => {
  assert.ok(adminRoutes.includes('UPDATE users SET active = FALSE WHERE id = ?'));
  assert.ok(!adminRoutes.includes('DELETE FROM users WHERE id = ?'));
  assert.ok(adminRoutes.includes("'user_deleted'"));
});
