import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import pool, { DEPARTMENT_HIERARCHY, applySchemaMigrations, seedDepartmentHierarchy } from '../src/config/db.js';

let customUserId;
const customDepartmentIds = [];

after(async () => {
  if (customUserId) await pool.execute('DELETE FROM users WHERE id = ?', [customUserId]);
  for (const id of [...customDepartmentIds].reverse()) {
    await pool.execute('DELETE FROM departments WHERE id = ?', [id]);
  }
  await pool.end();
});

test('department seeder preserves custom departments, subdepartments and their users', async () => {
  await applySchemaMigrations();

  const stamp = Date.now();
  const [parent] = await pool.execute(
    'INSERT INTO departments (name, description) VALUES (?, ?)',
    [`QA Custom Department ${stamp}`, 'QA seed preservation department']
  );
  customDepartmentIds.push(Number(parent.insertId));
  const [subdepartment] = await pool.execute(
    'INSERT INTO departments (name, description, parent_id) VALUES (?, ?, ?)',
    [`QA Custom Subdepartment ${stamp}`, 'QA seed preservation subdepartment', parent.insertId]
  );
  customDepartmentIds.push(Number(subdepartment.insertId));
  const [duplicateNameSubdepartment] = await pool.execute(
    'INSERT INTO departments (name, description, parent_id) VALUES (?, ?, ?)',
    ['Kitchen', 'QA same-name department preservation', parent.insertId]
  );
  customDepartmentIds.push(Number(duplicateNameSubdepartment.insertId));
  const [user] = await pool.execute(
    `INSERT INTO users (name, email, password_hash, role, department_id, active)
     VALUES (?, ?, ?, 'requestor', ?, TRUE)`,
    [
      'QA Custom Department User',
      `qa.custom.department.${stamp}@example.org`,
      'qa-custom-department-password-hash',
      Number(subdepartment.insertId)
    ]
  );
  customUserId = Number(user.insertId);

  await seedDepartmentHierarchy();

  const [rows] = await pool.execute('SELECT id, name, parent_id AS parentId FROM departments ORDER BY id');
  const customParent = rows.find((row) => row.name === `QA Custom Department ${stamp}`);
  const customSubdepartment = rows.find((row) => row.name === `QA Custom Subdepartment ${stamp}`);
  assert.ok(customParent, 'Custom top-level departments must not be pruned.');
  assert.ok(customSubdepartment, 'Custom subdepartments must not be pruned.');
  const customSameNameSubdepartment = rows.find((row) => row.name === 'Kitchen'
    && Number(row.parentId) === Number(customParent.id));
  assert.ok(customSameNameSubdepartment, 'A same-named subdepartment under another parent must be preserved.');
  assert.equal(customParent.parentId, null);
  assert.equal(Number(customSubdepartment.parentId), Number(customParent.id));
  assert.equal(Number(customSameNameSubdepartment.parentId), Number(customParent.id));

  const [[preservedUser]] = await pool.execute('SELECT department_id FROM users WHERE id = ?', [customUserId]);
  assert.equal(Number(preservedUser.department_id), Number(customSubdepartment.id), 'Users must stay assigned to their custom subdepartment.');

  for (const [departmentName, subdepartments] of Object.entries(DEPARTMENT_HIERARCHY)) {
    const department = rows.find((row) => row.name === departmentName && row.parentId === null);
    assert.equal(department.parentId, null, `${departmentName} must be a top-level department.`);
    for (const subdepartmentName of subdepartments) {
      const subdepartment = rows.find((row) => row.name === subdepartmentName
        && Number(row.parentId) === Number(department.id));
      assert.equal(
        Number(subdepartment.parentId),
        Number(department.id),
        `${subdepartmentName} must belong to ${departmentName}.`
      );
    }
  }
});
