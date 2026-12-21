import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import pool, { applySchemaMigrations } from '../src/config/db.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-with-at-least-thirty-two-characters';
const PASSWORD = 'QaPaymentsTest!2026';
let server;
let baseUrl;
let departmentId;
let requisitionId;
const userIds = [];
const paymentRequestIds = [];
const committeeMemberIds = [];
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
  if (committeeMemberIds.length) {
    const marks = committeeMemberIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM procurement_committee_members WHERE id IN (${marks})`, committeeMemberIds);
  }
  if (requisitionId) {
    await pool.execute('DELETE FROM requisition_activity WHERE requisition_id = ?', [requisitionId]);
    await pool.execute('DELETE FROM requisition_attachments WHERE requisition_id = ?', [requisitionId]);
    await pool.execute('DELETE FROM requisition_items WHERE requisition_id = ?', [requisitionId]);
    await pool.execute('DELETE FROM requisitions WHERE id = ?', [requisitionId]);
  }
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM user_permissions WHERE user_id IN (${marks})`, userIds);
    await pool.execute(`DELETE FROM messages WHERE sender_id IN (${marks}) OR recipient_id IN (${marks})`, [...userIds, ...userIds]);
    await pool.execute(`DELETE FROM notifications WHERE user_id IN (${marks})`, userIds);
    await pool.execute(`DELETE FROM users WHERE id IN (${marks})`, userIds);
  }
  if (departmentId) await pool.execute('DELETE FROM departments WHERE id = ?', [departmentId]);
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
  requisitionId = Number(requisition.insertId);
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
  assert.equal(partial.data.payment.status, 'Partially Paid');
  assert.equal(partial.data.payment.remaining, '60.00');
  assert.equal(partial.data.payment.momoIdentificationType, 'PHONE_NUMBER');
  assert.equal(partial.data.payment.momoIdentificationValue, '+250 788 123 456');
  const [[partialNoticesBeforeFailure]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM notifications
      WHERE user_id IN (?, ?) AND title = 'Partial Petty Cash payment recorded'`,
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
      WHERE user_id IN (?, ?) AND title = 'Partial Petty Cash payment recorded'`,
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
  assert.equal(finalPayment.data.payment.status, 'Payment Completed');
  assert.equal(finalPayment.data.payment.remaining, '0.00');
  assert.equal(finalPayment.data.payment.momoIdentificationType, 'MOMO_CODE');
  assert.equal(finalPayment.data.payment.momoIdentificationValue, '  *182*8#  ');

  const [[requestState]] = await pool.execute(
    'SELECT status, amount_paid AS amountPaid FROM payment_requests WHERE id = ?',
    [paymentRequestId]
  );
  assert.equal(requestState.status, 'Payment Completed');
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
  assert.equal(completedDetail.data.instruction.instructionStatus, 'Completed');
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
  const reportResponse = await fetch(`${baseUrl}/exports/pettyCashPayments/csv`, {
    headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` }
  });
  assert.equal(reportResponse.status, 200);
  const reportCsv = await reportResponse.text();
  assert.ok(reportCsv.includes('PHONE_NUMBER: +250 788 123 456'));
  assert.ok(reportCsv.includes('MOMO_CODE:   *182*8#  '));
  const confirmationResponse = await fetch(
    `${baseUrl}/exports/record/pettyCashInstruction/${instructionId}/csv`,
    { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } }
  );
  assert.equal(confirmationResponse.status, 200);
  const confirmationCsv = await confirmationResponse.text();
  assert.ok(confirmationCsv.includes('MoMo identification type'));
  assert.ok(confirmationCsv.includes('+250 788 123 456'));
  assert.ok(confirmationCsv.includes('  *182*8#  '));
  for (const format of ['pdf', 'xlsx']) {
    const confirmationResponse = await fetch(
      `${baseUrl}/exports/record/pettyCashInstruction/${instructionId}/${format}`,
      { headers: { Authorization: `Bearer ${tokenFor(pettyCash)}` } }
    );
    assert.equal(confirmationResponse.status, 200);
    assert.ok((await confirmationResponse.arrayBuffer()).byteLength > 0);
  }
  const [[proofCount]] = await pool.execute(
    `SELECT COUNT(*) AS count FROM payment_documents
      WHERE payment_request_id = ? AND document_type = 'Payment Proof'`,
    [paymentRequestId]
  );
  assert.equal(Number(proofCount.count), 2);
});

test('emergency Petty Cash requests are routed to an eligible Finance Committee member and returned to the requester', async () => {
  const requester = await createUser('QA Emergency Petty Cash Requester', 'petty_cash');
  const reviewer = await createUser('QA Emergency Finance Reviewer', 'committee');
  const committeeWithoutPermission = await createUser('QA Committee Without Payment Approval', 'committee');
  const otherFinance = await createUser('QA Emergency Other Finance', 'finance');
  const otherPettyCash = await createUser('QA Emergency Other Petty Cash', 'petty_cash');
  for (const [memberUser, firstName, phone] of [
    [reviewer, 'Reviewer', '+250780000001'],
    [committeeWithoutPermission, 'Committee', '+250780000002']
  ]) {
    const [member] = await pool.execute(
      `INSERT INTO procurement_committee_members (first_name, last_name, email, phone)
       VALUES (?, ?, ?, ?)`,
      ['QA Emergency', firstName, memberUser.email, phone]
    );
    committeeMemberIds.push(Number(member.insertId));
  }
  const [[approvalPermission]] = await pool.execute(
    "SELECT id FROM permissions WHERE action_slug = 'approve_payments' LIMIT 1"
  );
  await pool.execute(
    'INSERT INTO user_permissions (user_id, permission_id, granted_by) VALUES (?, ?, ?)',
    [reviewer.id, approvalPermission.id, requester.id]
  );

  const approverList = await request('/payments/petty-cash/finance-approvers', { user: requester });
  assert.equal(approverList.status, 200, JSON.stringify(approverList.data));
  assert.deepEqual(approverList.data.users.map((user) => Number(user.id)), [reviewer.id]);

  const notOnCommittee = await request('/payments/petty-cash/emergency-requests', {
    method: 'POST', user: requester,
    body: {
      title: 'Emergency supplies', description: 'Purchase urgently needed supplies.',
      requestedDate: '2026-03-10', amount: '250.50', financeReviewerId: otherFinance.id
    }
  });
  assert.equal(notOnCommittee.status, 400);

  const submitted = await request('/payments/petty-cash/emergency-requests', {
    method: 'POST', user: requester,
    body: {
      title: 'Emergency supplies', description: 'Purchase urgently needed supplies.',
      requestedDate: '2026-03-10', amount: '250.50', financeReviewerId: reviewer.id
    }
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const requestId = Number(submitted.data.requestId);
  paymentRequestIds.push(requestId);

  const requesterQueue = await request('/payments/petty-cash/emergency-requests', { user: requester });
  assert.equal(requesterQueue.status, 200);
  assert.equal(requesterQueue.data.requests[0].title, 'Emergency supplies');
  assert.equal(Number(requesterQueue.data.requests[0].amount), 250.5);

  const committeeWithoutPermissionQueue = await request('/payments/finance/requests', {
    user: committeeWithoutPermission
  });
  assert.equal(committeeWithoutPermissionQueue.status, 403);
  const hiddenFromOtherFinance = await request(`/payments/finance/requests/${requestId}`, { user: otherFinance });
  assert.equal(hiddenFromOtherFinance.status, 404);
  const pettyCashDataDenied = await request('/payments/petty-cash/finance-approvers', { user: reviewer });
  assert.equal(pettyCashDataDenied.status, 403);
  const unauthorizedDecision = await request(`/payments/finance/requests/${requestId}/decision`, {
    method: 'POST', user: otherFinance, body: { decision: 'Approved', reason: 'Reviewed.' }
  });
  assert.equal(unauthorizedDecision.status, 404);

  const financeQueue = await request('/payments/finance/requests', { user: reviewer });
  assert.equal(financeQueue.status, 200, JSON.stringify(financeQueue.data));
  assert.ok(financeQueue.data.requests.some((item) => Number(item.id) === requestId && item.isEmergency));
  const accepted = await request(`/payments/finance/requests/${requestId}/decision`, {
    method: 'POST', user: reviewer, body: { decision: 'Approved', reason: 'Approved for urgent payment.' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  const forbiddenBankTransfer = await request(`/payments/finance/requests/${requestId}/payment-method`, {
    method: 'POST', user: reviewer,
    body: { method: 'Bank Transfer', amount: '250.50', bankName: 'QA Bank', bankTransferNumber: 'QA-1' }
  });
  assert.equal(forbiddenBankTransfer.status, 400);
  const method = await request(`/payments/finance/requests/${requestId}/payment-method`, {
    method: 'POST', user: reviewer, body: { method: 'Petty Cash' }
  });
  assert.equal(method.status, 200, JSON.stringify(method.data));

  const wrongAssignee = await request(`/payments/finance/requests/${requestId}/forward`, {
    method: 'POST', user: reviewer, body: { assignedUserId: otherPettyCash.id }
  });
  assert.equal(wrongAssignee.status, 400);
  const forwarded = await request(`/payments/finance/requests/${requestId}/forward`, {
    method: 'POST', user: reviewer, body: { assignedUserId: requester.id }
  });
  assert.equal(forwarded.status, 200, JSON.stringify(forwarded.data));
  const instructionId = Number(forwarded.data.instructionId);

  const instruction = await request(`/payments/petty-cash/instructions/${instructionId}`, { user: requester });
  assert.equal(instruction.status, 200, JSON.stringify(instruction.data));
  assert.equal(Number(instruction.data.instruction.assignedTo), requester.id);
  const acceptedInstruction = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: requester, body: { action: 'Accept', reason: 'I will handle this payment.' }
  });
  assert.equal(acceptedInstruction.status, 200, JSON.stringify(acceptedInstruction.data));
  const started = await request(`/payments/petty-cash/instructions/${instructionId}/action`, {
    method: 'POST', user: requester, body: { action: 'Start Payment' }
  });
  assert.equal(started.status, 200, JSON.stringify(started.data));
});
