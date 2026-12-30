import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';
import { hashEmergencyPaymentApprovalToken } from '../src/routes/emergency-payment-approvals.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaPaymentsTest!2026';
let server;
let baseUrl;
let departmentId;
let departmentName;
let emptyDepartmentId;
let emptyDepartmentName;
let subdepartmentId;
let subdepartmentName;
const requisitionIds = [];
const userIds = [];
const paymentRequestIds = [];
const purchaseOrderIds = [];
const rfqIds = [];
const supplierIds = [];
const temporaryRolePermissions = [];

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

function tokenFromConfirmationLink(link) {
  const match = /\/petty-cash-payment-confirmation(?:\/([^/?#]+)|\?token=([^&#]+))/i.exec(String(link || ''));
  const token = match?.[1] || match?.[2];
  return token ? decodeURIComponent(token) : '';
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
  return { status: response.status, data: await response.json().catch(() => ({})) };
}

async function createUser(name, role) {
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const email = `qa.payment.${role}.${Date.now()}.${userIds.length}@example.org`;
  const [result] = await pool.execute(
    `INSERT INTO users (name, email, password_hash, role, department_id, active)
     VALUES (?, ?, ?, ?, ?, TRUE)`,
    [name, email, passwordHash, role, departmentId]
  );
  const [[roleRow]] = await pool.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1', [role]);
  await pool.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [result.insertId, roleRow.id]);
  const user = { id: Number(result.insertId), name, role, email, departmentId };
  userIds.push(user.id);
  return user;
}

before(async () => {
  await applySchemaMigrations();
  const [[pettyCashRole]] = await pool.execute("SELECT id FROM roles WHERE slug = 'petty_cash'");
  for (const actionSlug of ['read_payments', 'manage_payments']) {
    const [[permission]] = await pool.execute('SELECT id FROM permissions WHERE action_slug = ?', [actionSlug]);
    const [existing] = await pool.execute(
      'SELECT 1 FROM role_permissions WHERE role_id = ? AND permission_id = ?',
      [pettyCashRole.id, permission.id]
    );
    if (!existing.length) {
      await pool.execute(
        'INSERT INTO role_permissions (role_id, permission_id, granted_by) VALUES (?, ?, NULL)',
        [pettyCashRole.id, permission.id]
      );
      temporaryRolePermissions.push([pettyCashRole.id, permission.id]);
    }
  }
  const [department] = await pool.execute(
    'INSERT INTO departments (name, description) VALUES (?, ?)',
    [`QA Payments ${Date.now()}`, 'Payment workflow test']
  );
  departmentId = Number(department.insertId);
  const [[createdDepartment]] = await pool.execute('SELECT name FROM departments WHERE id = ?', [departmentId]);
  departmentName = createdDepartment.name;
  const [subdepartment] = await pool.execute(
    'INSERT INTO departments (name, description, parent_id) VALUES (?, ?, ?)',
    [`QA Payments Subdepartment ${Date.now()}`, 'Subdepartment excluded from Finance chart', departmentId]
  );
  subdepartmentId = Number(subdepartment.insertId);
  const [[createdSubdepartment]] = await pool.execute('SELECT name FROM departments WHERE id = ?', [subdepartmentId]);
  subdepartmentName = createdSubdepartment.name;
  const [emptyDepartment] = await pool.execute(
    'INSERT INTO departments (name, description) VALUES (?, ?)',
    [`QA Empty Payments ${Date.now()}`, 'Department with no Finance requests']
  );
  emptyDepartmentId = Number(emptyDepartment.insertId);
  const [[createdEmptyDepartment]] = await pool.execute('SELECT name FROM departments WHERE id = ?', [emptyDepartmentId]);
  emptyDepartmentName = createdEmptyDepartment.name;
  const port = await freePort();
  server = app.listen(port, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${port}/api`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  for (const [roleId, permissionId] of temporaryRolePermissions) {
    await pool.execute(
      'DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ? AND granted_by IS NULL',
      [roleId, permissionId]
    );
  }
  if (paymentRequestIds.length) {
    const marks = paymentRequestIds.map(() => '?').join(',');
    const [instructions] = await pool.execute(
      `SELECT id FROM petty_cash_instructions WHERE payment_request_id IN (${marks})`,
      paymentRequestIds
    );
    const instructionIds = instructions.map((row) => Number(row.id));
    if (instructionIds.length) {
      const instructionMarks = instructionIds.map(() => '?').join(',');
      const [payments] = await pool.execute(
        `SELECT id FROM petty_cash_payments WHERE instruction_id IN (${instructionMarks})`,
        instructionIds
      );
      const paymentIds = payments.map((row) => Number(row.id));
      await pool.execute(`DELETE FROM petty_cash_ledger WHERE instruction_id IN (${instructionMarks})`, instructionIds);
      if (paymentIds.length) {
        const paymentMarks = paymentIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payment_documents WHERE payment_id IN (${paymentMarks})`, paymentIds);
      }
      await pool.execute(`DELETE FROM payment_documents WHERE instruction_id IN (${instructionMarks})`, instructionIds);
      await pool.execute(`DELETE FROM payment_activity WHERE payment_request_id IN (${marks})`, paymentRequestIds);
      await pool.execute(`DELETE FROM petty_cash_payments WHERE instruction_id IN (${instructionMarks})`, instructionIds);
      await pool.execute(`DELETE FROM petty_cash_instructions WHERE id IN (${instructionMarks})`, instructionIds);
    }
    await pool.execute(`DELETE FROM payment_documents WHERE payment_request_id IN (${marks})`, paymentRequestIds);
    await pool.execute(`DELETE FROM payment_activity WHERE payment_request_id IN (${marks})`, paymentRequestIds);
    await pool.execute(`DELETE FROM payment_requests WHERE id IN (${marks})`, paymentRequestIds);
  }
  if (purchaseOrderIds.length) {
    const marks = purchaseOrderIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM purchase_orders WHERE id IN (${marks})`, purchaseOrderIds);
  }
  if (rfqIds.length) {
    const marks = rfqIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM rfqs WHERE id IN (${marks})`, rfqIds);
  }
  if (supplierIds.length) {
    const marks = supplierIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM suppliers WHERE id IN (${marks})`, supplierIds);
  }
  for (const currentRequisitionId of requisitionIds) {
    await pool.execute('DELETE FROM requisition_activity WHERE requisition_id = ?', [currentRequisitionId]);
    await pool.execute('DELETE FROM requisition_attachments WHERE requisition_id = ?', [currentRequisitionId]);
    await pool.execute('DELETE FROM requisition_items WHERE requisition_id = ?', [currentRequisitionId]);
    await pool.execute('DELETE FROM requisitions WHERE id = ?', [currentRequisitionId]);
  }
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM user_permissions WHERE user_id IN (${marks})`, userIds);
    await pool.execute(`DELETE FROM messages WHERE sender_id IN (${marks}) OR recipient_id IN (${marks})`, [...userIds, ...userIds]);
    await pool.execute(`DELETE FROM notifications WHERE user_id IN (${marks})`, userIds);
    await pool.execute(`DELETE FROM users WHERE id IN (${marks})`, userIds);
  }
  if (subdepartmentId) await pool.execute('DELETE FROM departments WHERE id = ?', [subdepartmentId]);
  if (departmentId) await pool.execute('DELETE FROM departments WHERE id = ?', [departmentId]);
  if (emptyDepartmentId) await pool.execute('DELETE FROM departments WHERE id = ?', [emptyDepartmentId]);
  await pool.end();
});

test('HOD, Finance and assigned Petty Cash officers complete an auditable partial-payment workflow', async () => {
  const supervisor = await createUser('QA Payment Supervisor', 'supervisor');
  const requester = await createUser('QA Payment Requester', 'supervisor');
  const hod = await createUser('QA Payment Approver', 'approver');
  const finance = await createUser('QA Finance One', 'finance');
  const otherFinance = await createUser('QA Finance Two', 'finance');
  const pettyCash = await createUser('QA Petty Cash Assigned', 'petty_cash');
  const otherPettyCash = await createUser('QA Petty Cash Other', 'petty_cash');

  const reference = `PAYQA-${Date.now()}`.slice(0, 30);
  const [requisition] = await pool.execute(
    `INSERT INTO requisitions
      (reference, requester_id, department_id, title, location, justification, budget_code,
       required_by, status, request_type, supervisor_id, forwarded_to_hod_by, forwarded_to_hod_at, hod_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURDATE(), 'Pending HOD Review', 'SERVICE', ?, ?, NOW(), ?)`,
    [reference, requester.id, departmentId, 'QA payment request', 'Main office',
      'Purchase required Department equipment', 'QA-PAY-01', supervisor.id, supervisor.id, hod.id]
  );
  const requisitionId = Number(requisition.insertId);
  requisitionIds.push(requisitionId);
  await pool.execute(
    `INSERT INTO requisition_items (requisition_id, item_name, description, quantity, unit, estimated_unit_cost)
     VALUES (?, 'QA item', 'Payment workflow fixture', 2, 'unit', 50)`,
    [requisitionId]
  );
  await pool.execute(
    `INSERT INTO requisition_attachments (requisition_id, uploader_id, file_name, mime_type, file_size, file_data)
     VALUES (?, ?, 'support.pdf', 'application/pdf', 7, ?)`,
    [requisitionId, requester.id, Buffer.from('%PDF-QA')]
  );

  const financeRoute = await request(`/portal/hod/requisitions/${requisitionId}/decision`, {
    method: 'POST', user: hod,
    body: { decision: 'Approve', destination: 'Finance' }
  });
  assert.equal(financeRoute.status, 200, JSON.stringify(financeRoute.data));
  assert.equal(financeRoute.data.destination, 'Finance');
  assert.equal(financeRoute.data.status, 'HOD Approved - Sent to Finance');
  const [[unchangedRequisition]] = await pool.execute(
    'SELECT status, hod_destination AS hodDestination, finance_forwarded_at AS financeForwardedAt FROM requisitions WHERE id = ?',
    [requisitionId]
  );
  assert.equal(unchangedRequisition.status, 'HOD Approved - Sent to Finance');
  assert.equal(unchangedRequisition.hodDestination, 'Finance');
  assert.ok(unchangedRequisition.financeForwardedAt);
  const [[noPaymentCreated]] = await pool.execute(
    'SELECT COUNT(*) AS count FROM payment_requests WHERE requisition_id = ?',
    [requisitionId]
  );
  assert.equal(Number(noPaymentCreated.count), 1);
  const [[payment]] = await pool.execute(
    'SELECT id, amount FROM payment_requests WHERE requisition_id = ?',
    [requisitionId]
  );
  assert.equal(Number(payment.amount), 0);
  const paymentRequestId = Number(payment.id);
  paymentRequestIds.push(paymentRequestId);

  const [financeNotices] = await pool.execute(
    `SELECT id, user_id AS userId, is_read AS isRead FROM notifications
      WHERE user_id IN (?, ?) AND title = 'HOD approved request for Finance'
      ORDER BY user_id`,
    [finance.id, otherFinance.id]
  );
  assert.ok(financeNotices.length >= 1);

  const financeList = await request('/payments/finance/requests', { user: finance });
  assert.equal(financeList.status, 200);
  assert.ok(financeList.data.requests.some((requestRow) => Number(requestRow.id) === paymentRequestId));
  assert.equal(Number(financeList.data.requests[0].amount), 0);
  const financeSummary = await request('/payments/finance/summary', { user: finance });
  assert.equal(financeSummary.status, 200, JSON.stringify(financeSummary.data));
  assert.ok(Number.isInteger(financeSummary.data.stats.total));
  assert.ok(financeSummary.data.requestsByDepartment.some((entry) =>
    entry.department === departmentName && entry.total >= 1
  ));
  assert.ok(financeSummary.data.requestsByDepartment.some((entry) =>
    entry.department === emptyDepartmentName && entry.total === 0
  ));
  assert.ok(!financeSummary.data.requestsByDepartment.some((entry) =>
    entry.department === subdepartmentName
  ));
  assert.ok(financeSummary.data.requestsByDepartment.every((entry) =>
    !['administration', 'it', 'procurement', 'procurement committee', 'stores']
      .includes(entry.department.trim().toLowerCase())
  ));
  const forbidden = await request(`/payments/finance/requests/${paymentRequestId}`, { user: pettyCash });
  assert.equal(forbidden.status, 403);

  const approvalWithoutComment = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: finance, body: { decision: 'Approved', amount: '100.00' }
  });
  assert.equal(approvalWithoutComment.status, 400, JSON.stringify(approvalWithoutComment.data));
  assert.match(approvalWithoutComment.data.message, /comment is required/i);
  // Finance approves without an amount; the amount is fixed with the payment method.
  const approved = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: finance, body: { decision: 'Approved', reason: 'Approved for payment.' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.status, 'Finance Approved', 'the persisted workflow status remains compatible');
  // A bank transfer needs the amount; Petty Cash does not (the officer records it on disbursement).
  const methodWithoutAmount = await request(`/payments/finance/requests/${paymentRequestId}/payment-method`, {
    method: 'POST', user: finance, body: { method: 'Bank Transfer', bankName: 'Bank of Kigali', bankTransferNumber: 'TX-1' }
  });
  assert.equal(methodWithoutAmount.status, 400, JSON.stringify(methodWithoutAmount.data));
  assert.match(methodWithoutAmount.data.message, /payment amount/i);
  const pettyCashWithoutAmount = await request(`/payments/finance/requests/${paymentRequestId}/payment-method`, {
    method: 'POST', user: finance, body: { method: 'Petty Cash' }
  });
  assert.equal(pettyCashWithoutAmount.status, 200, JSON.stringify(pettyCashWithoutAmount.data));
  const method = await request(`/payments/finance/requests/${paymentRequestId}/payment-method`, {
    method: 'POST', user: finance, body: { method: 'Petty Cash', amount: '100.00' }
  });
  assert.equal(method.status, 200, JSON.stringify(method.data));
  const [[amountAfterMethod]] = await pool.execute(
    'SELECT amount FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(Number(amountAfterMethod.amount), 100);
  const forwarded = await request(`/payments/finance/requests/${paymentRequestId}/forward`, {
    method: 'POST', user: finance, body: { assignedUserId: pettyCash.id }
  });
  assert.equal(forwarded.status, 200, JSON.stringify(forwarded.data));
  const instructionId = Number(forwarded.data.instructionId);

  const unassignedList = await request('/payments/petty-cash/instructions', { user: otherPettyCash });
  assert.equal(unassignedList.status, 200);
  assert.equal(unassignedList.data.instructions.length, 0);
  const unassignedDetail = await request(`/payments/petty-cash/instructions/${instructionId}`, { user: otherPettyCash });
  assert.equal(unassignedDetail.status, 404);
  const assignedDetail = await request(`/payments/petty-cash/instructions/${instructionId}`, { user: pettyCash });
  assert.equal(assignedDetail.status, 200, JSON.stringify(assignedDetail.data));
  assert.equal(assignedDetail.data.instruction.documents.length, 0);
  assert.equal(assignedDetail.data.instruction.sourceDocuments.length, 1);
  assert.equal(assignedDetail.data.instruction.sourceDocuments[0].fileName, 'support.pdf');

  const sourceUrl = `${baseUrl}/payments/petty-cash/instructions/${instructionId}/source-documents/${assignedDetail.data.instruction.sourceDocuments[0].id}`;
  const sourceResponse = await fetch(sourceUrl, { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } });
  assert.equal(sourceResponse.status, 200);
  assert.equal(Buffer.from(await sourceResponse.arrayBuffer()).toString(), '%PDF-QA');
  const hodSourceResponse = await fetch(
    `${baseUrl}/payments/hod/requests/${paymentRequestId}/source-documents/${assignedDetail.data.instruction.sourceDocuments[0].id}`,
    { headers: { Authorization: `Bearer ${tokenFor(hod)}` } }
  );
  assert.equal(hodSourceResponse.status, 200);
  const privateSourceResponse = await fetch(sourceUrl, { headers: { Authorization: `Bearer ${tokenFor(otherPettyCash)}` } });
  assert.equal(privateSourceResponse.status, 404);
  const [corruptSource] = await pool.execute(
    `INSERT INTO requisition_attachments (requisition_id, uploader_id, file_name, mime_type, file_size, file_data)
     VALUES (?, ?, 'incomplete.pdf', 'application/pdf', 100, ?)`,
    [requisitionId, requester.id, Buffer.from('short')]
  );
  const corruptResponse = await fetch(
    `${baseUrl}/payments/petty-cash/instructions/${instructionId}/source-documents/${corruptSource.insertId}`,
    { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } }
  );
  assert.equal(corruptResponse.status, 410);
  assert.match((await corruptResponse.json()).message, /empty or incomplete/i);
  const listedDocuments = await request('/payments/petty-cash/documents', { user: pettyCash });
  assert.equal(listedDocuments.status, 200);
  assert.equal(listedDocuments.data.documents.length, 2);
  assert.ok(listedDocuments.data.documents.every((document) => Boolean(document.isSourceDocument)));

  const clarification = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: pettyCash,
    body: { action: 'Clarification', reason: 'Please confirm the payment purpose.' }
  });
  assert.equal(clarification.status, 200, JSON.stringify(clarification.data));
  assert.equal(clarification.data.instructionStatus, 'Clarification Requested');
  const [linkedMessages] = await pool.execute(
    `SELECT id, recipient_id AS recipientId, body, reference_type AS referenceType,
        reference_id AS referenceId, reference_label AS referenceLabel
       FROM messages WHERE sender_id = ? AND recipient_id = ? AND reference_type = 'payment_request'
         AND reference_id = ?`,
    [pettyCash.id, finance.id, paymentRequestId]
  );
  assert.equal(linkedMessages.length, 1);
  assert.equal(linkedMessages[0].body, 'Please confirm the payment purpose.');
  assert.equal(linkedMessages[0].referenceLabel, assignedDetail.data.instruction.instructionReference);
  const [unreadMessageRecipients] = await pool.execute(
    'SELECT is_read AS isRead FROM message_recipients WHERE message_id = ? AND user_id = ?',
    [linkedMessages[0].id, finance.id]
  );
  assert.equal(unreadMessageRecipients.length, 1);
  assert.equal(Boolean(unreadMessageRecipients[0].isRead), false);

  const resubmitted = await request(`/payments/hod/requests/${paymentRequestId}/resubmit`, {
    method: 'POST', user: hod,
    body: {
      amount: '100.00', currency: 'RWF', recipientName: 'QA Equipment Supplier',
      purpose: 'Payment for approved equipment', comments: 'Clarification addressed.'
    }
  });
  assert.equal(resubmitted.status, 410, JSON.stringify(resubmitted.data));
  assert.match(resubmitted.data.message, /no longer available/i);
  const [[unchangedPayment]] = await pool.execute(
    'SELECT amount, recipient_name AS recipientName, status FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(Number(unchangedPayment.amount), 100);
  assert.equal(unchangedPayment.recipientName, requester.name);
  assert.equal(unchangedPayment.status, 'Returned for Clarification');
  const reapproved = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: finance, body: { decision: 'Approved', reason: 'Approved after clarification.' }
  });
  assert.equal(reapproved.status, 200, JSON.stringify(reapproved.data));
  const reforwarded = await request(`/payments/finance/requests/${paymentRequestId}/forward`, {
    method: 'POST', user: finance, body: { assignedUserId: pettyCash.id }
  });
  assert.equal(reforwarded.status, 200, JSON.stringify(reforwarded.data));

  const accepted = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: pettyCash, body: { action: 'Accept', reason: 'Payment instruction accepted.' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const paymentBeforeStart = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10',
      paymentMethod: 'MoMo', momoIdentificationType: 'MOMO_CODE', momoIdentificationValue: '*182*8#',
      proof: { fileName: 'payment-proof.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-proof').toString('base64') },
      idempotencyKey: 'qa-payment-before-start-001'
    }
  });
  assert.equal(paymentBeforeStart.status, 409);
  const started = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: pettyCash, body: { action: 'Start Payment' }
  });
  assert.equal(started.status, 200, JSON.stringify(started.data));

  const proof = { fileName: 'payment-proof.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-proof').toString('base64') };
  const invalidPhone = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: 'not a phone',
      idempotencyKey: 'qa-payment-invalid-phone-001'
    }
  });
  assert.equal(invalidPhone.status, 400);
  assert.match(invalidPhone.data.message, /valid momo phone number/i);
  const emptyCode = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'MoMo',
      momoIdentificationType: 'MOMO_CODE', momoIdentificationValue: '   ',
      idempotencyKey: 'qa-payment-empty-code-001'
    }
  });
  assert.equal(emptyCode.status, 400);
  const staleIdentification = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'In hand',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250 788 123 456',
      idempotencyKey: 'qa-payment-stale-momo-001'
    }
  });
  assert.equal(staleIdentification.status, 400);
  const partial = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250 788 123 456',
      proof, idempotencyKey: 'qa-payment-unique-key-001'
    }
  });
  assert.equal(partial.status, 200, JSON.stringify(partial.data));
  assert.equal(partial.data.payment.status, 'Pending');
  assert.equal(partial.data.payment.remaining, '60.00');
  assert.equal(partial.data.payment.momoIdentificationType, 'PHONE_NUMBER');
  assert.equal(partial.data.payment.momoIdentificationValue, '+250 788 123 456');
  assert.equal(partial.data.confirmation.status, 'Pending');
  assert.ok(tokenFromConfirmationLink(partial.data.confirmation.link));
  const [[partialNoticesBeforeFailure]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM notifications
      WHERE user_id IN (?, ?) AND title = 'Partial Petty Cash payment awaiting your confirmation'`,
    [finance.id, hod.id]
  );
  assert.equal(Number(partialNoticesBeforeFailure.count), 2);

  const duplicate = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250 788 123 456',
      proof, idempotencyKey: 'qa-payment-unique-key-001'
    }
  });
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.data));
  assert.equal(duplicate.data.duplicate, true);
  const duplicateFromUnassignedOfficer = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: otherPettyCash,
    body: {
      amount: '40.00', paymentDate: '2026-03-10', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250 788 123 456',
      proof, idempotencyKey: 'qa-payment-unique-key-001'
    }
  });
  assert.equal(duplicateFromUnassignedOfficer.status, 404);

  const overpayment = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '61.00', paymentDate: '2026-03-11', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250 788 123 456',
      proof, idempotencyKey: 'qa-payment-unique-key-002'
    }
  });
  assert.equal(overpayment.status, 400);
  const blankCode = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '60.00', paymentDate: '2026-03-11', paymentMethod: 'MoMo',
      momoIdentificationType: 'MOMO_CODE', momoIdentificationValue: '',
      idempotencyKey: 'qa-payment-unique-key-003'
    }
  });
  assert.equal(blankCode.status, 400);
  const [[partialNoticesAfterFailure]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM notifications
      WHERE user_id IN (?, ?) AND title = 'Partial Petty Cash payment awaiting your confirmation'`,
    [finance.id, hod.id]
  );
  assert.equal(Number(partialNoticesAfterFailure.count), 2);

  const finalPayment = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '60.00', paymentDate: '2026-03-11', paymentMethod: 'MoMo',
      momoIdentificationType: 'MOMO_CODE', momoIdentificationValue: '  *182*8#  ',
      proof, idempotencyKey: 'qa-payment-unique-key-004'
    }
  });
  assert.equal(finalPayment.status, 200, JSON.stringify(finalPayment.data));
  assert.equal(finalPayment.data.payment.status, 'Pending');
  assert.equal(finalPayment.data.payment.remaining, '0.00');
  assert.equal(finalPayment.data.payment.momoIdentificationType, 'MOMO_CODE');
  assert.equal(finalPayment.data.payment.momoIdentificationValue, '  *182*8#  ');
  assert.equal(finalPayment.data.confirmation.status, 'Pending');
  const partialToken = tokenFromConfirmationLink(partial.data.confirmation.link);
  const finalToken = tokenFromConfirmationLink(finalPayment.data.confirmation.link);
  assert.ok(partialToken && finalToken);

  const [[requestState]] = await pool.execute(
    'SELECT status, amount_paid AS amountPaid FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(requestState.status, 'Pending');
  assert.equal(Number(requestState.amountPaid), 100);
  const [[paymentCount]] = await pool.execute(
    'SELECT COUNT(*) AS count FROM petty_cash_payments WHERE instruction_id = ?',
    [instructionId]
  );
  assert.equal(Number(paymentCount.count), 2);
  const [storedMomoPayments] = await pool.execute(
    `SELECT payment_method AS paymentMethod, momo_identification_type AS momoIdentificationType,
        momo_identification_value AS momoIdentificationValue
       FROM petty_cash_payments WHERE instruction_id = ? ORDER BY id`,
    [instructionId]
  );
  assert.deepEqual(storedMomoPayments.map((payment) => [
    payment.paymentMethod, payment.momoIdentificationType, payment.momoIdentificationValue
  ]), [
    ['MoMo', 'PHONE_NUMBER', '+250 788 123 456'],
    ['MoMo', 'MOMO_CODE', '  *182*8#  ']
  ]);
  const completedDetail = await request(`/payments/petty-cash/instructions/${instructionId}`, { user: pettyCash });
  assert.equal(completedDetail.status, 200);
  assert.equal(completedDetail.data.instruction.payments.length, 2);
  assert.equal(completedDetail.data.instruction.payments[1].momoIdentificationValue, '  *182*8#  ');
  assert.equal(completedDetail.data.instruction.instructionStatus, 'Awaiting Payment Confirmation');
  assert.equal(completedDetail.data.instruction.confirmations.length, 2);
  assert.ok(completedDetail.data.instruction.confirmations.every((item) => item.status === 'Pending'));
  assert.equal(completedDetail.data.instruction.confirmations[1].paymentMethod, 'MoMo');
  assert.equal(completedDetail.data.instruction.confirmations[1].momoIdentificationValue, '  *182*8#  ');
  const paymentRecords = await request('/payments/petty-cash/payments', { user: pettyCash });
  assert.equal(paymentRecords.status, 200);
  assert.ok(paymentRecords.data.payments.some((payment) =>
    Number(payment.instructionId) === instructionId
      && payment.momoIdentificationType === 'PHONE_NUMBER'
      && payment.momoIdentificationValue === '+250 788 123 456'));
  const financeDetail = await request(`/payments/finance/requests/${paymentRequestId}`, { user: finance });
  assert.equal(financeDetail.status, 200);
  assert.equal(financeDetail.data.request.payments[1].momoIdentificationValue, '  *182*8#  ');
  const hodDetail = await request(`/payments/hod/requests/${paymentRequestId}`, { user: hod });
  assert.equal(hodDetail.status, 200);
  assert.equal(hodDetail.data.request.payments[1].momoIdentificationType, null);
  assert.equal(hodDetail.data.request.payments[1].momoIdentificationValue, null);
  const reportResponse = await fetch(`${baseUrl}/exports/pettyCashPayments/rows`, {
    headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` }
  });
  assert.equal(reportResponse.status, 200);
  const reportData = await reportResponse.json();
  const reportText = JSON.stringify(reportData.rows);
  assert.ok(reportText.includes('PHONE_NUMBER: +250 788 123 456'));
  assert.ok(reportText.includes('MOMO_CODE:   *182*8#  '));
  const confirmationResponse = await fetch(
    `${baseUrl}/exports/record/pettyCashInstruction/${instructionId}/csv`,
    { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } }
  );
  assert.equal(confirmationResponse.status, 400);
  for (const format of ['pdf', 'xlsx']) {
    const confirmationResponse = await fetch(
      `${baseUrl}/exports/record/pettyCashInstruction/${instructionId}/${format}`,
      { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } }
    );
    assert.equal(confirmationResponse.status, 200);
    assert.ok((await confirmationResponse.arrayBuffer()).byteLength > 0);
  }
  // The signed links work without a staff session and every decision needs a
  // comment. A dispute stays disputed even if the other recipient later approves.
  const publicView = await request(`/petty-cash-payment-confirmations/${partialToken}`);
  assert.equal(publicView.status, 200, JSON.stringify(publicView.data));
  assert.equal(publicView.data.confirmation.requestReference, assignedDetail.data.instruction.paymentReference);
  assert.match(publicView.data.confirmation.paymentMethodDetails, /phone number/i);
  assert.ok(publicView.data.confirmation.paymentMethodDetails.includes('+250 788 123 456'));

  const missingComment = await request(`/petty-cash-payment-confirmations/${partialToken}/decision`, {
    method: 'POST', body: { decision: 'Approved' }
  });
  assert.equal(missingComment.status, 400);
  assert.match(missingComment.data.message, /comment is required/i);

  const partialDecision = await request(`/petty-cash-payment-confirmations/${partialToken}/decision`, {
    method: 'POST', body: { decision: 'Approved', comment: 'Received by MoMo phone.' }
  });
  assert.equal(partialDecision.status, 200, JSON.stringify(partialDecision.data));
  assert.equal(partialDecision.data.confirmation.status, 'Approved');
  assert.equal(partialDecision.data.paymentStatus, 'Pending', 'the other recipient form is still pending');

  const duplicateDecision = await request(`/petty-cash-payment-confirmations/${partialToken}/decision`, {
    method: 'POST', body: { decision: 'Rejected', comment: 'Changed my mind.' }
  });
  assert.equal(duplicateDecision.status, 409);

  const finalDecision = await request(`/petty-cash-payment-confirmations/${finalToken}/decision`, {
    method: 'POST', body: { decision: 'Rejected', comment: 'MoMo code did not match my receipt.' }
  });
  assert.equal(finalDecision.status, 200, JSON.stringify(finalDecision.data));
  assert.equal(finalDecision.data.confirmation.status, 'Rejected');
  assert.equal(finalDecision.data.paymentStatus, 'Payment Disputed');
  assert.equal(finalDecision.data.instructionStatus, 'Payment Disputed');
  assert.equal(finalDecision.data.requisitionStatus, 'Payment Disputed');

  const [[disputedRequest]] = await pool.execute(
    'SELECT status, completed_at AS completedAt FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(disputedRequest.status, 'Payment Disputed');
  assert.equal(disputedRequest.completedAt, null);
  const [[disputedRequisition]] = await pool.execute('SELECT status FROM requisitions WHERE id = ?', [requisitionId]);
  assert.equal(disputedRequisition.status, 'Payment Disputed');
  const [recipientActivity] = await pool.execute(
    `SELECT action, comments, new_status AS newStatus FROM payment_activity
      WHERE payment_request_id = ? AND action LIKE '%recipient%' ORDER BY id`,
    [paymentRequestId]
  );
  assert.deepEqual(recipientActivity.map((item) => [item.action, item.comments, item.newStatus]), [
    ['Payment confirmed by recipient', 'Received by MoMo phone.', 'Pending'],
    ['Payment disputed by recipient', 'MoMo code did not match my receipt.', 'Payment Disputed']
  ]);
  const [decisionAudit] = await pool.execute(
    `SELECT action, details FROM audit_logs
      WHERE entity_type = 'payment_request' AND entity_id = ? AND action = 'petty_cash_payment_confirmation_decided'
      ORDER BY id`,
    [String(paymentRequestId)]
  );
  assert.equal(decisionAudit.length, 2);
  assert.ok(decisionAudit.some((item) => JSON.stringify(item.details).includes('MoMo code did not match my receipt.')));
  const [decisionNotices] = await pool.execute(
    `SELECT COUNT(*) AS count FROM notifications
      WHERE user_id IN (?, ?) AND title = 'Petty Cash payment disputed'`,
    [finance.id, hod.id]
  );
  assert.equal(Number(decisionNotices[0].count), 2);
  const decidedView = await request(`/petty-cash-payment-confirmations/${finalToken}`);
  assert.equal(decidedView.data.confirmation.status, 'Rejected');
  assert.equal(decidedView.data.confirmation.decisionComment, 'MoMo code did not match my receipt.');

  const [[proofCount]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM payment_documents
      WHERE payment_request_id = ? AND document_type = 'Payment Proof'`,
    [paymentRequestId]
  );
  assert.equal(Number(proofCount.count), 2);
});

test('emergency Petty Cash requests are sent to an external approver by secure email link', async () => {
  const requester = await createUser('QA Emergency Petty Cash Requester', 'petty_cash');
  const financeUser = await createUser('QA Emergency Finance Reviewer', 'finance');

  const missingPaymentMethod = await request('/payments/petty-cash/emergency-requests', {
    method: 'POST', user: requester,
    body: {
      requestType: 'Goods',
      title: 'Emergency supplies', description: 'Purchase urgently needed supplies.',
      items: [{ itemName: 'Emergency supplies', quantity: 1 }],
      requestedDate: '2026-03-10', amount: '250.50',
      recipientName: 'QA External Approver',
      recipientEmail: 'external-approver@example.test'
    }
  });
  assert.equal(missingPaymentMethod.status, 400);

  const submitted = await request('/payments/petty-cash/emergency-requests', {
    method: 'POST', user: requester,
    body: {
      requestType: 'Goods',
      title: 'Emergency supplies', description: 'Purchase urgently needed supplies.',
      items: [{ itemName: 'Emergency supplies', quantity: 1 }],
      requestedDate: '2026-03-10', amount: '250.50',
      paymentMethod: 'MoMo', momoIdentificationType: 'PHONE_NUMBER',
      momoIdentificationValue: '+250780123456',
      recipientName: 'QA External Approver',
      recipientEmail: 'external-approver@example.test'
    }
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  assert.match(submitted.data.message, /sent for approval/);
  const requestId = Number(submitted.data.requestId);
  assert.match(submitted.data.reference, /^HHR\/[^/]+\/\d{2}\/\d{2}\/\d{4}$/);
  paymentRequestIds.push(requestId);

  const requesterQueue = await request('/payments/petty-cash/emergency-requests', { user: requester });
  assert.equal(requesterQueue.status, 200);
  assert.equal(requesterQueue.data.requests[0].title, 'Emergency supplies');
  assert.equal(Number(requesterQueue.data.requests[0].amount), 250.5);
  assert.equal(requesterQueue.data.requests[0].approvalStatus, 'Pending');
  assert.equal(requesterQueue.data.requests[0].status, 'Pending Finance Review');
  assert.match(requesterQueue.data.requests[0].displayReference, /^HHR\/[^/]+\/\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(requesterQueue.data.requests[0].reference, requesterQueue.data.requests[0].displayReference);
  assert.equal(requesterQueue.data.requests[0].requestedPaymentMethod, 'MoMo (Phone: +250780123456)');
  const financeEmergencyQueue = await request('/payments/finance/emergency-payments', { user: financeUser });
  assert.equal(financeEmergencyQueue.status, 200, JSON.stringify(financeEmergencyQueue.data));
  assert.equal(financeEmergencyQueue.data.payments.some((item) => Number(item.id) === requestId), false);

  const approvalToken = 'qa-emergency-approval-token-001';
  await pool.execute(
    'UPDATE emergency_payment_approval_requests SET token_hash = ? WHERE payment_request_id = ?',
    [hashEmergencyPaymentApprovalToken(approvalToken), requestId]
  );
  const approvalForm = await request(`/emergency-payment-approvals/${approvalToken}`);
  assert.equal(approvalForm.status, 200, JSON.stringify(approvalForm.data));
  assert.equal(approvalForm.data.approval.title, 'Emergency supplies');
  assert.match(approvalForm.data.approval.reference, /^HHR\/[^/]+\/\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(approvalForm.data.approval.recipient.email, 'external-approver@example.test');
  assert.equal(approvalForm.data.approval.paymentMethod, 'MoMo');
  assert.equal(approvalForm.data.approval.momoIdentificationType, 'PHONE_NUMBER');
  assert.equal(approvalForm.data.approval.momoIdentificationValue, '+250780123456');

  const missingComment = await request(`/emergency-payment-approvals/${approvalToken}/decision`, {
    method: 'POST',
    body: { decision: 'Approved' }
  });
  assert.equal(missingComment.status, 400);

  const decision = await request(`/emergency-payment-approvals/${approvalToken}/decision`, {
    method: 'POST',
    body: { decision: 'Approved', comment: 'Approved for urgent supplies.' }
  });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  assert.equal(decision.data.approval.status, 'Approved');
  assert.equal(decision.data.approval.paymentStatus, 'Payment Completed');
  const approvedFinanceQueue = await request('/payments/finance/emergency-payments', { user: financeUser });
  const financeApprovedEmergency = approvedFinanceQueue.data.payments.find((item) => Number(item.id) === requestId);
  assert.ok(financeApprovedEmergency);
  assert.equal(financeApprovedEmergency.approvalStatus, 'Approved');
  assert.equal(financeApprovedEmergency.paymentStatus, 'Payment Completed');
  assert.equal(financeApprovedEmergency.title, 'Emergency supplies');
  assert.equal(financeApprovedEmergency.requestedPaymentMethod, 'MoMo (Phone: +250780123456)');
  const approvedRequesterQueue = await request('/payments/petty-cash/emergency-requests', { user: requester });
  const approvedRequesterEmergency = approvedRequesterQueue.data.requests.find((item) => Number(item.id) === requestId);
  assert.equal(approvedRequesterEmergency.status, 'Payment Completed');
  const [financeNotifications] = await pool.execute(
    `SELECT title, body FROM notifications
      WHERE user_id = ? AND related_record_id = ?`,
    [financeUser.id, String(requestId)]
  );
  assert.equal(financeNotifications.length, 1);
  assert.equal(financeNotifications[0].title, 'Emergency payment approved');
  assert.match(financeNotifications[0].body, /Approved amount: RWF 250\.50/);

  const [[requestState]] = await pool.execute(
    'SELECT status, finance_decision AS decision, finance_reason AS reason FROM payment_requests WHERE id = ?',
    [requestId]
  );
  assert.equal(requestState.status, 'Payment Completed');
  assert.equal(requestState.decision, 'Approved');
  assert.equal(requestState.reason, 'Approved for urgent supplies.');

  const instructions = await request('/payments/petty-cash/instructions', { user: requester });
  assert.equal(instructions.status, 200, JSON.stringify(instructions.data));
  const instruction = instructions.data.instructions.find((item) => Number(item.paymentRequestId) === requestId);
  assert.ok(instruction);
  assert.equal(instruction.instructionStatus, 'Pending');

  const accepted = await request(`/payments/petty-cash/instructions/${instruction.id}/action`, {
    method: 'POST', user: requester, body: { action: 'Accept', reason: 'Accepted for payment.' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const started = await request(`/payments/petty-cash/instructions/${instruction.id}/action`, {
    method: 'POST', user: requester, body: { action: 'Start Payment' }
  });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const payment = await request(`/payments/petty-cash/instructions/${instruction.id}/payments`, {
    method: 'POST',
    user: requester,
    body: {
      amount: '250.50', paymentDate: '2026-03-11', paymentMethod: 'MoMo',
      momoIdentificationType: 'PHONE_NUMBER', momoIdentificationValue: '+250780123456',
      recipientName: 'QA Supplies Recipient', recipientEmail: 'qa-supplies@example.test',
      idempotencyKey: 'qa-emergency-momo-payment-001'
    }
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.data));
  assert.equal(payment.data.payment.status, 'Pending');
  const [[recordedPayment]] = await pool.execute(
    `SELECT payment_method AS paymentMethod, momo_identification_type AS momoType,
            momo_identification_value AS momoValue
       FROM petty_cash_payments WHERE id = ?`,
    [payment.data.payment.id]
  );
  assert.equal(recordedPayment.paymentMethod, 'MoMo');
  assert.equal(recordedPayment.momoType, 'PHONE_NUMBER');
  assert.equal(recordedPayment.momoValue, '+250780123456');
  const completedEmergencyPayments = await request('/payments/finance/emergency-payments', { user: financeUser });
  assert.equal(completedEmergencyPayments.status, 200, JSON.stringify(completedEmergencyPayments.data));
  const financeEmergencyPayment = completedEmergencyPayments.data.payments.find((item) =>
    Number(item.id) === requestId
  );
  assert.ok(financeEmergencyPayment);
  assert.match(financeEmergencyPayment.displayReference, /^HHR\/[^/]+\/\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(financeEmergencyPayment.reference, financeEmergencyPayment.displayReference);
  assert.equal(Number(financeEmergencyPayment.amountPaid), 250.5);
  assert.match(financeEmergencyPayment.paymentReferences, new RegExp(payment.data.payment.paymentReference));
  assert.equal(financeEmergencyPayment.confirmationStatus, 'Pending');
  const updatedEmergencyQueue = await request('/payments/petty-cash/emergency-requests', { user: requester });
  const updatedEmergencyRequest = updatedEmergencyQueue.data.requests.find((item) => Number(item.id) === requestId);
  assert.match(updatedEmergencyRequest.paymentMethodUsed, /MoMo \(Phone: \+250780123456\)/);
  assert.ok(updatedEmergencyRequest.approvedAt);
  assert.equal(Number.isNaN(Date.parse(updatedEmergencyRequest.approvedAt)), false);

  const rejectedSubmission = await request('/payments/petty-cash/emergency-requests', {
    method: 'POST', user: requester,
    body: {
      requestType: 'Goods',
      title: 'Emergency repairs', description: 'Repair an urgent water leak.',
      items: [{ itemName: 'Emergency repairs', quantity: 1 }],
      requestedDate: '2026-03-10', amount: '100.00',
      paymentMethod: 'In hand',
      recipientName: 'QA External Approver',
      recipientEmail: 'external-approver@example.test'
    }
  });
  assert.equal(rejectedSubmission.status, 201, JSON.stringify(rejectedSubmission.data));
  const rejectedRequestId = Number(rejectedSubmission.data.requestId);
  paymentRequestIds.push(rejectedRequestId);
  const rejectedToken = 'qa-emergency-approval-token-002';
  await pool.execute(
    'UPDATE emergency_payment_approval_requests SET token_hash = ? WHERE payment_request_id = ?',
    [hashEmergencyPaymentApprovalToken(rejectedToken), rejectedRequestId]
  );
  const rejectedDecision = await request(`/emergency-payment-approvals/${rejectedToken}/decision`, {
    method: 'POST',
    body: { decision: 'Rejected', comment: 'This expense is not authorized.' }
  });
  assert.equal(rejectedDecision.status, 200, JSON.stringify(rejectedDecision.data));
  const [[rejectedState]] = await pool.execute(
    'SELECT status, finance_decision AS decision, finance_reason AS reason FROM payment_requests WHERE id = ?',
    [rejectedRequestId]
  );
  assert.equal(rejectedState.status, 'Finance Rejected');
  assert.equal(rejectedState.decision, 'Rejected');
  assert.equal(rejectedState.reason, 'This expense is not authorized.');
  const financeQueueAfterRejection = await request('/payments/finance/emergency-payments', { user: financeUser });
  assert.equal(financeQueueAfterRejection.data.payments.some((item) => Number(item.id) === rejectedRequestId), false);
  const [[rejectedFinanceNotifications]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM notifications
      WHERE user_id = ? AND related_record_id = ?`,
    [financeUser.id, String(rejectedRequestId)]
  );
  assert.equal(Number(rejectedFinanceNotifications.count), 0);
});

test('in-hand Petty Cash payments stay pending until the recipient approves from the secure form', async () => {
  const requester = await createUser('QA In-hand Requester', 'supervisor');
  const hod = await createUser('QA In-hand Approver', 'approver');
  const finance = await createUser('QA In-hand Finance', 'finance');
  const pettyCash = await createUser('QA In-hand Officer', 'petty_cash');
  const procurement = await createUser('QA In-hand Procurement', 'procurement');
  const reference = `PAYINH-${Date.now()}`.slice(0, 30);
  const [requisition] = await pool.execute(
    `INSERT INTO requisitions
      (reference, requester_id, department_id, title, location, justification, budget_code,
       required_by, status, request_type, supervisor_id, forwarded_to_hod_by, forwarded_to_hod_at, hod_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURDATE(), 'Pending HOD Review', 'SERVICE', ?, ?, NOW(), ?)`,
    [reference, requester.id, departmentId, 'QA in-hand payment', 'Main office',
      'Purchase office supplies', 'QA-INH-01', requester.id, requester.id, hod.id]
  );
  const requisitionId = Number(requisition.insertId);
  requisitionIds.push(requisitionId);
  await pool.execute(
    `INSERT INTO requisition_items (requisition_id, item_name, description, quantity, unit, estimated_unit_cost)
     VALUES (?, 'QA stationery', 'In-hand payment fixture', 1, 'pack', 75)`,
    [requisitionId]
  );
  const stamp = Date.now();
  const [supplier] = await pool.execute(
    'INSERT INTO suppliers (name, email) VALUES (?, ?)',
    [`QA In-hand Supplier ${stamp}`, `qa.inhand.${stamp}@example.org`]
  );
  const supplierId = Number(supplier.insertId);
  supplierIds.push(supplierId);
  const [rfq] = await pool.execute(
    `INSERT INTO rfqs (reference, requisition_id, status, created_by)
     VALUES (?, ?, 'Awarded', ?)`,
    [`RFQ-INH-${stamp}`, requisitionId, requester.id]
  );
  const rfqId = Number(rfq.insertId);
  rfqIds.push(rfqId);
  const [quote] = await pool.execute(
    `INSERT INTO quotations (rfq_id, supplier_id, amount, delivery_days)
     VALUES (?, ?, 75, 1)`,
    [rfqId, supplierId]
  );
  const [purchaseOrder] = await pool.execute(
    `INSERT INTO purchase_orders
      (reference, rfq_id, quotation_id, supplier_id, total, status, created_by)
     VALUES (?, ?, ?, ?, 75, 'Received', ?)`,
    [`PO-INH-${stamp}`, rfqId, quote.insertId, supplierId, requester.id]
  );
  const purchaseOrderId = Number(purchaseOrder.insertId);
  purchaseOrderIds.push(purchaseOrderId);

  const routed = await request(`/portal/hod/requisitions/${requisitionId}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', destination: 'Finance' }
  });
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const [[payment]] = await pool.execute('SELECT id FROM payment_requests WHERE requisition_id = ?', [requisitionId]);
  const paymentRequestId = Number(payment.id);
  paymentRequestIds.push(paymentRequestId);
  await pool.execute('UPDATE payment_requests SET purchase_order_id = ? WHERE id = ?', [purchaseOrderId, paymentRequestId]);

  const approved = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: finance, body: { decision: 'Approved', reason: 'Approved for cash handover.' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const financeApprovedOrders = await request('/purchase-orders', { user: procurement });
  assert.equal(financeApprovedOrders.status, 200, JSON.stringify(financeApprovedOrders.data));
  assert.equal(
    financeApprovedOrders.data.purchaseOrders.find((order) => Number(order.id) === purchaseOrderId)?.paymentStatus,
    'Finance Approved'
  );
  const method = await request(`/payments/finance/requests/${paymentRequestId}/payment-method`, {
    method: 'POST', user: finance, body: { method: 'Petty Cash', amount: '75.00' }
  });
  assert.equal(method.status, 200, JSON.stringify(method.data));
  const forwarded = await request(`/payments/finance/requests/${paymentRequestId}/forward`, {
    method: 'POST', user: finance, body: { assignedUserId: pettyCash.id }
  });
  assert.equal(forwarded.status, 200, JSON.stringify(forwarded.data));
  const instructionId = Number(forwarded.data.instructionId);

  const accepted = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: pettyCash, body: { action: 'Accept', reason: 'Accepted.' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const started = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: pettyCash, body: { action: 'Start Payment' }
  });
  assert.equal(started.status, 200, JSON.stringify(started.data));

  const paymentRecord = await request(`/payments/petty-cash/instructions/${instructionId}/payments`, {
    method: 'POST', user: pettyCash,
    body: {
      amount: '75.00', paymentDate: '2026-03-12', paymentMethod: 'In hand',
      handoverDetails: 'Handed to Jane at the main office reception',
      recipientName: 'Jane Recipient', recipientEmail: 'jane.recipient@example.test',
      confirmationMessage: 'Please confirm that you received the cash.',
      idempotencyKey: 'qa-in-hand-confirmation-001'
    }
  });
  assert.equal(paymentRecord.status, 200, JSON.stringify(paymentRecord.data));
  assert.equal(paymentRecord.data.payment.status, 'Pending');
  assert.equal(paymentRecord.data.payment.handoverDetails, 'Handed to Jane at the main office reception');
  assert.equal(paymentRecord.data.confirmation.recipientEmail, 'jane.recipient@example.test');
  const token = tokenFromConfirmationLink(paymentRecord.data.confirmation.link);
  assert.ok(token);

  const [[storedPayment]] = await pool.execute(
    'SELECT handover_details AS handoverDetails FROM petty_cash_payments WHERE id = ?',
    [Number(paymentRecord.data.payment.id)]
  );
  assert.equal(storedPayment.handoverDetails, 'Handed to Jane at the main office reception');
  const publicView = await request(`/petty-cash-payment-confirmations/${token}`);
  assert.equal(publicView.status, 200, JSON.stringify(publicView.data));
  assert.match(publicView.data.confirmation.paymentMethodDetails, /in hand/i);
  assert.match(publicView.data.confirmation.paymentMethodDetails, /main office reception/i);
  assert.equal(publicView.data.confirmation.message, 'Please confirm that you received the cash.');

  const [[pendingRequest]] = await pool.execute('SELECT status FROM payment_requests WHERE id = ?', [paymentRequestId]);
  assert.equal(pendingRequest.status, 'Pending');
  const [[pendingRequisition]] = await pool.execute('SELECT status FROM requisitions WHERE id = ?', [requisitionId]);
  assert.notEqual(pendingRequisition.status, 'Completed');

  const decision = await request(`/petty-cash-payment-confirmations/${token}/decision`, {
    method: 'POST', body: { decision: 'Approved', comment: 'I received the cash from Jane.' }
  });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  assert.equal(decision.data.paymentStatus, 'Payment Completed');
  assert.equal(decision.data.instructionStatus, 'Completed');
  assert.equal(decision.data.requisitionStatus, 'Completed');

  const [[completedRequest]] = await pool.execute(
    'SELECT status, completed_at AS completedAt, amount_paid AS amountPaid FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(completedRequest.status, 'Payment Completed');
  assert.ok(completedRequest.completedAt);
  assert.equal(Number(completedRequest.amountPaid), 75);
  const [[completedRequisition]] = await pool.execute('SELECT status FROM requisitions WHERE id = ?', [requisitionId]);
  assert.equal(completedRequisition.status, 'Completed');
  const [[completedRfq]] = await pool.execute('SELECT status FROM rfqs WHERE id = ?', [rfqId]);
  assert.equal(completedRfq.status, 'Completed');
  const completedOrders = await request('/purchase-orders', { user: procurement });
  assert.equal(
    completedOrders.data.purchaseOrders.find((order) => Number(order.id) === purchaseOrderId)?.paymentStatus,
    'Payment Completed'
  );

  const detail = await request(`/payments/petty-cash/instructions/${instructionId}`, { user: pettyCash });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.instruction.instructionStatus, 'Completed');
  assert.equal(detail.data.instruction.confirmations.length, 1);
  assert.equal(detail.data.instruction.confirmations[0].status, 'Approved');
  assert.equal(detail.data.instruction.confirmations[0].decisionComment, 'I received the cash from Jane.');
  assert.equal(detail.data.instruction.confirmations[0].handoverDetails, 'Handed to Jane at the main office reception');
  const pettyCashSummary = await request('/payments/petty-cash/summary', { user: pettyCash });
  assert.equal(pettyCashSummary.status, 200, JSON.stringify(pettyCashSummary.data));
  assert.equal(pettyCashSummary.data.stats.total, 1);
  assert.equal(pettyCashSummary.data.stats.pending, 0);
  assert.equal(pettyCashSummary.data.stats.completed, 1);
  assert.ok(pettyCashSummary.data.paymentComparisonByDepartment.some((entry) =>
    entry.department === departmentName && entry.financePayments === 1 && entry.emergencyPayments === 0
  ));
});

test('Finance bank-transfer completion closes the requisition and awarded RFQ', async () => {
  const requester = await createUser('QA Bank Transfer Requester', 'supervisor');
  const hod = await createUser('QA Bank Transfer Approver', 'approver');
  const finance = await createUser('QA Bank Transfer Finance', 'finance');
  const reference = `PAYBANK-${Date.now()}`.slice(0, 30);
  const [requisition] = await pool.execute(
    `INSERT INTO requisitions
      (reference, requester_id, department_id, title, location, justification, budget_code,
       required_by, status, request_type, supervisor_id, forwarded_to_hod_by, forwarded_to_hod_at, hod_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURDATE(), 'Pending HOD Review', 'SERVICE', ?, ?, NOW(), ?)`,
    [reference, requester.id, departmentId, 'QA bank transfer request', 'Main office',
      'Pay for completed procurement', 'QA-BANK-01', requester.id, requester.id, hod.id]
  );
  const requisitionId = Number(requisition.insertId);
  requisitionIds.push(requisitionId);

  const stamp = Date.now();
  const [supplier] = await pool.execute(
    'INSERT INTO suppliers (name, email) VALUES (?, ?)',
    [`QA Bank Transfer Supplier ${stamp}`, `qa.bank.${stamp}@example.org`]
  );
  const supplierId = Number(supplier.insertId);
  supplierIds.push(supplierId);
  const [rfq] = await pool.execute(
    `INSERT INTO rfqs (reference, requisition_id, status, created_by)
     VALUES (?, ?, 'Awarded', ?)`,
    [`RFQ-BANK-${stamp}`, requisitionId, requester.id]
  );
  const rfqId = Number(rfq.insertId);
  rfqIds.push(rfqId);
  const [quote] = await pool.execute(
    `INSERT INTO quotations (rfq_id, supplier_id, amount, delivery_days)
     VALUES (?, ?, 120, 1)`,
    [rfqId, supplierId]
  );
  const [purchaseOrder] = await pool.execute(
    `INSERT INTO purchase_orders
      (reference, rfq_id, quotation_id, supplier_id, total, status, created_by)
     VALUES (?, ?, ?, ?, 120, 'Received', ?)`,
    [`PO-BANK-${stamp}`, rfqId, quote.insertId, supplierId, requester.id]
  );
  const purchaseOrderId = Number(purchaseOrder.insertId);
  purchaseOrderIds.push(purchaseOrderId);

  const routed = await request(`/portal/hod/requisitions/${requisitionId}/decision`, {
    method: 'POST', user: hod, body: { decision: 'Approve', destination: 'Finance' }
  });
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const [[payment]] = await pool.execute('SELECT id FROM payment_requests WHERE requisition_id = ?', [requisitionId]);
  const paymentRequestId = Number(payment.id);
  paymentRequestIds.push(paymentRequestId);
  await pool.execute('UPDATE payment_requests SET purchase_order_id = ? WHERE id = ?', [purchaseOrderId, paymentRequestId]);

  const approved = await request(`/payments/finance/requests/${paymentRequestId}/decision`, {
    method: 'POST', user: finance, body: { decision: 'Approved', reason: 'Approved for bank transfer.' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const [[beforePayment]] = await pool.execute(
    `SELECT r.status AS requisitionStatus, f.status AS rfqStatus
       FROM requisitions r JOIN rfqs f ON f.requisition_id = r.id
      WHERE r.id = ? AND f.id = ?`,
    [requisitionId, rfqId]
  );
  assert.equal(beforePayment.requisitionStatus, 'Finance Approved');
  assert.equal(beforePayment.rfqStatus, 'Awarded');

  const method = await request(`/payments/finance/requests/${paymentRequestId}/payment-method`, {
    method: 'POST', user: finance,
    body: { method: 'Bank Transfer', amount: '120.00', bankName: 'QA Bank', bankTransferNumber: `TX-${stamp}` }
  });
  assert.equal(method.status, 200, JSON.stringify(method.data));
  const completed = await request(`/payments/finance/requests/${paymentRequestId}/complete`, {
    method: 'POST', user: finance
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.data));
  assert.equal(completed.data.status, 'Payment Completed');

  const [[afterPayment]] = await pool.execute(
    `SELECT r.status AS requisitionStatus, f.status AS rfqStatus
       FROM requisitions r JOIN rfqs f ON f.requisition_id = r.id
      WHERE r.id = ? AND f.id = ?`,
    [requisitionId, rfqId]
  );
  assert.equal(afterPayment.requisitionStatus, 'Completed');
  assert.equal(afterPayment.rfqStatus, 'Completed');
});
