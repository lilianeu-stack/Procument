import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { optionalAuthenticate } from '../middleware/auth.js';
import { buildEmergencyPaymentDecisionEmail, sendEmail } from '../services/email.js';
import { requisitionDisplayReference } from '../utils/requisition-display.js';

const router = Router();

export function createEmergencyPaymentApprovalToken() {
  return randomBytes(32).toString('base64url');
}

export function hashEmergencyPaymentApprovalToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

async function loadApproval(executor, token, lock = false) {
  const hash = hashEmergencyPaymentApprovalToken(token);
  const [rows] = await executor.execute(
    `SELECT a.*, pr.title, pr.purpose, pr.amount, pr.currency, pr.required_payment_date AS requestedDate,
            pr.status AS paymentStatus, pr.requester_id AS requesterId,
            pr.requisition_id AS requisitionId, pr.department_id AS departmentId,
            pr.created_at AS createdAt, d.name AS displayDepartment,
            (SELECT COUNT(*) FROM payment_requests rr
              WHERE rr.is_emergency = 1 AND rr.requester_id = pr.requester_id AND rr.id <= pr.id)
              AS displayDepartmentSequence
       FROM emergency_payment_approval_requests a
       JOIN payment_requests pr ON pr.id = a.payment_request_id
       LEFT JOIN users requester ON requester.id = pr.requester_id
       LEFT JOIN departments d ON d.id = COALESCE(pr.department_id, requester.department_id)
      WHERE a.token_hash = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [hash]
  );
  return rows[0] ? {
    ...rows[0],
    displayReference: requisitionDisplayReference(rows[0])
  } : null;
}

function payload(row) {
  return {
    id: Number(row.id),
    status: row.status,
    reference: row.displayReference,
    title: row.title,
    description: row.purpose,
    amount: Number(row.amount),
    currency: row.currency,
    requestedDate: row.requestedDate,
    paymentMethod: row.payment_method,
    momoIdentificationType: row.momo_identification_type,
    momoIdentificationValue: row.momo_identification_value,
    paymentStatus: row.paymentStatus,
    message: row.message,
    sentAt: row.sent_at,
    expiresAt: row.expires_at,
    viewedAt: row.viewed_at,
    decidedAt: row.decided_at,
    decisionComment: row.decision_comment,
    sender: { name: row.sender_name, email: row.sender_email },
    recipient: { name: row.recipient_name, email: row.recipient_email }
  };
}

router.get('/emergency-payment-approvals/:token', optionalAuthenticate, async (req, res, next) => {
  try {
    const row = await loadApproval(pool, req.params.token);
    if (!row) return res.status(404).json({ message: 'This emergency approval link is invalid.' });
    if (row.status === 'Expired' || new Date(row.expires_at).getTime() <= Date.now()) {
      if (row.status === 'Pending') {
        await pool.execute("UPDATE emergency_payment_approval_requests SET status = 'Expired' WHERE id = ? AND status = 'Pending'", [row.id]);
        row.status = 'Expired';
      }
      return res.status(410).json({ message: 'This approval link has expired.' });
    }
    if (!['Pending', 'Approved', 'Rejected'].includes(row.status)) {
      return res.status(410).json({ message: 'This approval link is no longer active.' });
    }
    if (!row.viewed_at) {
      await pool.execute('UPDATE emergency_payment_approval_requests SET viewed_at = UTC_TIMESTAMP() WHERE id = ? AND viewed_at IS NULL', [row.id]);
    }
    return res.json({ approval: payload(row) });
  } catch (error) {
    return next(error);
  }
});

router.post('/emergency-payment-approvals/:token/decision', optionalAuthenticate, async (req, res, next) => {
  const decision = ['Approved', 'Rejected'].includes(req.body?.decision) ? req.body.decision : '';
  const comment = String(req.body?.comment || '').trim().slice(0, 2000);
  if (!decision) return res.status(400).json({ message: 'Decision must be Approved or Rejected.' });
  if (!comment) return res.status(400).json({ message: decision === 'Rejected'
    ? 'A rejection reason is required.'
    : 'An approval reason is required.' });

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const row = await loadApproval(connection, req.params.token, true);
    if (!row) throw Object.assign(new Error('This emergency approval link is invalid.'), { status: 404 });
    if (row.status !== 'Pending') throw Object.assign(new Error('This emergency approval request has already been decided.'), { status: 409 });
    if (new Date(row.expires_at).getTime() <= Date.now()) throw Object.assign(new Error('This approval link has expired.'), { status: 410 });

    const newStatus = decision === 'Approved' ? 'Payment Completed' : 'Finance Rejected';
    const [requestUpdated] = await connection.execute(
      `UPDATE payment_requests
          SET status = ?, completed_at = IF(? = 'Approved', UTC_TIMESTAMP(), completed_at),
              finance_decision = ?, finance_decided_by = NULL,
              finance_decision_at = UTC_TIMESTAMP(), finance_reason = ?,
              forwarded_to_petty_cash_by = IF(? = 'Approved', requester_id, forwarded_to_petty_cash_by),
              forwarded_to_petty_cash_at = IF(? = 'Approved', UTC_TIMESTAMP(), forwarded_to_petty_cash_at)
        WHERE id = ? AND status = 'Pending Finance Review' AND is_emergency = 1`,
      [newStatus, decision, decision, comment, decision, decision, row.payment_request_id]
    );
    if (requestUpdated.affectedRows !== 1) {
      throw Object.assign(new Error('This emergency payment request is no longer pending.'), { status: 409 });
    }

    let instructionId = null;
    let instructionReference = null;
    if (decision === 'Approved') {
      if (!row.requesterId) throw Object.assign(new Error('The Petty Cash requester is no longer available to receive the approved instruction.'), { status: 409 });
      const [[assignee]] = await connection.execute(
        `SELECT u.id FROM users u
          WHERE u.id = ? AND u.active = TRUE
            AND (u.role = 'petty_cash' OR EXISTS (
              SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
               WHERE ur.user_id = u.id AND r.slug = 'petty_cash'
            ))
          LIMIT 1`,
        [row.requesterId]
      );
      if (!assignee) throw Object.assign(new Error('The Petty Cash requester is no longer active or assigned to Petty Cash.'), { status: 409 });
      instructionReference = `PCI-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const [instruction] = await connection.execute(
        `INSERT INTO petty_cash_instructions
          (reference, payment_request_id, requisition_id, department_id, amount, currency,
           required_payment_date, recipient_name, purpose, status, forwarded_by, assigned_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        [instructionReference, row.payment_request_id, row.requisitionId, row.departmentId,
          row.amount, row.currency, row.requestedDate, null, row.purpose,
          row.requesterId, row.requesterId]
      );
      instructionId = Number(instruction.insertId);
      await connection.execute(
        `INSERT INTO payment_activity
          (payment_request_id, instruction_id, user_id, user_role, action, comments,
           previous_status, new_status, destination)
         VALUES (?, ?, NULL, 'external_approver', 'Emergency request approved',
           ?, 'Pending Finance Review', ?, 'Petty Cash')`,
        [row.payment_request_id, instructionId, comment, newStatus]
      );
      await writeAudit(connection, null, 'emergency_payment_decided', 'payment_request', String(row.payment_request_id), {
        reference: row.payment_reference,
        recipientName: row.recipient_name,
        recipientEmail: row.recipient_email,
        decision,
        comment,
        instructionReference
      }, { previousStatus: 'Pending Finance Review', newStatus });
      await createNotification(connection, row.requesterId, 'Emergency request approved',
        `${row.displayReference} was approved by ${row.recipient_name} and its payment status is now Payment Completed.`,
        `#/petty-cash/Instructions?instruction=${instructionId}`, 'payment', {
          module: 'Payments',
          relatedRecordId: String(row.payment_request_id),
          dedupeKey: `emergency-payment:${row.payment_request_id}:approved`
        });
      const [financeUsers] = await connection.execute(
        `SELECT DISTINCT u.id FROM users u
           JOIN user_roles ur ON ur.user_id = u.id
           JOIN roles r ON r.id = ur.role_id
          WHERE u.active = TRUE AND r.slug IN ('finance', 'admin')`
      );
      for (const user of financeUsers) {
        await createNotification(
          connection,
          user.id,
          'Emergency payment approved',
          `${row.displayReference} — ${row.title} was approved by ${row.recipient_name}. Approved amount: ${row.currency} ${Number(row.amount).toFixed(2)}.`,
          '#/finance/Payment%20Requests',
          'payment',
          {
            module: 'Payments',
            relatedRecordId: String(row.payment_request_id),
            dedupeKey: `emergency-payment:${row.payment_request_id}:finance-approved:${user.id}`
          }
        );
      }
    } else {
      await connection.execute(
        `INSERT INTO payment_activity
          (payment_request_id, user_id, user_role, action, comments,
           previous_status, new_status, destination)
         VALUES (?, NULL, 'external_approver', 'Emergency request rejected',
           ?, 'Pending Finance Review', 'Finance Rejected', 'Petty Cash')`,
        [row.payment_request_id, comment]
      );
      await writeAudit(connection, null, 'emergency_payment_decided', 'payment_request', String(row.payment_request_id), {
        reference: row.payment_reference,
        recipientName: row.recipient_name,
        recipientEmail: row.recipient_email,
        decision,
        comment
      }, { previousStatus: 'Pending Finance Review', newStatus });
    }
    await connection.execute(
      `UPDATE emergency_payment_approval_requests
          SET status = ?, decided_at = UTC_TIMESTAMP(), decision_comment = ?
        WHERE id = ? AND status = 'Pending'`,
      [decision, comment, row.id]
    );
    await connection.commit();

    const delivery = await sendEmail(buildEmergencyPaymentDecisionEmail({
      recipientName: row.sender_name,
      recipientEmail: row.sender_email,
      reference: row.displayReference,
      title: row.title,
      decision,
      comment,
      reviewerName: row.recipient_name
    }));
    if (row.sender_user_id) {
      await createNotification(pool, row.sender_user_id, `Emergency payment request ${decision.toLowerCase()}`,
        `${row.displayReference} was ${decision.toLowerCase()} by ${row.recipient_name}. ${comment}`,
        `#/petty-cash/Emergency%20Requests`);
    }
    return res.json({
      message: decision === 'Approved'
        ? 'Emergency payment request approved and its payment status is now Payment Completed.'
        : 'Emergency payment request rejected and recorded.',
      approval: {
        ...payload(row),
        status: decision,
        paymentStatus: newStatus,
        instructionId,
        instructionReference,
        decisionComment: comment
      },
      emailDelivery: delivery
    });
  } catch (error) {
    try { await connection.rollback(); } catch (_) {}
    return next(error);
  } finally {
    connection.release();
  }
});

export default router;
