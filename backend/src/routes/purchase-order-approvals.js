import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { allowRoles, authenticate, optionalAuthenticate } from '../middleware/auth.js';
import {
  approvalView, assertApprovalLinkUsable, assertApprovalRecipient,
  emailFailureMessage, expireApprovalIfNeeded, findApprovalByToken,
  notifySenderOfDecision, recordPurchaseOrderDecision, transaction
} from './workflows.js';
import { sendApprovedPurchaseOrderToSupplier } from './purchase-order-pricing.js';
import { normalizeSignature } from '../utils/signature.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';

const router = Router();
const approverRoles = ['admin', 'approver', 'committee'];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function invalidDecision(decision, comment) {
  if (!['Approved', 'Rejected'].includes(decision)) {
    return 'Decision must be Approved or Rejected.';
  }
  if (!String(comment || '').trim()) {
    return decision === 'Rejected' ? 'A rejection reason is required.' : 'An approval reason is required.';
  }
  return '';
}

const APPROVAL_COLUMNS = `a.id, a.purchase_order_id AS purchaseOrderId, a.po_reference AS poReference,
       a.total, a.sender_user_id AS senderUserId, a.sender_name AS senderName,
       a.sender_email AS senderEmail, a.recipient_user_id AS recipientUserId,
       a.recipient_name AS recipientName, a.recipient_email AS recipientEmail,
       a.recipient_role AS recipientRole, a.token_hash AS tokenHash, a.status,
       a.message, a.sent_at AS sentAt, a.expires_at AS expiresAt,
       a.viewed_at AS viewedAt, a.decided_at AS decidedAt,
       a.decision_comment AS decisionComment, p.status AS purchaseOrderStatus`;

// A request is the signed-in user's when it was addressed to their account or,
// for a recipient whose account was linked after sending, to their email.
async function findApprovalForUser(executor, approvalId, userId, userEmail) {
  const [[row]] = await executor.execute(
    `SELECT ${APPROVAL_COLUMNS}
       FROM purchase_order_approval_requests a
       JOIN purchase_orders p ON p.id = a.purchase_order_id
      WHERE a.id = ? AND (a.recipient_user_id = ?
         OR (a.recipient_user_id IS NULL AND LOWER(a.recipient_email) = LOWER(?))) LIMIT 1`,
    [approvalId, userId, userEmail || '']
  );
  return row || null;
}

// After an approval the signed purchase order goes to the supplier by itself:
// the delivery location is the one on the original request and the first
// eligible Stock Keeper of that Department receives the hand-off. The sender
// (Procurement) is told whether the email went out.
async function autoSendToSupplier(approval) {
  const [[sender]] = await pool.execute(
    `SELECT u.id, u.name, u.email, u.role, u.department_id AS departmentId
       FROM users u WHERE u.id = ? AND u.active = TRUE LIMIT 1`,
    [approval.senderUserId || 0]
  );
  const [[fallback]] = sender ? [[null]] : await pool.execute(
    `SELECT u.id, u.name, u.email, u.role, u.department_id AS departmentId
       FROM users u WHERE u.active = TRUE AND u.role IN ('procurement', 'admin')
      ORDER BY FIELD(u.role, 'procurement', 'admin'), u.id LIMIT 1`
  );
  const actor = sender || fallback;
  if (!actor) return { sent: false, message: 'No active Procurement user is available to send the purchase order.' };
  const [[context]] = await pool.execute(
    `SELECT r.location, p.delivery_date AS deliveryDate
       FROM purchase_orders p
       LEFT JOIN rfqs f ON f.id = p.rfq_id
       LEFT JOIN requisitions r ON r.id = f.requisition_id
      WHERE p.id = ? LIMIT 1`,
    [approval.purchaseOrderId]
  );
  const actorUser = { ...actor, roles: [actor.role] };
  const deliveryLocation = String(context?.location || '').trim() || 'Main store';
  let outcome;
  try {
    const result = await sendApprovedPurchaseOrderToSupplier(approval.purchaseOrderId, actorUser, {
      deliveryLocation,
      message: `Approved by ${approval.recipientName}.`
    });
    outcome = result.ok
      ? { sent: true, message: `${approval.poReference} was sent to the supplier (${result.recipientEmail}).` }
      : { sent: false, message: `${approval.poReference} could not be emailed to the supplier: ${result.error?.message || result.reason || 'email provider error'}. The delivery was queued for the Stock Keeper.` };
  } catch (error) {
    outcome = { sent: false, message: `${approval.poReference} could not be sent to the supplier automatically: ${error.message}` };
  }
  if (approval.senderUserId) {
    await createNotification(
      pool, approval.senderUserId,
      outcome.sent ? 'Purchase order sent to the supplier' : 'Purchase order not sent to the supplier',
      outcome.message, `/purchase-orders/${approval.purchaseOrderId}`
    );
  }
  return outcome;
}

async function decide({ connection, approval, decision, comment, signature, actorId }) {
  if (decision === 'Approved' && !signature) {
    throw httpError(400, 'Upload the Approved by signature image before approving.');
  }
  const approvedSignature = decision === 'Approved'
    ? await normalizeSignature(signature, 'Approved by')
    : null;
  if (approvedSignature) {
    await connection.execute(
      'UPDATE purchase_orders SET approved_signature = ? WHERE id = ?',
      [approvedSignature, approval.purchaseOrderId]
    );
  }
  await recordPurchaseOrderDecision(connection, {
    id: approval.purchaseOrderId,
    approval,
    decision,
    comment,
    actorId
  });
}

function decisionMessage(decision) {
  return decision === 'Approved'
    ? 'Purchase order approved. The sender has been notified.'
    : 'Purchase order rejected. The sender has been notified.';
}

// Public URL, but the token is a 256-bit secret whose hash is stored with one
// Purchase Order and one recipient. The staff session is checked separately so
// another signed-in user cannot use a forwarded link.
router.get('/purchase-order-approvals/:token', optionalAuthenticate, async (req, res, next) => {
  try {
    const approval = await findApprovalByToken(pool, req.params.token);
    await expireApprovalIfNeeded(pool, approval);
    assertApprovalLinkUsable(approval);
    assertApprovalRecipient(req.user, approval);

    if (!approval.viewedAt) {
      const viewedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await pool.execute(
        'UPDATE purchase_order_approval_requests SET viewed_at = ? WHERE id = ? AND viewed_at IS NULL',
        [viewedAt, approval.id]
      );
      approval.viewedAt = viewedAt;
      await writeAudit(
        pool, req.user?.id || null, 'approval_link_viewed', 'purchase_order', approval.purchaseOrderId,
        { approvalRequestId: approval.id, recipientEmail: approval.recipientEmail }
      );
    }
    return res.json({ approval: await approvalView(pool, approval) });
  } catch (error) { return next(error); }
});

router.post('/purchase-order-approvals/:token/decision', optionalAuthenticate, async (req, res, next) => {
  const decision = req.body.decision;
  const comment = String(req.body.comment || '').trim().slice(0, 2000);
  const problem = invalidDecision(decision, comment);
  if (problem) return res.status(400).json({ message: problem });

  return transaction(async (connection) => {
    const approval = await findApprovalByToken(connection, req.params.token);
    await expireApprovalIfNeeded(connection, approval);
    assertApprovalLinkUsable(approval);
    assertApprovalRecipient(req.user, approval);
    await decide({ connection, approval, decision, comment, signature: req.body.signature, actorId: req.user?.id || null });

    const fresh = await findApprovalByToken(connection, req.params.token);
    const body = {
      message: decisionMessage(decision),
      approval: await approvalView(connection, fresh),
      emailDelivery: null,
      supplierDelivery: null
    };
    return {
      body,
      afterCommit: async () => {
        body.emailDelivery = await notifySenderOfDecision(req.user?.id || null, fresh, decision, comment);
        body.message = emailFailureMessage(body.emailDelivery, decisionMessage(decision), 'decision');
        if (decision === 'Approved') {
          body.supplierDelivery = await autoSendToSupplier(fresh);
          body.message = `${body.message} ${body.supplierDelivery.message}`;
        }
      }
    };
  }, res, next);
});

// The approver's own queue inside the portal: every purchase order sent to the
// signed-in user, newest first, with the decision recorded in-app.
router.get('/purchase-order-approvals/mine/list', authenticate, allowRoles(...approverRoles), async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT a.id, a.purchase_order_id AS purchaseOrderId, a.po_reference AS poReference,
              a.sender_name AS senderName, a.message, a.sent_at AS sentAt, a.expires_at AS expiresAt,
              a.status, a.decided_at AS decidedAt, a.decision_comment AS decisionComment,
              p.status AS purchaseOrderStatus, p.delivery_date AS deliveryDate,
              s.name AS supplier, r.reference AS requisitionReference,
              r.submitted_at AS submittedAt, r.created_at AS createdAt,
              d.name AS department, ${REQUISITION_DISPLAY_SQL}
         FROM purchase_order_approval_requests a
         JOIN purchase_orders p ON p.id = a.purchase_order_id
         LEFT JOIN suppliers s ON s.id = p.supplier_id
         LEFT JOIN rfqs f ON f.id = p.rfq_id
         LEFT JOIN requisitions r ON r.id = f.requisition_id
         LEFT JOIN departments d ON d.id = r.department_id
        WHERE a.recipient_user_id = ?
           OR (a.recipient_user_id IS NULL AND LOWER(a.recipient_email) = LOWER(?))
        ORDER BY FIELD(a.status, 'Pending') DESC, a.sent_at DESC, a.id DESC`,
      [req.user.id, req.user.email || '']
    );
    return res.json({ approvals: rows.map((row) => ({
      ...row,
      requisitionDisplayReference: row.requisitionReference
        ? requisitionDisplayReference(row) : null
    })) });
  } catch (error) { return next(error); }
});

router.get('/purchase-order-approvals/mine/:id', authenticate, allowRoles(...approverRoles), async (req, res, next) => {
  try {
    const approvalId = Number(req.params.id);
    if (!Number.isInteger(approvalId) || approvalId < 1) return res.status(400).json({ message: 'Invalid approval identifier.' });
    const approval = await findApprovalForUser(pool, approvalId, req.user.id, req.user.email);
    if (!approval) return res.status(404).json({ message: 'Approval request not found.' });
    await expireApprovalIfNeeded(pool, approval);
    return res.json({ approval: await approvalView(pool, approval) });
  } catch (error) { return next(error); }
});

router.post('/purchase-order-approvals/mine/:id/decision', authenticate, allowRoles(...approverRoles), async (req, res, next) => {
  const approvalId = Number(req.params.id);
  if (!Number.isInteger(approvalId) || approvalId < 1) return res.status(400).json({ message: 'Invalid approval identifier.' });
  const decision = req.body.decision;
  const comment = String(req.body.comment || '').trim().slice(0, 2000);
  const problem = invalidDecision(decision, comment);
  if (problem) return res.status(400).json({ message: problem });

  return transaction(async (connection) => {
    const approval = await findApprovalForUser(connection, approvalId, req.user.id, req.user.email);
    if (!approval) throw httpError(404, 'Approval request not found.');
    await expireApprovalIfNeeded(connection, approval);
    assertApprovalLinkUsable(approval);
    await decide({ connection, approval, decision, comment, signature: req.body.signature, actorId: req.user.id });

    const fresh = await findApprovalForUser(connection, approvalId, req.user.id, req.user.email);
    const body = {
      message: decisionMessage(decision),
      approval: await approvalView(connection, fresh),
      emailDelivery: null,
      supplierDelivery: null
    };
    return {
      body,
      afterCommit: async () => {
        body.emailDelivery = await notifySenderOfDecision(req.user.id, fresh, decision, comment);
        body.message = emailFailureMessage(body.emailDelivery, decisionMessage(decision), 'decision');
        if (decision === 'Approved') {
          body.supplierDelivery = await autoSendToSupplier(fresh);
          body.message = `${body.message} ${body.supplierDelivery.message}`;
        }
      }
    };
  }, res, next);
});

export default router;
