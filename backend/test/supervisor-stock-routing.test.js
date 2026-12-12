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
let otherDepartment;
let supervisor;
let requester;
let stockkeeper;
let otherStockkeeper;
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
      requestType: 'GOODS',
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

async function forward(item, quantity, unit, suffix) {
  const created = await createRequisitionFor(item, quantity, unit, suffix);
  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
  return { created, routed };
}

async function stockDetail(storeRequestId) {
  const response = await request(`/portal/stockkeeper/routed-requests/${storeRequestId}`, { user: stockkeeper });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}

function verify(storeRequestId, body, user = stockkeeper) {
  return request(`/portal/stockkeeper/routed-requests/${storeRequestId}/verification`, {
    method: 'POST', user, body
  });
}

function verificationItems(lines, resolver) {
  return lines.map((line) => {
    const result = resolver(line);
    return {
      storeRequestItemId: line.id,
      availableQuantity: result.available,
      suppliedQuantity: result.supplied ?? result.available,
      stockLocation: 'QA shelf',
      comments: result.comments || ''
    };
  });
}

before(async () => {
  await applySchemaMigrations();
  server = app.listen(await freePort());
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const stamp = Date.now();
  department = await createDepartment(`QA Stock Routing Dept ${stamp}`);
  otherDepartment = await createDepartment(`QA Other Stock Routing Dept ${stamp}`);
  supervisor = await createUser('QA Stock Routing Supervisor', 'supervisor', 'supervisor', department.id);
  requester = await createUser('QA Stock Routing Requester', 'requester', 'requestor', department.id);
  stockkeeper = await createUser('QA Stock Routing Keeper', 'stockkeeper', 'storekeeper', department.id);
  otherStockkeeper = await createUser('QA Other Stock Routing Keeper', 'otherkeeper', 'storekeeper', otherDepartment.id);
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
  assert.equal(routed.data.message, `Request ${before.displayReference} successfully sent to Stock Keeper for stock verification.`);
  assert.match(routed.data.message, /^Request HHR\/.+ successfully sent to Stock Keeper for stock verification\.$/);
  assert.equal(routed.data.status, 'Awaiting Stock Verification');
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

  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(stock.items[0].itemName, item.name);
  assert.equal(Number(stock.items[0].requestedQuantity), 16);
  assert.equal(stock.request.supervisorComments, 'Prepare sixteen computers for Facility');

  const [[assignment]] = await pool.execute(
    'SELECT user_id FROM store_request_assignments WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(assignment.user_id), stockkeeper.id);
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 20, 'forwarding must not reduce stock');

  const [[snapshot]] = await pool.execute(
    `SELECT details FROM requisition_activity
      WHERE requisition_id = ? AND action = 'routed_to_stockkeeper' ORDER BY id DESC LIMIT 1`,
    [created.id]
  );
  const snapshotDetails = typeof snapshot.details === 'string' ? JSON.parse(snapshot.details) : snapshot.details;
  assert.equal(snapshotDetails.stockSnapshot[0].availableQuantity, 20);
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

test('16 requested with 15 available is forwarded for physical verification, not blocked', async () => {
  const item = await createItem(`QA stock computer short ${Date.now()}`, 15);
  const created = await createRequisitionFor(item, 16, 'piece', 'short');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].status, 'Insufficient');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  assert.equal(routed.data.status, 'Awaiting Stock Verification');
  storeRequestIds.push(Number(routed.data.storeRequestId));

  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(Number(stock.items[0].requestedQuantity), 16);
  assert.equal(Number(stock.items[0].availableBalance), 15);
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 15, 'forwarding must not reduce stock');
});

test('16 requested with 0 available is forwarded for physical verification, not blocked', async () => {
  const item = await createItem(`QA stock computer zero ${Date.now()}`, 0);
  const created = await createRequisitionFor(item, 16, 'unit', 'zero');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].status, 'Unavailable');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
  assert.notDeepEqual(await routeArtifacts(created.id), { storeRequests: 0, assignments: 0, stockkeeperNotices: 0 });

  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(Number(stock.items[0].requestedQuantity), 16);
  assert.equal(Number(stock.items[0].availableBalance), 0);
});

test('an unmatched free-text request is forwarded to the Stock Keeper for verification', async () => {
  const itemName = `VBCXFG-${Date.now()}`;
  const created = await submitItems([{ itemName, quantity: 3, unit: 'unit' }], 'unmatched-route');
  const verification = (await detail(created.id)).routingStock;
  assert.equal(Boolean(verification[0].matched), false, 'the free-text line must be deliberately unmatched');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));

  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(stock.items[0].itemName, itemName);
  assert.equal(stock.items[0].itemId, null);
});

test('multiple items with one shortage forward as one complete request', async () => {
  const sufficient = await createItem(`QA stock multi available ${Date.now()}`, 20);
  const insufficient = await createItem(`QA stock multi shortage ${Date.now()}`, 4);
  const created = await submitItems([
    { itemName: sufficient.name, quantity: 10, unit: 'unit' },
    { itemName: insufficient.name, quantity: 5, unit: 'unit' }
  ], 'multi-short');

  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(stock.items.length, 2);
  assert.equal(stock.items[0].requestedQuantity, 10);
  assert.equal(stock.items[1].requestedQuantity, 5);
});

test('repeated lines for the same item are forwarded and verified line by line', async () => {
  const item = await createItem(`QA stock cumulative ${Date.now()}`, 20);
  const created = await submitItems([
    { itemName: item.name, quantity: 12, unit: 'unit' },
    { itemName: item.name, quantity: 12, unit: 'unit' }
  ], 'cumulative');
  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
  const stock = await stockDetail(routed.data.storeRequestId);
  assert.equal(stock.items.length, 2);
  assert.ok(stock.items.every((line) => line.requestedQuantity === 12));
});

test('stock decreasing after page load does not block forwarding', async () => {
  const item = await createItem(`QA stock concurrent ${Date.now()}`, 20);
  const created = await createRequisitionFor(item, 16, 'unit', 'concurrent');
  const before = await detail(created.id);
  assert.equal(before.routingStock[0].availableQuantity, 20);

  await pool.execute('UPDATE items SET quantity = 12 WHERE id = ?', [item.id]);
  const routed = await route(created.id);
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  storeRequestIds.push(Number(routed.data.storeRequestId));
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

test('Fully Available verification authorises supplied quantity without reducing stock', async () => {
  const item = await createItem(`QA verify fully ${Date.now()}`, 20);
  const { created, routed } = await forward(item, 16, 'unit', 'verify-full');
  const stock = await stockDetail(routed.data.storeRequestId);

  const result = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    comments: 'Counted on shelf',
    items: verificationItems(stock.items, () => ({ available: 20, supplied: 16 }))
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.outcome, 'Fully Available');
  assert.equal(result.data.status, 'Stock Fully Available');

  const [[line]] = await pool.execute(
    'SELECT accepted_quantity, issued_quantity FROM store_request_items WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(line.accepted_quantity), 16);
  assert.equal(Number(line.issued_quantity), 0);
  const [[requestRow]] = await pool.execute(
    'SELECT stockkeeper_decision FROM store_requests WHERE id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(requestRow.stockkeeper_decision, 'Accepted');
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 20, 'verification must not reduce stock');

  const [[verificationRow]] = await pool.execute(
    'SELECT outcome, round FROM stock_verifications WHERE store_request_id = ? ORDER BY id DESC LIMIT 1',
    [routed.data.storeRequestId]
  );
  assert.equal(verificationRow.outcome, 'Fully Available');
  assert.equal(Number(verificationRow.round), 1);

  const duplicate = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: verificationItems(stock.items, () => ({ available: 20, supplied: 16 }))
  });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.data));

  const supervisorDetail = await detail(created.id);
  assert.equal(supervisorDetail.stockVerifications.length, 1);
  assert.equal(supervisorDetail.stockVerifications[0].items[0].suppliedQuantity, 16);
  assert.equal(supervisorDetail.stockVerifications[0].verifiedByName, stockkeeper.name);

  const issue = await request(`/portal/stockkeeper/requests/${routed.data.storeRequestId}/issue`, {
    method: 'POST',
    user: stockkeeper,
    body: {
      idempotencyKey: `qa-issue-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      date: new Date().toISOString().slice(0, 10),
      receivedBy: requester.name,
      comments: 'Issued after verification',
      lines: [{ storeRequestItemId: stock.items[0].id, quantity: 16 }]
    }
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  const [[deducted]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(deducted.quantity), 4, 'stock reduces only when items are physically issued');
});

test('Partially Available verification authorises only the supplied quantity', async () => {
  const item = await createItem(`QA verify partial ${Date.now()}`, 20);
  const { routed } = await forward(item, 16, 'unit', 'verify-partial');
  const stock = await stockDetail(routed.data.storeRequestId);

  const result = await verify(routed.data.storeRequestId, {
    outcome: 'Partially Available',
    comments: 'Only ten on the shelf',
    items: verificationItems(stock.items, () => ({ available: 10, supplied: 10 }))
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.status, 'Stock Partially Available');

  const [[line]] = await pool.execute(
    'SELECT accepted_quantity FROM store_request_items WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(line.accepted_quantity), 10);
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 20);
});

test('Not Available verification records the shortfall without authorising stock', async () => {
  const item = await createItem(`QA verify none ${Date.now()}`, 8);
  const { routed } = await forward(item, 8, 'unit', 'verify-none');
  const stock = await stockDetail(routed.data.storeRequestId);

  const result = await verify(routed.data.storeRequestId, {
    outcome: 'Not Available',
    comments: 'Shelf is empty',
    items: verificationItems(stock.items, () => ({ available: 0, supplied: 0 }))
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.status, 'Stock Not Available');

  const [[line]] = await pool.execute(
    'SELECT accepted_quantity FROM store_request_items WHERE store_request_id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(Number(line.accepted_quantity), 0);
  const [[requestRow]] = await pool.execute(
    'SELECT stockkeeper_decision FROM store_requests WHERE id = ?',
    [routed.data.storeRequestId]
  );
  assert.equal(requestRow.stockkeeper_decision, 'Pending');
  const [[unchanged]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(unchanged.quantity), 8);
});

test('Request Clarification waits for the Supervisor and opens a new verification round', async () => {
  const item = await createItem(`QA verify clarify ${Date.now()}`, 12);
  const { created, routed } = await forward(item, 6, 'unit', 'verify-clarify');
  const stock = await stockDetail(routed.data.storeRequestId);

  const clarification = await verify(routed.data.storeRequestId, {
    outcome: 'Clarification Requested',
    comments: 'Confirm whether the blue or black version is required.',
    items: verificationItems(stock.items, () => ({ available: 12, supplied: 0 }))
  });
  assert.equal(clarification.status, 200, JSON.stringify(clarification.data));
  assert.equal(clarification.data.status, 'Clarification Requested');

  const blocked = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: verificationItems(stock.items, () => ({ available: 12, supplied: 6 }))
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.data));

  const answer = await request(`/portal/supervisor/requisitions/${created.id}/stock-verification/${clarification.data.verificationId}/respond`, {
    method: 'POST',
    user: supervisor,
    body: { response: 'The blue version is required.' }
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.equal(answer.data.status, 'Awaiting Stock Verification');

  const answeredTwice = await request(`/portal/supervisor/requisitions/${created.id}/stock-verification/${clarification.data.verificationId}/respond`, {
    method: 'POST',
    user: supervisor,
    body: { response: 'Duplicate answer' }
  });
  assert.equal(answeredTwice.status, 409, JSON.stringify(answeredTwice.data));

  const secondRound = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    comments: 'Blue version confirmed on shelf',
    items: verificationItems(stock.items, () => ({ available: 12, supplied: 6 }))
  });
  assert.equal(secondRound.status, 200, JSON.stringify(secondRound.data));
  assert.equal(secondRound.data.round, 2);

  const supervisorDetail = await detail(created.id);
  assert.equal(supervisorDetail.stockVerifications.length, 2);
  assert.equal(supervisorDetail.stockVerifications[0].round, 2);
  assert.equal(supervisorDetail.stockVerifications[1].supervisorResponse, 'The blue version is required.');
});

test('verification rejects inconsistent item quantities and incomplete item lists', async () => {
  const item = await createItem(`QA verify invalid ${Date.now()}`, 10);
  const { routed } = await forward(item, 5, 'unit', 'verify-invalid');
  const stock = await stockDetail(routed.data.storeRequestId);

  const tooMany = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: verificationItems(stock.items, () => ({ available: 10, supplied: 6 }))
  });
  assert.equal(tooMany.status, 400, JSON.stringify(tooMany.data));

  const aboveAvailable = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: verificationItems(stock.items, () => ({ available: 3, supplied: 5 }))
  });
  assert.equal(aboveAvailable.status, 400, JSON.stringify(aboveAvailable.data));

  const incomplete = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: []
  });
  assert.equal(incomplete.status, 400, JSON.stringify(incomplete.data));

  const inconsistentOutcome = await verify(routed.data.storeRequestId, {
    outcome: 'Not Available',
    comments: 'No stock',
    items: verificationItems(stock.items, () => ({ available: 10, supplied: 5 }))
  });
  assert.equal(inconsistentOutcome.status, 400, JSON.stringify(inconsistentOutcome.data));
});

test('a Stock Keeper outside the assignment scope cannot verify the request', async () => {
  const item = await createItem(`QA verify authz ${Date.now()}`, 10);
  const { routed } = await forward(item, 5, 'unit', 'verify-authz');
  const stock = await stockDetail(routed.data.storeRequestId);

  const denied = await verify(routed.data.storeRequestId, {
    outcome: 'Fully Available',
    items: verificationItems(stock.items, () => ({ available: 10, supplied: 5 }))
  }, otherStockkeeper);
  assert.equal(denied.status, 404, JSON.stringify(denied.data));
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
