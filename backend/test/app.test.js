import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import app from '../src/app.js';
import pool, { DEPARTMENT_HIERARCHY, applySchemaMigrations } from '../src/config/db.js';
import { amountInWords } from '../src/utils/money.js';
import { createRfqToken, hashRfqToken } from '../src/utils/rfq-link.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaPortalTest!2026';
let server;
let baseUrl;
let admin;
let departments;
let users;
const createdUserIds = [];
const createdDepartmentIds = [];
const createdRequisitionIds = [];
const createdItemIds = [];
const createdMovementIds = [];
const createdGoodsReceiptIds = [];
const createdStoreRequestIds = [];
const createdRfqIds = [];
const createdPurchaseOrderIds = [];
const createdPaymentRequestIds = [];
const createdSupplierIds = [];
const createdPricingRequestIds = [];
const createdPricingResponseIds = [];
const createdGmailMessageIds = [];
const createdNotificationIds = [];
const createdMessageIds = [];
let createdLegacyRequestorRoleId = null;

function tokenFor(user) {
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET);
}

async function imageSignature() {
  const buffer = await sharp({
    create: { width: 240, height: 80, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } }
  }).png().toBuffer();
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

async function webpSignature() {
  const buffer = await sharp({
    create: { width: 240, height: 80, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } }
  }).webp().toBuffer();
  return `data:image/webp;base64,${buffer.toString('base64')}`;
}

async function request(path, { method = 'GET', user, body } = {}) {
  // RFQs cannot be issued without the Procurement signature. Supply a valid
  // generated image by default so workflow tests keep testing workflow behavior.
  const needsRfqSignature = method === 'POST' && /\/rfqs(?:\/\d+\/send)?$/.test(path);
  const rfqBody = needsRfqSignature && body
    ? { senderSignature: await imageSignature(), ...body }
    : body;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${tokenFor(user)}` } : {}),
      ...(rfqBody ? { 'Content-Type': 'application/json' } : {})
    },
    ...(rfqBody ? { body: JSON.stringify(rfqBody) } : {})
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function binaryRequest(path, user) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: user ? { Authorization: `Bearer ${tokenFor(user)}` } : {}
  });
  return { response, buffer: Buffer.from(await response.arrayBuffer()) };
}

// PDFKit writes text as hexadecimal strings inside TJ arrays, using numeric
// operands for kerning between fragments. Decode the text operands and ignore
// the kerning numbers so tests can assert the exact labels users see on paper.
function pdfText(buffer) {
  const raw = buffer.toString('latin1');
  const token = /<([0-9A-Fa-f]+)>|\(((?:\\.|[^()\\])*)\)/g;
  return raw.replace(/\[([^\]]*)\]\s*TJ/g, (_, operands) => (
    [...operands.matchAll(token)].map((match) => (
      match[1] !== undefined
        ? Buffer.from(match[1], 'hex').toString('latin1')
        : match[2].replace(/\\([()\\])/g, '$1')
    )).join('')
  ));
}

function assertPdfIncludes(buffer, ...values) {
  const text = pdfText(buffer);
  for (const value of values) {
    assert.ok(text.includes(value), `Official PDF should contain "${value}"`);
  }
}

async function createDepartment(name) {
  const [result] = await pool.execute('INSERT INTO departments (name, description) VALUES (?, ?)', [name, 'QA portal test department']);
  createdDepartmentIds.push(Number(result.insertId));
  return { id: Number(result.insertId), name };
}

async function createUser(name, email, role, departmentId, active = true) {
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const [result] = await pool.execute(
    'INSERT INTO users (name, email, password_hash, role, department_id, active) VALUES (?, ?, ?, ?, ?, ?)',
    [name, email, passwordHash, role, departmentId, active]
  );
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  await pool.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [result.insertId, roleRow.id]);
  createdUserIds.push(Number(result.insertId));
  return { id: Number(result.insertId), name, email, role, departmentId, active };
}

async function addRole(user, role) {
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  await pool.execute('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [user.id, roleRow.id]);
}

async function createMultiRoleUser(name, email, roles, departmentId) {
  const user = await createUser(name, email, roles[0], departmentId);
  for (const role of roles.slice(1)) await addRole(user, role);
  return user;
}

async function submitRequest(user, suffix, extra = {}) {
  const response = await request('/portal/requester/requisitions', {
    method: 'POST',
    user,
    body: {
      title: `QA workflow request ${suffix}`,
      location: `QA Store ${suffix}`,
      justification: 'Replace worn-out department equipment.',
      budgetCode: `QA-${suffix}`,
      priority: 'High',
      requestType: 'GOODS',
      action: 'submit',
      items: [{ itemName: `QA item ${suffix}`, description: 'Test line', quantity: 2, unit: 'unit', estimatedUnitCost: 25 }],
      ...extra
    }
  });
  if (response.response.status === 201) createdRequisitionIds.push(response.data.id);
  return response;
}

async function createInventoryItem(name, quantity, reorderLevel = 2, departmentId = departments.a.id) {
  const sku = `QA-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
  const [result] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level)
     VALUES (?, ?, ?, 'QA', 'unit', ?, ?)`,
    [departmentId, sku, name, quantity, reorderLevel]
  );
  createdItemIds.push(Number(result.insertId));
  return { id: Number(result.insertId), sku, name, departmentId };
}

async function createApprovedStoreRequest(itemId, requester, quantity, suffix) {
  const reference = `QA-SR-${Date.now().toString().slice(-6)}-${String(suffix).slice(-4)}`;
  const [result] = await pool.execute(
    `INSERT INTO store_requests
       (reference, requester_id, department_id, purpose, status, approved_at,
        stockkeeper_decision, stockkeeper_decision_by, stockkeeper_decision_at)
     VALUES (?, ?, ?, 'QA stock issue', 'Approved', UTC_TIMESTAMP(),
       'Accepted', ?, UTC_TIMESTAMP())`,
    [reference, requester.id, requester.departmentId, users.stockkeeper.id]
  );
  const id = Number(result.insertId);
  createdStoreRequestIds.push(id);
  await pool.execute(
    'INSERT INTO store_request_items (store_request_id, item_id, quantity) VALUES (?, ?, ?)',
    [id, itemId, quantity]
  );
  return { id, reference };
}

async function createRequisitionInDepartment(departmentId, requesterId, suffix) {
  const shortSuffix = String(suffix).replace(/[^a-z0-9]/gi, '').slice(-6);
  const [result] = await pool.execute(
    `INSERT INTO requisitions
      (reference, requester_id, department_id, title, justification, budget_code, priority)
     VALUES (?, ?, ?, ?, ?, ?, 'Medium')`,
    [`QA-DEL-${shortSuffix}-${Date.now().toString().slice(-6)}`, requesterId, departmentId,
      `QA delete test ${suffix}`, 'Delete dependency test', `QA-${suffix}`]
  );
  const id = Number(result.insertId);
  createdRequisitionIds.push(id);
  return { id };
}

async function createMessageInDepartment(departmentId, senderId, suffix) {
  const [result] = await pool.execute(
    'INSERT INTO messages (department_id, sender_id, body, is_announcement) VALUES (?, ?, ?, FALSE)',
    [departmentId, senderId, `QA delete dependency message ${suffix}`]
  );
  return Number(result.insertId);
}

async function createMovementInDepartment(itemId, departmentId, suffix) {
  const reference = `QA-MV-${suffix}-${Date.now()}`;
  const [result] = await pool.execute(
    `INSERT INTO inventory_movements
      (item_id, department_id, movement_type, direction, quantity, reference_no, source, balance_after)
     VALUES (?, ?, 'Receipt', 'In', 5, ?, 'QA delete dependency test', 5)`,
    [itemId, departmentId, reference]
  );
  const id = Number(result.insertId);
  createdMovementIds.push(id);
  return { id, reference };
}

before(async () => {
  await applySchemaMigrations();
  const [[requestorRole]] = await pool.execute("SELECT id FROM roles WHERE slug = 'requestor' LIMIT 1");
  let requestorRoleId = requestorRole?.id;
  if (!requestorRoleId) {
    const [insertedRole] = await pool.execute(
      "INSERT INTO roles (slug, name, description) VALUES ('requestor', 'Requester', 'Legacy requester role used by portal API test fixtures.')"
    );
    requestorRoleId = Number(insertedRole.insertId);
    createdLegacyRequestorRoleId = requestorRoleId;
  }
  await pool.execute(
    `INSERT IGNORE INTO role_permissions (role_id, permission_id, granted_by)
     SELECT ?, rp.permission_id, rp.granted_by
       FROM role_permissions rp
       JOIN roles supervisor ON supervisor.id = rp.role_id
      WHERE supervisor.slug = 'supervisor'`,
    [requestorRoleId]
  );
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  const [admins] = await pool.execute("SELECT id, name, email, role FROM users WHERE role = 'admin' AND active = TRUE ORDER BY id LIMIT 1");
  assert.ok(admins.length, 'An active admin account is required for portal API tests.');
  admin = admins[0];

  const stamp = Date.now();
  departments = {
    a: await createDepartment(`QA Dept A ${stamp}`),
    b: await createDepartment(`QA Dept B ${stamp}`)
  };
  users = {
    supervisorA: await createUser('QA Supervisor A', `qa.supervisor.a.${stamp}@example.org`, 'supervisor', departments.a.id),
    requesterA: await createUser('QA Requester A', `qa.requester.a.${stamp}@example.org`, 'requestor', departments.a.id),
    supervisorB: await createUser('QA Supervisor B', `qa.supervisor.b.${stamp}@example.org`, 'supervisor', departments.b.id),
    requesterB: await createUser('QA Requester B', `qa.requester.b.${stamp}@example.org`, 'requestor', departments.b.id),
    requesterInactive: await createUser('QA Inactive Requester', `qa.requester.inactive.${stamp}@example.org`, 'requestor', departments.b.id, false),
    procurement: await createUser('QA Procurement', `qa.procurement.${stamp}@example.org`, 'procurement', null),
    committeeA: await createUser('QA Committee A', `qa.committee.a.${stamp}@example.org`, 'committee', null),
    committeeB: await createUser('QA Committee B', `qa.committee.b.${stamp}@example.org`, 'committee', null),
    stockkeeper: await createUser('QA Stock Keeper', `qa.stockkeeper.${stamp}@example.org`, 'storekeeper', departments.a.id),
    roleChange: await createUser('QA Role Change', `qa.role.change.${stamp}@example.org`, 'requestor', departments.a.id),
    legacy: await createUser('QA Legacy Role', `qa.legacy.${stamp}@example.org`, 'approver', departments.a.id)
  };
});

after(async () => {
  const departmentIds = createdDepartmentIds.length ? createdDepartmentIds : [0];
  await pool.execute(
    `DELETE ma FROM message_attachments ma JOIN messages m ON m.id = ma.message_id
      WHERE m.department_id IN (${departmentIds.map(() => '?').join(',')})`,
    departmentIds
  );
  await pool.execute(
    `DELETE mr FROM message_recipients mr JOIN messages m ON m.id = mr.message_id
      WHERE m.department_id IN (${departmentIds.map(() => '?').join(',')})`,
    departmentIds
  );
  await pool.execute(`DELETE FROM messages WHERE department_id IN (${departmentIds.map(() => '?').join(',')})`, departmentIds);
  if (createdMovementIds.length) {
    const placeholders = createdMovementIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM inventory_movement_attachments WHERE movement_id IN (${placeholders})`, createdMovementIds);
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'inventory_movement' AND entity_id IN (${placeholders})`,
      createdMovementIds.map(String)
    );
    await pool.execute(`DELETE FROM inventory_movements WHERE id IN (${placeholders})`, createdMovementIds);
  }
  const goodsReceiptIds = new Set(createdGoodsReceiptIds);
  if (createdItemIds.length) {
    const [linkedReceipts] = await pool.execute(
      `SELECT DISTINCT goods_receipt_id AS id FROM goods_receipt_items
       WHERE item_id IN (${createdItemIds.map(() => '?').join(',')})`,
      createdItemIds
    );
    for (const receipt of linkedReceipts) goodsReceiptIds.add(Number(receipt.id));
  }
  if (goodsReceiptIds.size) {
    const receiptIds = [...goodsReceiptIds];
    const placeholders = receiptIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'goods_receipt' AND entity_id IN (${placeholders})`,
      receiptIds.map(String)
    );
    await pool.execute(`DELETE FROM goods_receipts WHERE id IN (${placeholders})`, receiptIds);
  }
  if (createdStoreRequestIds.length) {
    const placeholders = createdStoreRequestIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM store_request_items WHERE store_request_id IN (${placeholders})`, createdStoreRequestIds);
    await pool.execute(`DELETE FROM store_requests WHERE id IN (${placeholders})`, createdStoreRequestIds);
  }
  if (createdMessageIds.length) {
    const placeholders = createdMessageIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM message_attachments WHERE message_id IN (${placeholders})`, createdMessageIds);
    await pool.execute(`DELETE FROM message_recipients WHERE message_id IN (${placeholders})`, createdMessageIds);
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'message' AND entity_id IN (${placeholders})`,
      createdMessageIds.map(String)
    );
    await pool.execute(`DELETE FROM messages WHERE id IN (${placeholders})`, createdMessageIds);
  }
  if (createdUserIds.length) {
    await pool.execute(`DELETE FROM notifications WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
  }
  if (createdRequisitionIds.length) {
    const placeholders = createdRequisitionIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM requisition_attachments WHERE requisition_id IN (${placeholders})`, createdRequisitionIds);
    await pool.execute(`DELETE FROM requisition_activity WHERE requisition_id IN (${placeholders})`, createdRequisitionIds);
    await pool.execute(`DELETE FROM requisition_items WHERE requisition_id IN (${placeholders})`, createdRequisitionIds);
  }
  if (createdPaymentRequestIds.length) {
    const placeholders = createdPaymentRequestIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM payment_documents WHERE payment_request_id IN (${placeholders})`, createdPaymentRequestIds);
    await pool.execute(`DELETE FROM payment_activity WHERE payment_request_id IN (${placeholders})`, createdPaymentRequestIds);
    await pool.execute(`DELETE FROM payment_requests WHERE id IN (${placeholders})`, createdPaymentRequestIds);
  }
  if (createdPurchaseOrderIds.length) {
    const placeholders = createdPurchaseOrderIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM purchase_order_items WHERE purchase_order_id IN (${placeholders})`, createdPurchaseOrderIds);
    await pool.execute(`DELETE FROM purchase_orders WHERE id IN (${placeholders})`, createdPurchaseOrderIds);
  }
  if (createdRfqIds.length) {
    const placeholders = createdRfqIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'rfq' AND entity_id IN (${placeholders})`,
      createdRfqIds.map(String)
    );
    await pool.execute(`DELETE FROM rfqs WHERE id IN (${placeholders})`, createdRfqIds);
  }
  if (createdPricingResponseIds.length) {
    const placeholders = createdPricingResponseIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM purchase_order_pricing_response_items WHERE response_id IN (${placeholders})`, createdPricingResponseIds);
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'supplier_pricing_response' AND entity_id IN (${placeholders})`,
      createdPricingResponseIds.map(String)
    );
    await pool.execute(`DELETE FROM purchase_order_pricing_responses WHERE id IN (${placeholders})`, createdPricingResponseIds);
  }
  if (createdPricingRequestIds.length) {
    const placeholders = createdPricingRequestIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'purchase_order_pricing_request' AND entity_id IN (${placeholders})`,
      createdPricingRequestIds.map(String)
    );
    await pool.execute(`DELETE FROM purchase_order_pricing_requests WHERE id IN (${placeholders})`, createdPricingRequestIds);
  }
  if (createdGmailMessageIds.length) {
    const placeholders = createdGmailMessageIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM requisition_email_comments WHERE gmail_message_id IN (${placeholders})`, createdGmailMessageIds);
    await pool.execute(`DELETE FROM google_email_messages WHERE gmail_message_id IN (${placeholders})`, createdGmailMessageIds);
  }
  if (createdNotificationIds.length) {
    const placeholders = createdNotificationIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM notifications WHERE id IN (${placeholders})`, createdNotificationIds);
  }
  if (createdSupplierIds.length) {
    await pool.execute(`DELETE FROM suppliers WHERE id IN (${createdSupplierIds.map(() => '?').join(',')})`, createdSupplierIds);
  }
  if (createdRequisitionIds.length) {
    const placeholders = createdRequisitionIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM requisitions WHERE id IN (${placeholders})`, createdRequisitionIds);
  }
  if (createdItemIds.length) {
    await pool.execute(`DELETE FROM items WHERE id IN (${createdItemIds.map(() => '?').join(',')})`, createdItemIds);
  }
  if (createdUserIds.length) {
    await pool.execute(`DELETE FROM audit_logs WHERE entity_type = 'user' AND entity_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds.map(String));
    await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
  }
  if (createdLegacyRequestorRoleId) {
    await pool.execute('DELETE FROM role_permissions WHERE role_id = ?', [createdLegacyRequestorRoleId]);
    await pool.execute('DELETE FROM roles WHERE id = ?', [createdLegacyRequestorRoleId]);
  }
  if (createdDepartmentIds.length) {
    await pool.execute(`DELETE FROM audit_logs WHERE entity_type = 'department' AND entity_id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds.map(String));
    const departmentPlaceholders = createdDepartmentIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM departments WHERE id IN (${departmentPlaceholders}) AND parent_id IN (${departmentPlaceholders})`,
      [...createdDepartmentIds, ...createdDepartmentIds]
    );
    await pool.execute(`DELETE FROM departments WHERE id IN (${departmentPlaceholders})`, createdDepartmentIds);
  }
  if (server?.listening) {
    const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await closed;
  }
  await pool.end();
});

test('health endpoint is public and reports database availability', async () => {
  const response = await fetch(`${baseUrl}/health`);
  const result = await response.json();
  assert.ok([200, 503].includes(response.status));
  assert.equal(result.success, response.status === 200);
  assert.equal(result.application, 'Procurement Management System');
  assert.equal(result.server, 'running');
  assert.equal(result.database, response.status === 200 ? 'connected' : 'disconnected');
  assert.equal(result.environment, process.env.NODE_ENV || 'development');
  assert.ok(Number.isFinite(Date.parse(result.timestamp)));
  assert.ok(Number.isFinite(result.uptime));
});

test('protected API rejects requests without a token', async () => {
  const { response, data } = await request('/auth/me');
  assert.equal(response.status, 401);
  assert.equal(data.message, 'Sign in to continue.');
});

test('login returns the portal derived from the database role and department', async () => {
  for (const [key, expectedPortal] of [
    ['supervisorA', 'supervisor'], ['requesterA', 'requester'],
    ['supervisorB', 'supervisor'], ['requesterB', 'requester'],
    ['stockkeeper', 'stockkeeper']
  ]) {
    const user = users[key];
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: PASSWORD })
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.message);
    assert.equal(result.user.portal, expectedPortal);
    assert.equal(result.user.departmentId, user.departmentId);
    assert.ok(!('role' in JSON.parse(Buffer.from(result.token.split('.')[1], 'base64url').toString())),
      'The JWT must not carry a trusted role claim.');
  }
});

const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWOo2OxUsdmJAUIBACjSBbWdzFdQAAAAAElFTkSuQmCC';

test('personal profile is available to every authenticated portal role', async () => {
  for (const key of ['admin', 'supervisorA', 'requesterA', 'stockkeeper', 'procurement']) {
    const { response, data } = await request('/profile', { user: users[key] || admin });
    assert.equal(response.status, 200, data.message);
    assert.equal(data.user.id, (users[key] || admin).id);
    assert.ok(!('password_hash' in data.user));
    assert.ok(!('passwordHash' in data.user));
  }
});

test('profile details allow only the user-controlled name and phone fields', async () => {
  const before = (await request('/profile', { user: users.requesterA })).data.user;
  const changed = await request('/profile', {
    method: 'PATCH',
    user: users.requesterA,
    body: {
      name: 'QA Requester A Updated', phone: '+250700000123',
      role: 'admin', active: false, departmentId: departments.b.id, email: 'changed@example.org'
    }
  });
  assert.equal(changed.response.status, 200, changed.data.message);
  assert.equal(changed.data.user.name, 'QA Requester A Updated');
  assert.equal(changed.data.user.phone, '+250700000123');
  assert.equal(changed.data.user.role, before.role);
  assert.equal(changed.data.user.active, true);
  assert.equal(changed.data.user.departmentId, before.departmentId);
  assert.equal(changed.data.user.email, before.email);

  // Restore the fixture name so later workflow assertions keep their identity.
  const restored = await request('/profile', {
    method: 'PATCH', user: users.requesterA,
    body: { name: before.name, phone: before.phone }
  });
  assert.equal(restored.response.status, 200, restored.data.message);
  assert.equal(restored.data.user.name, before.name);
});

test('profile photo accepts a valid image, rejects fakes, and is scoped to authorized viewers', async () => {
  const invalid = await request('/profile/photo', {
    method: 'POST',
    user: users.requesterA,
    body: { photo: { data: `data:image/png;base64,${Buffer.from('not an image').toString('base64')}` } }
  });
  assert.equal(invalid.response.status, 400);
  assert.match(invalid.data.message, /JPG|PNG|WebP|corrupt|unsupported/i);

  const uploaded = await request('/profile/photo', {
    method: 'POST',
    user: users.requesterA,
    body: { photo: { data: `data:image/png;base64,${VALID_PNG_BASE64}`, mimeType: 'image/png' } }
  });
  assert.equal(uploaded.response.status, 201, uploaded.data.message);
  const reference = uploaded.data.user.profilePhoto;
  assert.match(reference, /^profiles\/\d+-[0-9a-f-]+\.webp$/);

  const self = await binaryRequest(`/profile/photo/${users.requesterA.id}`, users.requesterA);
  assert.equal(self.response.status, 200);
  assert.match(self.response.headers.get('content-type'), /image\/webp/);
  assert.ok(self.buffer.length > 0);

  const colleague = await binaryRequest(`/profile/photo/${users.requesterA.id}`, users.supervisorA);
  assert.equal(colleague.response.status, 200);

  const otherDepartment = await binaryRequest(`/profile/photo/${users.requesterA.id}`, users.requesterB);
  assert.equal(otherDepartment.response.status, 404);

  const anonymous = await fetch(`${baseUrl}/profile/photo/${users.requesterA.id}`);
  assert.equal(anonymous.status, 401);

  const removed = await request('/profile/photo', { method: 'DELETE', user: users.requesterA });
  assert.equal(removed.response.status, 200, removed.data.message);
  assert.equal(removed.data.user.profilePhoto, null);
  assert.equal((await binaryRequest(`/profile/photo/${users.requesterA.id}`, users.requesterA)).response.status, 404);
});

test('message contacts can view profile photos while unrelated users remain denied', async () => {
  const stamp = Date.now();
  const finance = await createUser('QA Finance Photo', `qa.finance.photo.${stamp}@example.org`, 'finance', null);
  const pettyCash = await createUser('QA Petty Cash Photo', `qa.petty-cash.photo.${stamp}@example.org`, 'petty_cash', null);
  const uploaded = await request('/profile/photo', {
    method: 'POST',
    user: finance,
    body: { photo: { data: `data:image/png;base64,${VALID_PNG_BASE64}`, mimeType: 'image/png' } }
  });
  assert.equal(uploaded.response.status, 201, uploaded.data.message);

  try {
    const authorizedContact = await binaryRequest(`/profile/photo/${finance.id}`, pettyCash);
    assert.equal(authorizedContact.response.status, 200);
    assert.match(authorizedContact.response.headers.get('content-type'), /image\/webp/);

    const unrelated = await binaryRequest(`/profile/photo/${finance.id}`, users.requesterA);
    assert.equal(unrelated.response.status, 404);
  } finally {
    const removed = await request('/profile/photo', { method: 'DELETE', user: finance });
    assert.equal(removed.response.status, 200, removed.data.message);
  }
});

test('password change verifies the current password and keeps credentials out of responses', async () => {
  const wrong = await request('/profile/password', {
    method: 'POST', user: users.requesterB,
    body: { currentPassword: 'WrongPassword!2026', newPassword: 'ChangedPassword!2026' }
  });
  assert.equal(wrong.response.status, 400);
  assert.match(wrong.data.message, /current password/i);

  const changed = await request('/profile/password', {
    method: 'POST', user: users.requesterB,
    body: { currentPassword: PASSWORD, newPassword: 'ChangedPassword!2026' }
  });
  assert.equal(changed.response.status, 200, changed.data.message);
  assert.ok(!('passwordHash' in changed.data));

  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: users.requesterB.email, password: 'ChangedPassword!2026' })
  });
  assert.equal(login.status, 200);
});

test('Stock Keeper accounts require a department and can be created', async () => {
  const email = `qa.stockkeeper.${Date.now()}@example.org`;
  const payload = {
    name: 'QA New Stock Keeper', email, password: PASSWORD, role: 'storekeeper'
  };
  const missingDepartment = await request('/admin/users', { method: 'POST', user: admin, body: payload });
  assert.equal(missingDepartment.response.status, 400);
  assert.match(missingDepartment.data.message, /Stock Keeper.*Department/i);

  const created = await request('/admin/users', {
    method: 'POST', user: admin, body: { ...payload, departmentId: departments.a.id }
  });
  assert.equal(created.response.status, 201, created.data.message);
  createdUserIds.push(created.data.id);
  assert.equal(created.data.role, 'storekeeper');
  assert.ok(created.data.roleSlugs.includes('storekeeper'));
});

test('Auditor accounts require a department and can read assigned audit and notification modules', async () => {
  const listed = await request('/admin/departments', { user: admin });
  assert.equal(listed.response.status, 200, listed.data.message);
  const finance = listed.data.departments.find((department) => department.name === 'Finance');
  assert.ok(finance);

  const email = `qa.auditor.${Date.now()}@example.org`;
  const payload = { name: 'QA Auditor', email, password: PASSWORD, role: 'auditor' };
  const missingDepartment = await request('/admin/users', { method: 'POST', user: admin, body: payload });
  assert.equal(missingDepartment.response.status, 400);
  assert.match(missingDepartment.data.message, /Auditor.*Department/i);

  const created = await request('/admin/users', {
    method: 'POST', user: admin, body: { ...payload, departmentId: finance.id }
  });
  assert.equal(created.response.status, 201, created.data.message);
  createdUserIds.push(created.data.id);
  assert.equal(created.data.departmentId, finance.id);

  const auditor = { id: created.data.id };
  const notificationModule = await request('/notifications/read-module', {
    method: 'PATCH', user: auditor, body: { page: 'Notifications' }
  });
  assert.equal(notificationModule.response.status, 200, notificationModule.data.message);
  const unauthorizedModule = await request('/notifications/read-module', {
    method: 'PATCH', user: auditor, body: { page: 'Users' }
  });
  assert.equal(unauthorizedModule.response.status, 403);
  const identity = await request('/auth/me', { user: auditor });
  assert.equal(identity.response.status, 200, identity.data.message);
  assert.ok(identity.data.user.permissions.some((permission) =>
    permission.action === 'read'
    && permission.subject === 'AuditLog'
    && !permission.ownUserOnly
  ));
  const logs = await request('/auditor/audit-logs', { user: auditor });
  assert.equal(logs.response.status, 200, logs.data.message);
  assert.ok(Array.isArray(logs.data.logs));

  const usersPage = await request('/admin/users', { user: auditor });
  assert.equal(usersPage.response.status, 403);
});

test('Stock Keeper APIs are isolated from Administrator and Supervisor functions', async () => {
  assert.equal((await request('/portal/stockkeeper/summary', { user: users.stockkeeper })).response.status, 200);
  assert.equal((await request('/portal/supervisor/summary', { user: users.stockkeeper })).response.status, 403);
  assert.equal((await request('/admin/users', { user: users.stockkeeper })).response.status, 403);
  assert.equal((await request('/purchase-orders', { user: users.stockkeeper })).response.status, 403);
  assert.equal((await request('/inventory', { user: users.stockkeeper })).response.status, 403);
  assert.equal((await request('/portal/stockkeeper/summary', { user: users.supervisorA })).response.status, 403);
});

test('Stock Keeper records stock-in, authorized partial issues, adjustments, and immutable history', async () => {
  const item = await createInventoryItem(`QA Bin Card ${Date.now()}`, 10, 4);
  const stockInKey = `qa-stock-in-${Date.now()}-unique`;
  const attachmentText = 'QA stock receipt document';
  const stockIn = await request('/portal/stockkeeper/transactions/stock-in', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, quantity: 5, date: '2026-11-18',
      referenceNo: `QA-IN-${Date.now()}`, source: 'QA Supplier',
      description: 'Initial test receipt', idempotencyKey: stockInKey,
      attachments: [{
        fileName: 'receipt.txt', mimeType: 'text/plain',
        data: Buffer.from(attachmentText).toString('base64')
      }]
    }
  });
  assert.equal(stockIn.response.status, 201, stockIn.data.message);
  assert.equal(stockIn.data.balance, 15);
  createdMovementIds.push(stockIn.data.id);

  const duplicateStockIn = await request('/portal/stockkeeper/transactions/stock-in', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, quantity: 5, date: '2026-11-18',
      referenceNo: `QA-IN-${Date.now()}`, source: 'QA Supplier', idempotencyKey: stockInKey
    }
  });
  assert.equal(duplicateStockIn.response.status, 200);
  assert.equal(duplicateStockIn.data.duplicate, true);
  const storedItem = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(storedItem[0][0].quantity), 15);

  const issueRequest = await createApprovedStoreRequest(item.id, users.requesterA, 20, 'PARTIAL');
  const overAvailable = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, storeRequestId: issueRequest.id, quantity: 16,
      idempotencyKey: `qa-out-invalid-${Date.now()}`
    }
  });
  assert.equal(overAvailable.response.status, 409);
  assert.match(overAvailable.data.message, /Insufficient stock/i);

  const stockOutKey = `qa-stock-out-${Date.now()}-unique`;
  const stockOut = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, storeRequestId: issueRequest.id, quantity: 5,
      referenceNo: `QA-OUT-${Date.now()}`, idempotencyKey: stockOutKey,
      date: '2026-11-18',
      comments: 'Remaining quantities will be issued after replenishment.'
    }
  });
  assert.equal(stockOut.response.status, 201, stockOut.data.message);
  assert.equal(stockOut.data.balance, 10);
  createdMovementIds.push(stockOut.data.id);
  assert.equal(stockOut.data.requestStatus, 'Approved');

  const duplicateStockOut = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, storeRequestId: issueRequest.id, quantity: 5,
      idempotencyKey: stockOutKey
    }
  });
  assert.equal(duplicateStockOut.response.status, 200);
  assert.equal(duplicateStockOut.data.duplicate, true);

  const secondIssue = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, storeRequestId: issueRequest.id, quantity: 10,
      idempotencyKey: `qa-stock-out-second-${Date.now()}`,
      date: '2026-11-18',
      comments: 'Five units remain outstanding.'
    }
  });
  assert.equal(secondIssue.response.status, 201);
  assert.equal(secondIssue.data.balance, 0);
  createdMovementIds.push(secondIssue.data.id);
  assert.equal(secondIssue.data.requestStatus, 'Approved');

  const replenishment = await request('/portal/stockkeeper/transactions/stock-in', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, quantity: 5, source: 'QA Replenishment',
      idempotencyKey: `qa-stock-in-replenish-${Date.now()}`
    }
  });
  assert.equal(replenishment.response.status, 201);
  assert.equal(replenishment.data.balance, 5);
  createdMovementIds.push(replenishment.data.id);

  const finalIssue = await request('/portal/stockkeeper/transactions/stock-out', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, storeRequestId: issueRequest.id, quantity: 5,
      idempotencyKey: `qa-stock-out-final-${Date.now()}`, date: '2026-11-18'
    }
  });
  assert.equal(finalIssue.response.status, 201);
  assert.equal(finalIssue.data.balance, 0);
  assert.equal(finalIssue.data.requestStatus, 'Issued');
  createdMovementIds.push(finalIssue.data.id);

  const adjustment = await request('/portal/stockkeeper/transactions/adjustment', {
    method: 'POST', user: users.stockkeeper,
    body: {
      itemId: item.id, quantity: 2, direction: 'In', reason: 'QA count correction',
      idempotencyKey: `qa-adjust-${Date.now()}`
    }
  });
  assert.equal(adjustment.response.status, 201);
  assert.equal(adjustment.data.balance, 2);
  createdMovementIds.push(adjustment.data.id);

  const card = await request(`/portal/stockkeeper/items/${item.id}`, { user: users.stockkeeper });
  assert.equal(card.response.status, 200, card.data.message);
  assert.equal(card.data.openingBalance, 10);
  assert.equal(card.data.item.balance, 2);
  assert.equal(card.data.movements.length, 6);
  assert.equal(card.data.movements.find((movement) => Number(movement.id) === stockIn.data.id).attachments.length, 1);
  assert.equal(card.data.movements.find((movement) => Number(movement.id) === stockOut.data.id).requester, users.requesterA.name);

  const document = await binaryRequest(
    `/portal/stockkeeper/items/${item.id}/movements/${stockIn.data.id}/attachments/${card.data.movements.find((movement) => Number(movement.id) === stockIn.data.id).attachments[0].id}`,
    users.stockkeeper
  );
  assert.equal(document.response.status, 200);
  assert.equal(document.buffer.toString(), attachmentText);

  const requesterDetails = await request(`/portal/stockkeeper/requesters/${users.requesterA.id}`, { user: users.stockkeeper });
  assert.equal(requesterDetails.response.status, 200);
  assert.equal(requesterDetails.data.requester.departmentId, departments.a.id);
  assert.equal(requesterDetails.data.requester.supervisorName, users.supervisorA.name);
  assert.equal(requesterDetails.data.issueSummary.totalIssues, 3);
  assert.equal(requesterDetails.data.issueSummary.totalUnits, 20);
  assert.equal(requesterDetails.data.recentIssues.length, 3);

  const issueHistoryUrl = new URLSearchParams({
    item: item.name, from: '2026-11-01', to: '2026-11-30', limit: '10'
  });
  const requesterHistory = await request(
    `/portal/stockkeeper/requesters/${users.requesterA.id}/history?${issueHistoryUrl}`,
    { user: users.stockkeeper }
  );
  assert.equal(requesterHistory.response.status, 200);
  assert.equal(requesterHistory.data.movements.length, 3);
  assert.ok(requesterHistory.data.movements.some((movement) => Number(movement.id) === stockOut.data.id));
  assert.ok(requesterHistory.data.movements.every((movement) => movement.department === departments.a.name));
  assert.ok(requesterHistory.data.movements.every((movement) => movement.issuedBy === users.stockkeeper.name));
  assert.ok(requesterHistory.data.movements.every((movement) => movement.direction === 'Out'));

  const noMatchingHistory = await request(
    `/portal/stockkeeper/requesters/${users.requesterA.id}/history?from=2025-01-01&to=2025-01-02`,
    { user: users.stockkeeper }
  );
  assert.equal(noMatchingHistory.response.status, 200);
  assert.equal(noMatchingHistory.data.pagination.total, 0);

  const requesters = await request(
    `/portal/stockkeeper/requesters?search=${encodeURIComponent(users.requesterA.email)}`,
    { user: users.stockkeeper }
  );
  assert.equal(requesters.response.status, 200);
  assert.ok(requesters.data.requesters.some((requester) => requester.id === users.requesterA.id));
  assert.equal('password_hash' in requesters.data.requesters[0], false);

  const notifications = await request('/notifications', { user: users.stockkeeper });
  assert.equal(notifications.response.status, 200);
  assert.ok(notifications.data.notifications.some((notification) => notification.category === 'stock_in'));
  assert.equal((await request('/portal/stockkeeper/notifications/read-all', {
    method: 'PATCH', user: users.stockkeeper
  })).response.status, 200);
});

test('Stock Keeper requester directory filters, sorts, and paginates safely', async () => {
  const stamp = Date.now();
  const directoryUsers = [];
  for (let index = 0; index < 11; index += 1) {
    const suffix = String(index).padStart(2, '0');
    directoryUsers.push(await createUser(
      `QA Directory ${suffix} ${stamp}`,
      `qa.directory.${suffix}.${stamp}@example.org`,
      'requestor',
      departments.a.id
    ));
  }

  const directoryFilter = new URLSearchParams({
    name: 'QA Directory', email: `qa.directory.%${stamp}@example.org`, departmentId: String(departments.a.id),
    sort: 'name', direction: 'asc', page: '1', limit: '10'
  });
  const firstPage = await request(`/portal/stockkeeper/requesters?${directoryFilter}`, { user: users.stockkeeper });
  assert.equal(firstPage.response.status, 200, firstPage.data.message);
  assert.equal(firstPage.data.pagination.total, 11);
  assert.equal(firstPage.data.pagination.pages, 2);
  assert.equal(firstPage.data.requesters.length, 10);
  assert.deepEqual(firstPage.data.requesters.map((requester) => requester.name),
    [...firstPage.data.requesters.map((requester) => requester.name)].sort((a, b) => a.localeCompare(b)));

  directoryFilter.set('page', '2');
  const secondPage = await request(`/portal/stockkeeper/requesters?${directoryFilter}`, { user: users.stockkeeper });
  assert.equal(secondPage.response.status, 200);
  assert.equal(secondPage.data.requesters.length, 1);
  assert.notEqual(firstPage.data.requesters[0].id, secondPage.data.requesters[0].id);

  directoryFilter.set('page', '1');
  directoryFilter.set('direction', 'desc');
  const descending = await request(`/portal/stockkeeper/requesters?${directoryFilter}`, { user: users.stockkeeper });
  assert.equal(descending.response.status, 200);
  assert.equal(descending.data.requesters[0].name, secondPage.data.requesters[0].name);

  const emailSearch = await request(
    `/portal/stockkeeper/requesters?${new URLSearchParams({ email: users.requesterA.email })}`,
    { user: users.stockkeeper }
  );
  assert.deepEqual(emailSearch.data.requesters.map((requester) => requester.id), [users.requesterA.id]);

  const departmentSearch = await request(
    `/portal/stockkeeper/requesters?${new URLSearchParams({ name: 'QA Requester A', department: departments.a.name })}`,
    { user: users.stockkeeper }
  );
  assert.equal(departmentSearch.response.status, 200);
  assert.ok(departmentSearch.data.requesters.some((requester) => requester.id === users.requesterA.id));
  assert.ok(departmentSearch.data.requesters.every((requester) => requester.department === departments.a.name));

  const inactive = await request(
    `/portal/stockkeeper/requesters?${new URLSearchParams({ name: 'QA Inactive Requester', status: 'inactive' })}`,
    { user: users.stockkeeper }
  );
  assert.equal(inactive.response.status, 200);
  assert.ok(inactive.data.requesters.some((requester) => requester.id === users.requesterInactive.id));
  assert.ok(inactive.data.requesters.every((requester) => !requester.active));

  const [[expectedStats]] = await pool.execute(
    `SELECT COUNT(*) AS totalRequesters, COALESCE(SUM(active = TRUE), 0) AS activeRequesters,
        COALESCE(SUM(active = FALSE), 0) AS inactiveRequesters,
        COUNT(DISTINCT department_id) AS departments
     FROM users WHERE role = 'requestor'`
  );
  const fullDirectory = await request('/portal/stockkeeper/requesters?limit=25&sort=status&direction=asc', {
    user: users.stockkeeper
  });
  assert.equal(fullDirectory.response.status, 200);
  for (const [key, value] of Object.entries(expectedStats)) {
    assert.equal(fullDirectory.data.stats[key], Number(value), `${key} should reflect database records`);
  }
  assert.equal(fullDirectory.data.pagination.limit, 25);
  assert.equal('password_hash' in fullDirectory.data.requesters[0], false);

  const invalidPageSize = await request('/portal/stockkeeper/requesters?limit=5', { user: users.stockkeeper });
  assert.equal(invalidPageSize.response.status, 400);
});

test('concurrent Stock Keeper issues cannot overdraw an inventory balance', async () => {
  const item = await createInventoryItem(`QA Concurrent Bin ${Date.now()}`, 5, 1);
  const requestA = await createApprovedStoreRequest(item.id, users.requesterA, 4, 'CONC-A');
  const requestB = await createApprovedStoreRequest(item.id, users.requesterB, 4, 'CONC-B');
  const [first, second] = await Promise.all([requestA, requestB].map((storeRequest, index) =>
    request('/portal/stockkeeper/transactions/stock-out', {
      method: 'POST', user: users.stockkeeper,
      body: {
        itemId: item.id, storeRequestId: storeRequest.id, quantity: 4,
        idempotencyKey: `qa-concurrent-${Date.now()}-${index}`
      }
    })
  ));
  const results = [first, second];
  assert.equal(results.filter((result) => result.response.status === 201).length, 1);
  assert.equal(results.filter((result) => result.response.status === 409).length, 1);
  for (const result of results) if (result.data.id) createdMovementIds.push(result.data.id);
  const [[balance]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [item.id]);
  assert.equal(Number(balance.quantity), 1);
});

test('Approver accounts sign in to the Head of Department portal only', async () => {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: users.legacy.email, password: PASSWORD })
  });
  const result = await response.json();
  assert.equal(response.status, 200, result.message);
  assert.equal(result.user.role, 'approver');
  assert.equal(result.user.portal, 'hod');
  assert.equal(result.user.roleLabel, 'Approver');

  for (const path of ['/portal/hod/summary', '/portal/hod/requisitions', '/messages/conversations']) {
    const data = await request(path, { user: result.user });
    assert.equal(data.response.status, 200, `${path}: ${data.data.message || data.response.statusText}`);
  }
  for (const path of ['/dashboard', '/requisitions', '/purchase-orders', '/store-requests']) {
    assert.equal((await request(path, { user: result.user })).response.status, 403, `${path} must remain restricted.`);
  }
  for (const path of ['/purchase-orders/1/decision', '/store-requests/1/decision']) {
    const denied = await request(path, { method: 'PATCH', user: result.user, body: { decision: 'Approved' } });
    assert.equal(denied.response.status, 403, `${path} must not grant non-department approval rights.`);
  }
});

test('global requisition listings require the Procurement-specific permission', async () => {
  const administratorList = await request('/requisitions', { user: admin });
  const procurementList = await request('/requisitions', { user: users.procurement });
  assert.equal(administratorList.response.status, 200);
  assert.equal(procurementList.response.status, 200);
  assert.equal((await request('/requisitions', { user: users.requesterA })).response.status, 403);
  assert.equal((await request('/requisitions', { user: users.legacy })).response.status, 403);
});

test('Procurement dashboard includes the total user count for its summary cards', async () => {
  const dashboard = await request('/dashboard', { user: users.procurement });
  assert.equal(dashboard.response.status, 200, dashboard.data.message);
  const [[userCount]] = await pool.query('SELECT COUNT(*) AS total FROM users');
  assert.equal(Number(dashboard.data.users.total), Number(userCount.total));
});

test('creating a multi-role account combines its assigned role permissions without a portal choice', async () => {
  const stamp = Date.now();
  const [[pettyCashRole]] = await pool.execute("SELECT id FROM roles WHERE slug = 'petty_cash'");
  const [[paymentPermission]] = await pool.execute("SELECT id FROM permissions WHERE action_slug = 'read_payments'");
  const [existingGrant] = await pool.execute(
    'SELECT 1 FROM role_permissions WHERE role_id = ? AND permission_id = ?',
    [pettyCashRole.id, paymentPermission.id]
  );
  if (!existingGrant.length) {
    await pool.execute(
      'INSERT INTO role_permissions (role_id, permission_id, granted_by) VALUES (?, ?, ?)',
      [pettyCashRole.id, paymentPermission.id, admin.id]
    );
  }
  try {
    const created = await request('/admin/users', {
      method: 'POST',
      user: admin,
      body: {
        name: 'QA Multi Role User',
        email: `qa.multi.role.${stamp}@example.org`,
        password: PASSWORD,
        departmentId: departments.a.id,
        roleSlugs: ['petty_cash', 'procurement']
      }
    });
    assert.equal(created.response.status, 201, created.data.message);
    createdUserIds.push(Number(created.data.id));
    assert.equal(created.data.role, 'petty_cash');
    assert.deepEqual(created.data.roleSlugs, ['petty_cash', 'procurement']);

    const identity = await request('/auth/me', { user: { id: created.data.id } });
    assert.equal(identity.response.status, 200);
    assert.ok(identity.data.user.roles.includes('petty_cash'));
    assert.ok(identity.data.user.roles.includes('procurement'));
    assert.ok(identity.data.user.permissions.some(({ actionSlug }) => actionSlug === 'read_payments'));
    assert.ok(identity.data.user.permissions.some(({ actionSlug }) => actionSlug === 'manage_invoices'));
    assert.equal((await request('/payments/petty-cash/summary', { user: { id: created.data.id } })).response.status, 200);
    assert.equal((await request('/invoices', { user: { id: created.data.id } })).response.status, 200);
  } finally {
    if (!existingGrant.length) {
      await pool.execute(
        'DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?',
        [pettyCashRole.id, paymentPermission.id]
      );
    }
  }
});

test('each multi-role combination can only call its assigned portal APIs', async () => {
  const stamp = Date.now();
  const definitions = [
    { key: 'supervisor', roles: ['supervisor'], departmentId: departments.a.id },
    { key: 'approver', roles: ['approver'], departmentId: departments.a.id },
    { key: 'supervisorApprover', roles: ['supervisor', 'approver'], departmentId: departments.a.id },
    { key: 'requesterSupervisor', roles: ['requestor', 'supervisor'], departmentId: departments.a.id },
    {
      key: 'requesterSupervisorApprover',
      roles: ['requestor', 'supervisor', 'approver'],
      departmentId: departments.a.id
    },
    { key: 'financePettyCash', roles: ['finance', 'petty_cash'], departmentId: null }
  ];
  const accounts = {};
  for (const definition of definitions) {
    accounts[definition.key] = await createMultiRoleUser(
      `QA ${definition.key} portal`,
      `qa.${definition.key}.${stamp}@example.org`,
      definition.roles,
      definition.departmentId
    );
    const identity = await request('/auth/me', { user: accounts[definition.key] });
    assert.equal(identity.response.status, 200, identity.data.message);
    assert.deepEqual([...identity.data.user.roles].sort(), [...definition.roles].sort());
  }

  const portalApis = {
    supervisor: '/portal/supervisor/summary',
    approver: '/portal/hod/summary',
    requestor: '/portal/requester/summary',
    storekeeper: '/portal/stockkeeper/summary',
    finance: '/payments/finance/summary',
    petty_cash: '/payments/petty-cash/summary'
  };
  const expectations = {
    supervisor: ['supervisor'],
    approver: ['approver'],
    supervisorApprover: ['supervisor', 'approver'],
    requesterSupervisor: ['requestor', 'supervisor'],
    requesterSupervisorApprover: ['requestor', 'supervisor', 'approver'],
    financePettyCash: ['finance', 'petty_cash']
  };

  for (const [account, allowedRoles] of Object.entries(expectations)) {
    for (const [role, path] of Object.entries(portalApis)) {
      const result = await request(path, { user: accounts[account] });
      const expected = allowedRoles.includes(role) ? 200 : 403;
      assert.equal(
        result.response.status,
        expected,
        `${account} calling ${path}: ${result.data.message || result.response.statusText}`
      );
    }
    // Combining ordinary roles must never synthesize Administrator access.
    assert.equal(
      (await request('/admin/users', { user: accounts[account] })).response.status,
      403,
      `${account} must not gain Administrator account management`
    );
  }
});

test('adding or removing a role updates access on the next request with the same token', async () => {
  const stamp = Date.now();
  const user = await createMultiRoleUser(
    'QA Role Update',
    `qa.role.update.${stamp}@example.org`,
    ['supervisor', 'approver'],
    departments.a.id
  );
  const [[approverRole]] = await pool.execute("SELECT id FROM roles WHERE slug = 'approver' LIMIT 1");

  assert.equal((await request('/portal/supervisor/summary', { user })).response.status, 200);
  assert.equal((await request('/portal/hod/summary', { user })).response.status, 200);

  await pool.execute('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', [user.id, approverRole.id]);
  const withoutApprover = await request('/auth/me', { user });
  assert.equal(withoutApprover.response.status, 200);
  assert.deepEqual(withoutApprover.data.user.roles, ['supervisor']);
  assert.equal((await request('/portal/hod/summary', { user })).response.status, 403);
  assert.equal((await request('/portal/supervisor/summary', { user })).response.status, 200);

  await addRole(user, 'approver');
  const withApprover = await request('/auth/me', { user });
  assert.equal(withApprover.response.status, 200);
  assert.deepEqual([...withApprover.data.user.roles].sort(), ['approver', 'supervisor']);
  assert.equal((await request('/portal/hod/summary', { user })).response.status, 200);
});

test('Approver is the only department approval role and cannot be used for PO approvals', async () => {
  const [rows] = await pool.execute(
    `SELECT r.slug, r.name, p.action_slug AS actionSlug, rp.granted_by AS grantedBy
       FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE r.slug IN ('approver', 'head_of_department', 'admin', 'procurement')
      ORDER BY r.slug, p.action_slug`
  );
  assert.ok(rows.some((row) => row.slug === 'approver' && row.name === 'Approver'));
  assert.ok(rows.every((row) => row.slug !== 'head_of_department'));
  assert.ok(!rows.some((row) => row.slug === 'approver' && row.actionSlug === 'manage_purchase_orders'));
  assert.ok(!rows.some((row) => row.slug === 'procurement'
    && row.actionSlug === 'review_requisitions' && row.grantedBy === null));

  const [[roleColumn]] = await pool.execute(
    `SELECT COLUMN_TYPE AS columnType FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'`
  );
  assert.ok(!roleColumn.columnType.includes("'head_of_department'"));
});

test('authentication resolves role changes even with an older token', async () => {
  await pool.execute("UPDATE users SET role = 'supervisor' WHERE id = ?", [users.roleChange.id]);
  const { response, data } = await request('/auth/me', { user: users.roleChange });
  assert.equal(response.status, 200);
  assert.equal(data.user.role, 'supervisor');
  assert.equal(data.user.portal, 'supervisor');
  assert.equal(data.user.departmentId, departments.a.id);
});

test('supervisor portal is scoped to the assigned department', async () => {
  const own = await request('/portal/supervisor/summary', { user: users.supervisorA });
  assert.equal(own.response.status, 200, own.data.message);
  assert.equal(own.data.department.id, departments.a.id);
  assert.equal(own.data.department.name, departments.a.name);

  const other = await request(`/portal/department/${departments.b.id}`, { user: users.supervisorA });
  assert.equal(other.response.status, 403);
  assert.match(other.data.message, /assigned Department/i);

  const mismatched = await request(`/portal/department/${departments.a.id}`, { user: users.supervisorB });
  assert.equal(mismatched.response.status, 403);
});

test('supervisor accepted metric includes completed and procurement-review requests', async () => {
  const baseline = await request('/portal/supervisor/summary', { user: users.supervisorA });
  assert.equal(baseline.response.status, 200, baseline.data.message);

  const acceptedStatuses = [
    'Under Procurement Review', 'Procurement Approved', 'Finance Approved',
    'Completed', 'Payment Completed'
  ];
  for (const [index, status] of acceptedStatuses.entries()) {
    const requisition = await createRequisitionInDepartment(
      departments.a.id, users.requesterA.id, `ACCEPTED${index}${Date.now()}`
    );
    await pool.execute('UPDATE requisitions SET status = ? WHERE id = ?', [status, requisition.id]);
  }

  const updated = await request('/portal/supervisor/summary', { user: users.supervisorA });
  assert.equal(updated.response.status, 200, updated.data.message);
  assert.equal(updated.data.stats.approved, baseline.data.stats.approved + acceptedStatuses.length);
});

test('HOD summary counts routed requests, accepted requests and destination totals', async () => {
  const baseline = await request('/portal/hod/summary', { user: users.legacy });
  assert.equal(baseline.response.status, 200, baseline.data.message);
  assert.equal(typeof baseline.data.stats.poApprovals, 'number');

  const routes = [
    { destination: 'Finance', status: 'HOD Approved - Sent to Finance' },
    { destination: 'Procurement', status: 'Completed' }
  ];
  for (const [index, route] of routes.entries()) {
    const requisition = await createRequisitionInDepartment(
      departments.a.id, users.requesterA.id, `HODMETRIC${index}${Date.now()}`
    );
    await pool.execute(
      `UPDATE requisitions
          SET status = ?, hod_destination = ?, hod_id = ?, forwarded_to_hod_at = NOW()
        WHERE id = ?`,
      [route.status, route.destination, users.legacy.id, requisition.id]
    );
  }

  const updated = await request('/portal/hod/summary', { user: users.legacy });
  assert.equal(updated.response.status, 200, updated.data.message);
  assert.equal(updated.data.stats.total, baseline.data.stats.total + routes.length);
  assert.equal(updated.data.stats.acceptedCompleted, baseline.data.stats.acceptedCompleted + routes.length);
  assert.equal(updated.data.stats.sentToFinance, baseline.data.stats.sentToFinance + 1);
  assert.equal(updated.data.stats.sentToProcurement, baseline.data.stats.sentToProcurement + 1);
});

test('requester cannot enter supervisor or administrator areas', async () => {
  assert.equal((await request('/portal/supervisor/summary', { user: users.requesterA })).response.status, 403);
  assert.equal((await request('/admin/users', { user: users.requesterA })).response.status, 403);
  assert.equal((await request('/requisitions', { user: users.requesterA })).response.status, 403);
  const own = await request('/portal/requester/summary', { user: users.requesterA });
  assert.equal(own.response.status, 200, own.data.message);
  assert.equal(own.data.department.id, departments.a.id);
});

test('supervisor cannot access administrator APIs', async () => {
  assert.equal((await request('/admin/users', { user: users.supervisorA })).response.status, 403);
  assert.equal((await request('/dashboard', { user: users.supervisorA })).response.status, 403);
});

test('administrator keeps system-wide management access', async () => {
  const { response, data } = await request('/admin/users', { user: admin });
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(data.users));
});

test('administrator can manage roles and permissions which apply on the next request', async () => {
  const [roleResult, permissionResult] = await Promise.all([
    request('/admin/rbac/roles', { user: admin }),
    request('/admin/rbac/permissions', { user: admin })
  ]);
  assert.equal(roleResult.response.status, 200);
  assert.equal(permissionResult.response.status, 200);
  assert.equal(roleResult.data.roles.some(({ slug }) => ['alumni', 'counselor'].includes(slug)), false);
  const testPermissionSlug = `test_permission_${Date.now()}`;
  const testRoleName = `RBAC Test Role ${Date.now()}`;
  const testRoleSlug = testRoleName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  let createdPermission;
  let createdRole;
  try {
    const created = await request('/admin/rbac/permissions', {
      method: 'POST', user: admin,
      body: {
        actionSlug: testPermissionSlug, action: 'read', subject: 'TestRecord',
        ownUserOnly: false, description: 'RBAC integration test permission'
      }
    });
    assert.equal(created.response.status, 201, created.data.message);
    createdPermission = created.data;

    const newRole = await request('/admin/rbac/roles', {
      method: 'POST', user: admin,
      body: {
        name: testRoleName,
        description: 'Temporary integration test role',
        permissionSlugs: [testPermissionSlug, 'manage_settings']
      }
    });
    assert.equal(newRole.response.status, 201, newRole.data.message);
    createdRole = newRole.data;
    assert.equal(createdRole.slug, testRoleSlug);
    assert.deepEqual(
      [...createdRole.permissionSlugs].sort(),
      [testPermissionSlug, 'manage_settings'].sort()
    );

    const assignedToRole = await request(`/admin/rbac/roles/${testRoleSlug}/permissions`, {
      method: 'PUT', user: admin,
      body: { permissionSlugs: [testPermissionSlug, 'manage_settings'] }
    });
    assert.equal(assignedToRole.response.status, 200, assignedToRole.data.message);

    const assignedToUser = await request(`/admin/rbac/users/${users.procurement.id}/roles`, {
      method: 'PUT', user: admin,
      body: { roleSlugs: ['procurement', testRoleSlug] }
    });
    assert.equal(assignedToUser.response.status, 200, assignedToUser.data.message);
    const refreshed = await request('/auth/me', { user: users.procurement });
    assert.equal(refreshed.response.status, 200);
    assert.ok(refreshed.data.user.roles.includes(testRoleSlug));
    assert.ok(refreshed.data.user.roles.includes('procurement'));
    assert.equal(refreshed.data.user.permissions.some((permission) => permission.actionSlug === testPermissionSlug), true);
    assert.equal((await request('/admin/settings', { user: users.procurement })).response.status, 200);

    const onlyCustomRole = await request(`/admin/rbac/users/${users.procurement.id}/roles`, {
      method: 'PUT', user: admin,
      body: { roleSlugs: [testRoleSlug] }
    });
    assert.equal(onlyCustomRole.response.status, 200, onlyCustomRole.data.message);
    const roleRemoved = await request('/auth/me', { user: users.procurement });
    assert.ok(roleRemoved.data.user.roles.includes(testRoleSlug));
    assert.equal(roleRemoved.data.user.roles.includes('procurement'), false);
    assert.equal((await request('/admin/settings', { user: users.procurement })).response.status, 200);
    assert.equal((await request('/procurement/departments', { user: users.procurement })).response.status, 403);

    const updated = await request(`/admin/rbac/permissions/${createdPermission.id}`, {
      method: 'PATCH', user: admin,
      body: { action: 'update', subject: 'TestRecord', ownUserOnly: true }
    });
    assert.equal(updated.response.status, 200, updated.data.message);
    const updatedAuth = await request('/auth/me', { user: users.procurement });
    const effectivePermission = updatedAuth.data.user.permissions.find((permission) => permission.actionSlug === testPermissionSlug);
    assert.equal(effectivePermission.action, 'update');
    assert.equal(effectivePermission.ownUserOnly, true);

    // A permission can be granted directly to a user even when none of their
    // roles provides it, and removing the direct grant revokes it again.
    const directGrant = await request(`/admin/rbac/users/${users.roleChange.id}/permissions`, {
      method: 'PUT', user: admin, body: { permissionSlugs: [testPermissionSlug] }
    });
    assert.equal(directGrant.response.status, 200, directGrant.data.message);
    const directAuth = await request('/auth/me', { user: users.roleChange });
    assert.deepEqual(directAuth.data.user.directPermissionSlugs, [testPermissionSlug]);
    assert.equal(directAuth.data.user.permissions.some(
      (permission) => permission.actionSlug === testPermissionSlug
    ), true);
    const listedUsers = await request('/admin/users', { user: admin });
    const listedRoleChange = listedUsers.data.users.find((person) => person.id === users.roleChange.id);
    assert.deepEqual(listedRoleChange.permissionSlugs, [testPermissionSlug]);
    const invalidDirectGrant = await request(`/admin/rbac/users/${users.roleChange.id}/permissions`, {
      method: 'PUT', user: admin, body: { permissionSlugs: ['does_not_exist'] }
    });
    assert.equal(invalidDirectGrant.response.status, 400);
    const directCleared = await request(`/admin/rbac/users/${users.roleChange.id}/permissions`, {
      method: 'PUT', user: admin, body: { permissionSlugs: [] }
    });
    assert.equal(directCleared.response.status, 200, directCleared.data.message);
    const clearedAuth = await request('/auth/me', { user: users.roleChange });
    assert.deepEqual(clearedAuth.data.user.directPermissionSlugs, []);
    assert.equal(clearedAuth.data.user.permissions.some(
      (permission) => permission.actionSlug === testPermissionSlug
    ), false);

    await request(`/admin/rbac/roles/${testRoleSlug}/permissions`, {
      method: 'PUT', user: admin, body: { permissionSlugs: [testPermissionSlug] }
    });
    assert.equal((await request('/admin/settings', { user: users.procurement })).response.status, 403);

    const deleted = await request(`/admin/rbac/permissions/${createdPermission.id}`, {
      method: 'DELETE', user: admin
    });
    assert.equal(deleted.response.status, 200, deleted.data.message);
    createdPermission = null;
  } finally {
    await request(`/admin/rbac/users/${users.procurement.id}/roles`, {
      method: 'PUT', user: admin, body: { roleSlugs: ['procurement'] }
    });
    await request(`/admin/rbac/users/${users.roleChange.id}/permissions`, {
      method: 'PUT', user: admin, body: { permissionSlugs: [] }
    });
    if (createdPermission) {
      await request(`/admin/rbac/permissions/${createdPermission.id}`, { method: 'DELETE', user: admin });
    }
    if (createdRole) await pool.execute('DELETE FROM roles WHERE slug = ?', [testRoleSlug]);
  }
});

test('assignable roles returns every role and multi-role assignments survive create and edit', async () => {
  const listed = await request('/admin/users/assignable-roles', { user: admin });
  assert.equal(listed.response.status, 200, listed.data.message);
  const slugs = listed.data.roles.map((role) => role.slug);
  for (const slug of [
    'requestor', 'supervisor', 'approver', 'finance', 'petty_cash',
    'procurement', 'storekeeper', 'committee', 'auditor', 'admin'
  ]) {
    assert.ok(slugs.includes(slug), `assignable roles must include ${slug}`);
  }
  const [[roleCount]] = await pool.execute('SELECT COUNT(*) AS total FROM roles');
  assert.equal(listed.data.roles.length, Number(roleCount.total), 'every database role must be returned');

  const email = `qa.multi.role.${Date.now()}@example.org`;
  const created = await request('/admin/users', {
    method: 'POST', user: admin,
    body: {
      name: 'QA Multi Role', email, password: PASSWORD,
      departmentId: departments.a.id, roleSlugs: ['requestor', 'storekeeper']
    }
  });
  assert.equal(created.response.status, 201, created.data.message);
  createdUserIds.push(created.data.id);
  assert.deepEqual([...created.data.roleSlugs].sort(), ['requestor', 'storekeeper']);

  const edited = await request(`/admin/users/${created.data.id}`, {
    method: 'PATCH', user: admin,
    body: { roleSlugs: ['requestor', 'storekeeper', 'committee'] }
  });
  assert.equal(edited.response.status, 200, edited.data.message);
  assert.deepEqual(
    [...edited.data.roleSlugs].sort(),
    ['committee', 'requestor', 'storekeeper']
  );

  const reopened = await request('/admin/users', { user: admin });
  const saved = reopened.data.users.find((user) => user.id === created.data.id);
  assert.deepEqual(
    [...saved.roleSlugs].sort(),
    ['committee', 'requestor', 'storekeeper']
  );

  const denied = await request('/admin/users/assignable-roles', { user: users.requesterA });
  assert.equal(denied.response.status, 403);
});

test('administrator settings are validated, persisted and restricted', async () => {
  const denied = await request('/admin/settings', { user: users.procurement });
  assert.equal(denied.response.status, 403);

  const initial = await request('/admin/settings', { user: admin });
  assert.equal(initial.response.status, 200);
  assert.equal(initial.data.settings.system_name, 'Procurement Management System');

  const saved = await request('/admin/settings', {
    method: 'PUT', user: admin,
    body: { settings: { system_name: 'Hope Haven Procurement', table_page_size: 25 } }
  });
  assert.equal(saved.response.status, 200);

  const reloaded = await request('/admin/settings', { user: admin });
  assert.equal(reloaded.data.settings.system_name, 'Hope Haven Procurement');
  assert.equal(reloaded.data.settings.table_page_size, 25);

  const invalid = await request('/admin/settings', {
    method: 'PUT', user: admin,
    body: { settings: { table_page_size: 7 } }
  });
  assert.equal(invalid.response.status, 400);

  await request('/admin/settings/reset', {
    method: 'POST', user: admin,
    body: { keys: ['system_name', 'table_page_size'] }
  });
});

test('requisition validation returns a client error for an empty request', async () => {
  const { response, data } = await request('/requisitions', { method: 'POST', user: admin, body: {} });
  assert.equal(response.status, 400);
  assert.match(data.message, /item/i);
});

test('requester submits a request routed only to the assigned Department Supervisor', async () => {
  const attachmentData = Buffer.from('QA attachment contents').toString('base64');
  const created = await submitRequest(users.requesterA, 'A', {
    attachments: [{ fileName: 'notes.txt', mimeType: 'text/plain', data: attachmentData }],
    destination: 'Finance',
    directDestination: 'Petty Cash'
  });
  assert.equal(created.response.status, 201, created.data.message);
  assert.equal(created.data.status, 'Pending Supervisor Review');
  const requisitionId = created.data.id;
  const financeNote = 'Private finance review note for QA.';
  await pool.execute('UPDATE requisitions SET finance_notes = ? WHERE id = ?', [financeNote, requisitionId]);

  const own = await request(`/portal/requester/requisitions/${requisitionId}`, { user: users.requesterA });
  assert.equal(own.response.status, 200, own.data.message);
  assert.equal(own.data.requisition.items.length, 1);
  assert.equal(own.data.requisition.attachmentCount, 1);
  assert.equal(Number(own.data.requisition.supervisorId), users.supervisorA.id);
  assert.notEqual(own.data.requisition.routingDestination, 'Finance');
  assert.equal(own.data.requisition.routing, null);
  assert.equal(Object.prototype.hasOwnProperty.call(own.data.requisition, 'total'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(own.data.requisition.items[0], 'estimatedUnitCost'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(own.data.requisition, 'financeNotes'), false);
  assert.equal(JSON.stringify(own.data.requisition).includes(financeNote), false);
  const [[storedItem]] = await pool.execute(
    'SELECT estimated_unit_cost AS estimatedUnitCost FROM requisition_items WHERE requisition_id = ?',
    [requisitionId]
  );
  assert.equal(Number(storedItem.estimatedUnitCost), 0);

  const supervisorA = await request('/portal/supervisor/requisitions', { user: users.supervisorA });
  assert.equal(supervisorA.response.status, 200);
  assert.ok(supervisorA.data.requisitions.some((row) => row.id === requisitionId));

  const supervisorB = await request('/portal/supervisor/requisitions', { user: users.supervisorB });
  assert.equal(supervisorB.response.status, 200);
  assert.ok(!supervisorB.data.requisitions.some((row) => row.id === requisitionId));

  const otherRequester = await request(`/portal/requester/requisitions/${requisitionId}`, { user: users.requesterB });
  assert.equal(otherRequester.response.status, 404);
  const otherRequesterList = await request('/portal/requester/requisitions?limit=100', { user: users.requesterB });
  assert.equal(otherRequesterList.response.status, 200, otherRequesterList.data.message);
  assert.ok(!otherRequesterList.data.requisitions.some((row) => Number(row.id) === requisitionId));

  const attachmentId = own.data.requisition.attachments[0].id;
  const download = await fetch(`${baseUrl}/portal/requisitions/${requisitionId}/attachments/${attachmentId}`, {
    headers: { Authorization: `Bearer ${tokenFor(users.requesterA)}`, Connection: 'close' }
  });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'QA attachment contents');
  const otherRequesterDownload = await fetch(`${baseUrl}/portal/requisitions/${requisitionId}/attachments/${attachmentId}`, {
    headers: { Authorization: `Bearer ${tokenFor(users.requesterB)}`, Connection: 'close' }
  });
  assert.equal(otherRequesterDownload.status, 404);
});

test('notification creation is scoped to the authenticated Requester', async () => {
  const created = await request('/notifications', {
    method: 'POST',
    user: users.requesterA,
    body: {
      title: 'QA self-service notification',
      body: 'This notification must belong only to the signed-in user.',
      userId: users.requesterB.id
    }
  });
  assert.equal(created.response.status, 201, created.data.message);
  createdNotificationIds.push(created.data.notification.id);

  const [[stored]] = await pool.execute(
    'SELECT user_id AS userId FROM notifications WHERE id = ?',
    [created.data.notification.id]
  );
  assert.equal(Number(stored.userId), users.requesterA.id);
  const recipient = await request('/notifications', { user: users.requesterA });
  assert.ok(recipient.data.notifications.some((notice) => notice.id === created.data.notification.id));
  const otherRequester = await request('/notifications', { user: users.requesterB });
  assert.ok(!otherRequester.data.notifications.some((notice) => notice.id === created.data.notification.id));

  const forbiddenDismiss = await request(`/notifications/${created.data.notification.id}`, {
    method: 'DELETE', user: users.requesterB
  });
  assert.equal(forbiddenDismiss.response.status, 404);
  const dismissed = await request(`/notifications/${created.data.notification.id}`, {
    method: 'DELETE', user: users.requesterA
  });
  assert.equal(dismissed.response.status, 200, dismissed.data.message);
});

test('requisition location and item remarks persist through portal and Procurement views', async () => {
  const location = 'Ward 3 - Main Store';
  const remarks = 'Deliver through the side entrance.';
  const created = await submitRequest(users.requesterA, 'FIELDS', {
    location,
    items: [{
      itemName: 'QA field item', description: 'Field test', quantity: 3,
      unit: 'box', estimatedUnitCost: 12, remarks
    }]
  });
  assert.equal(created.response.status, 201, created.data.message);
  const id = created.data.id;

  const list = await request('/portal/requester/requisitions?limit=100', { user: users.requesterA });
  assert.equal(list.response.status, 200, list.data.message);
  const listed = list.data.requisitions.find((row) => Number(row.id) === id);
  assert.ok(listed, 'the request must appear in the requester list');
  assert.equal(listed.location, location);

  const detail = await request(`/portal/requester/requisitions/${id}`, { user: users.requesterA });
  assert.equal(detail.response.status, 200, detail.data.message);
  assert.equal(detail.data.requisition.location, location);
  assert.equal(detail.data.requisition.items[0].remarks, remarks);

  const decided = await request(`/portal/supervisor/requisitions/${id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Approve' }
  });
  assert.equal(decided.response.status, 200, decided.data.message);
  assert.equal(decided.data.status, 'Approved by Supervisor');
  const forwarded = await request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST', user: users.supervisorA, body: { destination: 'Procurement' }
  });
  assert.equal(forwarded.response.status, 200, forwarded.data.message);
  assert.ok(forwarded.data.forwardedBySupervisor);

  const receivedList = await request('/procurement/received-requests?limit=100', { user: users.procurement });
  assert.equal(receivedList.response.status, 200, receivedList.data.message);
  const receivedRow = receivedList.data.requisitions.find((row) => Number(row.id) === id);
  assert.ok(receivedRow, 'the forwarded request must appear in the Procurement queue');
  assert.equal(receivedRow.location, location);

  const receivedDetail = await request(`/procurement/received-requests/${id}`, { user: users.procurement });
  assert.equal(receivedDetail.response.status, 200, receivedDetail.data.message);
  assert.equal(receivedDetail.data.requisition.location, location);
  assert.equal(receivedDetail.data.requisition.items[0].remarks, remarks);
});

test('submitting a requisition without a location is rejected', async () => {
  const missing = await submitRequest(users.requesterA, 'NOLOCATION', { location: '' });
  assert.equal(missing.response.status, 400);
  assert.match(missing.data.message, /location/i);
});

test('draft and pending requests are corrected in place with revision history', async () => {
  const draft = await request('/portal/requester/requisitions', {
    method: 'POST', user: users.requesterA,
    body: {
      title: 'QA draft before edit', location: 'Old store',
      justification: 'Old purpose', budgetCode: 'QA-DRAFT-EDIT', action: 'draft',
      requestType: 'GOODS',
      items: [{
        itemName: 'Old item', description: 'Old detail', quantity: 1,
        unit: 'unit', estimatedUnitCost: 10, remarks: 'old remark'
      }]
    }
  });
  assert.equal(draft.response.status, 201, draft.data.message);
  const id = draft.data.id;
  createdRequisitionIds.push(id);

  const before = await request(`/portal/requester/requisitions/${id}`, { user: users.requesterA });
  assert.equal(before.response.status, 200, before.data.message);
  const originalItemId = before.data.requisition.items[0].id;
  const originalActivityCount = before.data.requisition.activity.length;

  const patch = await request(`/portal/requester/requisitions/${id}`, {
    method: 'PATCH', user: users.requesterA,
    body: {
      title: 'QA draft after edit', location: 'New store', justification: 'New purpose',
      budgetCode: 'QA-DRAFT-EDIT-2', priority: 'Urgent',
      items: [
        {
          id: originalItemId, itemName: 'Updated item', description: 'Updated detail',
          quantity: 2, unit: 'carton', estimatedUnitCost: 15, remarks: 'updated remark'
        },
        {
          itemName: 'Added item', quantity: 4, unit: 'each',
          estimatedUnitCost: 5, remarks: 'added remark'
        }
      ]
    }
  });
  assert.equal(patch.response.status, 200, patch.data.message);
  assert.equal(patch.data.reference, draft.data.reference);
  assert.equal(patch.data.status, 'Draft');
  assert.equal(patch.data.revision, 1);
  assert.equal(patch.data.requisition.title, 'QA draft after edit');
  assert.equal(patch.data.requisition.location, 'New store');
  assert.equal(patch.data.requisition.items.length, 2);
  const kept = patch.data.requisition.items.find((item) => Number(item.id) === Number(originalItemId));
  assert.ok(kept, 'the existing item should be updated by id');
  assert.equal(kept.itemName, 'Updated item');
  assert.equal(kept.remarks, 'updated remark');
  const added = patch.data.requisition.items.find((item) => item.itemName === 'Added item');
  assert.ok(added?.id, 'a new item should be inserted');
  assert.equal(patch.data.requisition.activity.length, originalActivityCount + 1);
  assert.equal(patch.data.requisition.activity[0].action, 'requisition_edited');
  assert.equal(patch.data.requisition.activity[0].details.revision, 1);

  const pruned = await request(`/portal/requester/requisitions/${id}`, {
    method: 'PATCH', user: users.requesterA,
    body: {
      title: 'QA draft after edit', location: 'New store', justification: 'New purpose',
      budgetCode: 'QA-DRAFT-EDIT-2', priority: 'Urgent',
      items: [{
        id: added.id, itemName: 'Added item', quantity: 6, unit: 'each',
        estimatedUnitCost: 5, remarks: 'added remark'
      }]
    }
  });
  assert.equal(pruned.response.status, 200, pruned.data.message);
  assert.equal(pruned.data.revision, 2);
  assert.deepEqual(pruned.data.requisition.items.map((item) => Number(item.id)), [Number(added.id)]);
  assert.equal(pruned.data.requisition.activity.length, originalActivityCount + 2);

  const wrongOwner = await request(`/portal/requester/requisitions/${id}`, {
    method: 'PATCH', user: users.requesterB, body: { items: [{ itemName: 'Hijack', quantity: 1, estimatedUnitCost: 1 }] }
  });
  assert.equal(wrongOwner.response.status, 403);
  assert.match(wrongOwner.data.message, /Only the requester who created this request may edit it/);

  const submitted = await request(`/portal/requester/requisitions/${id}/submit`, {
    method: 'POST', user: users.requesterA, body: {}
  });
  assert.equal(submitted.response.status, 200, submitted.data.message);
  assert.equal(submitted.data.status, 'Pending Supervisor Approval');

  const afterSubmit = await request(`/portal/requester/requisitions/${id}`, {
    method: 'PATCH', user: users.requesterA,
    body: { items: [{ itemName: 'Corrected while pending', quantity: 1, estimatedUnitCost: 1 }] }
  });
  assert.equal(afterSubmit.response.status, 200, afterSubmit.data.message);
  assert.equal(afterSubmit.data.status, 'Pending Supervisor Approval');
  assert.equal(afterSubmit.data.revision, 3);
  assert.equal(afterSubmit.data.requisition.items[0].itemName, 'Corrected while pending');
});

test('supervisor approval requires an explicit Procurement forwarding decision', async () => {
  const attachmentData = Buffer.from('Forwarded supporting document').toString('base64');
  const created = await submitRequest(users.requesterA, 'FORWARD', {
    attachments: [{ fileName: 'forwarded.txt', mimeType: 'text/plain', data: attachmentData }]
  });
  assert.equal(created.response.status, 201, created.data.message);
  const id = created.data.id;

  // A Requester can never call the forwarding endpoint, even by guessing the URL.
  const directForward = await request(`/portal/supervisor/requisitions/${id}/forward`, {
    method: 'POST', user: users.requesterA, body: {}
  });
  assert.equal(directForward.response.status, 403);

  const approvalSignature = await imageSignature();
  const decided = await request(`/portal/supervisor/requisitions/${id}/decision`, {
    method: 'POST', user: users.supervisorA,
    body: { decision: 'Approve', signature: approvalSignature }
  });
  assert.equal(decided.response.status, 200, decided.data.message);
  assert.equal(decided.data.status, 'Approved by Supervisor');
  assert.equal(decided.data.forwardedAt, null, 'approval alone must not route the request');

  const approvalDetail = await request(`/portal/requester/requisitions/${id}`, { user: users.requesterA });
  assert.equal(approvalDetail.data.requisition.status, 'Approved by Supervisor');
  assert.ok(approvalDetail.data.requisition.activity.some((entry) => entry.action === 'approved_by_supervisor'));
  assert.ok(!approvalDetail.data.requisition.activity.some((entry) => entry.action === 'forwarded_to_procurement'));

  const [suppliers] = await pool.execute("SELECT id FROM suppliers WHERE status = 'Active' ORDER BY id LIMIT 2");
  assert.equal(suppliers.length, 2);

  const forwarded = await request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST', user: users.supervisorA,
    body: { destination: 'Procurement', comments: 'Approved for purchasing' }
  });
  assert.equal(forwarded.response.status, 200, forwarded.data.message);
  assert.equal(forwarded.data.status, 'Forwarded to Procurement');
  assert.ok(forwarded.data.forwardedBySupervisor);

  // A Supervisor from a different Department cannot touch this request.
  const wrongDepartment = await request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST', user: users.supervisorB, body: { destination: 'Procurement' }
  });
  assert.equal(wrongDepartment.response.status, 404);

  // A repeated route attempt must still be rejected.
  const duplicate = await request(`/portal/supervisor/requisitions/${id}/route`, {
    method: 'POST', user: users.supervisorA, body: { destination: 'Procurement' }
  });
  assert.equal(duplicate.response.status, 409);

  const received = await request('/procurement/received-requests', { user: users.procurement });
  assert.equal(received.response.status, 200, received.data.message);
  const row = received.data.requisitions.find((entry) => entry.id === id);
  assert.ok(row, 'forwarded request must appear in the Procurement received queue');
  assert.equal(row.reference, created.data.reference);
  assert.equal(row.department, departments.a.name);
  assert.equal(row.requester, users.requesterA.name);
  assert.equal(row.supervisorName, users.supervisorA.name);
  assert.equal(row.supervisorDecision, 'Approved');
  assert.equal(row.attachmentCount, 1);
  assert.ok(row.forwardedAt);

  const receivedDetail = await request(`/procurement/received-requests/${id}`, { user: users.procurement });
  assert.equal(receivedDetail.response.status, 200, receivedDetail.data.message);
  const document = receivedDetail.data.requisition;
  assert.equal(document.items.length, 1);
  assert.equal(document.items[0].itemName, `QA item FORWARD`);
  assert.equal(document.attachments.length, 1);
  assert.equal(document.financials.subtotal, 50);
  assert.equal(document.financials.grandTotal, 50);
  assert.ok(document.activity.some((entry) => entry.action === 'created'));
  assert.ok(document.activity.some((entry) => entry.action === 'submitted'));
  assert.ok(document.activity.some((entry) => entry.action === 'approved_by_supervisor'));
  assert.ok(document.activity.some((entry) => entry.action === 'forwarded_to_procurement'));
  assert.ok(document.activity.some((entry) => entry.action === 'received_by_procurement'));
  assert.match(document.supervisorSignature, /^data:image\/webp;base64,/);

  const attachmentId = document.attachments[0].id;
  const download = await fetch(`${baseUrl}/procurement/received-requests/${id}/attachments/${attachmentId}`, {
    headers: { Authorization: `Bearer ${tokenFor(users.procurement)}`, Connection: 'close' }
  });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'Forwarded supporting document');

  const requesterNotice = await request('/notifications', { user: users.requesterA });
  assert.ok(requesterNotice.data.notifications.some((notice) => notice.title === 'Request forwarded to Procurement'));
  const procurementNotice = await request('/notifications', { user: users.procurement });
  assert.ok(procurementNotice.data.notifications.some((notice) =>
    notice.title === 'Department request forwarded to Procurement' && notice.link.includes(`request=${id}`)));

  const adminQueue = await request('/requisitions', { user: admin });
  const queued = adminQueue.data.requisitions.find((entry) => entry.id === id);
  assert.ok(queued, 'forwarded request must remain in the existing admin queue');
  assert.equal(queued.supervisorDecision, 'Approved');
  assert.equal(queued.supervisorName, users.supervisorA.name);
  assert.equal(queued.reference, created.data.reference);

  const rfq = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: { requisitionId: id, supplierIds: suppliers.map((row) => row.id) }
  });
  assert.equal(rfq.response.status, 201, rfq.data.message);
  createdRfqIds.push(rfq.data.id);
  const afterRfq = await request('/requisitions', { user: admin });
  assert.equal(afterRfq.data.requisitions.find((row) => row.id === id).status, 'Under Procurement Review');
});

test('supervisor rejection records the reason and notifies the requester', async () => {
  const created = await submitRequest(users.requesterA, 'REJECT');
  const id = created.data.id;
  const reason = 'Budget code does not match the approved allocation.';
  const decided = await request(`/portal/supervisor/requisitions/${id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Reject', reason }
  });
  assert.equal(decided.response.status, 200, decided.data.message);
  assert.equal(decided.data.status, 'Rejected by Supervisor');

  const detail = await request(`/portal/requester/requisitions/${id}`, { user: users.requesterA });
  assert.equal(detail.data.requisition.supervisorNotes, reason);
  assert.equal(detail.data.requisition.supervisorDecision, 'Rejected');

  const notices = await request('/notifications', { user: users.requesterA });
  assert.ok(notices.data.notifications.some((notice) => notice.title.includes('rejected') && notice.body.includes(reason)));
});

test('exports are scoped by portal role and require authentication', async () => {
  const adminExports = await request('/exports/available', { user: admin });
  assert.equal(adminExports.response.status, 200);
  const adminKeys = adminExports.data.exports.map((item) => item.key);
  assert.ok(adminKeys.includes('requisitions'));
  assert.ok(adminKeys.includes('auditLogs'));
  assert.ok(!adminKeys.includes('portalRequisitions'), 'Administrators use the global requisitions export instead.');

  const supervisorExports = await request('/exports/available', { user: users.supervisorA });
  assert.deepEqual(
    supervisorExports.data.exports.map((item) => item.key).sort(),
    ['portalRequisitions', 'supervisorRequesters', 'supervisorStock']
  );
  const requesterExports = await request('/exports/available', { user: users.requesterA });
  assert.deepEqual(requesterExports.data.exports.map((item) => item.key), ['portalRequisitions']);
  const procurementExports = await request('/exports/available', { user: users.procurement });
  const procurementKeys = procurementExports.data.exports.map((item) => item.key);
  assert.ok(procurementKeys.includes('receivedRequests'));
  assert.ok(!procurementKeys.includes('portalRequisitions'));

  const anonymous = await request('/exports/available');
  assert.equal(anonymous.response.status, 401);

  for (const format of ['pdf', 'xlsx']) {
    const report = await binaryRequest(`/exports/requisitions/${format}`, admin);
    assert.equal(report.response.status, 200, `${format} report`);
    assert.match(report.response.headers.get('content-disposition') || '', /attachment; filename=/);
    if (format === 'pdf') assert.equal(report.buffer.subarray(0, 5).toString(), '%PDF-');
    if (format === 'xlsx') assert.equal(report.buffer.subarray(0, 2).toString(), 'PK');
  }
  assert.equal((await request('/exports/requisitions/csv', { user: admin })).response.status, 400);
});

test('bin card exports isolate the selected item and keep transactions in date order', async () => {
  const itemA = await createInventoryItem('Export bin card item A', 10);
  const itemB = await createInventoryItem('Export bin card item B', 7);
  const movementA = await createMovementInDepartment(itemA.id, departments.a.id, 'BCA');
  const movementB = await createMovementInDepartment(itemB.id, departments.a.id, 'BCB');

  const report = await request(`/exports/stockkeeperBinCard/rows?itemId=${itemA.id}`, { user: admin });
  assert.equal(report.response.status, 200);
  const rows = JSON.stringify(report.data.rows);
  assert.ok(rows.includes(movementA.reference));
  assert.ok(!rows.includes(movementB.reference));
  assert.equal(report.data.rows.filter((row) => row.Reference === 'Opening balance').length, 1);
  assert.ok(Object.keys(report.data.rows[0]).includes('Item code'));
  assert.ok(!rows.includes('sortOrder'));
});

test('admin report downloads use genuine PDF and Excel formats with authorized print rows', async () => {
  const rows = await request('/exports/inventory/rows', { user: admin });
  assert.equal(rows.response.status, 200);
  assert.ok(Array.isArray(rows.data.rows));
  const xlsx = await binaryRequest('/exports/inventory/xlsx', admin);
  assert.equal(xlsx.response.status, 200);
  assert.equal(xlsx.buffer.subarray(0, 2).toString(), 'PK');

  const pdf = await binaryRequest('/exports/inventory/pdf', admin);
  assert.equal(pdf.response.status, 200);
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await request('/exports/inventory/rows', { user: users.requesterA })).response.status, 403);
});

test('portal requisition exports only return rows the user can see', async () => {
  const createdA = await submitRequest(users.requesterA, 'EXPORT-A');
  const createdB = await submitRequest(users.requesterB, 'EXPORT-B');
  assert.equal(createdA.response.status, 201);
  assert.equal(createdB.response.status, 201);
  const [[rowA]] = await pool.execute('SELECT reference FROM requisitions WHERE id = ?', [createdA.data.id]);
  const [[rowB]] = await pool.execute('SELECT reference FROM requisitions WHERE id = ?', [createdB.data.id]);

  for (const [label, user, included, excluded] of [
    ['requester A', users.requesterA, rowA.reference, rowB.reference],
    ['supervisor A', users.supervisorA, rowA.reference, rowB.reference],
    ['requester B', users.requesterB, rowB.reference, rowA.reference],
    ['supervisor B', users.supervisorB, rowB.reference, rowA.reference]
  ]) {
    const result = await request('/exports/portalRequisitions/rows', { user });
    assert.equal(result.response.status, 200, label);
    const text = JSON.stringify(result.data.rows);
    assert.ok(text.includes(included), `${label} should see ${included}`);
    assert.ok(!text.includes(excluded), `${label} should not see ${excluded}`);
  }

  const invalid = await request('/exports/portalRequisitions/rows?from=2026-02-01&to=2026-01-01', { user: users.requesterA });
  assert.equal(invalid.response.status, 400);
});

test('portal exports apply the same search and status filters as the list', async () => {
  const created = await submitRequest(users.requesterA, 'FILTER-PARITY', {
    title: 'Lenovo laptop request',
    items: [{
      itemName: 'Lenovo laptop', description: '16GB RAM 512GB SSD',
      quantity: 1, unit: 'unit', estimatedUnitCost: 1200
    }]
  });
  assert.equal(created.response.status, 201, created.data.message);
  const [[row]] = await pool.execute('SELECT reference FROM requisitions WHERE id = ?', [created.data.id]);

  const search = encodeURIComponent('16GB RAM');
  const list = await request(`/portal/requester/requisitions?search=${search}&limit=100`, { user: users.requesterA });
  assert.equal(list.response.status, 200);
  assert.ok(list.data.requisitions.some((item) => item.reference === row.reference), 'list should match an item description');

  const searchedRows = await request(`/exports/portalRequisitions/rows?search=${search}`, { user: users.requesterA });
  assert.equal(searchedRows.response.status, 200);
  assert.ok(JSON.stringify(searchedRows.data.rows).includes(row.reference), 'print data should match the same item description');

  const noMatches = await request(`/exports/portalRequisitions/rows?search=${encodeURIComponent('ZZ-NO-SUCH-ITEM')}`, { user: users.requesterA });
  assert.equal(noMatches.response.status, 200);
  assert.deepEqual(noMatches.data.rows, []);

  const decided = await request(`/portal/supervisor/requisitions/${created.data.id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Approve', reason: '' }
  });
  assert.equal(decided.response.status, 200, decided.data.message);

  const group = encodeURIComponent('Approved by Supervisor,Forwarded to Procurement');
  const groupedList = await request(`/portal/requester/requisitions?status=${group}&limit=100`, { user: users.requesterA });
  assert.ok(groupedList.data.requisitions.some((item) => item.reference === row.reference));
  const groupedRows = await request(`/exports/portalRequisitions/rows?status=${group}`, { user: users.requesterA });
  assert.equal(groupedRows.response.status, 200);
  assert.ok(JSON.stringify(groupedRows.data.rows).includes(row.reference), 'print data should support comma-separated statuses');

  const aliasRows = await request('/exports/portalRequisitions/rows?status=approved', { user: users.requesterA });
  assert.ok(JSON.stringify(aliasRows.data.rows).includes(row.reference), 'print data should normalize status aliases');
});

test('record exports are role-scoped and render the requested formats', async () => {
  const created = await submitRequest(users.requesterA, 'EXPORT-RECORD');
  assert.equal(created.response.status, 201);
  const path = `/exports/record/requisition/${created.data.id}`;

  const forbiddenRequester = await binaryRequest(`${path}/pdf`, users.requesterB);
  assert.equal(forbiddenRequester.response.status, 403);
  const forbiddenSupervisor = await binaryRequest(`${path}/pdf`, users.supervisorB);
  assert.equal(forbiddenSupervisor.response.status, 403);

  const pdf = await binaryRequest(`${path}/pdf`, users.requesterA);
  assert.equal(pdf.response.status, 200);
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
  const xlsx = await binaryRequest(`${path}/xlsx`, users.supervisorA);
  assert.equal(xlsx.response.status, 200);
  assert.equal(xlsx.buffer.subarray(0, 2).toString(), 'PK');
  const csv = await binaryRequest(`${path}/csv`, users.supervisorA);
  assert.equal(csv.response.status, 400);
});

test('supervisor decision filters and activity include status transitions', async () => {
  const created = await submitRequest(users.requesterA, 'DECISION-META');
  assert.equal(created.response.status, 201);
  const decided = await request(`/portal/supervisor/requisitions/${created.data.id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Approve', reason: '' }
  });
  assert.equal(decided.response.status, 200);
  const forwarded = await request(`/portal/supervisor/requisitions/${created.data.id}/route`, {
    method: 'POST', user: users.supervisorA, body: { destination: 'Procurement' }
  });
  assert.equal(forwarded.response.status, 200, forwarded.data.message);

  const filtered = await request('/portal/supervisor/requisitions?hasDecision=1&status=Forwarded%20to%20Procurement', {
    user: users.supervisorA
  });
  assert.equal(filtered.response.status, 200);
  assert.ok(filtered.data.requisitions.length > 0);
  for (const item of filtered.data.requisitions) {
    assert.ok(item.supervisorDecision);
    assert.ok(item.supervisorDecisionAt);
    assert.equal(item.status, 'Forwarded to Procurement');
  }

  const detail = await request(`/portal/requester/requisitions/${created.data.id}`, { user: users.requesterA });
  assert.equal(detail.response.status, 200);
  const transition = detail.data.requisition.activity.find(
    (entry) => entry.previousStatus === 'Pending Supervisor Approval'
      && entry.newStatus === 'Approved by Supervisor'
  );
  assert.ok(transition, 'approval activity should record the previous and new status');
  assert.equal(transition.actor, users.supervisorA.name);

  const invalidRange = await request('/portal/supervisor/requisitions?from=2026-03-01&to=2026-02-01', {
    user: users.supervisorA
  });
  assert.equal(invalidRange.response.status, 400);
});

test('request information can be answered and resubmitted', async () => {
  const created = await submitRequest(users.requesterA, 'INFO');
  const id = created.data.id;
  const reason = 'Attach the revised quotation.';
  const asked = await request(`/portal/supervisor/requisitions/${id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Request Information', reason }
  });
  assert.equal(asked.response.status, 200, asked.data.message);
  assert.equal(asked.data.status, 'Information Required');

  const updated = await request(`/portal/requester/requisitions/${id}/resubmit`, {
    method: 'POST', user: users.requesterA, body: { response: 'Revised quotation attached.' }
  });
  assert.equal(updated.response.status, 200, updated.data.message);
  assert.equal(updated.data.status, 'Pending Supervisor Approval');

  const supervisorDetail = await request(`/portal/supervisor/requisitions/${id}`, { user: users.supervisorA });
  assert.equal(supervisorDetail.data.requisition.informationResponse, 'Revised quotation attached.');
  assert.ok(supervisorDetail.data.requisition.activity.some((entry) => entry.action === 'information_requested'));
  assert.ok(supervisorDetail.data.requisition.activity.some((entry) => entry.action === 'resubmitted'));
});

test('draft, rejected, and information-required requests stay invisible to Procurement', async () => {
  const draft = await request('/portal/requester/requisitions', {
    method: 'POST', user: users.requesterA,
    body: {
      title: `QA draft ${Date.now()}`, justification: 'Not submitted yet.', budgetCode: 'QA-DRAFT',
      action: 'draft', items: [{ itemName: 'Draft item', quantity: 1, unit: 'unit', estimatedUnitCost: 10 }]
    }
  });
  assert.equal(draft.response.status, 201, draft.data.message);
  createdRequisitionIds.push(draft.data.id);

  const rejected = await submitRequest(users.requesterA, 'HIDDEN-REJECT');
  await request(`/portal/supervisor/requisitions/${rejected.data.id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Reject', reason: 'Duplicate request.' }
  });
  const hiddenRejectForward = await request(`/portal/supervisor/requisitions/${rejected.data.id}/forward`, {
    method: 'POST', user: users.supervisorA, body: {}
  });
  assert.equal(hiddenRejectForward.response.status, 409);

  const information = await submitRequest(users.requesterA, 'HIDDEN-INFO');
  await request(`/portal/supervisor/requisitions/${information.data.id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Request Information', reason: 'Attach the revised quote.' }
  });
  const hiddenInfoForward = await request(`/portal/supervisor/requisitions/${information.data.id}/forward`, {
    method: 'POST', user: users.supervisorA, body: {}
  });
  assert.equal(hiddenInfoForward.response.status, 409);

  const received = await request('/procurement/received-requests', { user: users.procurement });
  const visibleIds = received.data.requisitions.map((row) => row.id);
  assert.ok(!visibleIds.includes(draft.data.id));
  assert.ok(!visibleIds.includes(rejected.data.id));
  assert.ok(!visibleIds.includes(information.data.id));

  for (const id of [draft.data.id, rejected.data.id, information.data.id]) {
    assert.equal((await request(`/procurement/received-requests/${id}`, { user: users.procurement })).response.status, 404);
    assert.equal((await request(`/procurement/received-requests/${id}/attachments/1`, { user: users.procurement })).response.status, 404);
  }
  assert.equal((await request('/procurement/received-requests', { user: users.requesterA })).response.status, 403);
  assert.equal((await request('/procurement/received-requests', { user: users.supervisorA })).response.status, 403);
});

test('received requests support real statistics, search, filters, sorting, pagination and exports', async () => {
  const response = await request('/procurement/received-requests?search=FORWARD&sort=forwardedAt&direction=asc&page=1&limit=1', {
    user: users.procurement
  });
  assert.equal(response.response.status, 200, response.data.message);
  assert.equal(response.data.pagination.limit, 1);
  assert.ok(response.data.requisitions.length <= 1);
  assert.ok(response.data.requisitions.every((row) => row.forwardedAt));

  const stats = await request('/procurement/received-requests/stats', { user: users.procurement });
  assert.equal(stats.response.status, 200, stats.data.message);
  assert.deepEqual(Object.keys(stats.data.stats).sort(),
    ['completed', 'new', 'processing', 'rejected', 'total', 'underReview']);
  const listTotal = await request('/procurement/received-requests?limit=1', { user: users.procurement });
  assert.equal(stats.data.stats.total, listTotal.data.pagination.total);
  assert.ok(Object.values(stats.data.stats).every((value) => Number.isInteger(value) && value >= 0));
  assert.ok(stats.data.stats.new + stats.data.stats.underReview + stats.data.stats.processing
    + stats.data.stats.completed + stats.data.stats.rejected <= stats.data.stats.total);
  assert.equal((await request('/procurement/received-requests/stats', { user: users.requesterA })).response.status, 403);
  const grouped = await request('/procurement/received-requests?statusGroup=underReview&limit=100', { user: users.procurement });
  assert.equal(grouped.response.status, 200, grouped.data.message);
  assert.ok(grouped.data.requisitions.length > 0);
  assert.ok(grouped.data.requisitions.every((row) => row.status === 'Under Procurement Review'));
  const groupedExport = await request('/exports/receivedRequests/rows?statusGroup=underReview', { user: users.procurement });
  assert.equal(groupedExport.response.status, 200);
  assert.ok(!JSON.stringify(groupedExport.data.rows).includes('Forwarded to Procurement'));

  const fresh = await submitRequest(users.requesterA, 'FILTER', {
    attachments: [{ fileName: 'filter-evidence.txt', mimeType: 'text/plain', data: Buffer.from('filter evidence').toString('base64') }]
  });
  assert.equal(fresh.response.status, 201, fresh.data.message);
  await request(`/portal/supervisor/requisitions/${fresh.data.id}/decision`, {
    method: 'POST', user: users.supervisorA, body: { decision: 'Approve' }
  });
  const [[freshReferenceRow]] = await pool.execute('SELECT reference FROM requisitions WHERE id = ?', [fresh.data.id]);
  const reference = freshReferenceRow.reference;

  for (const [label, params] of [
    ['reference', `reference=${encodeURIComponent(reference)}`],
    ['requester', `requester=${encodeURIComponent(users.requesterA.name)}`],
    ['department query', `departmentQuery=${encodeURIComponent(departments.a.name.slice(0, 4))}`]
  ]) {
    const filteredByText = await request(`/procurement/received-requests?${params}`, { user: users.procurement });
    assert.equal(filteredByText.response.status, 200, filteredByText.data.message);
    assert.ok(filteredByText.data.requisitions.some((row) => Number(row.id) === fresh.data.id), `${label} filter`);
    assert.ok(filteredByText.data.requisitions.every((row) => Number(row.itemCount) >= 0), `${label} item count`);
  }

  const filtered = await request(`/procurement/received-requests?department=${encodeURIComponent(departments.a.name)}&status=Forwarded%20to%20Procurement`, {
    user: users.procurement
  });
  assert.equal(filtered.response.status, 200, filtered.data.message);
  assert.ok(filtered.data.requisitions.some((row) => row.department === departments.a.name && row.status === 'Forwarded to Procurement'));
  assert.ok(filtered.data.requisitions.every((row) => row.status === 'Forwarded to Procurement'));

  const freshDocument = await request(`/procurement/received-requests/${fresh.data.id}`, { user: users.procurement });
  assert.equal(freshDocument.response.status, 200, freshDocument.data.message);
  assert.equal(freshDocument.data.requisition.itemCount, 1);
  const attachmentId = freshDocument.data.requisition.attachments[0].id;
  const inlinePreview = await fetch(
    `${baseUrl}/procurement/received-requests/${fresh.data.id}/attachments/${attachmentId}?inline=1&inline=1`,
    { headers: { Authorization: `Bearer ${tokenFor(users.procurement)}`, Connection: 'close' } }
  );
  assert.equal(inlinePreview.status, 200);
  assert.match(inlinePreview.headers.get('content-disposition') || '', /inline/);

  const exportRows = await request(`/exports/receivedRequests/rows?reference=${encodeURIComponent(reference)}`, { user: users.procurement });
  assert.equal(exportRows.response.status, 200);
  assert.ok(JSON.stringify(exportRows.data.rows).includes(reference));
  const exportNone = await request('/exports/receivedRequests/rows?reference=NO-SUCH-REFERENCE', { user: users.procurement });
  assert.equal(exportNone.response.status, 200);
  assert.deepEqual(exportNone.data.rows, []);

  const badSort = await request('/procurement/received-requests?sort=id;DROP TABLE requisitions&direction=desc', { user: users.procurement });
  assert.equal(badSort.response.status, 200, badSort.data.message);
});

test('messages and announcements stay inside the assigned Department', async () => {
  const [requestRow] = await pool.execute('SELECT id FROM requisitions WHERE requester_id = ? ORDER BY id DESC LIMIT 1', [users.requesterA.id]);
  const requisitionId = requestRow[0].id;
  const sent = await request('/portal/messages', {
    method: 'POST', user: users.requesterA,
    body: { recipientId: users.supervisorA.id, body: 'Please review the attached detail.', requisitionId }
  });
  assert.equal(sent.response.status, 201, sent.data.message);

  const wrongSupervisor = await request('/portal/messages', {
    method: 'POST', user: users.requesterA,
    body: { recipientId: users.supervisorB.id, body: 'This should be blocked.' }
  });
  assert.equal(wrongSupervisor.response.status, 403);

  const conversationsA = await request('/portal/messages/conversations', { user: users.supervisorA });
  assert.ok(conversationsA.data.conversations.some((row) => row.id === users.requesterA.id));
  const conversationsB = await request('/portal/messages/conversations', { user: users.supervisorB });
  assert.ok(!conversationsB.data.conversations.some((row) => row.id === users.requesterA.id));

  const threadA = await request(`/portal/messages/thread?userId=${users.requesterA.id}`, { user: users.supervisorA });
  assert.equal(threadA.response.status, 200);
  assert.ok(threadA.data.messages.some((row) => row.body === 'Please review the attached detail.'));

  const reply = await request('/portal/messages', {
    method: 'POST', user: users.supervisorA,
    body: { recipientId: users.requesterA.id, body: 'Received, thank you.', requisitionId }
  });
  assert.equal(reply.response.status, 201, reply.data.message);
  const requesterThread = await request(`/portal/messages/thread?userId=${users.supervisorA.id}`, { user: users.requesterA });
  assert.ok(requesterThread.data.messages.some((row) => row.body === 'Received, thank you.'));

  const announcement = await request('/portal/messages', {
    method: 'POST', user: users.supervisorA,
    body: { announcement: true, body: 'Department meeting on Friday.' }
  });
  assert.equal(announcement.response.status, 201, announcement.data.message);
  const supervisorConversations = await request('/portal/messages/conversations', { user: users.supervisorA });
  assert.ok(supervisorConversations.data.announcements.some((row) => row.body === 'Department meeting on Friday.' && row.isRead));
  const requesterConversations = await request('/portal/messages/conversations', { user: users.requesterA });
  assert.ok(requesterConversations.data.announcements.some((row) => row.body === 'Department meeting on Friday.'));
  const otherConversations = await request('/portal/messages/conversations', { user: users.requesterB });
  assert.ok(!otherConversations.data.announcements.some((row) => row.body === 'Department meeting on Friday.'));
});

test('Committee members can message other Committee members and Procurement privately', async () => {
  const contacts = await request('/messages/conversations', { user: users.committeeA });
  assert.equal(contacts.response.status, 200, contacts.data.message);
  assert.ok(contacts.data.conversations.some((row) => Number(row.id) === users.committeeB.id));
  assert.ok(contacts.data.conversations.some((row) => Number(row.id) === users.procurement.id));
  assert.ok(!contacts.data.conversations.some((row) => Number(row.id) === admin.id));
  assert.ok(!contacts.data.conversations.some((row) => Number(row.id) === users.requesterA.id));

  const sent = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: { recipientId: users.committeeB.id, body: 'Committee member messaging test.' }
  });
  assert.equal(sent.response.status, 201, sent.data.message);
  createdMessageIds.push(sent.data.id);

  const recipientInbox = await request('/messages/conversations', { user: users.committeeB });
  assert.equal(recipientInbox.response.status, 200, recipientInbox.data.message);
  assert.ok(recipientInbox.data.conversations.some((row) => Number(row.id) === users.committeeA.id));

  const forbidden = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: { recipientId: users.requesterA.id, body: 'This contact is outside the Committee messaging scope.' }
  });
  assert.equal(forbidden.response.status, 403);
});

test('Finance can message only Petty Cash and Procurement approval contacts', async () => {
  const stamp = Date.now();
  const finance = await createUser('QA Finance Approval Contact', `qa.finance.message.${stamp}@example.org`, 'finance', null);
  const pettyCash = await createUser('QA Petty Cash Approval Contact', `qa.petty-cash.message.${stamp}@example.org`, 'petty_cash', null);
  const approver = await createUser('QA Approver Excluded from Finance Messages', `qa.approver.message.${stamp}@example.org`, 'approver', departments.a.id);

  const listed = await request('/messages/conversations', { user: finance });
  assert.equal(listed.response.status, 200, listed.data.message);
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === pettyCash.id));
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === users.procurement.id));
  assert.ok(listed.data.conversations.every((contact) => ['petty_cash', 'procurement'].includes(contact.role)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === Number(admin.id)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === approver.id));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === users.supervisorA.id));

  for (const recipient of [pettyCash, users.procurement]) {
    const sent = await request('/messages', {
      method: 'POST',
      user: finance,
      body: { recipientId: recipient.id, body: 'Finance approval contact test.' }
    });
    assert.equal(sent.response.status, 201, sent.data.message);
    createdMessageIds.push(sent.data.id);
  }

  for (const recipient of [admin, approver, users.supervisorA]) {
    const forbidden = await request('/messages', {
      method: 'POST',
      user: finance,
      body: { recipientId: recipient.id, body: 'This contact is outside Finance approvals.' }
    });
    assert.equal(forbidden.response.status, 403);
  }
});

test('Petty Cash can message only Finance and Procurement approval contacts', async () => {
  const stamp = Date.now();
  const pettyCash = await createUser('QA Petty Cash Approval Contact', `qa.petty-cash.finance-message.${stamp}@example.org`, 'petty_cash', null);
  const finance = await createUser('QA Finance Contact for Petty Cash', `qa.finance.petty-cash-message.${stamp}@example.org`, 'finance', null);
  const approver = await createUser('QA Approver Excluded from Petty Cash Messages', `qa.approver.petty-cash-message.${stamp}@example.org`, 'approver', departments.a.id);

  const listed = await request('/messages/conversations', { user: pettyCash });
  assert.equal(listed.response.status, 200, listed.data.message);
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === finance.id));
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === users.procurement.id));
  assert.ok(listed.data.conversations.every((contact) => ['finance', 'procurement'].includes(contact.role)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === Number(admin.id)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === approver.id));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === users.supervisorA.id));

  for (const recipient of [finance, users.procurement]) {
    const sent = await request('/messages', {
      method: 'POST',
      user: pettyCash,
      body: { recipientId: recipient.id, body: 'Petty Cash approval contact test.' }
    });
    assert.equal(sent.response.status, 201, sent.data.message);
    createdMessageIds.push(sent.data.id);
  }

  for (const recipient of [admin, approver, users.supervisorA]) {
    const forbidden = await request('/messages', {
      method: 'POST',
      user: pettyCash,
      body: { recipientId: recipient.id, body: 'This contact is outside Petty Cash approvals.' }
    });
    assert.equal(forbidden.response.status, 403);
  }
});

test('Approvers can message only their Reviewer and Procurement', async () => {
  const stamp = Date.now();
  const approver = await createUser('QA Approver Messaging Scope', `qa.approver.message-scope.${stamp}@example.org`, 'approver', departments.a.id);

  const listed = await request('/messages/conversations', { user: approver });
  assert.equal(listed.response.status, 200, listed.data.message);
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === users.supervisorA.id));
  assert.ok(listed.data.conversations.some((contact) => Number(contact.id) === users.procurement.id));
  assert.ok(listed.data.conversations.every((contact) => ['supervisor', 'procurement'].includes(contact.role)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === Number(admin.id)));
  assert.ok(!listed.data.conversations.some((contact) => Number(contact.id) === users.supervisorB.id));

  for (const recipient of [users.supervisorA, users.procurement]) {
    const sent = await request('/messages', {
      method: 'POST',
      user: approver,
      body: { recipientId: recipient.id, body: 'Approver contact scope test.' }
    });
    assert.equal(sent.response.status, 201, sent.data.message);
    createdMessageIds.push(sent.data.id);
  }

  for (const recipient of [admin, users.supervisorB, users.stockkeeper]) {
    const forbidden = await request('/messages', {
      method: 'POST',
      user: approver,
      body: { recipientId: recipient.id, body: 'This contact is outside the approval scope.' }
    });
    assert.equal(forbidden.response.status, 403);
  }
});

test('message spreadsheet previews are available only to conversation participants', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Payments');
  sheet.addRow(['Reference', 'Amount']);
  sheet.addRow(['QA-1', 25]);
  const fileData = Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');

  const sent = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: {
      recipientId: users.committeeB.id,
      body: 'Spreadsheet preview test.',
      attachments: [{
        fileName: 'qa-payments.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        data: fileData
      }]
    }
  });
  assert.equal(sent.response.status, 201, sent.data.message);
  createdMessageIds.push(sent.data.id);

  const [[attachment]] = await pool.execute(
    'SELECT id FROM message_attachments WHERE message_id = ? LIMIT 1',
    [sent.data.id]
  );
  assert.ok(attachment, 'The spreadsheet attachment should be saved.');

  const senderPreview = await request(`/messages/attachments/${attachment.id}/preview`, { user: users.committeeA });
  assert.equal(senderPreview.response.status, 200, senderPreview.data.message);
  assert.equal(senderPreview.data.sheets[0].name, 'Payments');
  assert.deepEqual(senderPreview.data.sheets[0].rows.map((row) => row.values), [
    ['Reference', 'Amount'],
    ['QA-1', '25']
  ]);

  const recipientPreview = await request(`/messages/attachments/${attachment.id}/preview`, { user: users.committeeB });
  assert.equal(recipientPreview.response.status, 200, recipientPreview.data.message);
  const unauthorizedPreview = await request(`/messages/attachments/${attachment.id}/preview`, { user: users.requesterA });
  assert.equal(unauthorizedPreview.response.status, 403);
});

test('messages accept MP4 attachments and return them as playable video files', async () => {
  const contents = Buffer.from('QA MP4 attachment payload');
  const sent = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: {
      recipientId: users.committeeB.id,
      body: 'MP4 attachment test.',
      attachments: [{
        fileName: 'qa-video.mp4',
        mimeType: 'video/mp4',
        data: contents.toString('base64')
      }]
    }
  });
  assert.equal(sent.response.status, 201, sent.data.message);
  createdMessageIds.push(sent.data.id);

  const [[attachment]] = await pool.execute(
    'SELECT id FROM message_attachments WHERE message_id = ? LIMIT 1',
    [sent.data.id]
  );
  const response = await fetch(`${baseUrl}/messages/attachments/${attachment.id}`, {
    headers: { Authorization: `Bearer ${tokenFor(users.committeeA)}` }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), contents);
});

test('messages accept recorded WebM voice notes and return them as playable audio', async () => {
  const contents = Buffer.from('QA WebM voice note payload');
  const sent = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: {
      recipientId: users.committeeB.id,
      body: '',
      attachments: [{
        fileName: 'voice-note.webm',
        mimeType: 'audio/webm',
        data: contents.toString('base64')
      }]
    }
  });
  assert.equal(sent.response.status, 201, sent.data.message);
  createdMessageIds.push(sent.data.id);

  const [[attachment]] = await pool.execute(
    'SELECT id FROM message_attachments WHERE message_id = ? LIMIT 1',
    [sent.data.id]
  );
  const response = await fetch(`${baseUrl}/messages/attachments/${attachment.id}`, {
    headers: { Authorization: `Bearer ${tokenFor(users.committeeA)}` }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/webm');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), contents);
});

test('message deletion route invokes the sender-authorized delete operation', async () => {
  const sent = await request('/messages', {
    method: 'POST',
    user: users.committeeA,
    body: { recipientId: users.committeeB.id, body: 'Message delete route test.' }
  });
  assert.equal(sent.response.status, 201, sent.data.message);
  createdMessageIds.push(sent.data.id);

  const unauthorized = await request(`/messages/${sent.data.id}`, {
    method: 'DELETE',
    user: users.requesterA
  });
  assert.equal(unauthorized.response.status, 403);

  const deleted = await request(`/messages/${sent.data.id}`, {
    method: 'DELETE',
    user: users.committeeA
  });
  assert.equal(deleted.response.status, 200, deleted.data.message);
  assert.equal(deleted.data.deleted, true);

  const missing = await request(`/messages/${sent.data.id}`, {
    method: 'DELETE',
    user: users.committeeA
  });
  assert.equal(missing.response.status, 404);
});

test('sidebar badge counts are real, per-user, role scoped, and clear on read', async () => {
  const supervisor = users.supervisorB;
  const requester = users.requesterB;
  const otherRequester = users.requesterA;

  for (const user of [supervisor, requester, users.procurement, users.stockkeeper]) {
    const response = await request('/sidebar-counts', { user });
    assert.equal(response.response.status, 200, response.data.message);
    assert.ok(response.data.counts && typeof response.data.counts === 'object');
  }

  const beforeSupervisor = (await request('/sidebar-counts', { user: supervisor })).data.counts;
  const beforeRequester = (await request('/sidebar-counts', { user: requester })).data.counts;
  const beforeOther = (await request('/sidebar-counts', { user: otherRequester })).data.counts;

  const [approvalNotice] = await pool.execute(
    `INSERT INTO notifications (user_id, title, body, link, category)
     VALUES (?, 'QA approval badge', 'Waiting for the Supervisor.', ?, 'general')`,
    [supervisor.id, '#/supervisor/Approvals?request=1']
  );
  const [requestNotice] = await pool.execute(
    `INSERT INTO notifications (user_id, title, body, link, category)
     VALUES (?, 'QA request badge', 'A requester update is waiting.', ?, 'general')`,
    [requester.id, '#/requester/My%20Procurement%20Requests?request=1']
  );

  const [messageResult] = await pool.execute(
    `INSERT INTO messages (department_id, sender_id, recipient_id, body, is_announcement)
     VALUES (?, ?, ?, 'QA unread sidebar badge message', FALSE)`,
    [departments.b.id, supervisor.id, requester.id]
  );
  const messageId = Number(messageResult.insertId);
  await pool.execute('INSERT INTO message_recipients (message_id, user_id) VALUES (?, ?)', [messageId, requester.id]);
  const [messageNotice] = await pool.execute(
    `INSERT INTO notifications (user_id, title, body, link, category)
     VALUES (?, 'QA message badge', 'A new message is waiting.', ?, 'message')`,
    [requester.id, `#/requester/Messages?userId=${supervisor.id}&request=1&message=${messageId}`]
  );

  const afterSupervisor = (await request('/sidebar-counts', { user: supervisor })).data.counts;
  const afterRequester = (await request('/sidebar-counts', { user: requester })).data.counts;
  const afterOther = (await request('/sidebar-counts', { user: otherRequester })).data.counts;

  assert.equal(afterSupervisor.Approvals - (beforeSupervisor.Approvals || 0), 1);
  assert.equal(afterSupervisor['My Procurement Requests'], undefined);
  assert.equal(afterRequester.Messages - (beforeRequester.Messages || 0), 1);
  assert.equal(afterRequester['My Procurement Requests'] - (beforeRequester['My Procurement Requests'] || 0), 2);
  assert.equal((afterRequester.Notifications || 0) - (beforeRequester.Notifications || 0), 1, 'only the general request notice should count; the paired message notice must be excluded');
  assert.equal(afterRequester.Approvals, undefined);
  assert.equal(afterOther.Messages || 0, beforeOther.Messages || 0);
  assert.equal(afterOther['My Procurement Requests'] || 0, beforeOther['My Procurement Requests'] || 0);

  const marked = await request(`/notifications/${approvalNotice.insertId}/read`, { method: 'PATCH', user: supervisor });
  assert.equal(marked.response.status, 200, marked.data.message);
  const supervisorAfterRead = (await request('/sidebar-counts', { user: supervisor })).data.counts;
  assert.equal(supervisorAfterRead.Approvals || 0, beforeSupervisor.Approvals || 0);

  const thread = await request(`/portal/messages/thread?userId=${supervisor.id}`, { user: requester });
  assert.equal(thread.response.status, 200, thread.data.message);
  const unreadInThread = thread.data.messages.find((row) => Number(row.id) === messageId);
  assert.equal(unreadInThread?.isRead, false, 'loading a conversation must not mark its messages read');
  const afterNavigation = (await request('/sidebar-counts', { user: requester })).data.counts;
  assert.equal(afterNavigation.Messages, afterRequester.Messages, 'plain navigation keeps the badge unchanged');

  const markedMessage = await request(`/portal/messages/${messageId}/read`, { method: 'PATCH', user: requester });
  assert.equal(markedMessage.response.status, 200, markedMessage.data.message);
  const requesterAfterRead = (await request('/sidebar-counts', { user: requester })).data.counts;
  assert.equal(requesterAfterRead.Messages || 0, beforeRequester.Messages || 0);
  assert.equal(
    requesterAfterRead['My Procurement Requests'] || 0,
    (beforeRequester['My Procurement Requests'] || 0) + 1,
    'the conversation notice clears, while the separate request notice stays unread'
  );

  const [remainingNotice] = await pool.execute(
    'SELECT is_read AS isRead FROM notifications WHERE id = ?',
    [messageNotice.insertId]
  );
  assert.equal(Boolean(remainingNotice[0]?.isRead), true, 'opening the message clears its paired notification only for the reader');
  assert.equal(Boolean((await pool.execute('SELECT is_read AS isRead FROM notifications WHERE id = ?', [requestNotice.insertId]))[0][0]?.isRead), false);
});

test('Email Inbox sidebar count follows unread email messages and stays role scoped', async () => {
  const stamp = Date.now();
  const countsFor = async (user) => (await request('/sidebar-counts', { user })).data.counts;
  const beforeAdmin = await countsFor(admin);
  const beforeProcurement = await countsFor(users.procurement);

  const ids = [
    `qa.unread.email.${stamp}.1`,
    `qa.unread.email.${stamp}.2`,
    `qa.read.email.${stamp}.3`
  ];
  for (const [index, gmailMessageId] of ids.entries()) {
    const unread = index < 2;
    await pool.execute(
      `INSERT INTO google_email_messages
         (gmail_message_id, thread_id, sender, recipient, subject, snippet,
          body_text, labels, unread, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        gmailMessageId, `qa-thread-${gmailMessageId}`, 'qa.sender@example.test', 'procurement@example.test',
        `QA unread email badge ${stamp}-${index + 1}`, 'Unread badge fixture', 'Unread badge fixture body',
        JSON.stringify(unread ? ['UNREAD', 'INBOX'] : ['INBOX']), unread ? 1 : 0
      ]
    );
    createdGmailMessageIds.push(gmailMessageId);
  }

  const afterAdmin = await countsFor(admin);
  const afterProcurement = await countsFor(users.procurement);
  const afterRequester = await countsFor(users.requesterB);
  const afterStockkeeper = await countsFor(users.stockkeeper);

  assert.equal(
    (afterAdmin['Email Inbox'] || 0) - (beforeAdmin['Email Inbox'] || 0),
    2,
    'only unread email rows should increase the Email Inbox count'
  );
  assert.equal(
    (afterProcurement['Email Inbox'] || 0) - (beforeProcurement['Email Inbox'] || 0),
    2,
    'Procurement should receive the same Email Inbox count'
  );
  assert.equal(afterRequester['Email Inbox'], undefined, 'Requesters must not receive the Email Inbox count');
  assert.equal(afterStockkeeper['Email Inbox'], undefined, 'Stock Keepers must not receive the Email Inbox count');
});

test('Email Inbox lists and opens Procurement notifications alongside Gmail messages', async () => {
  const stamp = Date.now();
  const link = `#/admin/RFQs?rfq=${createdRfqIds[0] || 1}`;
  const [directResult] = await pool.execute(
    `INSERT INTO notifications (user_id, title, body, link, category)
     VALUES (?, ?, ?, ?, 'email')`,
    [users.procurement.id, `QA procurement notice ${stamp}`, 'A supplier submitted a quotation for review.', link]
  );
  const [broadcastResult] = await pool.execute(
    `INSERT INTO notifications (user_id, title, body, link, category)
     VALUES (NULL, ?, ?, ?, 'general')`,
    [`QA procurement broadcast ${stamp}`, 'A purchase order was approved.', '/purchase-orders']
  );
  const directId = Number(directResult.insertId);
  const broadcastId = Number(broadcastResult.insertId);
  createdNotificationIds.push(directId, broadcastId);

  const procurementList = await request('/email/inbox/messages', { user: users.procurement });
  assert.equal(procurementList.response.status, 200, procurementList.data.message);
  const direct = procurementList.data.messages.find((item) => item.id === `notification:${directId}`);
  const broadcast = procurementList.data.messages.find((item) => item.id === `notification:${broadcastId}`);
  assert.ok(direct, 'a notice addressed to Procurement must appear in the inbox');
  assert.equal(direct.kind, 'notification');
  assert.equal(direct.subject, `QA procurement notice ${stamp}`);
  assert.equal(direct.unread, true);
  assert.ok(broadcast, 'a broadcast notice must appear in the inbox');

  const detail = await request(`/email/inbox/messages/${encodeURIComponent(direct.id)}`, { user: users.procurement });
  assert.equal(detail.response.status, 200, detail.data.message);
  assert.equal(detail.data.message.notificationId, directId);
  assert.match(detail.data.message.body, /supplier submitted a quotation/);
  assert.equal(detail.data.message.link, link);

  const adminList = await request('/email/inbox/messages', { user: admin });
  assert.equal(adminList.response.status, 200, adminList.data.message);
  assert.ok(adminList.data.messages.some((item) => item.id === `notification:${broadcastId}`));
  assert.ok(!adminList.data.messages.some((item) => item.id === `notification:${directId}`), 'a procurement-only notice must stay scoped to its recipient');

  const unauthorized = await request('/email/inbox/messages', { user: users.requesterB });
  assert.equal(unauthorized.response.status, 403, 'inbox notices must stay inside the Procurement administrator portal');
});

test('sidebar badges follow real send, stepwise read, reappear, refresh, and independent recipients', async () => {
  const supervisor = users.supervisorB;
  const requester = users.requesterB;
  const stamp = Date.now();
  const secondRecipient = await createUser(
    'QA Badge Recipient', `qa.badge.recipient.${stamp}@example.org`, 'requestor', departments.b.id
  );
  const countsFor = async (account) => (await request('/sidebar-counts', { user: account })).data.counts;
  const baseline = {
    requester: await countsFor(requester),
    secondRecipient: await countsFor(secondRecipient)
  };
  const sentIds = [];

  for (let index = 1; index <= 3; index += 1) {
    const sent = await request('/portal/messages', {
      method: 'POST', user: supervisor,
      body: { recipientId: requester.id, body: `QA stepwise badge message ${stamp}-${index}` }
    });
    assert.equal(sent.response.status, 201, sent.data.message);
    sentIds.push(Number(sent.data.id));
  }

  const afterSend = await countsFor(requester);
  assert.equal(afterSend.Messages - (baseline.requester.Messages || 0), 3);
  assert.equal((await countsFor(secondRecipient)).Messages || 0, baseline.secondRecipient.Messages || 0);

  // Dashboard, conversation list, thread load, and repeated count refreshes
  // must not change the database read state.
  const summary = await request('/portal/requester/summary', { user: requester });
  assert.equal(summary.response.status, 200, summary.data.message);
  await request('/portal/messages/conversations', { user: requester });
  const thread = await request(`/portal/messages/thread?userId=${supervisor.id}`, { user: requester });
  assert.equal(thread.response.status, 200, thread.data.message);
  for (const id of sentIds) {
    assert.equal(thread.data.messages.find((row) => Number(row.id) === id)?.isRead, false);
  }
  assert.equal((await countsFor(requester)).Messages, afterSend.Messages);
  assert.equal((await countsFor(requester)).Messages, afterSend.Messages);

  for (let index = 0; index < sentIds.length; index += 1) {
    const marked = await request(`/portal/messages/${sentIds[index]}/read`, { method: 'PATCH', user: requester });
    assert.equal(marked.response.status, 200, marked.data.message);
    const afterOneRead = await countsFor(requester);
    assert.equal(afterOneRead.Messages - (baseline.requester.Messages || 0), 2 - index);

    const [readRows] = await pool.execute(
      `SELECT message_id, is_read FROM message_recipients
        WHERE user_id = ? AND message_id IN (${sentIds.map(() => '?').join(',')})`,
      [requester.id, ...sentIds]
    );
    const readById = new Map(readRows.map((row) => [Number(row.message_id), Boolean(row.is_read)]));
    for (let readIndex = 0; readIndex <= index; readIndex += 1) {
      assert.equal(readById.get(sentIds[readIndex]), true, `message ${sentIds[readIndex]} should be read`);
    }
    for (let unreadIndex = index + 1; unreadIndex < sentIds.length; unreadIndex += 1) {
      assert.equal(readById.get(sentIds[unreadIndex]), false, `message ${sentIds[unreadIndex]} should stay unread`);
    }
  }

  const newMessage = await request('/portal/messages', {
    method: 'POST', user: supervisor,
    body: { recipientId: requester.id, body: `QA reappearing badge message ${stamp}` }
  });
  assert.equal(newMessage.response.status, 201, newMessage.data.message);
  const reappeared = await countsFor(requester);
  assert.equal(reappeared.Messages - (baseline.requester.Messages || 0), 1, 'a later message must make the badge reappear');
  assert.equal((await countsFor(requester)).Messages, reappeared.Messages, 'the new count survives a later refresh');
  const markedAgain = await request(`/portal/messages/${newMessage.data.id}/read`, { method: 'PATCH', user: requester });
  assert.equal(markedAgain.response.status, 200, markedAgain.data.message);
  assert.equal((await countsFor(requester)).Messages || 0, baseline.requester.Messages || 0);

  // Announcements have one recipient row per user. Reading as one recipient
  // must not clear the other recipient's unread row or badge.
  const announcement = await request('/portal/messages', {
    method: 'POST', user: supervisor,
    body: { announcement: true, body: `QA multi-recipient badge announcement ${stamp}` }
  });
  assert.equal(announcement.response.status, 201, announcement.data.message);
  const bothUnread = {
    requester: await countsFor(requester),
    secondRecipient: await countsFor(secondRecipient)
  };
  assert.equal(bothUnread.requester.Messages - (baseline.requester.Messages || 0), 1);
  assert.equal(bothUnread.secondRecipient.Messages - (baseline.secondRecipient.Messages || 0), 1);

  const firstRecipientRead = await request(`/portal/messages/${announcement.data.id}/read`, { method: 'PATCH', user: requester });
  assert.equal(firstRecipientRead.response.status, 200, firstRecipientRead.data.message);
  assert.equal((await countsFor(requester)).Messages || 0, baseline.requester.Messages || 0);
  const otherAfterFirstRead = await countsFor(secondRecipient);
  assert.equal(otherAfterFirstRead.Messages - (baseline.secondRecipient.Messages || 0), 1, 'the second recipient stays unread');
  const [recipientRows] = await pool.execute(
    'SELECT user_id, is_read FROM message_recipients WHERE message_id = ? ORDER BY user_id',
    [announcement.data.id]
  );
  assert.equal(recipientRows.length, 2);
  assert.equal(recipientRows.find((row) => row.user_id === requester.id)?.is_read, 1);
  assert.equal(recipientRows.find((row) => row.user_id === secondRecipient.id)?.is_read, 0);
});

test('supervisor stock view and exports use the assigned Department family', async () => {
  const child = await request('/admin/departments', {
    method: 'POST', user: admin,
    body: { name: `QA Stock Child ${Date.now()}`, parentId: departments.a.id }
  });
  assert.equal(child.response.status, 201, child.data.message);
  createdDepartmentIds.push(Number(child.data.id));

  const [inserted] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level, unit_cost)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [departments.a.id, `QA-STOCK-${Date.now()}`, 'QA scoped stock item', 'Test supplies', 'unit', 4, 10, 12.5]
  );
  const itemId = Number(inserted.insertId);
  createdItemIds.push(itemId);
  const childSku = `QA-STOCK-CHILD-${Date.now()}`;
  const [childItem] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level, unit_cost)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [child.data.id, childSku, 'QA child department stock item', 'Test supplies', 'unit', 40, 10, 12.5]
  );
  createdItemIds.push(Number(childItem.insertId));
  const outsideSku = `QA-STOCK-OUTSIDE-${Date.now()}`;
  const [outsideItem] = await pool.execute(
    `INSERT INTO items (department_id, sku, name, category, unit, quantity, reorder_level, unit_cost)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [departments.b.id, outsideSku, 'QA outside department stock item', 'Test supplies', 'unit', 40, 10, 12.5]
  );
  createdItemIds.push(Number(outsideItem.insertId));

  const stockA = await request('/portal/supervisor/stock', { user: users.supervisorA });
  assert.equal(stockA.response.status, 200, stockA.data.message);
  assert.ok(stockA.data.items.some((row) => row.id === itemId && row.stockStatus === 'Low Stock'));
  assert.ok(stockA.data.items.some((row) => Number(row.id) === Number(childItem.insertId)));
  assert.ok(!stockA.data.items.some((row) => Number(row.id) === Number(outsideItem.insertId)));

  const exportedStock = await request('/exports/supervisorStock/rows?dateField=updated&status=Available', {
    user: users.supervisorA
  });
  assert.equal(exportedStock.response.status, 200, exportedStock.data.message);
  assert.ok(exportedStock.data.rows.some((row) => row.SKU === childSku));
  assert.ok(!exportedStock.data.rows.some((row) => row.SKU === outsideSku));

  const readModule = await request('/notifications/read-module', {
    method: 'PATCH', user: users.supervisorA, body: { page: 'Stock Overview' }
  });
  assert.equal(readModule.response.status, 200, readModule.data.message);

  const stockB = await request('/portal/supervisor/stock', { user: users.supervisorB });
  assert.equal(stockB.response.status, 200);
  assert.ok(!stockB.data.items.some((row) => row.id === itemId));

  const detailA = await request(`/portal/supervisor/stock/${itemId}`, { user: users.supervisorA });
  assert.equal(detailA.response.status, 200);
  const detailB = await request(`/portal/supervisor/stock/${itemId}`, { user: users.supervisorB });
  assert.equal(detailB.response.status, 404);
});

test('a department cannot have conflicting active supervisors without replacement', async () => {
  const conflict = await request('/admin/users', {
    method: 'POST',
    user: admin,
    body: {
      name: 'QA Second Supervisor', email: `qa.second.supervisor.${Date.now()}@example.org`,
      password: PASSWORD, role: 'supervisor', departmentId: departments.a.id
    }
  });
  assert.equal(conflict.response.status, 400);
  assert.match(conflict.data.message, /already the active Supervisor/i);

  const email = `qa.replacement.supervisor.${Date.now()}@example.org`;
  const replacement = await request('/admin/users', {
    method: 'POST',
    user: admin,
    body: {
      name: 'QA Replacement Supervisor', email, password: PASSWORD,
      role: 'supervisor', departmentId: departments.a.id, replaceSupervisor: true
    }
  });
  assert.equal(replacement.response.status, 201, replacement.data.message);
  createdUserIds.push(replacement.data.id);
  assert.equal(replacement.data.replacedSupervisor, true);

  const [[oldSupervisor]] = await pool.execute('SELECT active FROM users WHERE id = ?', [users.supervisorA.id]);
  assert.equal(Boolean(oldSupervisor.active), false);
});

test('user status and delete endpoints reject non-administrator direct API calls', async () => {
  for (const user of [users.requesterA, users.requesterB, users.stockkeeper]) {
    const userStatus = await request(`/admin/users/${users.requesterA.id}/status`, {
      method: 'PATCH', user, body: { active: false }
    });
    assert.equal(userStatus.response.status, 403);
    const userDelete = await request(`/admin/users/${users.requesterA.id}`, { method: 'DELETE', user });
    assert.equal(userDelete.response.status, 403);
    const departmentDelete = await request('/admin/departments/999999', { method: 'DELETE', user, body: {} });
    assert.equal(departmentDelete.response.status, 403);
  }
});

test('administrator can deactivate and reactivate an account, with access revoked until restored', async () => {
  const person = await createUser(
    'QA Account Status',
    `qa.account.status.${Date.now()}@example.org`,
    'requestor',
    departments.a.id
  );
  const deactivated = await request(`/admin/users/${person.id}/status`, {
    method: 'PATCH',
    user: admin,
    body: { active: false }
  });
  assert.equal(deactivated.response.status, 200, deactivated.data.message);
  assert.equal(deactivated.data.active, false);

  const disabledAccess = await request('/auth/me', { user: person });
  assert.equal(disabledAccess.response.status, 401);

  const activated = await request(`/admin/users/${person.id}/status`, {
    method: 'PATCH',
    user: admin,
    body: { active: true }
  });
  assert.equal(activated.response.status, 200, activated.data.message);
  assert.equal(activated.data.active, true);

  const restoredAccess = await request('/auth/me', { user: person });
  assert.equal(restoredAccess.response.status, 200, restoredAccess.data.message);

  const [events] = await pool.execute(
    `SELECT action FROM audit_logs
      WHERE user_id = ? AND entity_type = 'user' AND entity_id = ?
        AND action IN ('user_deactivated', 'user_activated')
      ORDER BY id`,
    [admin.id, String(person.id)]
  );
  assert.deepEqual(events.map((event) => event.action), ['user_deactivated', 'user_activated']);
});

test('deleting an account soft-deletes it, preserves history, and records an audit event', async () => {
  const stamp = Date.now();
  const person = await createUser('QA Delete Account', `qa.delete.account.${stamp}@example.org`, 'requestor', departments.a.id);
  const submitted = await submitRequest(person, `DEL${stamp}`);
  assert.equal(submitted.response.status, 201, submitted.data.message);
  const requisitionId = submitted.data.id;

  const deleted = await request(`/admin/users/${person.id}`, { method: 'DELETE', user: admin });
  assert.equal(deleted.response.status, 200, deleted.data.message);
  assert.equal(deleted.data.deleted, true);
  assert.equal(deleted.data.softDeleted, true);

  const [[storedUser]] = await pool.execute('SELECT active FROM users WHERE id = ?', [person.id]);
  assert.equal(Boolean(storedUser.active), false);
  const [[history]] = await pool.execute('SELECT requester_id FROM requisitions WHERE id = ?', [requisitionId]);
  assert.equal(Number(history.requester_id), person.id);
  const [[audit]] = await pool.execute(
    "SELECT id FROM audit_logs WHERE user_id = ? AND action = 'user_deleted' AND entity_type = 'user' AND entity_id = ? LIMIT 1",
    [admin.id, String(person.id)]
  );
  assert.ok(audit, 'A user deletion must be recorded in the audit log.');
  const listedUsers = await request('/admin/users', { user: admin });
  assert.equal(listedUsers.response.status, 200);
  assert.equal(listedUsers.data.users.some((listedUser) => Number(listedUser.id) === person.id), false);
  const departmentUsers = await request(`/admin/departments/${departments.a.id}/users`, { user: admin });
  assert.equal(departmentUsers.response.status, 200);
  assert.equal(departmentUsers.data.users.some((listedUser) => Number(listedUser.id) === person.id), false);
  const auth = await request('/auth/me', { user: person });
  assert.equal(auth.response.status, 401);
});

test('self-delete and last active administrator delete are blocked', async () => {
  const stamp = Date.now();
  const created = await request('/admin/users', {
    method: 'POST',
    user: admin,
    body: {
      name: 'QA Second Admin', email: `qa.second.admin.${stamp}@example.org`,
      password: PASSWORD, role: 'admin'
    }
  });
  assert.equal(created.response.status, 201, created.data.message);
  createdUserIds.push(created.data.id);

  const selfDelete = await request(`/admin/users/${admin.id}`, { method: 'DELETE', user: admin });
  assert.equal(selfDelete.response.status, 400);
  assert.match(selfDelete.data.message, /own account/i);

  const secondDelete = await request(`/admin/users/${created.data.id}`, { method: 'DELETE', user: admin });
  assert.equal(secondDelete.response.status, 200, secondDelete.data.message);

  const [[{ total }]] = await pool.execute("SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND active = TRUE");
  if (Number(total) === 1) {
    const lastAdminDeactivation = await request(`/admin/users/${admin.id}/status`, {
      method: 'PATCH', user: admin, body: { active: false }
    });
    assert.equal(lastAdminDeactivation.response.status, 400);
    assert.match(lastAdminDeactivation.data.message, /last active administrator/i);

    const lastAdmin = await request(`/admin/users/${admin.id}`, { method: 'DELETE', user: admin });
    assert.equal(lastAdmin.response.status, 400);
    assert.match(lastAdmin.data.message, /last active administrator/i);
  }
});

test('department deletion permanently removes linked users and department history', async () => {
  const stamp = Date.now();
  const source = await createDepartment(`QA Delete Source ${stamp}`);
  const destination = await createDepartment(`QA Delete Destination ${stamp}`);
  const requester = await createUser('QA Delete Requester', `qa.delete.requester.${stamp}@example.org`, 'requestor', source.id);
  const supervisor = await createUser('QA Delete Supervisor', `qa.delete.supervisor.${stamp}@example.org`, 'supervisor', source.id);

  const requisition = await createRequisitionInDepartment(source.id, requester.id, `DEPT${stamp}`);
  const crossDepartmentRequisition = await createRequisitionInDepartment(destination.id, requester.id, `DEPTX${stamp}`);
  const item = await createInventoryItem(`QA Delete Item ${stamp}`, 2, 1, source.id);
  const storeRequest = await createApprovedStoreRequest(item.id, requester, 1, `DEPT${stamp}`);
  const movement = await createMovementInDepartment(item.id, source.id, `DEPT${stamp}`);
  const messageId = await createMessageInDepartment(source.id, requester.id, `DEPT${stamp}`);

  const listed = await request('/admin/departments', { user: admin });
  assert.equal(listed.response.status, 200);
  const listedSource = listed.data.departments.find((department) => Number(department.id) === source.id);
  assert.equal(Number(listedSource.userCount), 2);
  assert.equal(Number(listedSource.requisitionCount), 1);
  assert.equal(Number(listedSource.storeRequestCount), 1);
  assert.equal(Number(listedSource.itemCount), 1);
  assert.equal(Number(listedSource.stockMovementCount), 1);
  assert.equal(Number(listedSource.messageCount), 1);

  const deleted = await request(`/admin/departments/${source.id}`, { method: 'DELETE', user: admin, body: {} });
  assert.equal(deleted.response.status, 200, deleted.data.message);
  assert.equal(deleted.data.deleted, true);

  const [[remainingDepartment]] = await pool.execute('SELECT id FROM departments WHERE id = ?', [source.id]);
  assert.equal(remainingDepartment, undefined);
  for (const [table, id] of [
    ['users', requester.id], ['users', supervisor.id],
    ['requisitions', requisition.id], ['requisitions', crossDepartmentRequisition.id],
    ['store_requests', storeRequest.id], ['items', item.id],
    ['inventory_movements', movement.id], ['messages', messageId]
  ]) {
    const [[row]] = await pool.execute(`SELECT id FROM ${table} WHERE id = ?`, [id]);
    assert.equal(row, undefined, `${table} row ${id} must be deleted.`);
  }
  const [[audit]] = await pool.execute(
    "SELECT id, details FROM audit_logs WHERE user_id = ? AND action = 'department_deleted' AND entity_type = 'department' AND entity_id = ? LIMIT 1",
    [admin.id, String(source.id)]
  );
  assert.ok(audit, 'A department deletion must be recorded in the audit log.');
  assert.equal(JSON.parse(audit.details).deletedRecordCounts.users, 2);
  const [[remainingDestination]] = await pool.execute('SELECT id FROM departments WHERE id = ?', [destination.id]);
  assert.ok(remainingDestination, 'Other departments must remain intact.');

  const empty = await createDepartment(`QA Delete Empty ${stamp}`);
  const emptyDelete = await request(`/admin/departments/${empty.id}`, { method: 'DELETE', user: admin, body: {} });
  assert.equal(emptyDelete.response.status, 200, emptyDelete.data.message);
});

test('department list exposes the approved hierarchy with parent and child counts', async () => {
  const listed = await request('/admin/departments', { user: admin });
  assert.equal(listed.response.status, 200);
  const byName = new Map(listed.data.departments.map((department) => [department.name, department]));

  for (const [departmentName, subdepartments] of Object.entries(DEPARTMENT_HIERARCHY)) {
    const department = byName.get(departmentName);
    assert.ok(department, `${departmentName} must be available.`);
    assert.equal(department.parentId, null);
    assert.equal(department.parentName, null);
    assert.equal(Number(department.childCount), subdepartments.length);

    for (const subdepartmentName of subdepartments) {
      const subdepartment = byName.get(subdepartmentName);
      assert.ok(subdepartment, `${subdepartmentName} must be available.`);
      assert.equal(Number(subdepartment.parentId), Number(department.id));
      assert.equal(subdepartment.parentName, departmentName);
      assert.equal(Number(subdepartment.childCount), 0);
    }
  }
});

test('department list includes parent supervisors for subdepartments without a direct supervisor', async () => {
  const stamp = Date.now();
  const parent = await createDepartment(`QA Supervisor Parent ${stamp}`);
  const [childResult] = await pool.execute(
    'INSERT INTO departments (name, description, parent_id) VALUES (?, ?, ?)',
    [`QA Supervisor Subdepartment ${stamp}`, 'QA supervisor listing test', parent.id]
  );
  const childId = Number(childResult.insertId);
  createdDepartmentIds.push(childId);
  const supervisor = await createUser(
    'QA Parent Supervisor',
    `qa.parent.supervisor.${stamp}@example.org`,
    'supervisor',
    parent.id
  );
  const approver = await createMultiRoleUser(
    'QA Parent Approver',
    `qa.parent.approver.${stamp}@example.org`,
    ['requestor', 'approver'],
    parent.id
  );

  const listed = await request('/admin/departments', { user: admin });
  assert.equal(listed.response.status, 200);
  const listedParent = listed.data.departments.find((department) => Number(department.id) === parent.id);
  const child = listed.data.departments.find((department) => Number(department.id) === childId);
  assert.ok(listedParent);
  assert.ok(child);
  assert.equal(listedParent.supervisorNames, supervisor.name);
  assert.equal(child.supervisorNames, null);
  assert.equal(child.parentSupervisorNames, supervisor.name);
  assert.equal(listedParent.approverNames, approver.name);
  assert.equal(child.approverNames, null);
  assert.equal(child.parentApproverNames, approver.name);
});

test('admin departments can be created and updated with a parent department', async () => {
  const stamp = Date.now();
  const parentName = `QA Hierarchy Parent ${stamp}`;
  const childName = `QA Hierarchy Child ${stamp}`;

  const parent = await request('/admin/departments', {
    method: 'POST', user: admin, body: { name: parentName, description: 'QA parent' }
  });
  assert.equal(parent.response.status, 201, parent.data.message);
  createdDepartmentIds.push(Number(parent.data.id));

  const child = await request('/admin/departments', {
    method: 'POST', user: admin, body: { name: childName, parentId: parent.data.id }
  });
  assert.equal(child.response.status, 201, child.data.message);
  assert.equal(Number(child.data.parentId), Number(parent.data.id));
  createdDepartmentIds.push(Number(child.data.id));

  const duplicateSibling = await request('/admin/departments', {
    method: 'POST', user: admin, body: { name: childName, parentId: parent.data.id }
  });
  assert.equal(duplicateSibling.response.status, 400, 'Duplicate names in the same department must be rejected.');

  const otherParent = await request('/admin/departments', {
    method: 'POST', user: admin, body: { name: `QA Other Parent ${stamp}` }
  });
  assert.equal(otherParent.response.status, 201, otherParent.data.message);
  createdDepartmentIds.push(Number(otherParent.data.id));
  const sameNameElsewhere = await request('/admin/departments', {
    method: 'POST', user: admin, body: { name: childName, parentId: otherParent.data.id }
  });
  assert.equal(sameNameElsewhere.response.status, 201, sameNameElsewhere.data.message);
  createdDepartmentIds.push(Number(sameNameElsewhere.data.id));

  const nested = await request('/admin/departments', {
    method: 'POST', user: admin,
    body: { name: `QA Hierarchy Nested ${stamp}`, parentId: child.data.id }
  });
  assert.equal(nested.response.status, 400);

  const listed = await request('/admin/departments', { user: admin });
  const listedParent = listed.data.departments.find((department) => Number(department.id) === Number(parent.data.id));
  const listedChild = listed.data.departments.find((department) => Number(department.id) === Number(child.data.id));
  assert.equal(Number(listedParent.childCount), 1);
  assert.equal(Number(listedChild.parentId), Number(parent.data.id));
  assert.equal(listedChild.parentName, parentName);

  const nestParent = await request(`/admin/departments/${parent.data.id}`, {
    method: 'PATCH', user: admin, body: { parentId: child.data.id }
  });
  assert.equal(nestParent.response.status, 400);

  const blocked = await request(`/admin/departments/${parent.data.id}`, {
    method: 'DELETE', user: admin, body: {}
  });
  assert.equal(blocked.response.status, 400);
  assert.match(blocked.data.message, /subdepartments/i);

  const childDelete = await request(`/admin/departments/${child.data.id}`, {
    method: 'DELETE', user: admin, body: {}
  });
  assert.equal(childDelete.response.status, 200, childDelete.data.message);
  const otherChildDelete = await request(`/admin/departments/${sameNameElsewhere.data.id}`, {
    method: 'DELETE', user: admin, body: {}
  });
  assert.equal(otherChildDelete.response.status, 200, otherChildDelete.data.message);
  const otherParentDelete = await request(`/admin/departments/${otherParent.data.id}`, {
    method: 'DELETE', user: admin, body: {}
  });
  assert.equal(otherParentDelete.response.status, 200, otherParentDelete.data.message);
  const parentDelete = await request(`/admin/departments/${parent.data.id}`, {
    method: 'DELETE', user: admin, body: {}
  });
  assert.equal(parentDelete.response.status, 200, parentDelete.data.message);
});

function futureBusinessDate() {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 7);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

async function createAwardedPurchaseOrder(suffix, options = {}) {
  const stamp = Date.now();
  const quoteAmount = options.quoteAmount ?? 8996000;
  const location = options.location || 'QA Purchase Order Store';
  const itemRemarks = options.itemRemarks || 'Confirm before delivery';
  const type = options.type || 'Standard';
  const department = await createDepartment(`QA PO Document Dept ${stamp}`);
  const supervisor = await createUser('QA PO Document Supervisor', `qa.po.doc.supervisor.${stamp}@example.org`, 'supervisor', department.id);
  const requester = await createUser('QA PO Document Requester', `qa.po.doc.requester.${stamp}@example.org`, 'requestor', department.id);
  const stockkeeper = await createUser('QA PO Document Stock Keeper', `qa.po.doc.stockkeeper.${stamp}@example.org`, 'storekeeper', department.id);

  const requisition = await submitRequest(requester, suffix, {
    location,
    items: [{
      itemName: `QA PO item ${suffix}`, description: 'Official form line',
      quantity: 2, unit: 'box', estimatedUnitCost: 25, remarks: itemRemarks
    }]
  });
  assert.equal(requisition.response.status, 201, requisition.data.message);
  const approvedRequest = await request(`/portal/supervisor/requisitions/${requisition.data.id}/decision`, {
    method: 'POST', user: supervisor, body: { decision: 'Approve' }
  });
  assert.equal(approvedRequest.response.status, 200, approvedRequest.data.message);
  const forwardedRequest = await request(`/portal/supervisor/requisitions/${requisition.data.id}/route`, {
    method: 'POST', user: supervisor, body: { destination: 'Procurement' }
  });
  assert.equal(forwardedRequest.response.status, 200, forwardedRequest.data.message);

  const supplierName = `QA PO Document Supplier ${stamp}`;
  const supplierEmail = `qa.po.doc.supplier.${stamp}@example.test`;
  const supplierResponse = await request('/suppliers', {
    method: 'POST', user: admin, body: { name: supplierName, email: supplierEmail }
  });
  assert.equal(supplierResponse.response.status, 201, supplierResponse.data.message);
  const supplierId = supplierResponse.data.id;
  createdSupplierIds.push(supplierId);
  const contactName = `QA Contact ${suffix}`;
  const phone = '0788000000';
  const address = `QA Address ${suffix}`;
  await pool.execute(
    'UPDATE suppliers SET contact_name = ?, phone = ?, address = ? WHERE id = ?',
    [contactName, phone, address, supplierId]
  );

  const rfq = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: { requisitionId: requisition.data.id, supplierIds: [supplierId], dueDate: futureBusinessDate() }
  });
  assert.equal(rfq.response.status, 201, rfq.data.message);
  createdRfqIds.push(rfq.data.id);

  const [quotes] = await pool.execute(
    `INSERT INTO quotations (rfq_id, supplier_id, amount, delivery_days, quality_score, rating_score, submitted_at)
     VALUES (?, ?, ?, 5, 4, 4, UTC_TIMESTAMP())`,
    [rfq.data.id, supplierId, quoteAmount]
  );
  const [[requestItem]] = await pool.execute(
    'SELECT id, item_name AS itemName, description, quantity, unit FROM requisition_items WHERE requisition_id = ? ORDER BY id LIMIT 1',
    [requisition.data.id]
  );
  await pool.execute(
    `INSERT INTO quotation_items
       (quotation_id, requisition_item_id, item_name, description, quantity, unit, unit_price, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [quotes.insertId, requestItem.id, requestItem.itemName, requestItem.description,
      requestItem.quantity, requestItem.unit, quoteAmount / Number(requestItem.quantity), quoteAmount]
  );
  const award = await request(`/rfqs/${rfq.data.id}/award`, {
    method: 'POST', user: admin, body: { quotationId: Number(quotes.insertId) }
  });
  assert.equal(award.response.status, 200, award.data.message);

  const purchaseOrder = await request('/purchase-orders', {
    method: 'POST', user: users.procurement,
    body: {
      rfqId: rfq.data.id, deliveryDate: futureBusinessDate(), type,
      preparedBySignature: await imageSignature(),
      approvedBySignature: await imageSignature()
    }
  });
  assert.equal(purchaseOrder.response.status, 201, purchaseOrder.data.message);
  createdPurchaseOrderIds.push(purchaseOrder.data.id);
  // Legacy workflow fixtures approve the PO directly. Supplier pricing is only
  // required when a test explicitly creates a supplier pricing request.
  await pool.execute(
    "UPDATE purchase_orders SET supplier_pricing_status = 'Not requested' WHERE id = ?",
    [purchaseOrder.data.id]
  );

  return {
    department, supervisor, requester, stockkeeper,
    requisition: requisition.data,
    supplier: { id: supplierId, name: supplierName, email: supplierEmail, contactName, phone, address },
    rfq: rfq.data,
    purchaseOrder: purchaseOrder.data
  };
}

function startTestSmtp() {
  return new Promise((resolve) => {
    const messages = [];
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      let buffer = '';
      let data = '';
      let dataMode = false;
      let authStep = null;
      socket.setEncoding('utf8');
      socket.write('220 localhost ESMTP test relay\r\n');
      const send = (line) => socket.write(`${line}\r\n`);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      socket.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
          if (dataMode) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end < 0) break;
            data += buffer.slice(0, end).replace(/(^|\r\n)\.\./g, '$1.');
            buffer = buffer.slice(end + 5);
            messages.push(data);
            data = '';
            dataMode = false;
            send('250 2.0.0 Ok: queued');
            continue;
          }
          const end = buffer.indexOf('\r\n');
          if (end < 0) break;
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (/^(EHLO|HELO)\b/i.test(line)) {
            send('250-localhost');
            send('250 AUTH LOGIN');
          } else if (/^AUTH LOGIN\s+(.+)$/i.test(line)) {
            Buffer.from(line.match(/^AUTH LOGIN\s+(.+)$/i)[1], 'base64').toString('utf8');
            authStep = 'pass';
            send('334 UGFzc3dvcmQ6');
          } else if (/^AUTH LOGIN$/i.test(line)) {
            authStep = 'user';
            send('334 VXNlcm5hbWU6');
          } else if (authStep === 'user') {
            authStep = 'pass';
            send('334 UGFzc3dvcmQ6');
          } else if (authStep === 'pass') {
            authStep = null;
            send('235 2.7.0 Authentication successful');
          } else if (/^MAIL FROM:/i.test(line) || /^RCPT TO:/i.test(line) || /^(RSET|NOOP)$/i.test(line)) {
            send('250 2.1.0 Ok');
          } else if (/^DATA$/i.test(line)) {
            dataMode = true;
            send('354 End data with <CR><LF>.<CR><LF>');
          } else if (/^QUIT$/i.test(line)) {
            send('221 2.0.0 Bye');
            socket.end();
          } else {
            send('250 2.0.0 Ok');
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      messages,
      port: server.address().port,
      async close() {
        for (const socket of sockets) socket.destroy();
        await new Promise((done) => server.close(done));
      }
    }));
  });
}

function normalizedMessage(raw) {
  return String(raw || '').replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
}

function linksIn(message) {
  return [...normalizedMessage(message).matchAll(/https?:\/\/[^\s"<>']+/g)]
    .map((match) => match[0])
    .map((link) => link.replace(/[),.;]+$/, ''))
    .filter((link) => /\/supplier\/rfq\/(?:shared\/|v1\.)/i.test(link));
}

function sharedTokenFrom(link) {
  return /\/supplier\/rfq\/shared\/([^/?#\s"']+)/i.exec(link)?.[1] || '';
}

function supplierTokenFrom(link) {
  return /\/supplier\/rfq\/([^/?#\s"']+)/i.exec(link)?.[1] || '';
}

function purchaseOrderLinksIn(message) {
  return [...normalizedMessage(message).matchAll(/https?:\/\/[^\s"<>']+/g)]
    .map((match) => match[0])
    .filter((link) => link.includes('/po-approval/review?token='));
}

function tokenFrom(link) {
  return /token=([^&\s"']+)/.exec(link)?.[1] || '';
}

function attachmentBuffer(raw, filename) {
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(raw || '').match(new RegExp(
    `Content-Disposition: attachment; filename="?${escaped}"?[\\s\\S]*?\\r?\\n\\r?\\n([\\s\\S]*?)\\r?\\n--`,
    'i'
  ));
  assert.ok(match, `Email should attach ${filename}`);
  return Buffer.from(match[1].replace(/\s/g, ''), 'base64');
}

test('purchase orders stay linked to their original department request', async () => {
  const stamp = Date.now();
  const department = await createDepartment(`QA PO Dept ${stamp}`);
  const supervisor = await createUser('QA PO Supervisor', `qa.po.supervisor.${stamp}@example.org`, 'supervisor', department.id);
  const requester = await createUser('QA PO Requester', `qa.po.requester.${stamp}@example.org`, 'requestor', department.id);

  const created = await submitRequest(requester, 'POLINK');
  assert.equal(created.response.status, 201, created.data.message);
  const requisitionId = created.data.id;

  const approved = await request(`/portal/supervisor/requisitions/${requisitionId}/decision`, {
    method: 'POST', user: supervisor, body: { decision: 'Approve' }
  });
  assert.equal(approved.response.status, 200, approved.data.message);
  const forwarded = await request(`/portal/supervisor/requisitions/${requisitionId}/route`, {
    method: 'POST', user: supervisor, body: { destination: 'Procurement' }
  });
  assert.equal(forwarded.response.status, 200, forwarded.data.message);

  const supplierName = `QA PO Supplier ${stamp}`;
  const supplierResponse = await request('/suppliers', {
    method: 'POST', user: admin, body: { name: supplierName, email: `qa.po.supplier.${stamp}@example.test` }
  });
  assert.equal(supplierResponse.response.status, 201, supplierResponse.data.message);
  const supplierId = supplierResponse.data.id;
  createdSupplierIds.push(supplierId);

  const rfq = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: { requisitionId, supplierIds: [supplierId], dueDate: futureBusinessDate() }
  });
  assert.equal(rfq.response.status, 201, rfq.data.message);
  createdRfqIds.push(rfq.data.id);

  const [quoteRows] = await pool.execute(
    `INSERT INTO quotations (rfq_id, supplier_id, amount, delivery_days, quality_score, rating_score, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
    [rfq.data.id, supplierId, 150, 5, 4, 4]
  );
  const [[requestItem]] = await pool.execute(
    'SELECT id, item_name AS itemName, description, quantity, unit FROM requisition_items WHERE requisition_id = ? ORDER BY id LIMIT 1',
    [requisitionId]
  );
  await pool.execute(
    `INSERT INTO quotation_items
       (quotation_id, requisition_item_id, item_name, description, quantity, unit, unit_price, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [quoteRows.insertId, requestItem.id, requestItem.itemName, requestItem.description,
      requestItem.quantity, requestItem.unit, 150 / Number(requestItem.quantity), 150]
  );
  const award = await request(`/rfqs/${rfq.data.id}/award`, {
    method: 'POST', user: admin, body: { quotationId: Number(quoteRows.insertId) }
  });
  assert.equal(award.response.status, 200, award.data.message);

  const purchaseOrder = await request('/purchase-orders', {
    method: 'POST', user: users.procurement,
    body: {
      rfqId: rfq.data.id, deliveryDate: futureBusinessDate(),
      preparedBySignature: await imageSignature(), approvedBySignature: await imageSignature()
    }
  });
  assert.equal(purchaseOrder.response.status, 201, purchaseOrder.data.message);
  createdPurchaseOrderIds.push(purchaseOrder.data.id);

  const orders = await request('/purchase-orders', { user: admin });
  assert.equal(orders.response.status, 200);
  const linkedOrder = orders.data.purchaseOrders.find((row) => Number(row.id) === purchaseOrder.data.id);
  assert.ok(linkedOrder, 'the new purchase order must appear in the purchase order list');
  assert.equal(Number(linkedOrder.requisitionId), requisitionId);
  assert.equal(Number(linkedOrder.rfqId), rfq.data.id);
  assert.equal(linkedOrder.requisition, created.data.reference);
  assert.equal(linkedOrder.supplier, supplierName);

  const document = await request(`/procurement/received-requests/${requisitionId}`, { user: users.procurement });
  assert.equal(document.response.status, 200);
  assert.ok(document.data.requisition.activity.some((entry) => entry.action === 'forwarded_to_procurement'));

  // Removing the Administrator Audit Logs screen must not remove backend audit
  // tracking or historical records.
  const audit = await request('/admin/audit-logs?entityType=purchase_order', { user: admin });
  assert.equal(audit.response.status, 200);
  assert.ok(audit.data.logs.some((log) =>
    log.action === 'created' && String(log.entityId) === String(purchaseOrder.data.id)
  ));
});

test('purchase orders calculate VAT, amount words, linkage and supplier data from the awarded quotation', async () => {
  const settingsBefore = await request('/admin/settings', { user: admin });
  assert.equal(settingsBefore.response.status, 200);
  const originalRate = settingsBefore.data.settings.tax_rate ?? 0;
  const configured = await request('/admin/settings', {
    method: 'PUT', user: admin, body: { settings: { tax_rate: 10 } }
  });
  assert.equal(configured.response.status, 200, configured.data.message);

  try {
    const context = await createAwardedPurchaseOrder('POCALC', {
      quoteAmount: 8996000, type: 'Capital', location: 'Warehouse 2',
      itemRemarks: 'Keep crates upright'
    });
    await pool.execute(
      "UPDATE purchase_orders SET supplier_pricing_status = 'Not requested' WHERE id = ?",
      [context.purchaseOrder.id]
    );
    const created = context.purchaseOrder;
    assert.equal(created.subtotal, 8996000);
    assert.equal(created.vatRate, 10);
    assert.equal(created.vatAmount, 899600);
    assert.equal(created.total, 9895600);
    assert.equal(created.amountInWords, amountInWords(9895600));

    const detail = await request(`/purchase-orders/${created.id}`, { user: users.procurement });
    assert.equal(detail.response.status, 200, detail.data.message);
    const order = detail.data.purchaseOrder;
    assert.ok(order, 'the detail response must include the purchaseOrder object');
    assert.equal(order.type, 'Capital');
    assert.equal(order.status, 'Pending approval');
    assert.equal(order.supplierContact, `${context.supplier.contactName} / ${context.supplier.phone} / ${context.supplier.email}`);
    assert.equal(order.supplierAddress, context.supplier.address);
    assert.equal(Number(order.requisitionId), context.requisition.id);
    assert.equal(Number(order.rfqId), context.rfq.id);
    assert.equal(order.requisition, context.requisition.reference);
    assert.equal(order.rfq, context.rfq.reference);
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].description, 'Official form line');
    assert.equal(order.items[0].unit, 'box');
    assert.equal(order.items[0].quantity, 2);
    assert.equal(order.items[0].lineTotal, 8996000);
    assert.equal(order.subtotal, 8996000);
    assert.equal(order.vatAmount, 899600);
    assert.equal(order.total, 9895600);
    assert.equal(order.amountInWords, amountInWords(9895600));
    assert.equal(order.preparedBy, users.procurement.name);
    assert.equal(order.approvedBy, null);
    assert.equal(order.approvedAt, null);

    const requesterDetail = await request(`/purchase-orders/${created.id}`, { user: context.requester });
    assert.equal(requesterDetail.response.status, 403);
    const requesterEdit = await request(`/purchase-orders/${created.id}`, {
      method: 'PATCH', user: context.requester,
      body: { items: [{ itemName: 'Not allowed', quantity: 1, unitPrice: 1 }] }
    });
    assert.equal(requesterEdit.response.status, 403);
    const supervisorEdit = await request(`/purchase-orders/${created.id}`, {
      method: 'PATCH', user: context.supervisor,
      body: { items: [{ itemName: 'Not allowed', quantity: 1, unitPrice: 1 }] }
    });
    assert.equal(supervisorEdit.response.status, 403);

    const edited = await request(`/purchase-orders/${created.id}`, {
      method: 'PATCH', user: users.procurement,
      body: {
        type: 'Urgent', supplierContact: 'Updated contact', supplierAddress: 'Updated address',
        subtotal: 1, vatAmount: 1, total: 1, amountInWords: 'Client supplied value'
      }
    });
    assert.equal(edited.response.status, 200, edited.data.message);
    assert.equal(edited.data.type, 'Urgent');
    assert.equal(edited.data.supplierContact, 'Updated contact');
    assert.equal(edited.data.supplierAddress, 'Updated address');
    assert.equal(edited.data.subtotal, 8996000);
    assert.equal(edited.data.vatRate, 10);
    assert.equal(edited.data.vatAmount, 899600);
    assert.equal(edited.data.total, 9895600);
    assert.equal(edited.data.amountInWords, amountInWords(9895600));
    assert.equal(edited.data.items.length, 1);
    assert.equal(edited.data.items[0].description, 'Official form line');
    assert.equal(edited.data.items[0].quantity, 2);
    assert.equal(edited.data.items[0].lineTotal, 8996000);
    assert.equal(edited.data.items[0].unitPrice, 4498000);

    const manualPrice = await request(`/purchase-orders/${created.id}`, {
      method: 'PATCH', user: users.procurement,
      body: { items: [{ id: order.items[0].id, itemName: 'Repriced item', quantity: 1, unitPrice: 1 }] }
    });
    assert.equal(manualPrice.response.status, 400);
    assert.match(manualPrice.data.message, /cannot be edited/i);

    const approval = await request(`/purchase-orders/${created.id}/decision`, {
      method: 'PATCH', user: admin, body: { decision: 'Approved' }
    });
    assert.equal(approval.response.status, 200, approval.data.message);
    const approvedDetail = await request(`/purchase-orders/${created.id}`, { user: users.procurement });
    assert.equal(approvedDetail.response.status, 200);
    assert.equal(approvedDetail.data.approvedBy, admin.name);
    assert.ok(approvedDetail.data.approvedAt);

    const locked = await request(`/purchase-orders/${created.id}`, {
      method: 'PATCH', user: users.procurement,
      body: { type: 'Late edit' }
    });
    assert.equal(locked.response.status, 409);
    assert.match(locked.data.message, /pending approval/i);
  } finally {
    const restored = await request('/admin/settings', {
      method: 'PUT', user: admin, body: { settings: { tax_rate: originalRate } }
    });
    assert.equal(restored.response.status, 200);
  }
});

test('official requisition and purchase order PDFs render the supplied form templates', async () => {
  const stamp = Date.now();
  const department = await createDepartment(`QA PDF Dept ${stamp}`);
  const supervisor = await createUser('QA PDF Supervisor', `qa.pdf.supervisor.${stamp}@example.org`, 'supervisor', department.id);
  const requester = await createUser('QA PDF Requester', `qa.pdf.requester.${stamp}@example.org`, 'requestor', department.id);

  const requisition = await submitRequest(requester, 'PDFREQ', {
    location: 'Records room',
    items: [{ itemName: 'Archive boxes', quantity: 5, unit: 'box', estimatedUnitCost: 20, remarks: 'Label each box' }]
  });
  assert.equal(requisition.response.status, 201, requisition.data.message);
  const approvalSignature = await imageSignature();
  const approved = await request(`/portal/supervisor/requisitions/${requisition.data.id}/decision`, {
    method: 'POST', user: supervisor, body: { decision: 'Approve', signature: approvalSignature }
  });
  assert.equal(approved.response.status, 200, approved.data.message);
  const approvedDetail = await request(`/portal/supervisor/requisitions/${requisition.data.id}`, { user: supervisor });
  assert.equal(approvedDetail.response.status, 200, approvedDetail.data.message);
  assert.match(approvedDetail.data.requisition.supervisorSignature, /^data:image\/webp;base64,/);

  const requisitionPdf = await binaryRequest(
    `/exports/record/requisition/${requisition.data.id}/pdf`, requester
  );
  assert.equal(requisitionPdf.response.status, 200);
  assert.equal(requisitionPdf.buffer.subarray(0, 5).toString(), '%PDF-');
  assertPdfIncludes(
    requisitionPdf.buffer,
    'MATERIAL REQUEST FORM',
    'Requesting Department:',
    'Location where the items are needed:',
    'Item #', 'Item Description', 'Quantity', 'Unity of Measures', 'Remarks',
    'Purposes the goods are requested for:',
    'Name(Requested by):', 'Signature:', 'Date:', 'Name(Approved by):',
    requester.name, supervisor.name, 'Records room', 'Label each box'
  );

  const pendingRequest = await submitRequest(requester, 'PDFPENDING', {
    location: 'Front desk',
    items: [{ itemName: 'Desk lamp', quantity: 1, unit: 'unit', estimatedUnitCost: 30 }]
  });
  assert.equal(pendingRequest.response.status, 201, pendingRequest.data.message);
  const pendingPdf = await binaryRequest(
    `/exports/record/requisition/${pendingRequest.data.id}/pdf`, requester
  );
  assert.equal(pendingPdf.response.status, 200);
  assertPdfIncludes(pendingPdf.buffer, 'Name(Approved by):');
  const pendingPdfText = pdfText(pendingPdf.buffer);
  assert.ok(!pendingPdfText.includes('Remarks'), 'empty item columns must not appear in the official PDF');
  assert.ok(!pendingPdfText.includes(supervisor.name),
    'approval details must stay blank until the Supervisor actually approves');

  const context = await createAwardedPurchaseOrder('PDFPO', { quoteAmount: 8996000 });
  const purchaseOrderId = context.purchaseOrder.id;
  await pool.execute(
    "UPDATE purchase_orders SET supplier_pricing_status = 'Not requested' WHERE id = ?",
    [purchaseOrderId]
  );
  const pendingOrderPdf = await binaryRequest(
    `/exports/record/purchaseOrder/${purchaseOrderId}/pdf`, users.procurement
  );
  assert.equal(pendingOrderPdf.response.status, 200);
  assert.equal(pendingOrderPdf.buffer.subarray(0, 5).toString(), '%PDF-');
  const pendingOrderPdfText = pdfText(pendingOrderPdf.buffer);
  assertPdfIncludes(
    pendingOrderPdf.buffer,
    'PURCHASE ORDER', 'Supplier:', 'P.O No:', 'Supplier Contact:', 'Type:',
    'Address:', 'Date:', 'Date of Delivery:',
    'Item No.', 'Quantity', 'Unit', 'Description', 'Prepared By:',
    context.purchaseOrder.reference, context.supplier.name, context.supplier.address,
    users.procurement.name
  );
  assert.ok(!pendingOrderPdfText.includes('Approved By:'));
  assert.doesNotMatch(
    pendingOrderPdfText,
    /Unit Price|Total Price|VAT:|Total Amount:|Total Amount in Words|Rwandan Francs|\bRWF\b/
  );
  assert.ok(!pendingOrderPdfText.includes(admin.name),
    'Approved By must stay blank until the purchase order is approved');

  const orderApproval = await request(`/purchase-orders/${purchaseOrderId}/decision`, {
    method: 'PATCH', user: admin, body: { decision: 'Approved' }
  });
  assert.equal(orderApproval.response.status, 200, orderApproval.data.message);
  const approvedOrderPdf = await binaryRequest(
    `/exports/record/purchaseOrder/${purchaseOrderId}/pdf`, users.procurement
  );
  assert.equal(approvedOrderPdf.response.status, 200);
  const approvedOrderPdfText = pdfText(approvedOrderPdf.buffer);
  assert.ok(approvedOrderPdfText.includes(admin.name),
    'Approved By must show the approver after approval');
  assert.ok(approvedOrderPdfText.includes('Approved By:'));
  assert.ok(!approvedOrderPdfText.includes('Prepared By:'),
    'the supplier-facing approved order must omit the Prepared By signature');
});

test('official purchase order PDF embeds large WebP signatures with the supplied design palette', async () => {
  const context = await createAwardedPurchaseOrder('PDFWEBP');
  const signature = await webpSignature();
  await pool.execute(
    "UPDATE purchase_orders SET prepared_signature = ?, approved_signature = ?, status = 'Approved', approved_at = NOW() WHERE id = ?",
    [signature, signature, context.purchaseOrder.id]
  );

  const pdf = await binaryRequest(
    `/exports/record/purchaseOrder/${context.purchaseOrder.id}/pdf`, users.procurement
  );
  assert.equal(pdf.response.status, 200);
  assertPdfIncludes(
    pdf.buffer, 'PURCHASE ORDER', 'Hope Haven', 'Supplier:', 'P.O No:',
    'Gentlemen:', 'Please furnish this office', 'Approved By:'
  );
  const purchaseOrderPdfText = pdfText(pdf.buffer);
  assert.ok(!purchaseOrderPdfText.includes('Prepared By:'));
  assert.ok(!purchaseOrderPdfText.includes('Activity and approval history'));

  const raw = pdf.buffer.toString('latin1');
  const imageCount = (raw.match(/\/Subtype\s*\/Image/g) || []).length;
  assert.ok(imageCount >= 2,
    `the logo and approver WebP signature should be embedded (found ${imageCount} image objects)`);
  assert.match(raw, /0\.070\d*\s+0\.239\d*\s+0\.227\d*\s+(?:scn|SCN)/,
    'the masthead and accents should use the deep teal from the design reference');
  assert.match(raw, /0\.956\d*\s+0\.968\d*\s+0\.964\d*\s+(?:scn|SCN)/,
    'the page should use the light gray outer background from the design reference');
  assert.equal((raw.match(/\/Type\s*\/Page\b/g) || []).length, 1,
    'the enlarged signatures must still fit on one page');

  const renderer = readFileSync(new URL('../src/services/exports.js', import.meta.url), 'utf8');
  assert.match(renderer, /fit: \[width - 24, 52\]/,
    'the approver signature should be embedded at the enlarged size');
  const purchaseRenderer = renderer.match(
    /async function drawPurchaseOrderDocument[\s\S]*?\n}\n\nexport async function renderRecordPdf/
  )?.[0] || '';
  assert.match(purchaseRenderer, /drawPurchaseOrderTable/);
  assert.doesNotMatch(purchaseRenderer, /drawGenericRecordDocument/);
});

test('supplier RFQ email delivery, secure links, statuses and retry use the real SMTP path', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL', 'PUBLIC_BASE_URL_FILE', 'EMAIL_WEBHOOK_SECRET'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const expectedPublicBase = process.env.PUBLIC_BASE_URL_FILE
    ? readFileSync(process.env.PUBLIC_BASE_URL_FILE, 'utf8').trim()
    : 'http://localhost:5173';
  let relay = null;
  let retryRelay = null;
  const stamp = Date.now();
  const emailDepartment = await createDepartment(`QA Email Dept ${stamp}`);
  const emailSupervisor = await createUser('QA Email Supervisor', `qa.email.supervisor.${stamp}@example.org`, 'supervisor', emailDepartment.id);
  const emailRequester = await createUser('QA Email Requester', `qa.email.requester.${stamp}@example.org`, 'requestor', emailDepartment.id);
  const emailApprover = await createUser('QA Email Approver', `qa.email.approver.${stamp}@example.org`, 'approver', emailDepartment.id);

  async function makeSupplier(name, email) {
    const response = await request('/suppliers', { method: 'POST', user: admin, body: { name, email } });
    assert.equal(response.response.status, 201, response.data.message);
    createdSupplierIds.push(response.data.id);
    return { id: response.data.id, name, email };
  }

  async function forwardedRequest(suffix) {
    const created = await submitRequest(emailRequester, suffix);
    assert.equal(created.response.status, 201, created.data.message);
    if (created.response.status === 201) createdRequisitionIds.push(created.data.id);
    const routed = await request(`/portal/supervisor/requisitions/${created.data.id}/route`, {
      method: 'POST', user: emailSupervisor, body: { destination: 'Head of Department' }
    });
    assert.equal(routed.response.status, 200, routed.data.message);
    const approved = await request(`/portal/hod/requisitions/${created.data.id}/decision`, {
      method: 'POST', user: emailApprover,
      body: { decision: 'Approve', destination: 'Procurement', comments: 'QA email test' }
    });
    assert.equal(approved.response.status, 200, approved.data.message);
    return created.data;
  }

  try {
    const unauthenticatedWebhook = await fetch(`${baseUrl}/email/webhooks/generic`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'delivered', providerMessageId: 'fake' })
    });
    assert.equal(unauthenticatedWebhook.status, 401);

    for (const endpoint of [
      { path: '/email/config', method: 'GET' },
      { path: '/email/verify', method: 'POST' },
      { path: '/email/test', method: 'POST' }
    ]) {
      const removed = await request(endpoint.path, { method: endpoint.method, user: users.procurement });
      assert.equal(removed.response.status, 404, `${endpoint.path} must no longer be exposed`);
    }

    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.smtp.${stamp}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = `qa.sender.${stamp}@hopehaven.test`;
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';
    process.env.EMAIL_WEBHOOK_SECRET = `qa-webhook-secret-${stamp}`;

    const supplierA = await makeSupplier(`QA Email Supplier A ${stamp}`, `qa.supplier.a.${stamp}@example.test`);
    const supplierB = await makeSupplier(`QA Email Supplier B ${stamp}`, `qa.supplier.b.${stamp}@example.test`);
    const supplierC = await makeSupplier(`QA Email Supplier C ${stamp}`, `qa.supplier.c.${stamp}@example.test`);
    const requisition = await forwardedRequest('EMAIL3');

    const idempotencyKey = `qa-rfq-${stamp}`;
    const rfq = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: {
        requisitionId: requisition.id,
        supplierIds: [supplierA.id, supplierB.id, supplierC.id],
        dueDate: futureBusinessDate(),
        idempotencyKey
      }
    });
    assert.equal(rfq.response.status, 201, rfq.data.message);
    createdRfqIds.push(rfq.data.id);
    assert.equal(rfq.data.emailDelivery.accepted, 3);
    assert.equal(rfq.data.emailDelivery.failed, 0);
    assert.equal(relay.messages.length, 3);

    const duplicate = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: {
        requisitionId: requisition.id,
        supplierIds: [supplierA.id, supplierB.id, supplierC.id],
        dueDate: futureBusinessDate(),
        idempotencyKey
      }
    });
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(duplicate.data.id, rfq.data.id);
    assert.equal(relay.messages.length, 3, 'a duplicate submission must not send another RFQ email');
    const sharedLink = await request(`/rfqs/${rfq.data.id}/shared-link`, {
      method: 'POST', user: users.procurement
    });
    assert.equal(sharedLink.response.status, 200, sharedLink.data.message);
    assert.equal(sharedLink.data.responseLink, rfq.data.emailDelivery.responseLink);

    const deliveryResponse = await request(`/rfqs/${rfq.data.id}/email-deliveries`, { user: users.procurement });
    assert.equal(deliveryResponse.response.status, 200);
    assert.equal(deliveryResponse.data.deliveries.length, 3);
    assert.equal(deliveryResponse.data.summary['Accepted by Email Provider'], 3);
    assert.equal(deliveryResponse.data.summary.Delivered, 0, 'SMTP acceptance must never be reported as Delivered');
    const privateTokens = [];
    relay.messages.forEach((message, index) => {
      const supplier = [supplierA, supplierB, supplierC][index];
      const links = linksIn(message);
      // Multipart HTML + plain text legitimately repeat the same URL.
      assert.equal(new Set(links).size, 1,
        `each email must contain only one distinct named RFQ link: ${[...new Set(links)].map((link) => {
          const index = normalizedMessage(message).indexOf(link);
          const context = normalizedMessage(message).slice(Math.max(0, index - 100), index);
          return `${context.includes('href=') ? 'HTML' : 'text'} ${link.split('?')[0]}?token=[redacted]`;
        }).join(', ')}`);
      assert.ok(links[0].startsWith(`${expectedPublicBase.replace(/\/+$/, '')}/supplier/rfq/v1.`));
      privateTokens.push(supplierTokenFrom(links[0]));
      assert.ok(privateTokens[index], 'RFQ link must contain a supplier token');
      assert.match(normalizedMessage(message), /HHR\/\d{2}\/\d{2}\/\d{4}/);
      assert.ok(!normalizedMessage(message).includes(rfq.data.reference), 'supplier email uses the requisition reference, not the internal RFQ reference');
      assert.ok(normalizedMessage(message).includes('QA item EMAIL3'));
      assert.doesNotMatch(normalizedMessage(message), /enter your supplier name in the quotation form/i);
      assert.doesNotMatch(normalizedMessage(message), /rfq-sender-signature|Content-ID: <rfq-sender-signature>/i);
      assert.ok(!/Unit price|Estimated unit price|GRAND TOTAL/i.test(normalizedMessage(message)));
      const others = [supplierA, supplierB, supplierC].filter((entry) => entry.id !== supplier.id);
      for (const other of others) assert.ok(!normalizedMessage(message).includes(other.email));
    });
    assert.equal(new Set(privateTokens).size, 3, 'each registered supplier must receive their own named RFQ link');
    assert.equal(rfq.data.emailDelivery.responseLink, sharedLink.data.responseLink);
    for (let index = 0; index < privateTokens.length; index += 1) {
      const opened = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(privateTokens[index])}`);
      assert.equal(opened.status, 200);
      const document = await opened.json();
      assert.equal(document.rfq.supplier.name, [supplierA, supplierB, supplierC][index].name);
    }

    const sharedToken = sharedTokenFrom(sharedLink.data.responseLink);
    const sharedPage = await fetch(`${baseUrl}/supplier/rfq/shared/${encodeURIComponent(sharedToken)}`);
    assert.equal(sharedPage.status, 200);
    const sharedPageData = await sharedPage.json();
    assert.equal(sharedPageData.rfq.reference, rfq.data.reference);
    assert.ok(Array.isArray(sharedPageData.rfq.items));
    assert.equal(Object.hasOwn(sharedPageData, 'suppliers'), false);
    assert.equal(sharedPageData.rfq.supplier, null);
    assert.equal(sharedPageData.rfq.quotation, null);
    const externalSupplierName = `QA External Supplier ${stamp}`;
    const externalSupplierCompany = `QA External Company ${stamp}`;
    const externalSupplierSelection = await fetch(`${baseUrl}/supplier/rfq/shared/${encodeURIComponent(sharedToken)}/select-supplier`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplierName: externalSupplierName, company: externalSupplierCompany })
    });
    const externalSupplier = await externalSupplierSelection.json();
    assert.equal(externalSupplierSelection.status, 200, externalSupplier.message);
    const externalSupplierPage = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(externalSupplier.supplierToken)}`);
    assert.equal(externalSupplierPage.status, 200);
    const externalSupplierDocument = await externalSupplierPage.json();
    assert.equal(externalSupplierDocument.rfq.supplier.name, externalSupplierName);
    assert.equal(externalSupplierDocument.rfq.supplier.company, externalSupplierCompany);
    const [[externalSupplierRecord]] = await pool.execute(
      'SELECT id FROM suppliers WHERE name = ? AND company = ? ORDER BY id DESC LIMIT 1',
      [externalSupplierName, externalSupplierCompany]
    );
    assert.ok(externalSupplierRecord);
    createdSupplierIds.push(Number(externalSupplierRecord.id));
    const externalItems = externalSupplierDocument.rfq.items.map((item) => ({
      requisitionItemId: item.requisitionItemId,
      unitPrice: 125
    }));
    const externalQuote = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(externalSupplier.supplierToken)}/quotation`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company: externalSupplierCompany,
        deliveryDays: 5,
        items: externalItems
      })
    });
    assert.equal(externalQuote.status, 200, await externalQuote.text());
    const [[externalSupplierCounts]] = await pool.execute(
      `SELECT COUNT(DISTINCT fs.supplier_id) AS supplierCount, COUNT(DISTINCT q.id) AS quotationCount
         FROM rfq_suppliers fs
         LEFT JOIN quotations q ON q.rfq_id = fs.rfq_id AND q.supplier_id = fs.supplier_id
        WHERE fs.rfq_id = ? AND fs.supplier_id = ?`,
      [rfq.data.id, externalSupplierRecord.id]
    );
    assert.equal(Number(externalSupplierCounts.supplierCount), 1);
    assert.equal(Number(externalSupplierCounts.quotationCount), 1);

    const tokens = [];
    for (let index = 0; index < 3; index += 1) {
      const supplier = [supplierA, supplierB, supplierC][index];
      const selection = await fetch(`${baseUrl}/supplier/rfq/shared/${encodeURIComponent(sharedToken)}/select-supplier`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ supplierName: supplier.name })
      });
      const selected = await selection.json();
      assert.equal(selection.status, 200, selected.message);
      tokens.push(selected.supplierToken);
      assert.ok(tokens[index]);
      assert.equal(tokens[index], privateTokens[index], 'shared-link selection resolves to the supplier email link');

      const opened = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(tokens[index])}`);
      assert.equal(opened.status, 200);
      const document = await opened.json();
      assert.equal(document.rfq.supplier.name, supplier.name);
      assert.equal(document.rfq.reference, rfq.data.reference);
      assert.ok(Array.isArray(document.rfq.items));
      assert.equal(Object.hasOwn(document.rfq, 'total'), false);
      assert.equal(Object.hasOwn(document.rfq.items[0], 'estimatedUnitCost'), false);
      assert.equal(Object.hasOwn(document.rfq.items[0], 'lineTotal'), false);
      const items = document.rfq.items.map((item, itemIndex) => ({
        requisitionItemId: item.requisitionItemId,
        unitPrice: 100 + index + itemIndex
      }));

      const quote = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(tokens[index])}/quotation`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 100 + index,
          deliveryDays: 5 + index,
          notes: `QA quote ${index}`,
          items
        })
      });
      assert.equal(quote.status, 200, await quote.text());
    }
    assert.equal(new Set(tokens).size, 3, 'supplier selection must issue a supplier-specific form token');
    const resubmitSelection = await fetch(`${baseUrl}/supplier/rfq/shared/${encodeURIComponent(sharedToken)}/select-supplier`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplierName: supplierA.name })
    });
    assert.equal(resubmitSelection.status, 200);
    const resubmitData = await resubmitSelection.json();
    assert.equal(resubmitData.alreadySubmitted, true, 'a submitted supplier must be reported as already submitted');
    assert.equal(resubmitData.supplierToken, privateTokens[0], 'a submitted supplier must resolve back to their locked form');
    await pool.execute(
      'UPDATE rfq_link_tokens SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE token_hash = ?',
      [hashRfqToken(tokens[1])]
    );
    const expiredLink = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(tokens[1])}`);
    assert.equal(expiredLink.status, 410);
    assert.match((await expiredLink.json()).message, /expired/i);

    const supplierADelivery = deliveryResponse.data.deliveries.find((row) => Number(row.supplierId) === supplierA.id);
    const messagesBeforeResend = relay.messages.length;
    const replacement = await request(
      `/rfqs/${rfq.data.id}/email-deliveries/${supplierADelivery.id}/resend`,
      { method: 'POST', user: users.procurement }
    );
    assert.equal(replacement.response.status, 200, replacement.data.message);
    assert.equal(relay.messages.length, messagesBeforeResend + 1);
    const replacementToken = supplierTokenFrom(linksIn(relay.messages[relay.messages.length - 1])[0]);
    assert.ok(replacementToken);
    assert.equal(replacementToken, privateTokens[0], 'resending to a supplier must reuse their named link');
    const replacementLink = await fetch(`${baseUrl}/supplier/rfq/${encodeURIComponent(replacementToken)}`);
    assert.equal(replacementLink.status, 200);
    const replacementDocument = await replacementLink.json();
    assert.equal(replacementDocument.rfq.supplier.name, supplierA.name);

    const quotes = await request(`/rfqs/${rfq.data.id}/quotations`, { user: users.procurement });
    assert.equal(quotes.data.quotations.length, 4);
    const openedStatus = await request(`/rfqs/${rfq.data.id}/email-deliveries`, { user: users.procurement });
    assert.equal(openedStatus.data.summary.Opened, 4, 'each private link opening marks its supplier delivery as opened');

    const noFailedRetry = await request(`/rfqs/${rfq.data.id}/emails/retry-failed`, { method: 'POST', user: users.procurement });
    assert.equal(noFailedRetry.data.result.accepted, 0, 'retry must not resend to Suppliers already accepted');

    const singleSupplier = await makeSupplier(`QA Email Single Supplier ${stamp}`, `qa.supplier.single.${stamp}@example.test`);
    const singleRequisition = await forwardedRequest('EMAIL1');
    const messagesBeforeSingleRfq = relay.messages.length;
    const singleRfq = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: { requisitionId: singleRequisition.id, supplierIds: [singleSupplier.id], dueDate: futureBusinessDate() }
    });
    assert.equal(singleRfq.response.status, 201, singleRfq.data.message);
    createdRfqIds.push(singleRfq.data.id);
    assert.equal(singleRfq.data.emailDelivery.accepted, 1);
    assert.equal(singleRfq.data.emailDelivery.failed, 0);
    assert.equal(relay.messages.length, messagesBeforeSingleRfq + 1);
    assert.equal(linksIn(relay.messages[relay.messages.length - 1]).length > 0, true);
    const singleDeliveries = await request(`/rfqs/${singleRfq.data.id}/email-deliveries`, { user: users.procurement });
    assert.equal(singleDeliveries.data.deliveries.length, 1);
    assert.equal(singleDeliveries.data.deliveries[0].recipientEmail, singleSupplier.email);
    assert.equal(singleDeliveries.data.deliveries[0].status, 'Accepted by Email Provider');

    const invalidSupplier = await makeSupplier(`QA Invalid Email ${stamp}`, 'not-an-email');
    const validSupplier = await makeSupplier(`QA Valid Email ${stamp}`, `qa.valid.${stamp}@example.test`);
    const secondRequisition = await forwardedRequest('EMAILINV');
    const messagesBeforeInvalidRfq = relay.messages.length;
    const invalidRfq = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: { requisitionId: secondRequisition.id, supplierIds: [invalidSupplier.id, validSupplier.id], dueDate: futureBusinessDate() }
    });
    assert.equal(invalidRfq.response.status, 201, invalidRfq.data.message);
    createdRfqIds.push(invalidRfq.data.id);
    assert.equal(invalidRfq.data.emailDelivery.failed, 1);
    assert.equal(relay.messages.length, messagesBeforeInvalidRfq + 1);
    const invalidDeliveries = await request(`/rfqs/${invalidRfq.data.id}/email-deliveries`, { user: users.procurement });
    const invalidRecord = invalidDeliveries.data.deliveries.find((row) => row.supplierId === invalidSupplier.id);
    assert.equal(invalidRecord.status, 'Failed');
    assert.equal(invalidRecord.errorDetails.code, 'INVALID_RECIPIENT');

    const probe = net.createServer();
    await new Promise((done) => probe.listen(0, '127.0.0.1', done));
    const closedPort = probe.address().port;
    await new Promise((done) => probe.close(done));
    process.env.SMTP_PORT = String(closedPort);
    const failureRequisition = await forwardedRequest('EMAILFAIL');
    const failedSupplierA = await makeSupplier(`QA Failure Supplier A ${stamp}`, `qa.failure.a.${stamp}@example.test`);
    const failedSupplierB = await makeSupplier(`QA Failure Supplier B ${stamp}`, `qa.failure.b.${stamp}@example.test`);
    const failedRfq = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: { requisitionId: failureRequisition.id, supplierIds: [failedSupplierA.id, failedSupplierB.id], dueDate: futureBusinessDate() }
    });
    assert.equal(failedRfq.response.status, 201, failedRfq.data.message);
    createdRfqIds.push(failedRfq.data.id);
    assert.equal(failedRfq.data.emailDelivery.failed, 2);
    assert.equal(relay.messages.length, messagesBeforeInvalidRfq + 1, 'a provider failure must not produce a queued message');
    const failedDeliveries = await request(`/rfqs/${failedRfq.data.id}/email-deliveries`, { user: users.procurement });
    assert.equal(failedDeliveries.data.summary.Failed, 2);
    assert.ok(failedDeliveries.data.deliveries.every((row) => row.errorDetails?.message));

    retryRelay = await startTestSmtp();
    process.env.SMTP_PORT = String(retryRelay.port);
    const retried = await request(`/rfqs/${failedRfq.data.id}/emails/retry-failed`, { method: 'POST', user: users.procurement });
    assert.equal(retried.data.result.accepted, 2);
    assert.equal(retried.data.summary.Failed, 0);
    assert.equal(retryRelay.messages.length, 2);

    const acceptedDelivery = retried.data.deliveries.find((row) => row.providerMessageId);
    const webhook = await fetch(`${baseUrl}/email/webhooks/generic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-email-webhook-secret': process.env.EMAIL_WEBHOOK_SECRET },
      body: JSON.stringify({ status: 'delivered', providerMessageId: acceptedDelivery.providerMessageId, recipient: acceptedDelivery.recipientEmail })
    });
    assert.equal(webhook.status, 202);
    const afterWebhook = await request(`/rfqs/${failedRfq.data.id}/email-deliveries`, { user: users.procurement });
    assert.ok(afterWebhook.data.deliveries.some((row) => row.status === 'Delivered' && row.deliveredAt));

    const publicLinkFailureRequisition = await forwardedRequest('EMAILPUBLIC');
    const publicLinkFailureSupplier = await makeSupplier(
      `QA Public URL Failure Supplier ${stamp}`,
      `qa.public.url.failure.${stamp}@example.test`
    );
    process.env.PUBLIC_BASE_URL_FILE = path.resolve(`missing-public-url-${stamp}`);
    const publicLinkFailure = await request('/rfqs', {
      method: 'POST', user: users.procurement,
      body: {
        requisitionId: publicLinkFailureRequisition.id,
        supplierIds: [publicLinkFailureSupplier.id],
        dueDate: futureBusinessDate()
      }
    });
    assert.equal(publicLinkFailure.response.status, 201, publicLinkFailure.data.message);
    createdRfqIds.push(publicLinkFailure.data.id);
    assert.equal(publicLinkFailure.data.emailDelivery.failed, 1);
    assert.equal(publicLinkFailure.data.emailDelivery.publicLinkUnavailable, true);
    const publicLinkDeliveries = await request(
      `/rfqs/${publicLinkFailure.data.id}/email-deliveries`, { user: users.procurement }
    );
    assert.equal(publicLinkDeliveries.data.deliveries[0].status, 'Failed');
    assert.equal(publicLinkDeliveries.data.deliveries[0].errorDetails.reason, 'public_frontend_unavailable');
  } finally {
    if (relay) await relay.close();
    if (retryRelay) await retryRelay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('purchase order send-for-approval uses secure links, real SMTP, recipient-only decisions and full history', async () => {
  const envNames = [
    'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER',
    'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL', 'PO_APPROVAL_LINK_HOURS',
    'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_MAILBOX',
    'GOOGLE_OAUTH_REDIRECT_URI', 'GOOGLE_TOKEN_ENCRYPTION_KEY'
  ];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let relay = null;
  const stamp = Date.now();

  // Create the procurement fixtures while email is still unconfigured so the
  // relay captures only the approval workflow messages asserted below.
  const approver = await createUser('QA PO Administrator', `qa.po.approver.${stamp}@example.org`, 'admin', null);
  const otherApprover = await createUser('QA PO Administrator Two', `qa.po.approver.two.${stamp}@example.org`, 'admin', null);
  const inactiveApprover = await createUser('QA Inactive PO Administrator', `qa.po.approver.inactive.${stamp}@example.org`, 'admin', null, false);
  const approveOrder = await createAwardedPurchaseOrder('POAPPA', { quoteAmount: 1234567 });
  const rejectOrder = await createAwardedPurchaseOrder('POAPPR', { quoteAmount: 2345678 });
  const securityOrder = await createAwardedPurchaseOrder('POAPPS', { quoteAmount: 3456789 });
  const missingConfigOrder = await createAwardedPurchaseOrder('POAPPM', { quoteAmount: 4567890 });
  for (const fixture of [approveOrder, rejectOrder, securityOrder, missingConfigOrder]) {
    await pool.execute(
      "UPDATE purchase_orders SET supplier_pricing_status = 'Not requested' WHERE id = ?",
      [fixture.purchaseOrder.id]
    );
  }

  function reviewTokenFor(reference) {
    const messages = relay.messages.filter((raw) => (
      purchaseOrderLinksIn(raw).length > 0 && normalizedMessage(raw).includes(reference)
    ));
    assert.ok(messages.length, `An approval email for ${reference} must be captured by the test SMTP relay.`);
    // A PO can be sent more than once; callers always want the newest link.
    const message = messages[messages.length - 1];
    const links = purchaseOrderLinksIn(message);
    assert.equal(new Set(links).size, 1, 'each approval email must contain one distinct review link');
    return tokenFrom(links[0]);
  }

  async function approvalRow(id) {
    const [[row]] = await pool.execute(
      `SELECT id, purchase_order_id AS purchaseOrderId, po_reference AS poReference,
         total, token_hash AS tokenHash, status, message, sender_email AS senderEmail,
         recipient_user_id AS recipientUserId, recipient_email AS recipientEmail,
         sent_at AS sentAt, expires_at AS expiresAt, viewed_at AS viewedAt,
         decided_at AS decidedAt, decision_comment AS decisionComment
       FROM purchase_order_approval_requests WHERE id = ?`,
      [id]
    );
    assert.ok(row, `Approval request ${id} must exist.`);
    return row;
  }

  async function auditActions(orderId) {
    const [rows] = await pool.execute(
      `SELECT action, details, previous_status AS previousStatus, new_status AS newStatus
         FROM audit_logs WHERE entity_type = 'purchase_order' AND entity_id = ? ORDER BY id`,
      [String(orderId)]
    );
    return rows;
  }

  function assertAudit(actions, action) {
    assert.ok(actions.some((row) => row.action === action), `Audit history must contain ${action}.`);
  }

  async function assertFinancialsUnchanged(orderId, before) {
    const response = await request(`/purchase-orders/${orderId}`, { user: users.procurement });
    assert.equal(response.response.status, 200);
    for (const field of ['subtotal', 'vatRate', 'vatAmount', 'total', 'deliveryDate']) {
      assert.deepEqual(response.data.purchaseOrder[field], before[field], `${field} must not change during approval`);
    }
    assert.deepEqual(
      response.data.purchaseOrder.items.map((item) => item.itemName),
      before.items.map((item) => item.itemName)
    );
  }

  try {
    await pool.execute(
      'INSERT INTO hod_department_assignments (user_id, department_id) VALUES (?, ?)',
      [users.legacy.id, approveOrder.department.id]
    );
    const eligible = await request(
      `/purchase-orders/approvers?purchaseOrderId=${approveOrder.purchaseOrder.id}`,
      { user: users.procurement }
    );
    assert.equal(eligible.response.status, 200, eligible.data.message);
    const eligibleIds = new Set(eligible.data.users.map((user) => user.id));
    assert.ok(!eligibleIds.has(admin.id), 'Administrators are not chosen as purchase order approvers');
    assert.ok(!eligibleIds.has(inactiveApprover.id), 'an inactive user must not be selectable');
    assert.ok(eligibleIds.has(users.legacy.id), 'the Head of Department (Approver) must be selectable for purchase orders');
    assert.equal(
      eligible.data.users.find((user) => user.id === users.legacy.id)?.department,
      `${departments.a.name}, ${approveOrder.department.name}`,
      'the recipient dropdown data must include every department the approver heads'
    );

    assert.ok(!eligibleIds.has(users.procurement.id), 'Procurement must not be selectable as its own approver');
    assert.ok(!eligibleIds.has(approveOrder.requester.id), 'a Requester must not be selectable');
    const requesterBlocked = await request('/purchase-orders/approvers', { user: users.requesterA });
    assert.equal(requesterBlocked.response.status, 403);

    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.po.smtp.${stamp}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = `qa.po.sender.${stamp}@hopehaven.test`;
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';
    process.env.PO_APPROVAL_LINK_HOURS = '72';

    const approveId = approveOrder.purchaseOrder.id;
    const beforeApprove = await request(`/purchase-orders/${approveId}`, { user: users.procurement });
    assert.equal(beforeApprove.response.status, 200);
    assert.equal(beforeApprove.data.purchaseOrder.status, 'Pending approval');
    const approveReference = beforeApprove.data.purchaseOrder.reference;
    const senderMessage = 'Please verify the awarded quotation totals.';

    for (const recipientId of [0, approveOrder.supplier.id, inactiveApprover.id, users.procurement.id]) {
      const rejected = await request(`/purchase-orders/${approveId}/send-for-approval`, {
        method: 'POST', user: users.procurement, body: { recipientId }
      });
      assert.equal(rejected.response.status, 400, `recipientId ${recipientId} must be rejected`);
    }
    const selfSend = await request(`/purchase-orders/${approveId}/send-for-approval`, {
      method: 'POST', user: admin, body: { recipientId: admin.id }
    });
    assert.equal(selfSend.response.status, 400);
    assert.match(selfSend.data.message, /another authorized user/i);
    assert.equal(relay.messages.length, 0, 'invalid recipients must not receive email');

    const sentApprove = await request(`/purchase-orders/${approveId}/send-for-approval`, {
      method: 'POST', user: users.procurement,
      body: { recipientId: approver.id, message: senderMessage }
    });
    assert.equal(sentApprove.response.status, 200, sentApprove.data.message);
    assert.match(sentApprove.data.message, /^Sent for approval\.$/);
    assert.equal(sentApprove.data.emailDelivery.ok, true);
    assert.equal(sentApprove.data.emailDelivery.status, 'Accepted by Email Provider');
    assert.equal(relay.messages.length, 1);
    assert.equal(sentApprove.data.approval.status, 'Pending');
    assert.equal(sentApprove.data.approval.purchaseOrder.status, 'Pending approval');
    assert.equal(sentApprove.data.approval.purchaseOrder.total, undefined);
    assert.ok(sentApprove.data.approval.purchaseOrder.items.every(
      (item) => item.unitPrice === undefined && item.lineTotal === undefined
    ));
    assert.equal(sentApprove.data.approval.message, senderMessage);
    assert.equal(sentApprove.data.approval.sender.email, users.procurement.email);
    assert.equal(sentApprove.data.approval.recipient.email, approver.email);

    const reviewMessage = normalizedMessage(relay.messages[0]);
    for (const expected of [
      'View Purchase Order', approveReference, beforeApprove.data.purchaseOrder.supplier,
      String(beforeApprove.data.purchaseOrder.deliveryDate).slice(0, 10),
      senderMessage, approver.email
    ]) {
      assert.ok(reviewMessage.includes(expected), `approval email must include ${expected}`);
    }
    assert.doesNotMatch(reviewMessage, /Total amount:|RWF/);
    const approveToken = reviewTokenFor(approveReference);
    assert.match(approveToken, /^[A-Za-z0-9_-]{43}$/, 'the token must be 256 bits in base64url form');
    const approveLink = purchaseOrderLinksIn(relay.messages[0])[0];
    assert.ok(approveLink.startsWith('http://localhost:5173/#/po-approval/review?token='));
    assert.ok(!approveLink.includes('id='), 'the public URL must not contain a database identifier');
    assert.ok(!approveLink.includes(`/purchase-orders/${approveId}`));

    const sentRow = await approvalRow(sentApprove.data.approval.id);
    assert.equal(sentRow.tokenHash, createHash('sha256').update(approveToken).digest('hex'));
    assert.notEqual(sentRow.tokenHash, approveToken, 'the raw token must never be stored');
    const [[plaintextMatches]] = await pool.execute(
      'SELECT COUNT(*) AS total FROM purchase_order_approval_requests WHERE token_hash = ?',
      [approveToken]
    );
    assert.equal(plaintextMatches.total, 0);
    assert.equal(sentRow.status, 'Pending');
    assert.equal(sentRow.recipientUserId, approver.id);
    assert.equal(sentRow.message, senderMessage);
    const sentActions = await auditActions(approveId);
    assertAudit(sentActions, 'sent_for_approval');
    assertAudit(sentActions, 'review_email_sent');
    assert.equal(JSON.parse(sentActions.find((row) => row.action === 'sent_for_approval').details).recipientEmail, approver.email);

    const publicPath = `/purchase-order-approvals/${approveToken}`;
    const anonymousView = await request(publicPath);
    assert.equal(anonymousView.response.status, 401);
    assert.match(anonymousView.data.message, /Sign in with the intended recipient/i);
    assert.ok(!JSON.stringify(anonymousView.data).includes(approveReference), 'the PO must not be revealed before sign-in');
    const wrongUserView = await request(publicPath, { user: otherApprover });
    assert.equal(wrongUserView.response.status, 403);
    assert.ok(!JSON.stringify(wrongUserView.data).includes(approveReference), 'a forwarded link must not reveal the PO');
    const wrongRoleView = await request(publicPath, { user: users.procurement });
    assert.equal(wrongRoleView.response.status, 403);

    const viewed = await request(publicPath, { user: approver });
    assert.equal(viewed.response.status, 200, viewed.data.message);
    assert.equal(viewed.data.approval.purchaseOrder.reference, approveReference);
    assert.equal(viewed.data.approval.purchaseOrder.total, undefined);
    assert.ok(viewed.data.approval.purchaseOrder.items.every(
      (item) => item.unitPrice === undefined && item.lineTotal === undefined
    ));
    assert.equal(viewed.data.approval.purchaseOrder.preparedBy, users.procurement.name);
    assert.equal(viewed.data.approval.purchaseOrder.rfq, approveOrder.rfq.reference);
    assert.equal(viewed.data.approval.sender.name, users.procurement.name);
    assert.equal(viewed.data.approval.recipient.email, approver.email);
    assert.equal(viewed.data.approval.message, senderMessage);
    assert.ok(viewed.data.approval.viewedAt, 'viewing must be recorded');
    assert.ok(Array.isArray(viewed.data.approval.purchaseOrder.items));
    await request(publicPath, { user: approver });
    assert.equal((await auditActions(approveId)).filter((row) => row.action === 'approval_link_viewed').length, 1);

    const noReason = await request(`${publicPath}/decision`, {
      method: 'POST', user: approver, body: { decision: 'Rejected' }
    });
    assert.equal(noReason.response.status, 400);
    assert.match(noReason.data.message, /reason is required/i);
    const unauthorizedDecision = await request(`${publicPath}/decision`, {
      method: 'POST', user: otherApprover, body: { decision: 'Approved' }
    });
    assert.equal(unauthorizedDecision.response.status, 403);
    assert.equal(relay.messages.length, 1, 'an invalid or unauthorized decision must not notify anyone');

    const missingSignature = await request(`${publicPath}/decision`, {
      method: 'POST', user: approver,
      body: { decision: 'Approved', comment: 'Amounts verified against the awarded quotation.' }
    });
    assert.equal(missingSignature.response.status, 400);
    assert.match(missingSignature.data.message, /signature image before approving/i);

    const approvalSignature = await imageSignature();
    const approved = await request(`${publicPath}/decision`, {
      method: 'POST', user: approver,
      body: {
        decision: 'Approved', comment: 'Amounts verified against the awarded quotation.',
        signature: approvalSignature
      }
    });
    assert.equal(approved.response.status, 200, approved.data.message);
    assert.equal(approved.data.approval.status, 'Approved');
    assert.equal(approved.data.approval.purchaseOrder.status, 'Approved');
    assert.equal(approved.data.approval.purchaseOrder.approvedBy, approver.name);
    assert.match(approved.data.approval.purchaseOrder.approvedSignature, /^data:image\/webp;base64,/);
    assert.equal(approved.data.approval.decisionComment, 'Amounts verified against the awarded quotation.');
    assert.equal(approved.data.emailDelivery.ok, true);
    assert.equal(relay.messages.length, 2);
    const approvalEmail = normalizedMessage(relay.messages[1]);
    assert.ok(approvalEmail.includes(approveReference));
    assert.ok(approvalEmail.includes('has been approved'));
    assert.ok(approvalEmail.includes(approver.name));
    assert.ok(approvalEmail.includes('Amounts verified against the awarded quotation.'));
    assert.ok(approvalEmail.includes(users.procurement.email));
    assert.ok(approvalEmail.includes('/#/admin/Procurement%20Processing'));
    await assertFinancialsUnchanged(approveId, beforeApprove.data.purchaseOrder);
    const replay = await request(`${publicPath}/decision`, {
      method: 'POST', user: approver, body: { decision: 'Rejected', comment: 'Changed my mind.' }
    });
    assert.equal(replay.response.status, 409, 'a decided link must not be reusable');
    const approvedActions = await auditActions(approveId);
    assertAudit(approvedActions, 'approved');
    assertAudit(approvedActions, 'decision_email_sent');
    assert.equal(JSON.parse(approvedActions.find((row) => row.action === 'approved').details).recipientUserId, approver.id);

    const rejectId = rejectOrder.purchaseOrder.id;
    const beforeReject = await request(`/purchase-orders/${rejectId}`, { user: users.procurement });
    const rejectReference = beforeReject.data.purchaseOrder.reference;
    const sentReject = await request(`/purchase-orders/${rejectId}/send-for-approval`, {
      method: 'POST', user: users.procurement, body: { recipientId: otherApprover.id, message: 'Check supplier history.' }
    });
    assert.equal(sentReject.response.status, 200, sentReject.data.message);
    const rejectToken = reviewTokenFor(rejectReference);
    assert.notEqual(rejectToken, approveToken);
    const rejectPublicPath = `/purchase-order-approvals/${rejectToken}`;
    const rejectView = await request(rejectPublicPath, { user: otherApprover });
    assert.equal(rejectView.response.status, 200, rejectView.data.message);
    const rejected = await request(`${rejectPublicPath}/decision`, {
      method: 'POST', user: otherApprover,
      body: { decision: 'Rejected', comment: 'The supplier failed the quality review.' }
    });
    assert.equal(rejected.response.status, 200, rejected.data.message);
    assert.equal(rejected.data.approval.status, 'Rejected');
    assert.equal(rejected.data.approval.purchaseOrder.status, 'Rejected');
    assert.equal(rejected.data.approval.decisionComment, 'The supplier failed the quality review.');
    assert.equal(rejected.data.emailDelivery.ok, true);
    assert.equal(relay.messages.length, 4);
    const rejectionEmail = normalizedMessage(relay.messages[3]);
    assert.ok(rejectionEmail.includes(rejectReference));
    assert.ok(rejectionEmail.includes('has been rejected'));
    assert.ok(rejectionEmail.includes('The supplier failed the quality review.'));
    assert.ok(rejectionEmail.includes(users.procurement.email));
    await assertFinancialsUnchanged(rejectId, beforeReject.data.purchaseOrder);
    assertAudit(await auditActions(rejectId), 'rejected');

    const secureId = securityOrder.purchaseOrder.id;
    const beforeSecure = await request(`/purchase-orders/${secureId}`, { user: users.procurement });
    const secureReference = beforeSecure.data.purchaseOrder.reference;
    const firstSend = await request(`/purchase-orders/${secureId}/send-for-approval`, {
      method: 'POST', user: users.procurement, body: { recipientId: approver.id }
    });
    assert.equal(firstSend.response.status, 200, firstSend.data.message);
    const firstToken = reviewTokenFor(secureReference);
    const revoked = await request(`/purchase-orders/${secureId}/approvals/${firstSend.data.approval.id}/revoke`, {
      method: 'PATCH', user: users.procurement, body: {}
    });
    assert.equal(revoked.response.status, 200, revoked.data.message);
    assert.equal((await approvalRow(firstSend.data.approval.id)).status, 'Revoked');
    const revokedView = await request(`/purchase-order-approvals/${firstToken}`, { user: approver });
    assert.equal(revokedView.response.status, 410);
    assert.match(revokedView.data.message, /revoked/i);
    const revokedDecision = await request(`/purchase-order-approvals/${firstToken}/decision`, {
      method: 'POST', user: approver, body: { decision: 'Approved' }
    });
    assert.equal(revokedDecision.response.status, 410);
    const genericBlocked = await request(`/purchase-orders/${secureId}/decision`, {
      method: 'PATCH', user: approver, body: { decision: 'Approved' }
    });
    assert.equal(genericBlocked.response.status, 409);
    assert.match(genericBlocked.data.message, /send a new link/i);

    const secondSend = await request(`/purchase-orders/${secureId}/send-for-approval`, {
      method: 'POST', user: users.procurement, body: { recipientId: otherApprover.id }
    });
    assert.equal(secondSend.response.status, 200, secondSend.data.message);
    const secondToken = reviewTokenFor(secureReference);
    assert.notEqual(secondToken, firstToken);
    const secondWrongUser = await request(`/purchase-order-approvals/${secondToken}`, { user: approver });
    assert.equal(secondWrongUser.response.status, 403, 'a token is bound to exactly one recipient');
    const secondView = await request(`/purchase-order-approvals/${secondToken}`, { user: otherApprover });
    assert.equal(secondView.response.status, 200, secondView.data.message);

    const thirdSend = await request(`/purchase-orders/${secureId}/send-for-approval`, {
      method: 'POST', user: users.procurement, body: { recipientId: approver.id }
    });
    assert.equal(thirdSend.response.status, 200, thirdSend.data.message);
    const thirdToken = reviewTokenFor(secureReference);
    assert.equal(new Set([firstToken, secondToken, thirdToken]).size, 3);
    assert.equal((await approvalRow(secondSend.data.approval.id)).status, 'Superseded');
    const supersededView = await request(`/purchase-order-approvals/${secondToken}`, { user: otherApprover });
    assert.equal(supersededView.response.status, 410);
    assert.match(supersededView.data.message, /newer approval link/i);

    await pool.execute(
      `UPDATE purchase_order_approval_requests
          SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)
        WHERE id = ?`,
      [thirdSend.data.approval.id]
    );
    const expiredView = await request(`/purchase-order-approvals/${thirdToken}`, { user: approver });
    assert.equal(expiredView.response.status, 410);
    assert.match(expiredView.data.message, /expired/i);
    assert.equal((await approvalRow(thirdSend.data.approval.id)).status, 'Expired');
    const expiredDecision = await request(`/purchase-order-approvals/${thirdToken}/decision`, {
      method: 'POST', user: approver, body: { decision: 'Approved' }
    });
    assert.equal(expiredDecision.response.status, 410);
    const genericExpired = await request(`/purchase-orders/${secureId}/decision`, {
      method: 'PATCH', user: approver, body: { decision: 'Approved' }
    });
    assert.equal(genericExpired.response.status, 409);
    const secureAfter = await request(`/purchase-orders/${secureId}`, { user: users.procurement });
    assert.equal(secureAfter.data.purchaseOrder.status, 'Pending approval');
    await assertFinancialsUnchanged(secureId, beforeSecure.data.purchaseOrder);
    for (const token of [firstToken, secondToken, thirdToken]) {
      assert.notEqual(createHash('sha256').update(token).digest('hex'), token);
      const [[match]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM purchase_order_approval_requests WHERE token_hash = ?',
        [token]
      );
      assert.equal(match.total, 0, 'raw tokens must never be recoverable from the database');
    }
    const secureActions = await auditActions(secureId);
    assertAudit(secureActions, 'sent_for_approval');
    assertAudit(secureActions, 'approval_link_revoked');
    assertAudit(secureActions, 'approval_link_superseded');
    assertAudit(secureActions, 'approval_link_viewed');
    assert.equal(secureActions.filter((row) => row.action === 'sent_for_approval').length, 3);

    // With the provider configuration removed, the request is still saved but
    // the response reports the exact missing variables and never claims delivery.
    for (const name of [
      'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
      'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_MAILBOX',
      'GOOGLE_OAUTH_REDIRECT_URI', 'GOOGLE_TOKEN_ENCRYPTION_KEY'
    ]) delete process.env[name];
    const messagesBeforeMissingConfig = relay.messages.length;
    const missingConfigId = missingConfigOrder.purchaseOrder.id;
    const missingConfig = await request(`/purchase-orders/${missingConfigId}/send-for-approval`, {
      method: 'POST', user: users.procurement, body: { recipientId: approver.id }
    });
    assert.equal(missingConfig.response.status, 200, missingConfig.data.message);
    assert.equal(missingConfig.data.emailDelivery.ok, false);
    assert.equal(missingConfig.data.emailDelivery.reason, 'not_configured');
    for (const name of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']) {
      assert.match(missingConfig.data.message, new RegExp(name), `the response must name missing ${name}`);
    }
    assert.match(missingConfig.data.message, /not delivered/i);
    assert.doesNotMatch(missingConfig.data.message, /email delivered|delivery confirmed|has been delivered/i);
    assert.equal(relay.messages.length, messagesBeforeMissingConfig, 'an unconfigured provider must not queue a message');
    assert.equal((await approvalRow(missingConfig.data.approval.id)).status, 'Pending');
    const missingActions = await auditActions(missingConfigId);
    assertAudit(missingActions, 'sent_for_approval');
    assert.equal(JSON.parse(missingActions.find((row) => row.action === 'review_email_sent').details).emailStatus, 'Failed');
  } finally {
    if (relay) await relay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('supplier pricing requests keep original purchase orders, isolate private links and compare submitted quotations', async () => {
  const envNames = [
    'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER',
    'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL',
    'PO_SUPPLIER_PRICING_LINK_HOURS'
  ];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let relay = null;
  const stamp = Date.now();
  const fixture = await createAwardedPurchaseOrder('SPRICE', { quoteAmount: 7777777 });
  const poId = fixture.purchaseOrder.id;
  await pool.execute(
    "UPDATE purchase_orders SET supplier_pricing_status = 'Required' WHERE id = ?",
    [poId]
  );
  const beforeResult = await request(`/purchase-orders/${poId}`, { user: users.procurement });
  assert.equal(beforeResult.response.status, 200, beforeResult.data.message);
  const original = beforeResult.data.purchaseOrder;
  const originalLine = original.items[0];
  const poItemId = Number(originalLine.id);
  const prematureApproval = await request(`/purchase-orders/${poId}/send-for-approval`, {
    method: 'POST', user: users.procurement, body: { recipientId: admin.id }
  });
  assert.equal(prematureApproval.response.status, 409);
  const prematureDecision = await request(`/purchase-orders/${poId}/decision`, {
    method: 'PATCH', user: admin, body: { decision: 'Approved' }
  });
  assert.equal(prematureDecision.response.status, 409);
  const deadline = futureBusinessDate();
  const senderMessage = 'Please quote the line items below for this purchase order.';

  const settingsResult = await request('/admin/settings', { user: admin });
  assert.equal(settingsResult.response.status, 200);
  const taxRate = Number(settingsResult.data.settings.tax_rate) || 0;

  function pricingLinksIn(raw) {
    return [...normalizedMessage(raw).matchAll(/https?:\/\/[^\s"<>']+/g)]
      .map((match) => match[0])
      .filter((link) => link.includes('/supplier-pricing/quote?token='));
  }

  async function makeSupplier(label, email) {
    const name = `QA Pricing ${label} ${stamp}`;
    const created = await request('/suppliers', { method: 'POST', user: admin, body: { name, email } });
    assert.equal(created.response.status, 201, created.data.message);
    createdSupplierIds.push(created.data.id);
    const contactName = `QA Pricing Contact ${label}`;
    const address = `QA Pricing Address ${label}`;
    await pool.execute(
      'UPDATE suppliers SET contact_name = ?, address = ?, status = ? WHERE id = ?',
      [contactName, address, 'Active', created.data.id]
    );
    return { id: created.data.id, name, email, contactName, address };
  }

  async function registerPricingRows(requestId) {
    const [rows] = await pool.execute(
      'SELECT id FROM purchase_order_pricing_responses WHERE request_id = ?', [requestId]
    );
    for (const row of rows) {
      if (!createdPricingResponseIds.includes(Number(row.id))) createdPricingResponseIds.push(Number(row.id));
    }
  }

  async function responseRows(requestId) {
    const [rows] = await pool.execute(
      `SELECT id, supplier_id AS supplierId, token_hash AS tokenHash, status,
         email_status AS emailStatus, email_attempts AS emailAttempts,
         submitted_at AS submittedAt, opened_at AS openedAt
        FROM purchase_order_pricing_responses WHERE request_id = ? ORDER BY id`,
      [requestId]
    );
    return rows;
  }

  function expectedTotals(unitPrice) {
    const subtotal = Math.round((unitPrice * Number(originalLine.quantity) + Number.EPSILON) * 100) / 100;
    const vatAmount = Math.round((subtotal * taxRate + Number.EPSILON)) / 100;
    return { subtotal, vatAmount, total: Math.round((subtotal + vatAmount + Number.EPSILON) * 100) / 100 };
  }

  try {
    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.pricing.smtp.${stamp}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = `qa.pricing.sender.${stamp}@hopehaven.test`;
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';
    process.env.PO_SUPPLIER_PRICING_LINK_HOURS = '72';

    const supplierA = await makeSupplier('A', `qa.pricing.a.${stamp}@example.test`);
    const supplierB = await makeSupplier('B', `qa.pricing.b.${stamp}@example.test`);
    const supplierC = await makeSupplier('C', `qa.pricing.c.${stamp}@example.test`);
    const supplierD = await makeSupplier('D', `qa.pricing.d.${stamp}@example.test`);
    const invalidSupplier = await makeSupplier('Invalid', 'not-an-email');
    const inactiveSupplier = await makeSupplier('Inactive', `qa.pricing.inactive.${stamp}@example.test`);
    await pool.execute('UPDATE suppliers SET status = ? WHERE id = ?', ['Inactive', inactiveSupplier.id]);

    const [foreignRows] = await pool.execute(
      'SELECT id FROM purchase_order_items WHERE purchase_order_id <> ? LIMIT 1', [poId]
    );
    let foreignItemId = foreignRows[0] ? Number(foreignRows[0].id) : null;
    if (!foreignItemId) {
      const other = await createAwardedPurchaseOrder('SPRXITEM', { quoteAmount: 123456 });
      const otherOrder = await request(`/purchase-orders/${other.purchaseOrder.id}`, { user: users.procurement });
      foreignItemId = Number(otherOrder.data.purchaseOrder.items[0].id);
    }

    const invalidAttempt = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement,
      body: { supplierIds: [supplierA.id, invalidSupplier.id, inactiveSupplier.id], submissionDeadline: deadline }
    });
    assert.equal(invalidAttempt.response.status, 400, invalidAttempt.data.message);
    assert.match(invalidAttempt.data.message, new RegExp(invalidSupplier.name));
    assert.match(invalidAttempt.data.message, new RegExp(inactiveSupplier.name));
    assert.match(invalidAttempt.data.message, /not-an-email/);
    assert.equal(relay.messages.length, 0, 'invalid suppliers must not receive a pricing link');

    const duplicateSelection = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement,
      body: { supplierIds: [supplierA.id, supplierA.id] }
    });
    assert.equal(duplicateSelection.response.status, 400);

    const sent = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement,
      body: {
        supplierIds: [supplierA.id, supplierB.id],
        message: senderMessage,
        submissionDeadline: deadline
      }
    });
    assert.equal(sent.response.status, 201, sent.data.message);
    assert.match(sent.data.message, /saved/i);
    assert.equal(sent.data.emailDelivery.total, 2);
    assert.equal(sent.data.emailDelivery.accepted, 2, JSON.stringify(sent.data.deliveries));
    assert.equal(sent.data.emailDelivery.failed, 0);
    assert.equal(relay.messages.length, 2);
    createdPricingRequestIds.push(sent.data.requestId);
    await registerPricingRows(sent.data.requestId);

    const duplicateLink = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement,
      body: { supplierIds: [supplierA.id, supplierB.id] }
    });
    assert.equal(duplicateLink.response.status, 409);
    assert.match(duplicateLink.data.message, /already exists/i);

    const tokens = [];
    const suppliers = [supplierA, supplierB];
    for (let index = 0; index < suppliers.length; index += 1) {
      const supplier = suppliers[index];
      const raw = normalizedMessage(relay.messages[index]);
      const links = pricingLinksIn(relay.messages[index]);
      assert.equal(new Set(links).size, 1, 'each invitation must carry one distinct private link');
      assert.ok(links[0].startsWith('http://localhost:5173/#/supplier-pricing/quote?token='));
      const token = tokenFrom(links[0]);
      assert.match(token, /^[A-Za-z0-9_-]{43}$/);
      tokens.push(token);
      for (const expected of [
        supplier.name, original.reference, 'Official form line', '2 box', deadline,
        senderMessage, 'Open Purchase Order / Submit Prices'
      ]) {
        assert.ok(raw.includes(expected), `pricing email must include ${expected}`);
      }
      const other = suppliers.find((entry) => entry.id !== supplier.id);
      assert.ok(!raw.includes(other.name), 'an invitation must not reveal another supplier');
      assert.ok(!raw.includes(other.email), 'an invitation must not reveal another supplier email');
      for (const originalPrice of [
        String(original.total), String(original.subtotal), String(originalLine.unitPrice),
        original.amountInWords || 'amount in words sentinel'
      ]) {
        assert.ok(!raw.includes(originalPrice), `the invitation must not reveal the original price ${originalPrice}`);
      }
    }
    assert.equal(new Set(tokens).size, 2, 'each supplier must receive a different token');

    const rowsAfterSend = await responseRows(sent.data.requestId);
    assert.equal(rowsAfterSend.length, 2);
    for (const token of tokens) {
      const [[plaintextMatches]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM purchase_order_pricing_responses WHERE token_hash = ?', [token]
      );
      assert.equal(plaintextMatches.total, 0, 'a raw token must never be stored');
    }
    for (const row of rowsAfterSend) {
      const matchingToken = tokens.find((token) => createHash('sha256').update(token).digest('hex') === row.tokenHash);
      assert.ok(matchingToken, 'stored hash must be SHA-256 of the emailed token');
      assert.notEqual(row.tokenHash, matchingToken);
      assert.equal(row.emailStatus, 'Accepted by Email Provider');
      assert.equal(row.status, 'Invited');
      assert.equal(row.emailAttempts, 1);
      assert.ok(row.openedAt === null);
    }

    const publicDocuments = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const opened = await request(`/supplier-pricing/${encodeURIComponent(tokens[index])}`);
      assert.equal(opened.response.status, 200, opened.data.message);
      const document = opened.data;
      publicDocuments.push(document);
      assert.equal(document.pricingRequest.reference, sent.data.reference);
      assert.equal(document.pricingRequest.purchaseOrderReference, original.reference);
      assert.equal(document.pricingRequest.organization.name, 'Hope Haven');
      assert.equal(document.pricingRequest.submissionDeadline, deadline);
      assert.equal(document.pricingRequest.supplier.name, suppliers[index].name);
      assert.equal(document.pricingRequest.supplier.email, suppliers[index].email);
      assert.equal(document.pricingRequest.isSubmitted, false);
      // The supplier's own line prices are seeded from the purchase order so
      // the form opens with unit prices and totals already filled in.
      assert.ok(document.response, 'the supplier view includes its seeded prices');
      assert.equal(document.response.items.length, 1);
      assert.equal(Number(document.response.items[0].purchaseOrderItemId), poItemId);
      assert.equal(Number(document.response.items[0].unitPrice), Number(originalLine.unitPrice));
      assert.equal(Number(document.response.items[0].lineTotal),
        Math.round((Number(originalLine.unitPrice) * Number(originalLine.quantity) + Number.EPSILON) * 100) / 100);
      // The exact purchase order created by Procurement is part of the link.
      assert.equal(document.purchaseOrder.reference, original.reference);
      assert.equal(document.purchaseOrder.supplier, original.supplier);
      assert.equal(document.purchaseOrder.status, original.status);
      assert.ok('preparedSignature' in document.purchaseOrder);
      assert.ok('approvedSignature' in document.purchaseOrder);
      assert.equal(document.purchaseOrder.items.length, 1);
      assert.equal(Number(document.purchaseOrder.items[0].unitPrice), Number(originalLine.unitPrice));
      assert.equal(document.items.length, 1);
      assert.equal(document.items[0].description, 'Official form line');
      assert.equal(Number(document.items[0].quantity), Number(originalLine.quantity));
      assert.equal(document.items[0].unit, originalLine.unit);
      const json = JSON.stringify(document);
      const other = suppliers.find((entry) => entry.id !== suppliers[index].id);
      assert.ok(!json.includes(other.name));
      assert.ok(!json.includes(other.email));
      // Line prices and line totals are intentionally shown to the supplier.
      // Raw tokens, column names and the written-out amount stay private.
      for (const secret of ['token_hash', 'tokenHash', 'unit_price', 'amount_in_words']) {
        assert.ok(!json.includes(secret), `private pricing view must not expose ${secret}`);
      }
    }
    const afterOpenRows = await responseRows(sent.data.requestId);
    assert.ok(afterOpenRows.every((row) => row.openedAt && row.status === 'Opened'));

    const foreignInjection = await request(`/supplier-pricing/${encodeURIComponent(tokens[1])}/draft`, {
      method: 'PATCH',
      body: { items: [{ purchaseOrderItemId: foreignItemId, unitPrice: 1 }] }
    });
    assert.equal(foreignInjection.response.status, 400);
    assert.match(foreignInjection.data.message, /does not belong/i);

    const priceA = 1250.75;
    const priceB = 980;
    const submittedA = await request(`/supplier-pricing/${encodeURIComponent(tokens[0])}/submit`, {
      method: 'POST',
      body: {
        items: [{ purchaseOrderItemId: poItemId, unitPrice: priceA }],
        quotationValidity: '30 days',
        deliveryLeadTime: '7 working days',
        comments: 'Includes delivery',
        technicalRemarks: 'Brand approved',
        confirm: true
      }
    });
    assert.equal(submittedA.response.status, 200, submittedA.data.message);
    assert.equal(submittedA.data.response.status, 'Submitted');
    assert.ok(submittedA.data.response.submittedAt);
    assert.equal(submittedA.data.reference, sent.data.reference);
    assert.equal(submittedA.data.response.subtotal, expectedTotals(priceA).subtotal);
    assert.equal(submittedA.data.response.vatAmount, expectedTotals(priceA).vatAmount);
    assert.equal(submittedA.data.response.total, expectedTotals(priceA).total);
    assert.equal(submittedA.data.response.items[0].unitPrice, priceA);
    assert.equal(submittedA.data.response.items[0].lineTotal, expectedTotals(priceA).subtotal);
    assert.equal(submittedA.data.response.comments, 'Includes delivery');

    const submittedB = await request(`/supplier-pricing/${encodeURIComponent(tokens[1])}/submit`, {
      method: 'POST',
      body: {
        items: [{ purchaseOrderItemId: poItemId, unitPrice: priceB }],
        quotationValidity: '45 days',
        deliveryLeadTime: '10 working days',
        comments: 'Alternative brand',
        technicalRemarks: 'Equivalent specification',
        confirm: true
      }
    });
    assert.equal(submittedB.response.status, 200, submittedB.data.message);
    assert.equal(submittedB.data.response.status, 'Submitted');
    assert.equal(submittedB.data.response.total, expectedTotals(priceB).total);
    assert.equal(submittedB.data.response.vatRate, taxRate);

    const readOnly = await request(`/supplier-pricing/${encodeURIComponent(tokens[0])}`);
    assert.equal(readOnly.response.status, 200);
    assert.equal(readOnly.data.pricingRequest.isSubmitted, true);
    assert.equal(readOnly.data.response.status, 'Submitted');
    assert.equal(readOnly.data.response.items[0].unitPrice, priceA);
    assert.equal(readOnly.data.response.items[0].lineTotal, expectedTotals(priceA).subtotal);
    // The shared HHR display reference can contain digits that happen to match
    // another supplier's price, so compare the actual quoted figures instead of
    // scanning the whole payload as a string.
    assert.notEqual(Number(readOnly.data.response.items[0].unitPrice), priceB);
    assert.notEqual(Number(readOnly.data.response.items[0].lineTotal), expectedTotals(priceB).subtotal);
    assert.notEqual(Number(readOnly.data.response.total), expectedTotals(priceB).total);
    assert.ok(readOnly.data.response.technicalRemarks === 'Brand approved');

    const replay = await request(`/supplier-pricing/${encodeURIComponent(tokens[0])}/submit`, {
      method: 'POST', body: { items: [{ purchaseOrderItemId: poItemId, unitPrice: 1 }], confirm: true }
    });
    assert.equal(replay.response.status, 409, 'a submitted quotation cannot be replayed');
    const submittedDraft = await request(`/supplier-pricing/${encodeURIComponent(tokens[0])}/draft`, {
      method: 'PATCH', body: { items: [] }
    });
    assert.equal(submittedDraft.response.status, 409);
    const missingConfirm = await request(`/supplier-pricing/${encodeURIComponent(tokens[0])}/submit`, {
      method: 'POST', body: { items: [{ purchaseOrderItemId: poItemId, unitPrice: 1 }] }
    });
    assert.equal(missingConfirm.response.status, 409, 'submission state is checked before confirmation');

    const overview = await request(`/purchase-orders/${poId}/supplier-responses`, { user: admin });
    assert.equal(overview.response.status, 200, overview.data.message);
    assert.ok(overview.data.requests.some((entry) => entry.id === sent.data.requestId));
    const overviewJson = JSON.stringify(overview.data);
    assert.ok(!overviewJson.includes('tokenHash'));
    assert.ok(!overviewJson.includes('token_hash'));
    const responseA = overview.data.responses.find((entry) => entry.supplierId === supplierA.id);
    const responseB = overview.data.responses.find((entry) => entry.supplierId === supplierB.id);
    assert.ok(responseA && responseB);
    assert.equal(responseA.status, 'Submitted');
    assert.equal(responseB.status, 'Submitted');
    assert.equal(responseA.items[0].unitPrice, priceA);
    assert.equal(responseB.items[0].unitPrice, priceB);
    assert.equal(responseA.supplierContact, supplierA.contactName);
    assert.equal(responseA.supplierAddress, supplierA.address);

    const comparison = await request(`/purchase-order-pricing/requests/${sent.data.requestId}/comparison`, { user: admin });
    assert.equal(comparison.response.status, 200, comparison.data.message);
    assert.equal(comparison.data.request.reference, sent.data.reference);
    assert.equal(comparison.data.columns.length, 1);
    assert.equal(comparison.data.columns[0].purchaseOrderItemId, poItemId);
    assert.equal(comparison.data.responses.length, 2);
    const comparedA = comparison.data.responses.find((entry) => entry.supplierId === supplierA.id);
    const comparedB = comparison.data.responses.find((entry) => entry.supplierId === supplierB.id);
    assert.equal(comparedA.items[0].unitPrice, priceA);
    assert.equal(comparedB.items[0].unitPrice, priceB);
    assert.ok(!JSON.stringify(comparison.data).includes(String(original.total)));

    const revokedSend = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement, body: { supplierIds: [supplierC.id] }
    });
    assert.equal(revokedSend.response.status, 201, revokedSend.data.message);
    createdPricingRequestIds.push(revokedSend.data.requestId);
    await registerPricingRows(revokedSend.data.requestId);
    const revokedToken = tokenFrom(pricingLinksIn(relay.messages[2])[0]);
    assert.match(revokedToken, /^[A-Za-z0-9_-]{43}$/);
    const revokedOverview = await request(`/purchase-orders/${poId}/supplier-responses`, { user: users.procurement });
    const revokedRow = revokedOverview.data.responses.find((entry) => entry.supplierId === supplierC.id);
    const revoked = await request(`/purchase-order-pricing/responses/${revokedRow.id}/revoke`, {
      method: 'PATCH', user: users.procurement, body: {}
    });
    assert.equal(revoked.response.status, 200, revoked.data.message);
    const revokedView = await request(`/supplier-pricing/${encodeURIComponent(revokedToken)}`);
    assert.equal(revokedView.response.status, 410);
    assert.match(revokedView.data.message, /revoked/i);
    const revokedEdit = await request(`/supplier-pricing/${encodeURIComponent(revokedToken)}/draft`, {
      method: 'PATCH', body: { items: [{ purchaseOrderItemId: poItemId, unitPrice: 5 }] }
    });
    assert.equal(revokedEdit.response.status, 410);
    const doubleRevoke = await request(`/purchase-order-pricing/responses/${revokedRow.id}/revoke`, {
      method: 'PATCH', user: users.procurement, body: {}
    });
    assert.equal(doubleRevoke.response.status, 409);
    const revokeSubmitted = await request(`/purchase-order-pricing/responses/${responseA.id}/revoke`, {
      method: 'PATCH', user: users.procurement, body: {}
    });
    assert.equal(revokeSubmitted.response.status, 409);

    const probe = net.createServer();
    await new Promise((done) => probe.listen(0, '127.0.0.1', done));
    const closedPort = probe.address().port;
    await new Promise((done) => probe.close(done));
    process.env.SMTP_PORT = String(closedPort);
    const failedSend = await request(`/purchase-orders/${poId}/send-to-suppliers`, {
      method: 'POST', user: users.procurement, body: { supplierIds: [supplierD.id] }
    });
    assert.equal(failedSend.response.status, 201, failedSend.data.message);
    assert.equal(failedSend.data.emailDelivery.failed, 1, JSON.stringify(failedSend.data.deliveries));
    createdPricingRequestIds.push(failedSend.data.requestId);
    await registerPricingRows(failedSend.data.requestId);
    const failedRow = (await responseRows(failedSend.data.requestId))[0];
    assert.equal(failedRow.emailStatus, 'Failed');
    assert.equal(failedRow.status, 'Email failed');

    process.env.SMTP_PORT = String(relay.port);
    const messagesBeforeRetry = relay.messages.length;
    const retried = await request(`/purchase-order-pricing/requests/${failedSend.data.requestId}/deliveries/retry-failed`, {
      method: 'POST', user: users.procurement, body: {}
    });
    assert.equal(retried.response.status, 200, retried.data.message);
    assert.equal(retried.data.emailDelivery.accepted, 1);
    assert.equal(relay.messages.length, messagesBeforeRetry + 1);
    const retryToken = tokenFrom(pricingLinksIn(relay.messages[relay.messages.length - 1])[0]);
    const [[afterRetry]] = await pool.execute(
      `SELECT token_hash AS tokenHash, status, email_status AS emailStatus,
         email_attempts AS emailAttempts
        FROM purchase_order_pricing_responses WHERE id = ?`, [failedRow.id]
    );
    assert.equal(afterRetry.tokenHash, createHash('sha256').update(retryToken).digest('hex'),
      'the retried email must contain the original private link');
    assert.equal(afterRetry.tokenHash, failedRow.tokenHash,
      'retrying a failed delivery must reuse the same token instead of rotating it');
    assert.equal(afterRetry.status, 'Invited');
    assert.equal(afterRetry.emailStatus, 'Accepted by Email Provider');
    assert.equal(afterRetry.emailAttempts, 2);
    const [[duplicateCount]] = await pool.execute(
      'SELECT COUNT(*) AS total FROM purchase_order_pricing_responses WHERE request_id = ? AND supplier_id = ?',
      [failedSend.data.requestId, supplierD.id]
    );
    assert.equal(duplicateCount.total, 1, 'a retry must not create another active link');

    const award = await request(`/purchase-order-pricing/requests/${sent.data.requestId}/award`, {
      method: 'POST', user: admin, body: { responseId: responseA.id, comment: 'Lowest compliant quotation.' }
    });
    assert.equal(award.response.status, 200, award.data.message);
    assert.equal(award.data.award.supplierId, supplierA.id);
    assert.equal(award.data.award.comment, 'Lowest compliant quotation.');
    const [[awardedRequest]] = await pool.execute(
      `SELECT status, awarded_response_id AS awardedResponseId, awarded_by AS awardedBy,
         award_comment AS awardComment
        FROM purchase_order_pricing_requests WHERE id = ?`, [sent.data.requestId]
    );
    assert.equal(awardedRequest.status, 'Awarded');
    assert.equal(String(awardedRequest.awardedResponseId), String(responseA.id));
    assert.equal(awardedRequest.awardedBy, admin.id);
    assert.equal(awardedRequest.awardComment, 'Lowest compliant quotation.');
    const [[awardedResponse]] = await pool.execute(
      'SELECT awarded FROM purchase_order_pricing_responses WHERE id = ?', [responseA.id]
    );
    assert.equal(awardedResponse.awarded, 1);
    const closedRetryLink = await request(`/supplier-pricing/${encodeURIComponent(retryToken)}`);
    assert.equal(closedRetryLink.response.status, 410,
      'other active supplier links must close when an award is recorded');
    const duplicateAward = await request(`/purchase-order-pricing/requests/${sent.data.requestId}/award`, {
      method: 'POST', user: admin, body: { responseId: responseB.id }
    });
    assert.equal(duplicateAward.response.status, 409);
    const unsubmittedAward = await request(`/purchase-order-pricing/requests/${revokedSend.data.requestId}/award`, {
      method: 'POST', user: admin, body: { responseId: revokedRow.id }
    });
    assert.equal(unsubmittedAward.response.status, 409);

    const approvedForReview = await request(`/purchase-orders/${poId}/send-for-approval`, {
      method: 'POST', user: users.procurement,
      body: { recipientId: admin.id, message: 'Review the explicitly awarded quotation.' }
    });
    assert.equal(approvedForReview.response.status, 200, approvedForReview.data.message);

    const afterResult = await request(`/purchase-orders/${poId}`, { user: users.procurement });
    assert.equal(afterResult.response.status, 200);
    const after = afterResult.data.purchaseOrder;
    assert.equal(after.supplierPricingStatus, 'Awarded');
    assert.equal(after.supplierPricingAward.supplierId, supplierA.id);
    assert.equal(after.supplierPricingAward.supplierEmail, supplierA.email);
    assert.equal(after.supplierPricingAward.total, expectedTotals(priceA).total);
    assert.equal(after.supplierPricingAward.items[0].unitPrice, priceA);
    assert.equal(after.supplierPricingAward.items[0].lineTotal, expectedTotals(priceA).subtotal);
    for (const field of ['reference', 'status', 'subtotal', 'vatRate', 'vatAmount', 'total', 'amountInWords', 'deliveryDate']) {
      assert.deepEqual(after[field], original[field], `original purchase order ${field} must not change`);
    }
    assert.deepEqual(
      after.items.map((item) => ({
        id: item.id, name: item.itemName, unitPrice: item.unitPrice, lineTotal: item.lineTotal
      })),
      original.items.map((item) => ({
        id: item.id, name: item.itemName, unitPrice: item.unitPrice, lineTotal: item.lineTotal
      }))
    );
  } finally {
    if (relay) await relay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('sending a purchase order to its supplier attaches the official signed PO PDF', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let relay = null;

  try {
    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.po.email.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.po.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const context = await createAwardedPurchaseOrder('POEMAIL');
    const purchaseOrder = context.purchaseOrder;
    const endpoint = `/purchase-orders/${purchaseOrder.id}/send-to-supplier`;
    const eligibleKeepers = await request(`/purchase-orders/${purchaseOrder.id}/stock-keepers`, {
      user: users.procurement
    });
    assert.equal(eligibleKeepers.response.status, 200, eligibleKeepers.data.message);
    assert.ok(eligibleKeepers.data.stockkeepers.some((keeper) => Number(keeper.id) === context.stockkeeper.id));
    const [[purchaseOrderItem]] = await pool.execute(
      'SELECT id FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id LIMIT 1',
      [purchaseOrder.id]
    );
    // Creating the awarded RFQ may send its own supplier invitation. Only count
    // messages emitted by the direct purchase-order action below.
    const messageCountBeforeSend = relay.messages.length;

    const [signatures] = await pool.query(
      'SELECT prepared_signature, approved_signature FROM purchase_orders WHERE id = ?',
      [purchaseOrder.id]
    );
    await pool.execute('UPDATE purchase_orders SET prepared_signature = NULL WHERE id = ?', [purchaseOrder.id]);
    const missingSignature = await request(endpoint, { method: 'POST', user: users.procurement, body: {} });
    assert.equal(missingSignature.response.status, 409, missingSignature.data.message);
    assert.match(missingSignature.data.message, /official signatures/i);
    await pool.execute('UPDATE purchase_orders SET prepared_signature = ? WHERE id = ?', [signatures[0].prepared_signature, purchaseOrder.id]);

    const sent = await request(endpoint, {
      method: 'POST', user: users.procurement,
      body: {
        deliveryDate: '2026-12-15', deliveryLocation: 'QA Central Store',
        assignedStockkeeperId: context.stockkeeper.id, message: 'QA delivery instructions',
        itemCategories: [{ purchaseOrderItemId: purchaseOrderItem.id, category: 'Office supplies' }]
      }
    });
    assert.equal(sent.response.status, 200, sent.data.message);
    assert.equal(sent.data.recipientEmail, context.supplier.email.toLowerCase());
    assert.equal(sent.data.emailDelivery.accepted, 1);
    assert.equal(relay.messages.length - messageCountBeforeSend, 1, 'only the official PO should be emailed');

    const raw = relay.messages[relay.messages.length - 1];
    const filename = `${purchaseOrder.reference}.pdf`;
    assert.ok(
      raw.includes(`filename=${filename}`) || raw.includes(`filename="${filename}"`),
      `email should name the attachment ${filename}`
    );
    const pdf = attachmentBuffer(raw, filename);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assertPdfIncludes(pdf, 'PURCHASE ORDER', purchaseOrder.reference, context.supplier.name, 'Approved By:');
    assert.ok(!pdfText(pdf).includes('Prepared By:'));
    assert.ok(pdf.includes(Buffer.from('/Subtype /Image')), 'the official PDF should embed the uploaded signatures');
    assert.ok(!raw.includes('/supplier-pricing/quote?token='));
    assert.ok(!raw.includes('/#/supplier/RFQ?token='));

    // A successful send is also the handoff to the Storekeeper pre-delivery queue.
    const [queuedLines] = await pool.execute(
      `SELECT d.id, d.purchase_order_item_id AS purchaseOrderItemId, d.status, d.item_name AS itemName,
          d.item_category AS itemCategory, d.delivery_location AS deliveryLocation,
          d.assigned_user_id AS assignedUserId, d.procurement_remarks AS procurementRemarks
         FROM purchase_order_delivery_items d WHERE d.purchase_order_id = ? ORDER BY d.id`,
      [purchaseOrder.id]
    );
    const [orderLines] = await pool.execute(
      'SELECT id FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id',
      [purchaseOrder.id]
    );
    assert.equal(queuedLines.length, orderLines.length);
    assert.deepEqual(
      queuedLines.map((line) => Number(line.purchaseOrderItemId)),
      orderLines.map((line) => Number(line.id))
    );
    assert.ok(queuedLines.every((line) => line.status === 'Pending'));
    assert.equal(queuedLines[0].itemCategory, 'Office supplies');
    assert.equal(queuedLines[0].deliveryLocation, 'QA Central Store');
    assert.equal(Number(queuedLines[0].assignedUserId), context.stockkeeper.id);
    assert.equal(queuedLines[0].procurementRemarks, 'QA delivery instructions');
    const [keeperNotifications] = await pool.execute(
      `SELECT id, body FROM notifications WHERE user_id = ?
         AND link = '#/stockkeeper/Display%20before%20delivery'
         AND title = 'Procurement delivery information received'`,
      [context.stockkeeper.id]
    );
    assert.ok(keeperNotifications.length >= 1, 'storekeepers should be notified about the delivery queue');
    assert.match(keeperNotifications[0].body, /Delivery location\/store: QA Central Store/);
    assert.match(keeperNotifications[0].body, /Category: Office supplies/);
    assert.match(keeperNotifications[0].body, new RegExp(context.supplier.email));
  } finally {
    if (relay) await relay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('a failed supplier email still queues the purchase order items for Storekeeper review', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  try {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.failed.send.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.failed.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const context = await createAwardedPurchaseOrder('POFAILQ');
    const failed = await request(`/purchase-orders/${context.purchaseOrder.id}/send-to-supplier`, {
      method: 'POST', user: users.procurement, body: {
        deliveryDate: '2026-12-15', deliveryLocation: 'QA Central Store',
        assignedStockkeeperId: context.stockkeeper.id
      }
    });
    assert.equal(failed.response.status, 502, failed.data.message);
    assert.equal(failed.data.emailDelivery.accepted, 0);
    assert.equal(failed.data.deliveryQueued, true);

    const [queuedLines] = await pool.execute(
      'SELECT id, status FROM purchase_order_delivery_items WHERE purchase_order_id = ?',
      [context.purchaseOrder.id]
    );
    const [orderLines] = await pool.execute(
      'SELECT id FROM purchase_order_items WHERE purchase_order_id = ?',
      [context.purchaseOrder.id]
    );
    assert.equal(queuedLines.length, orderLines.length);
    assert.ok(queuedLines.every((line) => line.status === 'Pending'), 'send click queues items even when email fails');
  } finally {
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('Storekeeper acknowledges sent items without changing stock and rejected items never enter stock', async () => {
  const stamp = Date.now();
  const context = await createAwardedPurchaseOrder('PODLV');
  const purchaseOrderId = context.purchaseOrder.id;
  const secondItemName = `QA PO Delivery Item ${stamp}`;
  await pool.execute(
    `INSERT INTO purchase_order_items
       (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [purchaseOrderId, secondItemName, 'Second pre-delivery line', 4, 'box', 15, 60]
  );
  const [lines] = await pool.execute(
    `SELECT id, item_name AS itemName, description, quantity, unit,
        unit_price AS unitPrice, line_total AS lineTotal
       FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`,
    [purchaseOrderId]
  );
  assert.equal(lines.length, 2);

  const deliveryIds = [];
  for (const line of lines) {
    const [queued] = await pool.execute(
      `INSERT INTO purchase_order_delivery_items
         (purchase_order_id, purchase_order_item_id, po_reference, supplier_name, supplier_email,
          requisition_id, requisition_reference, department_id, department_name,
          item_name, description, quantity, unit, unit_price, line_total, delivery_date,
          assigned_user_id, delivery_location, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [
        purchaseOrderId, line.id, context.purchaseOrder.reference, context.supplier.name,
        context.supplier.email, context.requisition.id, context.requisition.reference,
        context.department.id, context.department.name, line.itemName, line.description,
        line.quantity, line.unit, line.unitPrice, line.lineTotal, context.purchaseOrder.deliveryDate || null,
        context.stockkeeper.id, 'QA Central Store'
      ]
    );
    deliveryIds.push(Number(queued.insertId));
  }

  const list = await request('/portal/stockkeeper/deliveries?status=Pending&sort=item&direction=asc', {
    user: context.stockkeeper
  });
  assert.equal(list.response.status, 200, list.data.message);
  assert.ok(list.data.deliveries.some((row) => Number(row.id) === deliveryIds[0]));
  assert.ok(list.data.counts.Pending >= 2);
  assert.equal((await request(`/portal/stockkeeper/deliveries/${deliveryIds[0]}`, {
    user: users.stockkeeper
  })).response.status, 404, 'another Stock Keeper must not read an assigned delivery');
  assert.equal((await request(`/portal/stockkeeper/deliveries/${deliveryIds[0]}/accept`, {
    method: 'POST', user: users.stockkeeper, body: {}
  })).response.status, 403, 'another Stock Keeper must not acknowledge an assigned delivery');
  assert.equal((await request('/portal/stockkeeper/deliveries', { user: users.procurement })).response.status, 403);
  assert.equal((await request('/portal/stockkeeper/deliveries?status=Unknown', { user: context.stockkeeper })).response.status, 400);

  const [rejectId, acceptId] = deliveryIds;
  const rejected = await request(`/portal/stockkeeper/deliveries/${rejectId}/reject`, {
    method: 'POST', user: context.stockkeeper, body: { reason: 'Quantity does not match the order' }
  });
  assert.equal(rejected.response.status, 200, rejected.data.message);
  assert.equal(rejected.data.status, 'Rejected');
  assert.match(rejected.data.message, /not added to stock/i);
  const [rejectedRow] = await pool.execute(
    'SELECT status, decision_reason AS reason FROM purchase_order_delivery_items WHERE id = ?',
    [rejectId]
  );
  assert.equal(rejectedRow[0].status, 'Rejected');
  assert.equal(rejectedRow[0].reason, 'Quantity does not match the order');
  const [rejectedItemRows] = await pool.execute('SELECT COUNT(*) AS total FROM items WHERE name = ?', [lines[0].itemName]);
  assert.equal(Number(rejectedItemRows[0].total), 0, 'rejected items must not be created in the catalogue');
  const [rejectedMovementRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM inventory_movements m
       JOIN items i ON i.id = m.item_id WHERE i.name = ?`,
    [lines[0].itemName]
  );
  assert.equal(Number(rejectedMovementRows[0].total), 0, 'rejected items must not create stock movements');
  assert.equal((await request(`/portal/stockkeeper/deliveries/${rejectId}/accept`, {
    method: 'POST', user: context.stockkeeper, body: {}
  })).response.status, 409, 'a rejected line cannot later enter stock');

  const missingReason = await request(`/portal/stockkeeper/deliveries/${acceptId}/reject`, {
    method: 'POST', user: context.stockkeeper, body: {}
  });
  assert.equal(missingReason.response.status, 400);
  const accepted = await request(`/portal/stockkeeper/deliveries/${acceptId}/accept`, {
    method: 'POST', user: context.stockkeeper, body: { reason: 'Delivery verified' }
  });
  assert.equal(accepted.response.status, 200, accepted.data.message);
  assert.equal(accepted.data.status, 'Accepted');
  assert.match(accepted.data.message, /stock has not changed/i);

  const [acceptedRow] = await pool.execute(
    `SELECT status, inventory_item_id AS inventoryItemId, inventory_movement_id AS inventoryMovementId
       FROM purchase_order_delivery_items WHERE id = ?`,
    [acceptId]
  );
  assert.equal(acceptedRow[0].status, 'Accepted');
  assert.equal(acceptedRow[0].inventoryItemId, null);
  assert.equal(acceptedRow[0].inventoryMovementId, null);
  const [stockRows] = await pool.execute('SELECT COUNT(*) AS total FROM items WHERE name = ?', [lines[1].itemName]);
  assert.equal(Number(stockRows[0].total), 0, 'acknowledgement must not create catalog stock');
  const [movementRows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM inventory_movements WHERE purchase_order_id = ?',
    [purchaseOrderId]
  );
  assert.equal(Number(movementRows[0].total), 0, 'acknowledgement must not create a stock movement');
  const acceptedList = await request('/portal/stockkeeper/deliveries?status=Accepted', { user: context.stockkeeper });
  assert.equal(acceptedList.response.status, 200);
  assert.ok(acceptedList.data.deliveries.some((row) => Number(row.id) === acceptId));
});

test('Stock Keeper records manual multi-item receipts atomically with idempotent history', async () => {
  const first = await createInventoryItem(`QA manual receipt first ${Date.now()}`, 2, 2, departments.a.id);
  const second = await createInventoryItem(`QA manual receipt second ${Date.now()}`, 0, 2, departments.a.id);
  const key = `qa-manual-receipt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const body = {
    idempotencyKey: key,
    date: '2026-12-10',
    source: 'QA Supplier',
    comments: 'Manual receiving test',
    lines: [
      { itemId: first.id, quantity: 5, description: 'First carton' },
      { itemId: second.id, quantity: 2, description: 'Second carton' }
    ]
  };
  const result = await request('/portal/stockkeeper/transactions/stock-in/batch', {
    method: 'POST', user: users.stockkeeper, body
  });
  assert.equal(result.response.status, 201, result.data.message);
  createdGoodsReceiptIds.push(Number(result.data.id));
  createdMovementIds.push(...result.data.movements.map((movement) => Number(movement.id)));
  assert.equal(result.data.movements.length, 2);

  const [[balances]] = await pool.execute(
    'SELECT SUM(CASE WHEN id = ? THEN quantity ELSE 0 END) AS first, SUM(CASE WHEN id = ? THEN quantity ELSE 0 END) AS second FROM items WHERE id IN (?, ?)',
    [first.id, second.id, first.id, second.id]
  );
  assert.equal(Number(balances.first), 7);
  assert.equal(Number(balances.second), 2);
  const [receiptRows] = await pool.execute(
    `SELECT receipt_method AS method, source FROM goods_receipts WHERE id = ?`,
    [result.data.id]
  );
  assert.equal(receiptRows[0].method, 'manual');
  assert.equal(receiptRows[0].source, 'QA Supplier');
  const [receiptItems] = await pool.execute(
    'SELECT item_id AS itemId, quantity FROM goods_receipt_items WHERE goods_receipt_id = ? ORDER BY id',
    [result.data.id]
  );
  assert.equal(receiptItems.length, 2);
  assert.deepEqual(receiptItems.map((line) => Number(line.itemId)), [first.id, second.id]);

  const duplicate = await request('/portal/stockkeeper/transactions/stock-in/batch', {
    method: 'POST', user: users.stockkeeper, body
  });
  assert.equal(duplicate.response.status, 200, duplicate.data.message);
  assert.equal(duplicate.data.duplicate, true);
  const history = await request('/portal/stockkeeper/stock-in-history?search=QA%20manual%20receipt', {
    user: users.stockkeeper
  });
  assert.equal(history.response.status, 200, history.data.message);
  assert.ok(history.data.receipts.some((row) => row.receiptReference === result.data.reference));
  const details = await request(`/portal/stockkeeper/stock-in-history/${result.data.reference}`, {
    user: users.stockkeeper
  });
  assert.equal(details.response.status, 200, details.data.message);
  assert.equal(details.data.items.length, 2);
});

test('sent suppliers create a Good Received Note from accepted lines without adding stock twice', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  try {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.grn.send.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.grn.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const stamp = Date.now();
    const context = await createAwardedPurchaseOrder('POGRN');
    const purchaseOrderId = context.purchaseOrder.id;
    const secondItemName = `QA GRN Item ${stamp}`;
    await pool.execute(
      `INSERT INTO purchase_order_items
         (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [purchaseOrderId, secondItemName, 'GRN fixture line', 6, 'box', 12, 72]
    );
    const sent = await request(`/purchase-orders/${purchaseOrderId}/send-to-supplier`, {
      method: 'POST', user: users.procurement, body: {
        deliveryDate: '2026-12-15', deliveryLocation: 'QA Central Store',
        assignedStockkeeperId: context.stockkeeper.id
      }
    });
    assert.equal(sent.response.status, 502, sent.data.message);
    assert.equal(sent.data.deliveryQueued, true);

    const [queued] = await pool.execute(
      `SELECT id, purchase_order_item_id AS purchaseOrderItemId, item_name AS itemName, quantity
         FROM purchase_order_delivery_items WHERE purchase_order_id = ? ORDER BY id`,
      [purchaseOrderId]
    );
    assert.equal(queued.length, 2);
    const [rejectId, acceptId] = queued.map((row) => Number(row.id));
    const rejected = await request(`/portal/stockkeeper/deliveries/${rejectId}/reject`, {
      method: 'POST', user: context.stockkeeper, body: { reason: 'Damaged in transit' }
    });
    assert.equal(rejected.response.status, 200, rejected.data.message);
    const accepted = await request(`/portal/stockkeeper/deliveries/${acceptId}/accept`, {
      method: 'POST', user: context.stockkeeper, body: { reason: 'Delivery verified' }
    });
    assert.equal(accepted.response.status, 200, accepted.data.message);
    assert.equal(accepted.data.status, 'Accepted');
    assert.match(accepted.data.message, /stock has not changed/i);
    const acceptedQuantity = Number(queued[1].quantity);

    const sentSuppliers = await request('/goods-receipts/sent-suppliers', { user: users.procurement });
    assert.equal(sentSuppliers.response.status, 200, sentSuppliers.data.message);
    const supplier = sentSuppliers.data.sentSuppliers.find((entry) =>
      entry.supplierName === context.supplier.name);
    assert.ok(supplier, 'the sent supplier should appear in the GRN workspace');
    assert.equal(supplier.supplierEmail.toLowerCase(), context.supplier.email.toLowerCase());
    const order = supplier.purchaseOrders.find((entry) => entry.id === purchaseOrderId);
    assert.ok(order, 'the sent purchase order should appear under its supplier');
    assert.ok(order.departmentName);
    const deliveryLines = order.lines.filter((line) =>
      queued.some((queuedLine) => Number(queuedLine.purchaseOrderItemId) === line.purchaseOrderItemId));
    assert.equal(deliveryLines.length, 2);
    assert.equal(deliveryLines.find((line) =>
      Number(line.purchaseOrderItemId) === Number(queued[0].purchaseOrderItemId)).deliveryStatus, 'Rejected');
    const acceptedLine = deliveryLines.find((line) =>
      Number(line.purchaseOrderItemId) === Number(queued[1].purchaseOrderItemId));
    assert.equal(acceptedLine.deliveryStatus, 'Accepted');
    assert.equal(acceptedLine.itemId, null, 'acknowledgement must not create an inventory item');
    assert.equal(order.grnDecision, '', 'a sent order begins without an Allow/Deny decision');

    const blocked = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement,
      body: {
        purchaseOrderId,
        lines: [{ purchaseOrderItemId: Number(queued[1].purchaseOrderItemId), quantity: acceptedQuantity }]
      }
    });
    assert.equal(blocked.response.status, 409, blocked.data.message);
    assert.match(blocked.data.message, /Allow this supplier/i);

    const invalidDecision = await request('/goods-receipts/supplier-decision', {
      method: 'POST', user: users.procurement,
      body: { purchaseOrderId, decision: 'Maybe' }
    });
    assert.equal(invalidDecision.response.status, 400, invalidDecision.data.message);

    const allowed = await request('/goods-receipts/supplier-decision', {
      method: 'POST', user: users.procurement, body: { purchaseOrderId, decision: 'Allowed' }
    });
    assert.equal(allowed.response.status, 200, allowed.data.message);
    assert.equal(allowed.data.decision, 'Allowed');
    const afterAllow = await request('/goods-receipts/sent-suppliers', { user: users.procurement });
    const allowedOrder = afterAllow.data.sentSuppliers
      .find((entry) => entry.supplierName === context.supplier.name)
      ?.purchaseOrders.find((entry) => entry.id === purchaseOrderId);
    assert.equal(allowedOrder?.grnDecision, 'Allowed');

    const signature = await imageSignature();
    const body = {
      purchaseOrderId,
      receivedByName: 'QA Receiver',
      verifiedByName: 'QA Verifier',
      receivedBySignature: signature,
      verifiedBySignature: signature,
      grnDate: new Date().toISOString().slice(0, 10),
      lines: [{
        purchaseOrderItemId: Number(queued[1].purchaseOrderItemId),
        quantity: acceptedQuantity,
        comment: 'Verified against delivery note'
      }]
    };
    const missingSignature = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement,
      body: { ...body, verifiedBySignature: null }
    });
    assert.equal(missingSignature.response.status, 400, missingSignature.data.message);
    assert.match(missingSignature.data.message, /verified by signature/i);

    const rejectedLine = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement,
      body: { ...body, lines: [{ purchaseOrderItemId: Number(queued[0].purchaseOrderItemId), quantity: 1 }] }
    });
    assert.equal(rejectedLine.response.status, 409, rejectedLine.data.message);
    assert.match(rejectedLine.data.message, /Rejected items cannot appear/i);

    const [beforeReceiptItems] = await pool.execute(
      'SELECT id FROM items WHERE name = ?',
      [acceptedLine.itemName]
    );
    assert.equal(beforeReceiptItems.length, 0, 'acknowledgement alone must not create catalogue stock');
    const grn = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement, body
    });
    assert.equal(grn.response.status, 201, grn.data.message);
    assert.equal(grn.data.purchaseOrderId, purchaseOrderId);
    assert.equal(grn.data.lines.length, 1);
    assert.equal(grn.data.emailDelivery, null, 'the supplier email waits until both signatures are complete');
    createdGoodsReceiptIds.push(Number(grn.data.id));
    const [receivedCatalogItems] = await pool.execute(
      'SELECT id, quantity FROM items WHERE name = ? ORDER BY id',
      [acceptedLine.itemName]
    );
    assert.equal(receivedCatalogItems.length, 1, 'supplier paperwork may resolve a zero-balance catalogue item');
    const acceptedItemId = Number(receivedCatalogItems[0].id);
    createdItemIds.push(acceptedItemId);
    assert.equal(Number(receivedCatalogItems[0].quantity), 0);
    const [[movementsBefore]] = await pool.execute(
      'SELECT COUNT(*) AS total FROM inventory_movements WHERE item_id = ?', [acceptedItemId]
    );

    const storekeeperQueue = await request(
      `/portal/stockkeeper/deliveries?search=${encodeURIComponent(context.purchaseOrder.reference)}`,
      { user: context.stockkeeper }
    );
    assert.equal(storekeeperQueue.response.status, 200, storekeeperQueue.data.message);
    const documentedLine = storekeeperQueue.data.deliveries.find((row) => Number(row.id) === acceptId);
    assert.equal(documentedLine?.grnReferences, grn.data.reference, 'the Storekeeper queue must expose the GRN reference');
    const storekeeperNotices = await request('/notifications', { user: context.stockkeeper });
    assert.ok(storekeeperNotices.data.notifications.some((notice) =>
      notice.title === 'Good Received Note recorded — delivery review required' &&
      notice.body.includes(grn.data.reference)), 'the Storekeeper must be told which GRN lines need review');

    const [[stockAfter]] = await pool.execute('SELECT quantity FROM items WHERE id = ?', [acceptedItemId]);
    const [[movementsAfter]] = await pool.execute(
      'SELECT COUNT(*) AS total FROM inventory_movements WHERE item_id = ?', [acceptedItemId]
    );
    assert.equal(Number(stockAfter.quantity), 0, 'a GRN must not add stock before physical receipt');
    assert.equal(Number(movementsAfter.total), Number(movementsBefore.total), 'a GRN must not create a second movement');

    const [grnRows] = await pool.execute(
      `SELECT supplier_id AS supplierId, supplied_by AS suppliedBy,
         receiving_department AS receivingDepartment, received_by_name AS receivedByName,
         verified_by_name AS verifiedByName, received_signature AS receivedSignature,
         verified_signature AS verifiedSignature, supervisor_id AS supervisorId,
         signature_workflow_status AS signatureWorkflowStatus,
         DATE_FORMAT(grn_date, '%Y-%m-%d') AS grnDate
        FROM goods_receipts WHERE id = ?`,
      [grn.data.id]
    );
    assert.equal(Number(grnRows[0].supplierId), Number(context.supplier.id));
    assert.match(grnRows[0].suppliedBy, new RegExp(context.supplier.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(grnRows[0].receivingDepartment, order.departmentName);
    assert.equal(grnRows[0].receivedByName, null);
    assert.equal(grnRows[0].verifiedByName, null);
    assert.equal(grnRows[0].receivedSignature, null);
    assert.equal(grnRows[0].verifiedSignature, null);
    assert.equal(String(grnRows[0].grnDate).slice(0, 10), body.grnDate);
    assert.equal(Number(grnRows[0].supervisorId), context.supervisor.id);
    assert.equal(grnRows[0].signatureWorkflowStatus, 'Pending supervisor');

    const reviewerQueue = await request('/portal/supervisor/goods-receipts', { user: context.supervisor });
    assert.equal(reviewerQueue.response.status, 200, reviewerQueue.data.message);
    const reviewerReceipt = reviewerQueue.data.goodsReceipts.find((entry) => Number(entry.id) === Number(grn.data.id));
    assert.equal(reviewerReceipt?.signatureWorkflowStatus, 'Pending supervisor');
    assert.equal(reviewerReceipt?.items[0]?.itemName, acceptedLine.itemName);
    assert.equal(reviewerReceipt?.items[0]?.unit, acceptedLine.unit);
    const reviewerSignature = await request(`/portal/supervisor/goods-receipts/${grn.data.id}/signature`, {
      method: 'POST', user: context.supervisor, body: { signature }
    });
    assert.equal(reviewerSignature.response.status, 200, reviewerSignature.data.message);
    assert.equal(reviewerSignature.data.signatureWorkflowStatus, 'Pending procurement');

    const procurementQueue = await request('/goods-receipts/pending-procurement-signatures', {
      user: users.procurement
    });
    assert.equal(procurementQueue.response.status, 200, procurementQueue.data.message);
    const pendingProcurementReceipt = procurementQueue.data.goodsReceipts
      .find((entry) => Number(entry.id) === Number(grn.data.id));
    assert.equal(pendingProcurementReceipt?.signatureWorkflowStatus, 'Pending procurement');
    assert.equal(pendingProcurementReceipt?.items[0]?.unit, acceptedLine.unit);
    const procurementSignature = await request(`/goods-receipts/${grn.data.id}/procurement-signature`, {
      method: 'PATCH', user: users.procurement, body: { signature }
    });
    assert.equal(procurementSignature.response.status, 200, procurementSignature.data.message);
    assert.equal(procurementSignature.data.signatureWorkflowStatus, 'Completed');
    assert.equal(procurementSignature.data.emailDelivery.ok, false, 'an unreachable SMTP provider is reported after signatures');
    assert.match(procurementSignature.data.message, /email was not delivered/i);

    const supplierView = await request('/goods-receipts/sent-suppliers', { user: users.procurement });
    const viewedOrder = supplierView.data.sentSuppliers
      .find((entry) => entry.supplierName === context.supplier.name)
      ?.purchaseOrders.find((entry) => entry.id === purchaseOrderId);
    const viewedReceipt = viewedOrder?.goodsReceipts.find((entry) => Number(entry.id) === Number(grn.data.id));
    assert.equal(viewedReceipt?.verifiedByName, context.supervisor.name);
    assert.match(viewedReceipt?.verifiedSignature || '', /^data:image\/webp;base64,/);
    assert.ok(viewedReceipt?.reviewerSignedAt, 'the Reviewer signature date should be visible');
    assert.equal(viewedReceipt?.receivedByName, users.procurement.name);
    assert.match(viewedReceipt?.receivedSignature || '', /^data:image\/webp;base64,/);
    assert.ok(viewedReceipt?.procurementSignedAt, 'the Procurement signature date should be visible');

    const [grnLines] = await pool.execute(
      'SELECT item_id AS itemId, quantity, comment FROM goods_receipt_items WHERE goods_receipt_id = ?',
      [grn.data.id]
    );
    assert.equal(Number(grnLines[0].itemId), acceptedItemId);
    assert.equal(Number(grnLines[0].quantity), acceptedQuantity);
    assert.equal(grnLines[0].comment, 'Verified against delivery note');

    const register = await request('/goods-receipts', { user: users.procurement });
    assert.equal(register.response.status, 200, register.data.message);
    const recorded = register.data.goodsReceipts.find((row) => Number(row.id) === Number(grn.data.id));
    assert.equal(recorded.supplier, context.supplier.name);
    assert.equal(recorded.receivingDepartment, order.departmentName);

    const duplicate = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement, body
    });
    assert.equal(duplicate.response.status, 409, duplicate.data.message);
    assert.match(duplicate.data.message, /exceeds the ordered quantity/i);

    const denied = await request('/goods-receipts/supplier-decision', {
      method: 'POST', user: users.procurement,
      body: { purchaseOrderId, decision: 'Denied', reason: 'Supplier cancelled the delivery' }
    });
    assert.equal(denied.response.status, 200, denied.data.message);
    const afterDeny = await request('/goods-receipts/sent-suppliers', { user: users.procurement });
    assert.equal(
      afterDeny.data.sentSuppliers.some((entry) => entry.supplierName === context.supplier.name),
      false,
      'a denied purchase order must be removed from the sent-supplier workspace'
    );
    const deniedGrn = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement, body
    });
    assert.equal(deniedGrn.response.status, 409, deniedGrn.data.message);
    assert.match(deniedGrn.data.message, /Allow this supplier/i);
  } finally {
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('Reviewers sign only their assigned Good Received Notes before Procurement completes them', async () => {
  const stamp = Date.now();
  const department = await createDepartment(`QA GRN signature department ${stamp}`);
  const reviewer = await createUser(
    'QA GRN Reviewer', `qa.grn.reviewer.${stamp}@example.org`, 'supervisor', department.id
  );
  const otherReviewer = await createUser(
    'QA Other GRN Reviewer', `qa.grn.other-reviewer.${stamp}@example.org`, 'supervisor', department.id
  );
  const item = await createInventoryItem(`QA GRN signature item ${stamp}`, 0, 2, department.id);
  const reference = `QA-GRN-SIG-${stamp}`;
  const [created] = await pool.execute(
    `INSERT INTO goods_receipts
       (reference, source, received_by, receiving_department, supervisor_id, signature_workflow_status)
     VALUES (?, ?, ?, ?, ?, 'Pending forwarding')`,
    [reference, 'QA signature workflow', users.procurement.id, department.name, reviewer.id]
  );
  const receiptId = Number(created.insertId);
  createdGoodsReceiptIds.push(receiptId);
  await pool.execute(
    'INSERT INTO goods_receipt_items (goods_receipt_id, item_id, quantity) VALUES (?, ?, ?)',
    [receiptId, item.id, 3]
  );

  const hiddenQueue = await request('/portal/supervisor/goods-receipts', { user: otherReviewer });
  assert.equal(hiddenQueue.response.status, 200, hiddenQueue.data.message);
  assert.equal(hiddenQueue.data.goodsReceipts.some((receipt) => Number(receipt.id) === receiptId), false);
  const outOfScopeSign = await request(`/portal/supervisor/goods-receipts/${receiptId}/signature`, {
    method: 'POST', user: otherReviewer, body: { signature: await imageSignature() }
  });
  assert.equal(outOfScopeSign.response.status, 404);

  const forward = await request(`/goods-receipts/${receiptId}/forward-to-reviewer`, {
    method: 'POST', user: users.procurement, body: {}
  });
  assert.equal(forward.response.status, 200, forward.data.message);
  assert.equal(forward.data.signatureWorkflowStatus, 'Pending supervisor');
  const reviewerQueue = await request('/portal/supervisor/goods-receipts', { user: reviewer });
  assert.equal(reviewerQueue.response.status, 200, reviewerQueue.data.message);
  const receipt = reviewerQueue.data.goodsReceipts.find((entry) => Number(entry.id) === receiptId);
  assert.equal(receipt?.items[0]?.itemName, item.name);
  assert.equal(receipt?.items[0]?.unit, item.unit || 'unit');
  assert.equal(receipt?.signatureWorkflowStatus, 'Pending supervisor');

  const signature = await imageSignature();
  const reviewerSign = await request(`/portal/supervisor/goods-receipts/${receiptId}/signature`, {
    method: 'POST', user: reviewer, body: { signature }
  });
  assert.equal(reviewerSign.response.status, 200, reviewerSign.data.message);
  assert.equal(reviewerSign.data.signatureWorkflowStatus, 'Pending procurement');

  const procurementQueue = await request('/goods-receipts/pending-procurement-signatures', {
    user: users.procurement
  });
  assert.equal(procurementQueue.response.status, 200, procurementQueue.data.message);
  assert.ok(procurementQueue.data.goodsReceipts.some((entry) => Number(entry.id) === receiptId));
  const procurementSign = await request(`/goods-receipts/${receiptId}/procurement-signature`, {
    method: 'PATCH', user: users.procurement, body: { signature }
  });
  assert.equal(procurementSign.response.status, 200, procurementSign.data.message);
  assert.equal(procurementSign.data.signatureWorkflowStatus, 'Completed');

  const [rows] = await pool.execute(
    `SELECT supervisor_signature AS supervisorSignature, procurement_signature AS procurementSignature,
        signature_workflow_status AS signatureWorkflowStatus
       FROM goods_receipts WHERE id = ?`,
    [receiptId]
  );
  assert.match(rows[0].supervisorSignature, /^data:image\/webp;base64,/);
  assert.match(rows[0].procurementSignature, /^data:image\/webp;base64,/);
  assert.equal(rows[0].signatureWorkflowStatus, 'Completed');
});

test('Procurement emails the signed GRN PDF to the supplier after signing', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let relay = null;
  try {
    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.grn.signed.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.grn.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const stamp = Date.now();
    const department = await createDepartment(`QA GRN signed email department ${stamp}`);
    const reviewer = await createUser(
      'QA GRN email Reviewer', `qa.grn.email.reviewer.${stamp}@example.org`, 'supervisor', department.id
    );
    const supplierEmail = `qa.grn.signed.supplier.${stamp}@example.test`;
    const supplierName = `QA GRN signed supplier ${stamp}`;
    const supplierResponse = await request('/suppliers', {
      method: 'POST', user: admin,
      body: { name: supplierName, email: supplierEmail }
    });
    assert.equal(supplierResponse.response.status, 201, supplierResponse.data.message);
    createdSupplierIds.push(supplierResponse.data.id);

    const item = await createInventoryItem(`QA GRN signed email item ${stamp}`, 0, 2, department.id);
    const reference = `QA-GRN-EMAIL-${stamp}`;
    const [created] = await pool.execute(
      `INSERT INTO goods_receipts
         (reference, source, received_by, supplier_id, supplied_by, receiving_department,
          grn_date, supervisor_id, verified_by_name, verified_signature,
          supervisor_signature, supervisor_signed_by, supervisor_signed_at,
          signature_workflow_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'Pending procurement')`,
      [
        reference, 'QA signed email workflow', users.procurement.id,
        supplierResponse.data.id, supplierName, department.name,
        new Date().toISOString().slice(0, 10), reviewer.id, reviewer.name,
        await imageSignature(), await imageSignature(), reviewer.id
      ]
    );
    const receiptId = Number(created.insertId);
    createdGoodsReceiptIds.push(receiptId);
    await pool.execute(
      'INSERT INTO goods_receipt_items (goods_receipt_id, item_id, quantity, comment) VALUES (?, ?, ?, ?)',
      [receiptId, item.id, 2, 'QA signed delivery']
    );

    const queue = await request('/goods-receipts/pending-procurement-signatures', {
      user: users.procurement
    });
    assert.equal(queue.response.status, 200, queue.data.message);
    const queuedReceipt = queue.data.goodsReceipts.find((entry) => Number(entry.id) === receiptId);
    assert.equal(queuedReceipt?.signatureWorkflowStatus, 'Pending procurement');
    assert.equal(queuedReceipt?.items[0]?.unit, item.unit || 'unit');

    const signature = await imageSignature();
    const completed = await request(`/goods-receipts/${receiptId}/procurement-signature`, {
      method: 'PATCH', user: users.procurement, body: { signature }
    });
    assert.equal(completed.response.status, 200, completed.data.message);
    assert.equal(completed.data.signatureWorkflowStatus, 'Completed');
    assert.equal(completed.data.emailDelivery.ok, true, completed.data.message);
    assert.equal(completed.data.emailRecipient.toLowerCase(), supplierEmail.toLowerCase());
    assert.equal(relay.messages.length, 1, 'the signed GRN should be emailed once');

    const filename = `${reference}.pdf`;
    const raw = relay.messages[0];
    assert.ok(raw.includes(`filename=${filename}`) || raw.includes(`filename="${filename}"`));
    const pdf = attachmentBuffer(raw, filename);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assertPdfIncludes(pdf, 'GOOD RECEIVED NOTE', reference);
    assertPdfIncludes(pdf, 'Signed:');
    assert.ok(pdf.includes(Buffer.from('/Subtype /Image')), 'the signed PDF should include the signatures');
  } finally {
    if (relay) await relay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('an allowed supplier can create a GRN before Storekeeper acceptance without adding stock', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  try {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.grn.pending.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.grn.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const stamp = Date.now();
    const itemName = `QA GRN Pending Item ${stamp}`;
    const context = await createAwardedPurchaseOrder('POGRNP');
    const purchaseOrderId = context.purchaseOrder.id;
    await pool.execute(
      `INSERT INTO purchase_order_items
         (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [purchaseOrderId, itemName, 'Pending GRN fixture line', 3, 'piece', 20, 60]
    );
    const sent = await request(`/purchase-orders/${purchaseOrderId}/send-to-supplier`, {
      method: 'POST', user: users.procurement, body: {
        deliveryDate: '2026-12-15', deliveryLocation: 'QA Central Store',
        assignedStockkeeperId: context.stockkeeper.id
      }
    });
    assert.equal(sent.response.status, 502, sent.data.message);
    assert.equal(sent.data.deliveryQueued, true);

    const [queued] = await pool.execute(
      `SELECT id, purchase_order_item_id AS purchaseOrderItemId, item_name AS itemName
         FROM purchase_order_delivery_items
        WHERE purchase_order_id = ? AND item_name = ?`,
      [purchaseOrderId, itemName]
    );
    assert.equal(queued.length, 1, 'the new line should be queued as pending');
    const allowed = await request('/goods-receipts/supplier-decision', {
      method: 'POST', user: users.procurement, body: { purchaseOrderId, decision: 'Allowed' }
    });
    assert.equal(allowed.response.status, 200, allowed.data.message);

    const signature = await imageSignature();
    const grn = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement,
      body: {
        purchaseOrderId,
        receivedByName: 'QA Receiver',
        verifiedByName: 'QA Verifier',
        receivedBySignature: signature,
        verifiedBySignature: signature,
        grnDate: new Date().toISOString().slice(0, 10),
        lines: [{ purchaseOrderItemId: Number(queued[0].purchaseOrderItemId), quantity: 3 }]
      }
    });
    assert.equal(grn.response.status, 201, grn.data.message);
    createdGoodsReceiptIds.push(Number(grn.data.id));

    const [items] = await pool.execute(
      'SELECT id, quantity FROM items WHERE name = ? AND unit = ?',
      [itemName, 'piece']
    );
    assert.equal(items.length, 1, 'a catalogue item is resolved for the pending line');
    createdItemIds.push(Number(items[0].id));
    assert.equal(Number(items[0].quantity), 0, 'a GRN must not add stock before Storekeeper acceptance');
    const [movements] = await pool.execute('SELECT COUNT(*) AS total FROM inventory_movements WHERE item_id = ?', [items[0].id]);
    assert.equal(Number(movements[0].total), 0, 'the GRN must not create a stock movement');

    const [delivery] = await pool.execute(
      'SELECT status, inventory_item_id AS itemId FROM purchase_order_delivery_items WHERE id = ?',
      [queued[0].id]
    );
    assert.equal(delivery[0].status, 'Pending', 'the Storekeeper decision is unchanged');
    assert.equal(Number(delivery[0].itemId), Number(items[0].id));

    const sentSuppliers = await request('/goods-receipts/sent-suppliers', { user: users.procurement });
    const order = sentSuppliers.data.sentSuppliers
      .find((entry) => entry.supplierName === context.supplier.name)
      ?.purchaseOrders.find((entry) => entry.id === purchaseOrderId);
    assert.equal(order?.grnDecision, 'Allowed');
    assert.equal(order.lines.find((line) => line.itemName === itemName).outstandingQuantity, 0);
  } finally {
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('an allowed supplier receives the Good Received Note PDF by email', async () => {
  const envNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'APP_BASE_URL'];
  const savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let relay = null;
  try {
    relay = await startTestSmtp();
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(relay.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_REQUIRE_TLS = 'false';
    process.env.SMTP_USER = `qa.grn.email.${Date.now()}@example.test`;
    process.env.SMTP_PASS = 'QaLocalRelayPass!2026';
    process.env.SMTP_FROM = 'qa.grn.sender@hopehaven.test';
    process.env.SMTP_FROM_NAME = 'Hope Haven QA';
    process.env.APP_BASE_URL = 'http://localhost:5173';

    const context = await createAwardedPurchaseOrder('POGRNE');
    const purchaseOrderId = context.purchaseOrder.id;
    await pool.execute(
      `INSERT INTO purchase_order_items
         (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [purchaseOrderId, `QA GRN Email Item ${Date.now()}`, 'GRN email fixture line', 4, 'box', 15, 60]
    );
    const sent = await request(`/purchase-orders/${purchaseOrderId}/send-to-supplier`, {
      method: 'POST', user: users.procurement, body: {
        deliveryDate: '2026-12-15', deliveryLocation: 'QA Central Store',
        assignedStockkeeperId: context.stockkeeper.id
      }
    });
    assert.equal(sent.response.status, 200, sent.data.message);

    const [queued] = await pool.execute(
      `SELECT id, purchase_order_item_id AS purchaseOrderItemId, quantity
         FROM purchase_order_delivery_items WHERE purchase_order_id = ? ORDER BY id`,
      [purchaseOrderId]
    );
    const target = queued[queued.length - 1];
    const accepted = await request(`/portal/stockkeeper/deliveries/${target.id}/accept`, {
      method: 'POST', user: context.stockkeeper, body: { reason: 'Delivery verified' }
    });
    assert.equal(accepted.response.status, 200, accepted.data.message);
    assert.equal(accepted.data.status, 'Accepted');
    assert.match(accepted.data.message, /stock has not changed/i);

    const allowed = await request('/goods-receipts/supplier-decision', {
      method: 'POST', user: users.procurement, body: { purchaseOrderId, decision: 'Allowed' }
    });
    assert.equal(allowed.response.status, 200, allowed.data.message);

    const messageCountBeforeGrn = relay.messages.length;
    const signature = await imageSignature();
    const grn = await request('/goods-receipts/from-supplier', {
      method: 'POST', user: users.procurement,
      body: {
        purchaseOrderId,
        receivedByName: 'QA Receiver',
        verifiedByName: 'QA Verifier',
        receivedBySignature: signature,
        verifiedBySignature: signature,
        grnDate: new Date().toISOString().slice(0, 10),
        lines: [{
          purchaseOrderItemId: Number(target.purchaseOrderItemId),
          quantity: Number(target.quantity),
          comment: 'Delivered in good condition'
        }]
      }
    });
    assert.equal(grn.response.status, 201, grn.data.message);
    createdGoodsReceiptIds.push(Number(grn.data.id));
    assert.equal(grn.data.signatureWorkflowStatus, 'Pending supervisor');
    assert.equal(grn.data.emailDelivery, null, 'the note is not emailed before signatures');
    assert.equal(relay.messages.length, messageCountBeforeGrn, 'email waits for both signatures');

    const reviewerSigned = await request(`/portal/supervisor/goods-receipts/${grn.data.id}/signature`, {
      method: 'POST', user: context.supervisor, body: { signature }
    });
    assert.equal(reviewerSigned.response.status, 200, reviewerSigned.data.message);
    assert.equal(reviewerSigned.data.signatureWorkflowStatus, 'Pending procurement');

    const procurementSigned = await request(`/goods-receipts/${grn.data.id}/procurement-signature`, {
      method: 'PATCH', user: users.procurement, body: { signature }
    });
    assert.equal(procurementSigned.response.status, 200, procurementSigned.data.message);
    assert.equal(procurementSigned.data.signatureWorkflowStatus, 'Completed');
    assert.equal(procurementSigned.data.emailDelivery.ok, true, procurementSigned.data.message);
    assert.equal(procurementSigned.data.emailDelivery.accepted, 1);
    assert.equal(procurementSigned.data.emailRecipient.toLowerCase(), context.supplier.email.toLowerCase());
    assert.equal(relay.messages.length - messageCountBeforeGrn, 1, 'the signed GRN should be emailed once');

    const raw = relay.messages[relay.messages.length - 1];
    const filename = `${grn.data.reference}.pdf`;
    assert.ok(
      raw.includes(`filename=${filename}`) || raw.includes(`filename="${filename}"`),
      `email should attach ${filename}`
    );
    const pdf = attachmentBuffer(raw, filename);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assertPdfIncludes(pdf, 'Goods Received Note', grn.data.reference);
    assert.ok(pdf.includes(Buffer.from('/Subtype /Image')), 'the GRN PDF should embed both signature photos');
    assert.ok(raw.includes('Good received note'));
  } finally {
    if (relay) await relay.close();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test('RFQ record downloads include requested items and submitted supplier prices', async () => {
  const stamp = Date.now();
  const suffix = stamp.toString().slice(-8);
  const [supplierResult] = await pool.execute(
    `INSERT INTO suppliers (name, contact_name, email, phone, address, status)
     VALUES (?, ?, ?, ?, ?, 'Active')`,
    [`QA RFQ Export Supplier ${suffix}`, 'QA Export Contact', `qa.rfq.export.${stamp}@example.org`, '+10000000000', 'QA export address']
  );
  const supplierId = Number(supplierResult.insertId);
  createdSupplierIds.push(supplierId);

  const [requisitionResult] = await pool.execute(
    `INSERT INTO requisitions
       (reference, requester_id, department_id, title, justification, budget_code, priority,
        status, submitted_at, forwarded_at, supervisor_id, forwarded_by_supervisor, required_by)
     VALUES (?, ?, ?, ?, ?, ?, 'High', 'Forwarded to Procurement', UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, ?, ?)`,
    [
      `QA-EXP-${suffix}`, users.requesterA.id, departments.a.id,
      `QA RFQ export ${suffix}`, 'RFQ export document test', `QA-EXP-${suffix}`,
      users.supervisorA.id, users.supervisorA.id, futureBusinessDate()
    ]
  );
  const requisitionId = Number(requisitionResult.insertId);
  createdRequisitionIds.push(requisitionId);
  const [itemResult] = await pool.execute(
    `INSERT INTO requisition_items
       (requisition_id, item_name, description, quantity, unit, estimated_unit_cost)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [requisitionId, `QA RFQ export item ${suffix}`, 'Requested laptop', 2, 'each', 500]
  );

  const [rfqResult] = await pool.execute(
    `INSERT INTO rfqs
       (reference, requisition_id, due_date, instructions, terms, status, issued_at, message, created_by)
     VALUES (?, ?, ?, ?, ?, 'Evaluating', UTC_TIMESTAMP(), ?, ?)`,
    [
      `RFQ-EXP-${suffix}`, requisitionId, futureBusinessDate(),
      'Submit pricing for all listed items.', 'Prices valid for 30 days.',
      'Please include delivery and warranty details.', users.procurement.id
    ]
  );
  const rfqId = Number(rfqResult.insertId);
  createdRfqIds.push(rfqId);
  await pool.execute('INSERT INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)', [rfqId, supplierId]);
  const [quoteResult] = await pool.execute(
    `INSERT INTO quotations
       (rfq_id, supplier_id, company, amount, delivery_days, delivery_date,
        quality_score, rating_score, notes, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
    [rfqId, supplierId, 'QA Export Company', 1000, 5, futureBusinessDate(), 4, 5, 'Warranty included.']
  );
  await pool.execute(
    `INSERT INTO quotation_items
       (quotation_id, requisition_item_id, item_name, description, quantity, unit, unit_price, line_total, comment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      quoteResult.insertId, itemResult.insertId, `QA RFQ export item ${suffix}`,
      'Requested laptop', 2, 'each', 500, 1000, 'Includes warranty'
    ]
  );

  const pdf = await binaryRequest(`/exports/record/rfq/${rfqId}/pdf`, users.procurement);
  assert.equal(pdf.response.status, 200);
  assertPdfIncludes(
    pdf.buffer, 'REQUEST FOR QUOTATION', `RFQ-EXP-${suffix}`,
    'Please include delivery and warranty details.', `QA RFQ export item ${suffix}`,
    `SUPPLIER QUOTATION: QA RFQ Export Supplier ${suffix}`, 'QUOTED ITEMS AND PRICES',
    '1,000.00', 'Includes warranty'
  );
  const xlsx = await binaryRequest(`/exports/record/rfq/${rfqId}/xlsx`, users.procurement);
  assert.equal(xlsx.response.status, 200);
  assert.equal(xlsx.buffer.subarray(0, 2).toString(), 'PK');
  const quotationPdf = await binaryRequest(
    `/exports/record/rfqQuotation/${quoteResult.insertId}/pdf`, users.procurement
  );
  assert.equal(quotationPdf.response.status, 200);
  assertPdfIncludes(
    quotationPdf.buffer, 'RFQ QUOTATION', `RFQ-EXP-${suffix}`,
    'ITEMIZED PRICES', `QA RFQ export item ${suffix}`,
    '500.00', '1,000.00', 'Page 1 of 1'
  );
  assert.doesNotMatch(
    pdfText(quotationPdf.buffer),
    /Quality score|Rating score|Quoted item details|Supplier comment/
  );

  const [purchaseOrderResult] = await pool.execute(
    `INSERT INTO purchase_orders
       (reference, rfq_id, quotation_id, supplier_id, total, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [`PO-EXP-${suffix}`, rfqId, quoteResult.insertId, supplierId, 1000, users.procurement.id]
  );
  const purchaseOrderId = Number(purchaseOrderResult.insertId);
  createdPurchaseOrderIds.push(purchaseOrderId);
  const [paymentRequestResult] = await pool.execute(
    `INSERT INTO payment_requests
       (reference, requisition_id, purchase_order_id, department_id, requester_id, title, purpose, amount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `PAY-EXP-${suffix}`, requisitionId, purchaseOrderId, departments.a.id,
      users.requesterA.id, 'RFQ export document test', 'Finance upload removal test', 1000
    ]
  );
  const paymentRequestId = Number(paymentRequestResult.insertId);
  createdPaymentRequestIds.push(paymentRequestId);
  const [uploadedDocument] = await pool.execute(
    `INSERT INTO payment_documents
       (payment_request_id, document_type, file_name, mime_type, file_size, file_data, uploaded_by)
     VALUES (?, 'Supporting', '[EBM] test.pdf', 'application/pdf', 4, ?, ?)`,
    [paymentRequestId, Buffer.from('%PDF'), users.procurement.id]
  );
  await pool.execute(
    `INSERT INTO payment_documents
       (payment_request_id, document_type, file_name, mime_type, file_size, file_data, uploaded_by)
     VALUES (?, 'Payment Proof', 'payment-proof.pdf', 'application/pdf', 4, ?, ?)`,
    [paymentRequestId, Buffer.from('%PDF'), users.procurement.id]
  );
  await pool.execute(
    `INSERT INTO payment_activity
       (payment_request_id, user_id, user_role, action, comments, previous_status, new_status, destination)
     VALUES (?, ?, 'procurement', 'payment_request_created', ?, NULL, 'Pending Finance Review', 'Finance')`,
    [paymentRequestId, users.procurement.id, `Sent to Finance from goods receipt for PO-EXP-${suffix}.`]
  );
  const financeUser = await createUser(
    'QA Finance Package Viewer', `qa.finance.package.${suffix}@example.org`, 'finance', null
  );
  const incomingPackages = await request('/goods-receipts/finance-packages', { user: financeUser });
  assert.equal(incomingPackages.response.status, 200, incomingPackages.data.message);
  const incomingPackage = incomingPackages.data.packages.find((item) =>
    Number(item.purchaseOrderId) === purchaseOrderId);
  assert.ok(incomingPackage);
  assert.equal(incomingPackage.supplierName, `QA RFQ Export Supplier ${suffix}`);
  assert.equal(Number(incomingPackage.documentCount), 1);
  const packageDetail = await request(`/goods-receipts/finance-package/${purchaseOrderId}`, { user: financeUser });
  assert.equal(packageDetail.response.status, 200, packageDetail.data.message);
  const uploadedFileUrl = packageDetail.data.package.uploads[0].viewUrl;
  const uploadedFile = await binaryRequest(uploadedFileUrl, financeUser);
  assert.equal(uploadedFile.response.status, 200);
  assert.equal(uploadedFile.buffer.toString(), '%PDF');
  const missingReasonDecision = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: financeUser, body: { decision: 'Approved', reason: '   ' }
  });
  assert.equal(missingReasonDecision.response.status, 400);
  const approvedPayment = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: financeUser, body: {
      decision: 'Approved', reason: 'The supplier documents and delivery note were reviewed.'
    }
  });
  assert.equal(approvedPayment.response.status, 200, approvedPayment.data.message);
  assert.equal(approvedPayment.data.status, 'Finance Approved');
  const financeQueue = await request('/payments/finance/requests', { user: financeUser });
  assert.equal(financeQueue.response.status, 200, financeQueue.data.message);
  assert.ok(financeQueue.data.requests.some((item) => Number(item.id) === paymentRequestId));
  const decidedPackage = await request(`/goods-receipts/finance-package/${purchaseOrderId}`, { user: financeUser });
  assert.equal(decidedPackage.response.status, 200, decidedPackage.data.message);
  assert.equal(decidedPackage.data.package.paymentRequest.financeDecision, 'Approved');
  assert.equal(
    decidedPackage.data.package.paymentRequest.financeReason,
    'The supplier documents and delivery note were reviewed.'
  );
  const procurementList = await request('/goods-receipts/finance-packages', { user: users.procurement });
  assert.equal(procurementList.response.status, 403);

  const removedDocument = await request(
    `/goods-receipts/finance-package/${purchaseOrderId}/documents/${uploadedDocument.insertId}`,
    { method: 'DELETE', user: users.procurement }
  );
  assert.equal(removedDocument.response.status, 200, removedDocument.data.message);
  const [[remainingUploads]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM payment_documents
      WHERE payment_request_id = ? AND document_type = 'Supporting'`,
    [paymentRequestId]
  );
  assert.equal(Number(remainingUploads.count), 0);
  const [[remainingProofs]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM payment_documents
      WHERE payment_request_id = ? AND document_type = 'Payment Proof'`,
    [paymentRequestId]
  );
  assert.equal(Number(remainingProofs.count), 1, 'removing an upload must not remove payment proof documents');
  const duplicateRemove = await request(
    `/goods-receipts/finance-package/${purchaseOrderId}/documents/${uploadedDocument.insertId}`,
    { method: 'DELETE', user: users.procurement }
  );
  assert.equal(duplicateRemove.response.status, 404);
});

test('RFQ register statistics, filters, details, draft lifecycle and supplier links use real records', async () => {
  const stamp = Date.now();
  const suffix = `RFQQA${stamp.toString().slice(-8)}`;
  const [supplierResult] = await pool.execute(
    `INSERT INTO suppliers (name, contact_name, email, phone, address, status)
     VALUES (?, ?, ?, ?, ?, 'Active')`,
    [`QA RFQ Supplier ${suffix}`, 'QA RFQ Contact', `qa.rfq.${stamp}@example.org`, '+10000000000', 'QA RFQ address']
  );
  const supplierId = Number(supplierResult.insertId);
  createdSupplierIds.push(supplierId);
  const [otherSupplierResult] = await pool.execute(
    `INSERT INTO suppliers (name, contact_name, email, status)
     VALUES (?, ?, ?, 'Active')`,
    [`QA RFQ Other Supplier ${suffix}`, 'QA RFQ Other Contact', `qa.rfq.other.${stamp}@example.org`]
  );
  const otherSupplierId = Number(otherSupplierResult.insertId);
  createdSupplierIds.push(otherSupplierId);

  const [requisitionResult] = await pool.execute(
    `INSERT INTO requisitions
       (reference, requester_id, department_id, title, justification, budget_code, priority,
        status, submitted_at, forwarded_at, supervisor_id, forwarded_by_supervisor, required_by)
     VALUES (?, ?, ?, ?, ?, ?, 'High', 'Forwarded to Procurement', UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, ?, ?)`,
    [
      `QA-RFQ-${suffix.slice(-8)}`, users.requesterA.id, departments.a.id,
      `QA RFQ request ${suffix}`, 'RFQ register regression fixture', `QA-${suffix}`,
      users.supervisorA.id, users.supervisorA.id, futureBusinessDate()
    ]
  );
  const requisitionId = Number(requisitionResult.insertId);
  createdRequisitionIds.push(requisitionId);
  await pool.execute(
    `INSERT INTO requisition_items
       (requisition_id, item_name, description, quantity, unit, estimated_unit_cost)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [requisitionId, `QA RFQ item ${suffix}`, 'Official RFQ line', 3, 'box', 125]
  );
  const committee = await createUser('QA Committee', `qa.committee.${stamp}@example.org`, 'committee', null);

  const statsBefore = await request('/rfqs/stats', { user: users.procurement });
  assert.equal(statsBefore.response.status, 200, statsBefore.data.message);
  assert.ok(statsBefore.data.stats, 'stats endpoint must return real database counts');
  assert.ok(
    ['draft', 'sent', 'evaluating', 'awarded', 'closed']
      .map((status) => statsBefore.data.stats[status]).every(Number.isInteger),
    'stats must include a database count for each RFQ lifecycle status'
  );
  assert.equal(
    statsBefore.data.stats.total,
    statsBefore.data.stats.draft + statsBefore.data.stats.sent + statsBefore.data.stats.evaluating
      + statsBefore.data.stats.awarded + statsBefore.data.stats.closed,
    'each RFQ must be counted in exactly one lifecycle status'
  );

  const missingSignature = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: {
      requisitionId, supplierIds: [supplierId], dueDate: futureBusinessDate(),
      senderSignature: null, saveAsDraft: false,
      idempotencyKey: `qa-rfq-no-signature-${stamp}`
    }
  });
  assert.equal(missingSignature.response.status, 400, 'a live RFQ must carry the Procurement signature');

  const draft = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: {
      requisitionId, supplierIds: [supplierId], dueDate: futureBusinessDate(),
      instructions: 'Collect sealed quotations by the stated deadline.',
      terms: 'Prices must remain valid for 30 days.',
      saveAsDraft: true,
      idempotencyKey: `qa-rfq-draft-${stamp}`
    }
  });
  assert.equal(draft.response.status, 201, draft.data.message);
  assert.equal(draft.data.status, 'Draft');
  assert.equal(draft.data.emailDelivery, null);
  createdRfqIds.push(draft.data.id);

  const filtered = await request(
    `/rfqs?status=Draft&reference=${encodeURIComponent(draft.data.reference)}&page=1&limit=10`,
    { user: users.procurement }
  );
  assert.equal(filtered.response.status, 200, filtered.data.message);
  assert.equal(filtered.data.rfqs.length, 1);
  assert.equal(Number(filtered.data.pagination.total), 1);
  assert.equal(filtered.data.rfqs[0].instructions, 'Collect sealed quotations by the stated deadline.');
  assert.equal(filtered.data.rfqs[0].terms, 'Prices must remain valid for 30 days.');

  const draftDetail = await request(`/rfqs/${draft.data.id}`, { user: users.procurement });
  assert.equal(draftDetail.response.status, 200, draftDetail.data.message);
  assert.equal(draftDetail.data.items.length, 1);
  assert.equal(draftDetail.data.items[0].itemName, `QA RFQ item ${suffix}`);
  assert.equal(draftDetail.data.suppliers.length, 1);
  assert.equal(draftDetail.data.suppliers[0].emailStatus, null);
  assert.equal(Number(draftDetail.data.suppliers[0].emailAttempts), 0);
  assert.ok(draftDetail.data.activity.some((entry) => entry.action === 'draft_created'));

  const updated = await request(`/rfqs/${draft.data.id}`, {
    method: 'PATCH', user: users.procurement,
    body: {
      requisitionId, dueDate: futureBusinessDate(), supplierIds: [supplierId],
      instructions: 'Submit pricing and delivery terms in the supplier portal.',
      terms: 'Quotations must remain valid for 60 days.'
    }
  });
  assert.equal(updated.response.status, 200, updated.data.message);
  const updatedDetail = await request(`/rfqs/${draft.data.id}`, { user: users.procurement });
  assert.equal(updatedDetail.data.rfq.instructions, 'Submit pricing and delivery terms in the supplier portal.');
  assert.equal(updatedDetail.data.rfq.terms, 'Quotations must remain valid for 60 days.');

  const sent = await request(`/rfqs/${draft.data.id}/send`, {
    method: 'POST', user: users.procurement, body: {}
  });
  assert.equal(sent.response.status, 200, sent.data.message);
  assert.equal(sent.data.status, 'Sent');
  const deliveryState = await request(`/rfqs/${draft.data.id}/email-deliveries`, { user: users.procurement });
  assert.equal(deliveryState.response.status, 200, deliveryState.data.message);
  assert.equal(deliveryState.data.deliveries.length, 1);
  assert.ok(Number(deliveryState.data.deliveries[0].attempts) >= 1);
  const sentDetail = await request(`/rfqs/${draft.data.id}`, { user: users.procurement });
  assert.ok(Number(sentDetail.data.suppliers[0].emailAttempts) >= 1);
  assert.ok(sentDetail.data.suppliers[0].emailStatus, 'sending must leave a recorded supplier email status');

  const token = createRfqToken(draft.data.id, supplierId);
  await pool.execute(
    `INSERT INTO rfq_link_tokens (token_hash, rfq_id, supplier_id, expires_at)
     SELECT ?, id, ?, due_date FROM rfqs WHERE id = ?`,
    [hashRfqToken(token), supplierId, draft.data.id]
  );
  const publicRfq = await request(`/supplier/rfq/${encodeURIComponent(token)}`);
  assert.equal(publicRfq.response.status, 200, publicRfq.data.message);
  assert.equal(publicRfq.data.rfq.instructions, 'Submit pricing and delivery terms in the supplier portal.');
  assert.equal(publicRfq.data.rfq.terms, 'Quotations must remain valid for 60 days.');
  assert.equal(publicRfq.data.rfq.items.length, 1);
  assert.equal(Object.hasOwn(publicRfq.data.rfq.items[0], 'estimatedUnitCost'), false);
  assert.equal(Object.hasOwn(publicRfq.data.rfq.items[0], 'lineTotal'), false);
  assert.equal(Object.hasOwn(publicRfq.data.rfq, 'total'), false);
  assert.equal(publicRfq.data.rfq.senderName, users.procurement.name);
  assert.match(publicRfq.data.rfq.senderSignature, /^data:image\/(?:png|webp);base64,/);
  const foreignToken = createRfqToken(draft.data.id, otherSupplierId);
  await pool.execute(
    `INSERT INTO rfq_link_tokens (token_hash, rfq_id, supplier_id, expires_at)
     SELECT ?, id, ?, due_date FROM rfqs WHERE id = ?`,
    [hashRfqToken(foreignToken), otherSupplierId, draft.data.id]
  );
  const foreignLink = await request(`/supplier/rfq/${encodeURIComponent(foreignToken)}`);
  assert.equal(foreignLink.response.status, 404, 'a supplier must not open another supplier link');
  const invalidLink = await request('/supplier/rfq/not-a-signed-token');
  assert.equal(invalidLink.response.status, 404);
  const stalePayload = Buffer.from('99999999:99999999', 'utf8').toString('base64url');
  const staleLegacyLink = await request(`/supplier/rfq/v1.${stalePayload}.expiredsignature`);
  assert.equal(staleLegacyLink.response.status, 404, 'a stale legacy link must not cause a server error');

  const quoted = await request(`/supplier/rfq/${encodeURIComponent(token)}/quotation`, {
    method: 'POST', body: {
      amount: 12345.67, deliveryDays: 9, validityDays: 60,
      notes: 'Private supplier quotation.'
    }
  });
  assert.equal(quoted.response.status, 400);
  const internalQuote = await request(`/rfqs/${draft.data.id}/quotations`, {
    method: 'POST', user: users.procurement,
    body: { supplierId, amount: 12345.67, deliveryDays: 9, qualityScore: 4, ratingScore: 4 }
  });
  assert.equal(internalQuote.response.status, 403);
  const itemizedQuote = await request(`/supplier/rfq/${encodeURIComponent(token)}/quotation`, {
    method: 'POST',
    body: {
      deliveryDays: 9, notes: 'Private supplier quotation.',
      items: publicRfq.data.rfq.items.map((item) => ({
        requisitionItemId: item.requisitionItemId, unitPrice: 12345.67
      }))
    }
  });
  assert.equal(itemizedQuote.response.status, 200, itemizedQuote.data.message);
  const staffQuotations = await request(`/rfqs/${draft.data.id}/quotations`, { user: users.procurement });
  assert.equal(staffQuotations.response.status, 200, staffQuotations.data.message);
  assert.equal(staffQuotations.data.quotations.length, 1);
  assert.equal(Number(staffQuotations.data.quotations[0].supplierId), supplierId);
  assert.equal(staffQuotations.data.quotations[0].notes, 'Private supplier quotation.');
  const [[savedValidity]] = await pool.execute(
    'SELECT validity_days AS validityDays FROM quotations WHERE rfq_id = ? AND supplier_id = ?',
    [draft.data.id, supplierId]
  );
  assert.equal(Number(savedValidity.validityDays), 60);
  const evaluatingDetail = await request(`/rfqs/${draft.data.id}`, { user: users.procurement });
  assert.equal(evaluatingDetail.data.rfq.status, 'Evaluating');
  assert.equal(Number(evaluatingDetail.data.rfq.quotations), 1);

  const award = await request(`/rfqs/${draft.data.id}/award`, {
    method: 'POST', user: committee, body: { quotationId: staffQuotations.data.quotations[0].id }
  });
  assert.equal(award.response.status, 200, award.data.message);
  const awardedDetail = await request(`/rfqs/${draft.data.id}`, { user: users.procurement });
  assert.equal(awardedDetail.data.rfq.status, 'Awarded');
  assert.equal(Number(awardedDetail.data.rfq.selectedQuotationId), Number(staffQuotations.data.quotations[0].id));
  const closedLink = await request(`/supplier/rfq/${encodeURIComponent(token)}`);
  assert.equal(closedLink.response.status, 410, 'an awarded RFQ must stop accepting supplier quotations');

  const closeRfq = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: {
      requisitionId, supplierIds: [supplierId], dueDate: futureBusinessDate(),
      instructions: 'Close workflow fixture.', terms: 'No special terms.'
    }
  });
  assert.equal(closeRfq.response.status, 201, closeRfq.data.message);
  createdRfqIds.push(closeRfq.data.id);
  const closed = await request(`/rfqs/${closeRfq.data.id}/close`, {
    method: 'POST', user: users.procurement, body: {}
  });
  assert.equal(closed.response.status, 200, closed.data.message);
  const closedDetail = await request(`/rfqs/${closeRfq.data.id}`, { user: users.procurement });
  assert.equal(closedDetail.data.rfq.status, 'Closed');

  const deletable = await request('/rfqs', {
    method: 'POST', user: users.procurement,
    body: { requisitionId, supplierIds: [supplierId], saveAsDraft: true }
  });
  assert.equal(deletable.response.status, 201, deletable.data.message);
  createdRfqIds.push(deletable.data.id);
  const deleted = await request(`/rfqs/${deletable.data.id}`, {
    method: 'DELETE', user: users.procurement, body: {}
  });
  assert.equal(deleted.response.status, 200, deleted.data.message);
  const missing = await request(`/rfqs/${deletable.data.id}`, { user: users.procurement });
  assert.equal(missing.response.status, 404);

  const statsAfter = await request('/rfqs/stats', { user: users.procurement });
  assert.equal(statsAfter.response.status, 200);
  assert.equal(statsAfter.data.stats.total, statsBefore.data.stats.total + 2);
  assert.equal(statsAfter.data.stats.receivedQuotations, statsBefore.data.stats.receivedQuotations + 1);
  assert.equal(statsAfter.data.stats.closed, statsBefore.data.stats.closed + 1);

});

test('RFQ statistics include all months and count requests by their creation date', async () => {
  const suffix = Date.now().toString();
  const [requisition] = await pool.execute(
    `INSERT INTO requisitions
       (reference, requester_id, department_id, title, justification, budget_code, priority,
        status, submitted_at, forwarded_at, supervisor_id, forwarded_by_supervisor, required_by)
     VALUES (?, ?, ?, ?, ?, ?, 'High', 'Completed', UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, ?, ?)`,
    [
      `QA-MONTH-${suffix.slice(-8)}`, users.requesterA.id, departments.a.id,
      'QA monthly RFQ test', 'RFQ completion chart test', `QA-${suffix.slice(-8)}`,
      users.supervisorA.id, users.supervisorA.id, futureBusinessDate()
    ]
  );
  const requisitionId = Number(requisition.insertId);
  createdRequisitionIds.push(requisitionId);

  const [[calendar]] = await pool.query('SELECT YEAR(CURDATE()) AS year, MONTH(CURDATE()) AS month');
  const before = await request('/rfqs/stats', { user: users.procurement });
  assert.equal(before.response.status, 200, before.data.message);
  assert.equal(before.data.stats.year, Number(calendar.year));
  assert.equal(before.data.stats.createdByMonth.length, 12);
  assert.deepEqual(
    before.data.stats.createdByMonth.map((month) => Number(month.month)),
    Array.from({ length: 12 }, (_value, index) => index + 1)
  );
  const monthBefore = before.data.stats.createdByMonth.find((month) =>
    Number(month.month) === Number(calendar.month)
  );

  const [completedRfq] = await pool.execute(
    `INSERT INTO rfqs (reference, requisition_id, status, created_by)
     VALUES (?, ?, 'Sent', ?)`,
    [`QA-DONE-${suffix.slice(-8)}`, requisitionId, users.procurement.id]
  );
  createdRfqIds.push(Number(completedRfq.insertId));
  const after = await request('/rfqs/stats', { user: users.procurement });
  assert.equal(after.response.status, 200, after.data.message);
  const monthAfter = after.data.stats.createdByMonth.find((month) =>
    Number(month.month) === Number(calendar.month)
  );
  assert.equal(monthAfter.total, monthBefore.total + 1);
});

test('the backend syncs the procurement mailbox without manual action', () => {
  const serverSource = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(serverSource, /async function runInboxSync\(\)/);
  assert.match(serverSource, /syncGoogleInbox\(\)/);
  assert.match(serverSource, /setInterval\(\(\) => \{ void runInboxSync\(\); \}, intervalMs\)/);
  assert.match(serverSource, /void runInboxSync\(\);/);
  assert.match(serverSource, /clearInterval\(inboxSyncTimer\)/);
});

test('inbox sync ignores messages received before the cleanup cutoff', () => {
  const source = readFileSync(new URL('../src/services/google-email.js', import.meta.url), 'utf8');
  assert.match(source, /email_inbox_cutoff/);
  assert.match(source, /async function inboxCutoffTime\(\)/);
  assert.match(source, /function inboxMessageTime\(value\)/);
  assert.match(source, /inboxMessageTime\(message\.receivedAt\) >= cutoff/);
  assert.match(source, /ingestRequisitionComments\(fresh\)/);
});

test('both response paths close the requisition after the recipient responds', () => {
  const emailSource = readFileSync(new URL('../src/services/google-email.js', import.meta.url), 'utf8');
  assert.match(emailSource, /closeRequisitionAfterExternalResponse/);
  assert.match(emailSource, /closeRequisitionAfterExternalResponse\(connection, thread\.requisitionId, \{/);
  assert.match(emailSource, /source: 'email_reply'/);

  const formSource = readFileSync(new URL('../src/routes/request-response.js', import.meta.url), 'utf8');
  assert.match(formSource, /closeRequisitionAfterExternalResponse\(connection, thread\.requisitionId, \{/);
  assert.match(formSource, /source: 'response_form'/);
});
