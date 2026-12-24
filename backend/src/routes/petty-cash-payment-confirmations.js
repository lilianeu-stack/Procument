import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { completeProcurementWorkflow } from '../lib/procurement-completion.js';
import { optionalAuthenticate } from '../middleware/auth.js';
import {
  buildPettyCashPaymentDecisionEmail,
  pettyCashPaymentMethodLabel,
  sendEmail
} from '../services/email.js';

const router = Router();

export function createPettyCashPaymentConfirmationToken() {
  return randomBytes(32).toString('base64url');
}

export function hashPettyCashPaymentConfirmationToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

async function loadConfirmation(executor, token, lock = false) {
  const hash = hashPettyCashPaymentConfirmationToken(token);
  const [rows] = await executor.execute(
    `SELECT c.*, p.payment_date AS paymentDate, p.recipient_name AS paidTo,
            p.payment_method AS recordedPaymentMethod,
            p.momo_identification_type AS recordedMomoIdentificationType,
            p.momo_identification_value AS recordedMomoIdentificationValue,
            p.handover_details AS recordedHandoverDetails,
            pr.reference AS requestReference, pr.title, pr.purpose,
            pr.amount AS authorizedAmount, pr.amount_paid AS amountPaid,
            pr.currency, pr.status AS paymentStatus,
            pr.requester_id AS requesterId, pr.supervisor_id AS supervisorId,
            pr.hod_id AS hodId, pr.finance_decided_by AS financeId,
            i.reference AS instructionReference, i.status AS instructionStatus,
            r.id AS requisitionId, r.status AS requisitionStatus,
            pr.purchase_order_id AS purchaseOrderId
       FROM petty_cash_payment_confirmations c
       JOIN petty_cash_payments p ON p.id = c.payment_id
       JOIN payment_requests pr ON pr.id = c.payment_request_id
       JOIN petty_cash_instructions i ON i.id = c.instruction_id
       LEFT JOIN requisitions r ON r.id = pr.requisition_id
      WHERE c.token_hash = ? LIMIT 1`,
    [hash]
  );
  const row = rows[0] || null;
  if (row && lock) {
    await executor.execute('SELECT id FROM petty_cash_payment_confirmations WHERE id = ? FOR UPDATE', [row.id]);
  }
  return row;
}

function payload(row) {
  return {
    id: Number(row.id),
    confirmationId: Number(row.id),
    paymentId: Number(row.payment_id),
    instructionId: Number(row.instruction_id),
    requestId: Number(row.payment_request_id),
    requisitionId: row.requisitionId ? Number(row.requisitionId) : null,
    status: row.status,
    reference: row.payment_reference,
    requestReference: row.payment_request_reference,
    instructionReference: row.instructionReference,
    title: row.title,
    description: row.purpose,
    amount: Number(row.amount),
    authorizedAmount: Number(row.authorizedAmount || 0),
    amountPaid: Number(row.amountPaid || 0),
    currency: row.currency,
    paymentDate: row.paymentDate,
    paymentMethod: row.payment_method,
    momoIdentificationType: row.momo_identification_type,
    momoIdentificationValue: row.momo_identification_value,
    handoverDetails: row.handover_details,
    paymentMethodDetails: pettyCashPaymentMethodLabel({
      paymentMethod: row.payment_method,
      momoIdentificationType: row.momo_identification_type,
      momoIdentificationValue: row.momo_identification_value,
      handoverDetails: row.handover_details
    }),
    paidTo: row.paidTo,
    paymentStatus: row.paymentStatus,
    instructionStatus: row.instructionStatus,
    requisitionStatus: row.requisitionStatus,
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

async function notifyLinkedUsers(connection, row, title, body) {
  const targets = [
    { userId: row.sender_user_id, link: `#/petty-cash/Instructions?instruction=${row.instruction_id}` },
    { userId: row.financeId, link: `#/finance/Payment%20Requests?request=${row.payment_request_id}` },
    { userId: row.hodId, link: `#/hod/Payment%20Requests?request=${row.payment_request_id}` },
    { userId: row.requesterId, link: `#/supervisor/Procurement%20Requests?request=${row.requisitionId || ''}` },
    { userId: row.supervisorId, link: `#/supervisor/Procurement%20Requests?request=${row.requisitionId || ''}` }
  ];
  const seen = new Set();
  for (const target of targets) {
    if (!target.userId || seen.has(Number(target.userId))) continue;
    seen.add(Number(target.userId));
    await createNotification(connection, target.userId, title, body, target.link, 'payment', {
      module: 'Payments',
      relatedRecordId: String(row.payment_id),
      dedupeKey: `payment-confirmation:${row.payment_id}:${target.userId}:${title}`.slice(0, 191)
    });
  }
}

router.get('/petty-cash-payment-confirmations/:token', optionalAuthenticate, async (req, res, next) => {
  try {
    const row = await loadConfirmation(pool, req.params.token);
    if (!row) return res.status(404).json({ message: 'This payment confirmation link is invalid.' });
    if (row.status === 'Expired' || new Date(row.expires_at).getTime() <= Date.now()) {
      if (row.status === 'Pending') {
        await pool.execute(
          "UPDATE petty_cash_payment_confirmations SET status = 'Expired' WHERE id = ? AND status = 'Pending'",
          [row.id]
        );
        row.status = 'Expired';
      }
      return res.status(410).json({ message: 'This confirmation link has expired.' });
    }
    if (!['Pending', 'Approved', 'Rejected'].includes(row.status)) {
      return res.status(410).json({ message: 'This confirmation link is no longer active.' });
    }
    if (!row.viewed_at) {
      await pool.execute(
        'UPDATE petty_cash_payment_confirmations SET viewed_at = UTC_TIMESTAMP() WHERE id = ? AND viewed_at IS NULL',
        [row.id]
      );
    }
    return res.json({ confirmation: payload(row) });
  } catch (error) {
    return next(error);
  }
});

router.post('/petty-cash-payment-confirmations/:token/decision', optionalAuthenticate, async (req, res, next) => {
  const decision = ['Approved', 'Rejected'].includes(req.body?.decision) ? req.body.decision : '';
  const comment = String(req.body?.comment || '').trim().slice(0, 2000);
  if (!decision) return res.status(400).json({ message: 'Decision must be Approved or Rejected.' });
  if (!comment) return res.status(400).json({ message: decision === 'Approved'
    ? 'A comment is required to confirm the payment.'
    : 'A reason is required to dispute the payment.' });

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const row = await loadConfirmation(connection, req.params.token, true);
    if (!row) throw Object.assign(new Error('This payment confirmation link is invalid.'), { status: 404 });
    if (row.status !== 'Pending') {
      throw Object.assign(new Error('This payment has already been confirmed or disputed.'), { status: 409 });
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw Object.assign(new Error('This confirmation link has expired.'), { status: 410 });
    }

    // Partial payments can leave more than one form pending. In that case only
    // the individual form is decided; the request stays pending until the last
    // recipient form is answered. Any dispute wins over later approvals.
    const [[state]] = await connection.execute(
      `SELECT SUM(status = 'Pending' AND id <> ?) AS pendingCount,
              SUM(status = 'Rejected') AS rejectedCount
         FROM petty_cash_payment_confirmations
        WHERE payment_request_id = ?`,
      [row.id, row.payment_request_id]
    );
    const otherPending = Number(state?.pendingCount || 0) > 0;
    const anyRejected = decision === 'Rejected' || Number(state?.rejectedCount || 0) > 0;
    let paymentStatus = row.paymentStatus;
    let instructionStatus = row.instructionStatus;
    let requisitionStatus = row.requisitionStatus;
    let completed = false;
    if (!otherPending) {
      if (anyRejected) {
        paymentStatus = 'Payment Disputed';
        instructionStatus = 'Payment Disputed';
        requisitionStatus = 'Payment Disputed';
      } else if (decision === 'Approved') {
        const authorized = Number(row.authorizedAmount || 0);
        const paid = Number(row.amountPaid || 0);
        completed = authorized <= 0 || paid >= authorized;
        paymentStatus = completed ? 'Payment Completed' : 'Partially Paid';
        instructionStatus = completed ? 'Completed' : 'Partially Paid';
        requisitionStatus = completed ? row.requisitionStatus : paymentStatus;
      } else {
        paymentStatus = 'Payment Disputed';
        instructionStatus = 'Payment Disputed';
        requisitionStatus = 'Payment Disputed';
      }
    }

    await connection.execute(
      `UPDATE petty_cash_payment_confirmations
          SET status = ?, decided_at = UTC_TIMESTAMP(), decision_comment = ?
        WHERE id = ? AND status = 'Pending'`,
      [decision, comment, row.id]
    );
    await connection.execute(
      `UPDATE payment_requests
          SET status = ?, completed_at = ${decision === 'Approved' && completed && !otherPending ? 'NOW()' : 'NULL'}
        WHERE id = ?`,
      [paymentStatus, row.payment_request_id]
    );
    await connection.execute(
      'UPDATE petty_cash_instructions SET status = ? WHERE id = ?',
      [instructionStatus, row.instruction_id]
    );
    if (row.requisitionId && !(decision === 'Approved' && completed && !otherPending)) {
      await connection.execute('UPDATE requisitions SET status = ? WHERE id = ?', [requisitionStatus, row.requisitionId]);
    }
    if (decision === 'Approved' && completed && !otherPending) {
      const completion = await completeProcurementWorkflow(connection, {
        requisitionId: row.requisitionId,
        purchaseOrderId: row.purchaseOrderId
      });
      if (completion.requisitionCompleted) requisitionStatus = 'Completed';
    }

    const reviewer = req.user?.name || row.recipient_name;
    const action = decision === 'Approved' ? 'Payment confirmed by recipient' : 'Payment disputed by recipient';
    await connection.execute(
      `INSERT INTO payment_activity
        (payment_request_id, instruction_id, payment_id, user_id, user_role, action, comments,
         previous_status, new_status, destination)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Recipient')`,
      [row.payment_request_id, row.instruction_id, row.payment_id, req.user?.id || null,
        req.user?.role || null, action, comment, row.paymentStatus, paymentStatus]
    );
    await writeAudit(connection, req.user?.id || null, 'petty_cash_payment_confirmation_decided',
      'payment_request', String(row.payment_request_id), {
        paymentReference: row.payment_reference,
        confirmationId: Number(row.id),
        decision,
        comment,
        reviewerName: reviewer,
        otherPendingForms: otherPending
      }, { previousStatus: row.paymentStatus, newStatus: paymentStatus });

    await connection.commit();

    const title = decision === 'Approved' ? 'Petty Cash payment confirmed by recipient' : 'Petty Cash payment disputed';
    const body = `${row.payment_reference} for ${row.payment_request_reference} was ${decision.toLowerCase()} by ${reviewer}. Comment: ${comment}`;
    await notifyLinkedUsers(connection, row, title, body);

    // The decision is already committed. A delivery failure must not make the
    // recipient repeat the form or suggest that the decision was not recorded.
    let delivery = null;
    try {
      delivery = await sendEmail(buildPettyCashPaymentDecisionEmail({
        recipientName: row.sender_name,
        recipientEmail: row.sender_email,
        reference: row.payment_reference,
        paymentRequestReference: row.payment_request_reference,
        decision,
        comment,
        reviewerName: reviewer
      }));
    } catch (error) {
      delivery = { ok: false, reason: 'PUBLIC_FRONTEND_UNAVAILABLE', error: { message: error.message } };
    }

    return res.json({
      message: decision === 'Approved'
        ? 'Payment confirmed. The decision has been recorded.'
        : 'Payment disputed. The decision has been recorded.',
      confirmation: { ...payload(row), status: decision, decisionComment: comment },
      paymentStatus,
      instructionStatus,
      requisitionStatus,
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
