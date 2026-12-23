import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';

let server;
let baseUrl;
let admin;
let department;
const memberIds = [];
const emails = [];

function tokenFor(user) {
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET);
}

async function request(path, { method = 'GET', user, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${tokenFor(user)}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

before(async () => {
  await applySchemaMigrations();
  const [admins] = await pool.execute(
    "SELECT id, name, email, role FROM users WHERE role = 'admin' AND active = TRUE ORDER BY id LIMIT 1"
  );
  assert.ok(admins.length, 'An active admin account is required for this API test.');
  admin = admins[0];
  const [departments] = await pool.query(
    `SELECT d.id, d.name, parent.id AS parentId FROM departments d JOIN departments parent ON parent.id = d.parent_id
     WHERE LOWER(parent.name) = 'finance'
      AND LOWER(d.name) IN (
        'procurement committee', 'procurement commitee',
        'procument committee', 'procument commitee'
      )
    ORDER BY d.id LIMIT 1`
  );
  assert.ok(departments.length, 'The Finance Procurement subdepartment must exist.');
  department = departments[0];
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (emails.length) {
    const [users] = await pool.query(
      `SELECT id FROM users WHERE email IN (${emails.map(() => '?').join(',')})`,
      emails
    );
    if (users.length) {
      const ids = users.map((user) => Number(user.id));
      const placeholders = ids.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE user_id IN (${placeholders})`, ids);
      await pool.execute(
        `DELETE FROM audit_logs WHERE entity_type = 'user' AND entity_id IN (${placeholders})`,
        ids.map(String)
      );
      await pool.execute(`DELETE FROM users WHERE id IN (${placeholders})`, ids);
    }
  }
  if (memberIds.length) {
    const placeholders = memberIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'procurement_committee_member' AND entity_id IN (${placeholders})`,
      memberIds.map(String)
    );
    await pool.execute(`DELETE FROM procurement_committee_members WHERE id IN (${placeholders})`, memberIds);
  }
  if (server?.listening) {
    const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await closed;
  }
  await pool.end();
});

test('Committee contacts can be imported idempotently as subdepartment accounts', async () => {
  const suffix = Date.now();
  const email = `qa.committee.import.${suffix}@example.test`;
  const existingEmail = `qa.committee.existing.${suffix}@example.test`;
  emails.push(email, existingEmail);
  const member = {
    firstName: 'QA',
    lastName: `Committee Import ${suffix}`,
    email,
    phone: '+250 700 000 111'
  };
  const contact = await request('/procurement-committee', { method: 'POST', user: admin, body: member });
  assert.equal(contact.response.status, 201, contact.data.message);
  memberIds.push(contact.data.id);

  const existingContact = await request('/procurement-committee', {
    method: 'POST', user: admin,
    body: { ...member, lastName: `Existing ${suffix}`, email: existingEmail }
  });
  assert.equal(existingContact.response.status, 201, existingContact.data.message);
  memberIds.push(existingContact.data.id);
  const existingHash = await bcrypt.hash('ExistingAccount!2026', 12);
  await pool.execute(
    `INSERT INTO users (department_id, name, email, password_hash, role)
     VALUES (?, ?, ?, ?, 'finance')`,
    [department.parentId, 'QA Existing Finance Account', existingEmail, existingHash]
  );

  const denied = await request('/admin/users/import-committee-members', {
    method: 'POST',
    body: { departmentId: department.id, memberIds }
  });
  assert.equal(denied.response.status, 401);

  const invalidDepartment = await request('/admin/users/import-committee-members', {
    method: 'POST', user: admin,
    body: { departmentId: department.parentId, memberIds }
  });
  assert.equal(invalidDepartment.response.status, 400);

  const imported = await request('/admin/users/import-committee-members', {
    method: 'POST', user: admin,
    body: { departmentId: department.id, memberIds }
  });
  assert.equal(imported.response.status, 200, imported.data.message);
  assert.equal(imported.data.created.length, 1);
  assert.equal(imported.data.created[0].email, email);
  assert.ok(imported.data.created[0].temporaryPassword.length >= 12);
  assert.equal(imported.data.skipped.length, 1);
  assert.equal(imported.data.skipped[0].email, existingEmail);

  const [[account]] = await pool.execute(
    `SELECT u.department_id AS departmentId, u.role, u.password_hash AS passwordHash,
       GROUP_CONCAT(r.slug) AS roleSlugs
     FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     WHERE u.id = ? GROUP BY u.id`,
    [imported.data.created[0].id]
  );
  assert.equal(Number(account.departmentId), Number(department.id));
  assert.equal(account.role, 'committee');
  assert.match(account.roleSlugs || '', /committee/);
  assert.equal(await bcrypt.compare(imported.data.created[0].temporaryPassword, account.passwordHash), true);

  const [existingAccount] = await pool.execute(
    'SELECT department_id AS departmentId, role FROM users WHERE email = ?',
    [existingEmail]
  );
  assert.equal(Number(existingAccount[0].departmentId), Number(department.parentId));
  assert.equal(existingAccount[0].role, 'finance');

  const repeated = await request('/admin/users/import-committee-members', {
    method: 'POST', user: admin,
    body: { departmentId: department.id, memberIds }
  });
  assert.equal(repeated.response.status, 200, repeated.data.message);
  assert.equal(repeated.data.created.length, 0);
  assert.equal(repeated.data.linked.length, 1);
  assert.equal(repeated.data.skipped.length, 1);
});
