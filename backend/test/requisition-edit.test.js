import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaPortalTest!2026';
let server;
let baseUrl;
let department;
let owner;
let otherSupervisor;
let hod;
const userIds = [];
const departmentIds = [];
const requisitionIds = [];

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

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
  return { status: response.status, data };
}

async function createDepartment(name) {
  const [result] = await pool.execute('INSERT INTO departments (name, description) VALUES (?, ?)', [name, 'Edit lock QA']);
  const id = Number(result.insertId);
  departmentIds.push(id);
  return { id, name };
}

async function createUser(name, suffix, role, departmentId) {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const email = `qa.edit.${suffix}.${Date.now()}@example.org`;
  const [result] = await pool.execute(
    `INSERT INTO users (name, email, password_hash, role, department_id, active)
     VALUES (?, ?, ?, ?, ?, TRUE)`,
    [name, email, passwordHash, role, departmentId]
  );
  const id = Number(result.insertId);
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  assert.ok(roleRow, `role ${role} must exist`);
  await pool.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, roleRow.id]);
  userIds.push(id);
  return { id, name, role, departmentId, email };
}

async function submit(suffix) {
  const response = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: owner,
    body: {
      action: 'submit',
      title: `Edit QA ${suffix}`,
      location: 'QA store',
      justification: `Correction workflow verification ${suffix}`,
      budgetCode: `EDIT-${suffix}`,
      requestType: 'GOODS',
      destination: 'Head of Department',
      items: [{ itemName: `Item ${suffix}`, description: 'Original line', quantity: 2, unit: 'unit' }]
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  requisitionIds.push(response.data.id);
  return response.data;
}

async function detail(id, user) {
  const response = await request(`/portal/requester/requisitions/${id}`, { user });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data.requisition;
}

before(async () => {
  await applySchemaMigrations();
  server = app.listen(await freePort());
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const stamp = Date.now();
  department = await createDepartment(`QA Edit Dept ${stamp}`);
  owner = await createUser('QA Edit Supervisor', 'owner', 'supervisor', department.id);
  otherSupervisor = await createUser('QA Edit Other Supervisor', 'other', 'supervisor', department.id);
  hod = await createUser('QA Edit Approver', 'hod', 'approver', department.id);
});

after(async () => {
  try {
    if (server?.listening) {
      const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await closed;
    }
    for (const id of requisitionIds) {
      await pool.execute('DELETE FROM notifications WHERE link LIKE ?', [`%request=${id}%`]);
    }
    if (requisitionIds.length) {
      await pool.execute(`DELETE FROM requisitions WHERE id IN (${requisitionIds.map(() => '?').join(',')})`, requisitionIds);
    }
    if (userIds.length) {
      await pool.execute(`DELETE FROM notifications WHERE user_id IN (${userIds.map(() => '?').join(',')})`, userIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`, userIds);
    }
    if (departmentIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${departmentIds.map(() => '?').join(',')})`, departmentIds);
    }
  } finally {
    await pool.end();
  }
});

test('a Supervisor can correct their own pending request and the HOD sees the new revision', async () => {
  const created = await submit('pending');
  const beforeEdit = await detail(created.id, owner);
  assert.equal(beforeEdit.status, 'Pending HOD Review');
  assert.equal(Number(beforeEdit.revision) || 0, 0);

  const items = beforeEdit.items.map((item) => ({ ...item }));
  items[0].itemName = 'Corrected item';
  const patch = await request(`/portal/requester/requisitions/${created.id}`, {
    method: 'PATCH',
    user: owner,
    body: {
      title: 'Corrected title',
      location: beforeEdit.location,
      justification: beforeEdit.justification,
      destination: beforeEdit.requestedDestination || 'Head of Department',
      requestType: beforeEdit.requestType || 'GOODS',
      items,
      expectedRevision: 0
    }
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));
  assert.equal(patch.data.revision, 1);
  assert.equal(patch.data.status, 'Pending HOD Review');
  assert.equal(patch.data.requisition.revision, 1);

  const hodDetail = await request(`/portal/hod/requisitions/${created.id}`, { user: hod });
  assert.equal(hodDetail.status, 200, JSON.stringify(hodDetail.data));
  assert.equal(hodDetail.data.requisition.revision, 1);
  assert.equal(hodDetail.data.requisition.title, 'Corrected title');

  const updated = await detail(created.id, owner);
  const edit = (updated.activity || []).find((entry) => entry.action === 'requisition_edited');
  assert.ok(edit, 'the correction must be recorded in requisition activity');
  assert.equal(edit.details.revision, 1);
  assert.equal(edit.details.previousRevision, 0);
  const titleChange = edit.details.fields.find((field) => field.field === 'title');
  assert.equal(titleChange.old, 'Edit QA pending');
  assert.equal(titleChange.new, 'Corrected title');
  const itemChange = edit.details.fields.find((field) => field.field === 'items');
  assert.ok(itemChange, 'item changes must be captured');
  assert.equal(itemChange.new[0].itemName, 'Corrected item');

  const [[notice]] = await pool.execute(
    'SELECT id, title, body, link FROM notifications WHERE user_id = ? AND title = ? ORDER BY id DESC LIMIT 1',
    [hod.id, 'Purchase request revised']
  );
  assert.ok(notice, 'the HOD must be notified of the correction');
  assert.match(notice.body, /revision 1/);
  assert.match(notice.body, /Open the request again before deciding/);
  assert.ok(notice.link.includes('request='));
  assert.ok(notice.link.includes(String(created.id)));
});

test('stale HOD approvals fail and approval permanently locks editing', async () => {
  const created = await submit('lock');
  const original = await detail(created.id, owner);
  const patch = await request(`/portal/requester/requisitions/${created.id}`, {
    method: 'PATCH', user: owner,
    body: {
      title: 'Revised before approval',
      location: original.location,
      justification: original.justification,
      destination: original.requestedDestination || 'Head of Department',
      requestType: original.requestType || 'GOODS',
      items: original.items,
      expectedRevision: 0
    }
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));

  const stale = await request(`/portal/hod/requisitions/${created.id}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', expectedRevision: 0 }
  });
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  assert.match(stale.data.message, /revised after you opened it/i);

  const approved = await request(`/portal/hod/requisitions/${created.id}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', expectedRevision: 1 }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.revision, 1);
  assert.ok(approved.data.editLockedAt);

  const [[row]] = await pool.execute(
    'SELECT edit_locked_at AS editLockedAt, status FROM requisitions WHERE id = ?', [created.id]
  );
  assert.ok(row.editLockedAt, 'approval must set the persistent lock marker');
  assert.equal(row.status, 'HOD Approved - Sent to Procurement');

  const locked = await request(`/portal/requester/requisitions/${created.id}`, {
    method: 'PATCH', user: owner,
    body: {
      title: 'Too late',
      location: original.location,
      justification: original.justification,
      requestType: 'GOODS',
      items: original.items,
      expectedRevision: 1
    }
  });
  assert.equal(locked.status, 409, JSON.stringify(locked.data));
  assert.match(locked.data.message, /can no longer be edited/i);

  const replay = await request(`/portal/hod/requisitions/${created.id}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', expectedRevision: 1 }
  });
  assert.equal(replay.status, 409, JSON.stringify(replay.data));
});

test('only the requester who created the request may correct it', async () => {
  const created = await submit('ownership');
  const response = await request(`/portal/requester/requisitions/${created.id}`, {
    method: 'PATCH', user: otherSupervisor,
    body: { title: 'Not mine', expectedRevision: 0 }
  });
  assert.equal(response.status, 403, JSON.stringify(response.data));
  assert.match(response.data.message, /Only the requester who created this request may edit it/i);
});

test('a request returned by the HOD can still be corrected', async () => {
  const created = await submit('returned');
  const returned = await request(`/portal/hod/requisitions/${created.id}/decision`, {
    method: 'POST', user: hod,
    body: { decision: 'Return', reason: 'Clarify the quantities', expectedRevision: 0 }
  });
  assert.equal(returned.status, 200, JSON.stringify(returned.data));
  assert.equal(returned.data.status, 'Returned by HOD for Clarification');

  const current = await detail(created.id, owner);
  assert.equal(current.status, 'Returned by HOD for Clarification');
  const patch = await request(`/portal/requester/requisitions/${created.id}`, {
    method: 'PATCH', user: owner,
    body: {
      title: 'Clarified title',
      location: current.location,
      justification: current.justification,
      requestType: current.requestType || 'GOODS',
      items: current.items,
      expectedRevision: 0
    }
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));
  assert.equal(patch.data.revision, 1);
  assert.equal(patch.data.status, 'Returned by HOD for Clarification');
});
