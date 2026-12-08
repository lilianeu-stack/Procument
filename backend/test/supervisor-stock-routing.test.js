import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaStockRouting!2026';
let server;
let baseUrl;
let department;
let supervisor;
let requester;
let stockkeeper;
let hod;
const requisitionIds = [];
const itemIds = [];
const storeRequestIds = [];
const userIds = [];
const departmentIds = [];

function tokenFor(user) {
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET);
}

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
  const [result] = await pool.execute('INSERT INTO departments (name, description) VALUES (?, ?)', [name, 'Stock routing QA']);
  const id = Number(result.insertId);
  departmentIds.push(id);
  return { id, name };
}

async function createUser(name, suffix, role, departmentId) {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const email = `qa.stock.route.${suffix}.${Date.now()}@example.org`;
  const [result] = await pool.execute(
    `INSERT INTO users (name, email, password_hash, role, department_id, active)
     VALUES (?, ?, ?, ?, ?, TRUE)`,
    [name, email, passwordHash, role, departmentId]
  );
  const id = Number(result.insertId);
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  await pool.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, roleRow.id]);
  userIds.push(id);
  return { id, name, role, departmentId, email };
}

async function createItem(name, quantity, unit = 'unit') {
  const sku = `SR-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
  const [result] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level)
     VALUES (?, ?, ?, 'Stock Routing QA', ?, ?, 2)`,
    [department.id, sku, name, unit, quantity]
  );
  const id = Number(result.insertId);
  itemIds.push(id);
  return { id, name, sku, unit, quantity };
}

async function submitItems(items, suffix) {
  const response = await request('/portal/requester/requisitions', {
    method: 'POST',
    user: requester,
    body: {
      action: 'submit',
      title: `Stock routing QA ${suffix}`,
      location: 'QA store',
      justification: `Stock routing verification ${suffix}`,
      budgetCode: `SR-${suffix}`,
      items: items.map((item) => ({
        itemName: item.itemName,
        description: 'Stock routing QA line',
        quantity: item.quantity,
        unit: item.unit || 'unit',
        estimatedUnitCost: 10
      }))
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  requisitionIds.push(response.data.id);
  return response.data;
}

async function route(id, destination = 'Stock Keeper', comments = 'Routing QA notes') {
  return request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST',
    user: supervisor,
    body: { destination, comments }
  });
}

async function detail(id) {
  const response = await request(`/portal/supervisor/requisitions/${id}`, { user: supervisor });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data.requisition;
}

async function routeArtifacts(requisitionId) {
  const [[storeCount]] = await pool.execute(
    'SELECT COUNT(*) AS total FROM store_requests WHERE requisition_id = ?',
    [requisitionId]
  );
  const [[assignmentCount]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM store_request_assignments a
       JOIN store_requests r ON r.id = a.store_request_id
      WHERE r.requisition_id = ?`,
    [requisitionId]
  );
  const [[noticeCount]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM notifications
      WHERE user_id = ? AND title = 'Supervisor request received' AND link LIKE ?`,
    [stockkeeper.id, `%request=${requisitionId}%`]
  );
  return {
    storeRequests: Number(storeCount.total),
    assignments: Number(assignmentCount.total),
    stockkeeperNotices: Number(noticeCount.total)
  };
}

async function createRequisitionFor(item, quantity, unit = 'unit', suffix = 'single') {
  return submitItems([{ itemName: item.name, quantity, unit }], suffix);
}

before(async () => {
  await applySchemaMigrations();
  server = app.listen(await freePort());
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const stamp = Date.now();
  department = await createDepartment(`QA Stock Routing Dept ${stamp}`);
  supervisor = await createUser('QA Stock Routing Supervisor', 'supervisor', 'supervisor', department.id);
  requester = await createUser('QA Stock Routing Requester', 'requester', 'requestor', department.id);
  stockkeeper = await createUser('QA Stock Routing Keeper', 'stockkeeper', 'storekeeper', department.id);
  hod = await createUser('QA Stock Routing HOD', 'hod', 'approver', department.id);
});

after(async () => {
  try {
    if (server?.listening) {
      const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await closed;
    }
    if (requisitionIds.length) {
      const placeholders = requisitionIds.map(() => '?').join(',');
      for (const id of requisitionIds) {
        await pool.execute('DELETE FROM notifications WHERE link LIKE ?', [`%request=${id}%`]);
      }
      await pool.execute(`DELETE FROM store_requests WHERE requisition_id IN (${placeholders})`, requisitionIds);
      await pool.execute(`DELETE FROM requisitions WHERE id IN (${placeholders})`, requisitionIds);
    }
    if (storeRequestIds.length) {
      await pool.execute(`DELETE FROM store_requests WHERE id IN (${storeRequestIds.map(() => '?').join(',')})`, storeRequestIds);
    }
    if (itemIds.length) {
      await pool.execute(`DELETE FROM inventory_movements WHERE item_id IN (${itemIds.map(() => '?').join(',')})`, itemIds);
      await pool.execute(`DELETE FROM items WHERE id IN (${itemIds.map(() => '?').join(',')})`, itemIds);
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

test('16 requested with 20 available forwards to Stock Keeper with reference, notes and assignment', async () => {
  const item = await createItem(`QA stock computer twenty ${Date.now()}`, 20);
  const created = await createRequisitionFor(item, 16, 'unit', 'twenty');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].availableQuantity, 20);
  assert.equal(before.routingStock[0].status, 'Available');

  const routed = await route(created.id, 'Stock Keeper', 'Prepare sixteen computers for Facility');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  assert.equal(routed.data.message, `Request ${before.displayReference} was successfully forwarded to Stock Keeper.`);
  assert.match(routed.data.message, /^Request HHR\/.+ was successfully forwarded to Stock Keeper\.$/);
  assert.ok(routed.data.storeRequestId);
  storeRequestIds.push(Number(routed.data.storeRequestId));

  const list = await request('/portal/stockkeeper/routed-requests', { user: stockkeeper });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const row = list.data.requests.find((entry) => Number(entry.requestId) === Number(routed.data.storeRequestId));
  assert.ok(row, 'the forwarded request must appear in Requests from Supervisors');
  assert.equal(row.requisitionReference, created.reference);
  assert.equal(row.requester, requester.name);
  assert.equal(row.department, department.name);
  assert.equal(row.supervisorComments, 'Prepare sixteen computers for Facility');
  assert.equal(row.requestedQuantity, 16);
  assert.ok(row.forwardedAt || row.routedAt);

  const stockDetail = await request(`/portal/stockkeeper/routed-requests/${routed.data.storeRequestId}`, { user: stockkeeper });
  assert.equal(stockDetail.status, 200, JSON.stringify(stockDetail.data));
  assert.equal(stockDetail.data.items[0].itemName, item.name);
  assert.equal(Number(stockDetail.data.items[0].requestedQuantity), 16);
  assert.equal(stockDetail.data.request.supervisorComments, 'Prepare sixteen computers for Facility');

  const [[assignment]] = await pool.execute(
    'SELECT user_id FROM store_request_assignments WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(assignment.user_id), stockkeeper.id);
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 20, 'forwarding must not reduce stock');
});

test('16 requested with exactly 16 available forwards to Stock Keeper', async () => {
  const item = await createItem(`QA stock computer exact ${Date.now()}`, 16);
  const created = await createRequisitionFor(item, 16, 'unit', 'exact');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].status, 'Available');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
});

test('16 requested with 15 available is blocked without a store request or assignment', async () => {
  const item = await createItem(`QA stock computer short ${Date.now()}`, 15);
  const created = await createRequisitionFor(item, 16, 'piece', 'short');

  const routed = await route(created.id);
  assert.equal(routed.status, 409, JSON.stringify(routed.data));
  assert.match(routed.data.message, /Cannot send this request to Stock Keeper/i);
  assert.match(routed.data.message, /15 available, 16 requested/);
  assert.match(routed.data.message, /only 15 piece/i);
  assert.match(routed.data.message, /Head of Department/i);

  const artifacts = await routeArtifacts(created.id);
  assert.deepEqual(artifacts, { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });
  const after = await detail(created.id);
  assert.equal(after.routedAt, null);
});

test('16 requested with 0 available is blocked and directs the Supervisor to the HOD', async () => {
  const item = await createItem(`QA stock computer zero ${Date.now()}`, 0);
  const created = await createRequisitionFor(item, 16, 'unit', 'zero');

  const routed = await route(created.id);
  assert.equal(routed.status, 409, JSON.stringify(routed.data));
  assert.match(routed.data.message, /only 0 unit/i);
  assert.match(routed.data.message, /Head of Department/i);
  assert.deepEqual(await routeArtifacts(created.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });

  const hodRoute = await route(created.id, 'Head of Department', 'No stock; purchase sixteen computers');
  assert.equal(hodRoute.status, 200, JSON.stringify(hodRoute.data));
  const [[activity]] = await pool.execute(
    `SELECT details FROM requisition_activity
      WHERE requisition_id = ? AND action = 'forwarded_to_hod' ORDER BY id DESC LIMIT 1`,
    [created.id]
  );
  const details = typeof activity.details === 'string' ? JSON.parse(activity.details) : activity.details;
  assert.equal(details.comments, 'No stock; purchase sixteen computers');
  assert.match(details.stockSummary, /requested 16 unit, available 0 unit/);
  assert.ok(details.stockShortages.length > 0);
});

test('multiple items all sufficiently available forward as one complete request', async () => {
  const first = await createItem(`QA stock multi chair ${Date.now()}`, 10);
  const second = await createItem(`QA stock multi desk ${Date.now()}`, 4);
  const created = await submitItems([
    { itemName: first.name, quantity: 10, unit: 'unit' },
    { itemName: second.name, quantity: 4, unit: 'unit' }
  ], 'multi-ok');
  const stock = await detail(created.id);
  assert.equal(stock.routingStock.length, 2);
  assert.ok(stock.routingStock.every((line) => line.status === 'Available'));

  const routed = await route(created.id, 'Stock Keeper', 'All items available');
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
  const [[itemCount]] = await pool.execute(
    'SELECT COUNT(*) AS total FROM store_request_items WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(itemCount.total), 2);
});

test('multiple items with one insufficient line block the entire request', async () => {
  const sufficient = await createItem(`QA stock multi available ${Date.now()}`, 20);
  const insufficient = await createItem(`QA stock multi shortage ${Date.now()}`, 4);
  const created = await submitItems([
    { itemName: sufficient.name, quantity: 10, unit: 'unit' },
    { itemName: insufficient.name, quantity: 5, unit: 'unit' }
  ], 'multi-short');

  const routed = await route(created.id);
  assert.equal(routed.status, 409, JSON.stringify(routed.data));
  assert.match(routed.data.message, new RegExp(insufficient.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(routed.data.message, /4 available, 5 requested/);
  assert.deepEqual(await routeArtifacts(created.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });
});

test('repeated lines for the same item are validated cumulatively against one balance', async () => {
  const item = await createItem(`QA stock cumulative ${Date.now()}`, 20);
  const blocked = await submitItems([
    { itemName: item.name, quantity: 12, unit: 'unit' },
    { itemName: item.name, quantity: 12, unit: 'unit' }
  ], 'cumulative-block');

  const blockedRoute = await route(blocked.id);
  assert.equal(blockedRoute.status, 409, JSON.stringify(blockedRoute.data));
  assert.match(blockedRoute.data.message, /8 available, 12 requested/);
  assert.match(blockedRoute.data.message, /shortage 4 unit/);
  assert.deepEqual(await routeArtifacts(blocked.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });

  const exact = await submitItems([
    { itemName: item.name, quantity: 10, unit: 'unit' },
    { itemName: item.name, quantity: 10, unit: 'unit' }
  ], 'cumulative-ok');
  const exactRoute = await route(exact.id);
  assert.equal(exactRoute.status, 200, JSON.stringify(exactRoute.data));
  storeRequestIds.push(Number(exactRoute.data.storeRequestId));
});

test('stock decreasing after page load is revalidated at click time', async () => {
  const item = await createItem(`QA stock concurrent ${Date.now()}`, 20);
  const created = await createRequisitionFor(item, 16, 'unit', 'concurrent');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].availableQuantity, 20);
  assert.equal(before.routingStock[0].status, 'Available');

  await pool.execute('UPDATE items SET quantity = 12 WHERE id = ?', [item.id]);
  const routed = await route(created.id);
  assert.equal(routed.status, 409, JSON.stringify(routed.data));
  assert.match(routed.data.message, /12 available, 16 requested/);
  assert.match(routed.data.message, /only 12 unit/i);
  assert.deepEqual(await routeArtifacts(created.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });
});

test('items supplied with a catalogue SKU suffix and unit synonym still match real stock', async () => {
  const item = await createItem(`QA stock sku match ${Date.now()}`, 20, 'unit');
  const created = await submitItems([
    { itemName: `${item.name} ${item.sku}`, quantity: 16, unit: 'piece' }
  ], 'sku-suffix');
  const stock = await detail(created.id);
  assert.equal(stock.routingStock[0].matched, true);
  assert.equal(stock.routingStock[0].unitMismatch, false);
  assert.equal(stock.routingStock[0].status, 'Available');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
});

test('unauthorized users cannot invoke the routing API and create no artifacts', async () => {
  const item = await createItem(`QA stock authorization ${Date.now()}`, 20);
  const created = await createRequisitionFor(item, 4, 'unit', 'authz');
  const asRequester = await request(`/portal/supervisor/requisitions/${created.id}/route`, {
    method: 'POST',
    user: requester,
    body: { destination: 'Stock Keeper', comments: 'Not allowed' }
  });
  assert.equal(asRequester.status, 403);
  assert.deepEqual(await routeArtifacts(created.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });
});
