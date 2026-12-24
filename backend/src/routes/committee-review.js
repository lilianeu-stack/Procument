import { Router } from 'express';
import { allowRoles, authenticate } from '../middleware/auth.js';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { requisitionDisplayReference } from '../utils/requisition-display.js';
import { committeeTally } from '../services/committee-review.js';
import { buildPurchaseOrder, loadAwardedRfq } from '../services/purchase-order-builder.js';

const router = Router();
const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_REASON_LENGTH = 5000;
const DECISION_ALIASES = {
  Accept: 'Accepted',
  Accepted: 'Accepted',
  Deny: 'Rejected',
  Denied: 'Rejected',
  Reject: 'Rejected',
  Rejected: 'Rejected'
};

function storedDecision(value) {
  return DECISION_ALIASES[String(value || '').trim()] || '';
}

function decodeSnapshot(value) {
  if (!value) return { suppliers: [], requestedItems: [] };
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); }
  catch { return { suppliers: [], requestedItems: [] }; }
}

function publicDecision(decision) {
  return {
    id: Number(decision.id),
    supplierId: Number(decision.supplierId),
    quotationId: decision.quotationId ? Number(decision.quotationId) : null,
    supplier: decision.supplier || 'Supplier',
    decision: decision.decision,
    reason: decision.reason || '',
    responderName: decision.responderName || '',
    decidedAt: decision.decidedAt || null
  };
}

async function loadReview(token, connection = pool) {
  if (!TOKEN_PATTERN.test(String(token || ''))) return null;
  const [[review]] = await connection.execute(
    `SELECT r.id, r.rfq_id AS rfqId, r.token, r.recipient_name AS recipientName,
        r.recipient_email AS recipientEmail, r.report_snapshot AS snapshot,
        r.status, r.sent_at AS sentAt, r.opened_at AS openedAt,
        r.submitted_at AS submittedAt,
        f.reference, f.issued_at AS issuedAt, f.due_date AS dueDate, f.message,
        q.id AS requisitionId, q.reference AS requisitionReference, q.title,
        q.submitted_at AS requisitionSubmittedAt, q.created_at AS requisitionCreatedAt,
        (SELECT COUNT(*) FROM requisitions rr
          WHERE rr.requester_id = q.requester_id
            AND rr.department_id <=> q.department_id
            AND rr.id <= q.id) AS departmentSequence,
        d.name AS department
       FROM rfq_committee_reviews r
       JOIN rfqs f ON f.id = r.rfq_id
       JOIN requisitions q ON q.id = f.requisition_id
       LEFT JOIN departments d ON d.id = q.department_id
      WHERE r.token = ? LIMIT 1`,
    [String(token).toLowerCase()]
  );
  if (!review) return null;

  const snapshot = decodeSnapshot(review.snapshot);
  const [decisions] = await connection.execute(
    `SELECT d.id, d.supplier_id AS supplierId, s.name AS supplier, d.decision, d.reason,
        d.responder_name AS responderName, d.decided_at AS decidedAt
       FROM rfq_committee_decisions d
       JOIN suppliers s ON s.id = d.supplier_id
      WHERE d.review_id = ? ORDER BY d.id`,
    [review.id]
  );
  const quotationBySupplier = new Map((snapshot.suppliers || [])
    .map((supplier) => [Number(supplier.supplierId), supplier.quotationId || null]));
  return {
    ...review,
    snapshot,
    decisions: decisions.map((decision) => publicDecision({
      ...decision,
      quotationId: quotationBySupplier.get(Number(decision.supplierId))
    }))
  };
}

// Older reviews stored the recommendation without the supplier's company, so
// fall back to the company recorded on that supplier's response.
function withRecommendationCompany(recommendation, responses) {
  if (!recommendation) return null;
  if (recommendation.company) return recommendation;
  const response = responses.find((entry) => entry.supplierId === Number(recommendation.supplierId));
  return { ...recommendation, company: response?.company || null };
}

function reviewPayload(review) {
  const responses = (review.snapshot.suppliers || []).filter((supplier) =>
    supplier.responseAt || supplier.amount !== null || (supplier.items || []).length
  ).map((supplier) => ({
    supplierId: Number(supplier.supplierId),
    quotationId: supplier.quotationId || null,
    supplier: supplier.name || 'Supplier',
    recipientEmail: supplier.recipientEmail || supplier.email || null,
    submittedAt: supplier.responseAt || null,
    emailSentAt: supplier.emailSentAt || null,
    company: supplier.company || null,
    amount: supplier.amount === null || supplier.amount === undefined ? null : Number(supplier.amount),
    deliveryDays: supplier.deliveryDays === null || supplier.deliveryDays === undefined ? null : Number(supplier.deliveryDays),
    notes: supplier.notes || '',
    items: supplier.items || []
  }));
  const decisionsBySupplier = new Map(review.decisions.map((decision) => [decision.supplierId, decision]));

  return {
    id: review.id,
    rfqId: review.rfqId,
    reference: review.reference,
    requisitionReference: review.requisitionReference,
    requisitionDisplayReference: requisitionDisplayReference({
      submittedAt: review.requisitionSubmittedAt,
      createdAt: review.requisitionCreatedAt,
      department: review.department,
      departmentSequence: review.departmentSequence
    }),
    title: review.title,
    department: review.department || null,
    message: review.message || '',
    issuedAt: review.issuedAt || null,
    dueDate: review.dueDate || null,
    // When the underlying requisition was requested by the department.
    requestedAt: review.requisitionSubmittedAt || review.requisitionCreatedAt || review.issuedAt || null,
    sentAt: review.sentAt || null,
    submittedAt: review.submittedAt || null,
    decisionSubmitted: Boolean(review.submittedAt || review.status === 'Submitted'),
    recipientName: review.recipientName,
    recipientEmail: review.recipientEmail,
    responded: Boolean(review.submittedAt),
    recommendation: withRecommendationCompany(
      review.snapshot.recommendation
        || (review.snapshot.recommendations || {})[String(review.rfqId)]
        || null,
      responses
    ),
    requestedItems: review.snapshot.requestedItems || [],
    responses: responses.map((response) => ({
      ...response,
      decision: decisionsBySupplier.get(response.supplierId) || null
    })),
    overallDecision: review.decisions[0] || null,
    decisions: review.decisions
  };
}

// Once at least 3 committee members who received the review have voted YES
// (Accepted) on the recommendation, the RFQ is awarded to that supplier so
// Procurement can go straight to the Purchase orders page and create the PO.
export async function awardOnCommitteeMajority(connection, review) {
  const tally = await committeeTally(connection, review.rfqId);
  if (!tally.approved) return null;
  const [[rfq]] = await connection.execute(
    `SELECT f.id, f.reference, f.status, r.recommended_supplier_id AS supplierId, r.created_by AS createdBy,
        s.name AS supplier
       FROM rfqs f
       JOIN rfq_committee_reviews r ON r.id = ?
       LEFT JOIN suppliers s ON s.id = r.recommended_supplier_id
      WHERE f.id = ? FOR UPDATE`,
    [review.id, review.rfqId]
  );
  if (!rfq || !rfq.supplierId) return null;
  const [[quotation]] = await connection.execute(
    `SELECT id, delivery_date AS deliveryDate, delivery_days AS deliveryDays
       FROM quotations WHERE rfq_id = ? AND supplier_id = ? ORDER BY id DESC LIMIT 1`,
    [rfq.id, rfq.supplierId]
  );
  if (!quotation) return null;
  const summary = { ...tally, supplier: rfq.supplier || 'the recommended supplier', reference: rfq.reference };
  if (!['Sent', 'Evaluating'].includes(rfq.status)) return { ...summary, alreadyAwarded: true };
  await connection.execute(
    "UPDATE rfqs SET selected_quotation_id = ?, status = 'Awarded', closed_at = UTC_TIMESTAMP() WHERE id = ?",
    [quotation.id, rfq.id]
  );
  await writeAudit(
    connection, null, 'awarded', 'rfq', rfq.id,
    { quotationId: quotation.id, committeeAccepted: tally.accepted, committeeTotal: tally.total },
    { previousStatus: rfq.status, newStatus: 'Awarded' }
  );

  // The purchase order is prepared straight away (Pending approval) so
  // Procurement only has to open Purchase orders and send it for approval.
  // The PO is optional: if the quotation cannot be converted (for example a
  // quotation without itemized prices) the award and the notification stand.
  const [[existingOrder]] = await connection.execute(
    'SELECT id, reference FROM purchase_orders WHERE rfq_id = ? ORDER BY id DESC LIMIT 1', [rfq.id]
  );
  if (existingOrder) return { ...summary, alreadyAwarded: false, purchaseOrder: existingOrder };
  const [[creator]] = await connection.execute(
    'SELECT id, signature FROM users WHERE id = ? LIMIT 1', [rfq.createdBy || 0]
  );
  await connection.query('SAVEPOINT committee_auto_po');
  try {
    const awardedRfq = await loadAwardedRfq(connection, rfq.id);
    const purchaseOrder = await buildPurchaseOrder(connection, {
      rfq: awardedRfq,
      deliveryDate: autoDeliveryDate(quotation),
      preparedSignature: creator?.signature || null,
      userId: creator?.id || null,
      notificationBody: `${rfq.reference}: the Procurement Committee accepted ${summary.supplier}. The purchase order is ready to be sent for approval.`
    });
    await connection.query('RELEASE SAVEPOINT committee_auto_po');
    return { ...summary, alreadyAwarded: false, purchaseOrder };
  } catch (error) {
    await connection.query('ROLLBACK TO SAVEPOINT committee_auto_po');
    console.warn(`[committee] ${rfq.reference}: purchase order not created automatically: ${error.message}`);
    return { ...summary, alreadyAwarded: false, purchaseOrder: null, purchaseOrderError: error.message };
  }
}

// Awards the RFQ and prepares the purchase order once the committee majority
// is reached, then tells Procurement where to find it. Shared by the decision
// endpoint and the reconcile script.
export async function applyCommitteeMajority(connection, review, managers) {
  const majority = await awardOnCommitteeMajority(connection, review);
  if (!majority || majority.alreadyAwarded) return majority;
  const order = majority.purchaseOrder;
  for (const manager of managers) {
    await createNotification(
      connection,
      manager.id,
      'Committee approved the recommendation',
      order
        ? `${majority.accepted} of ${majority.total} committee members accepted ${majority.supplier} for ${majority.reference}. Purchase order ${order.reference} is pending and ready to be sent for approval.`
        : `${majority.accepted} of ${majority.total} committee members accepted ${majority.supplier} for ${majority.reference}. Create the purchase order and send it for approval.`,
      order ? '#/admin/Purchase orders' : `#/admin/Purchase orders?rfq=${review.rfqId}`,
      'email'
    );
  }
  return majority;
}

// Delivery date for the automatic PO: the supplier's quoted date when it is
// still ahead, otherwise today plus the quoted delivery days (14 by default).
function isoDay(date) {
  return Number.isFinite(date?.getTime?.()) ? date.toISOString().slice(0, 10) : '';
}

function autoDeliveryDate(quotation) {
  const today = isoDay(new Date());
  const quoted = quotation.deliveryDate ? isoDay(new Date(quotation.deliveryDate)) : '';
  if (quoted && quoted > today) return quoted;
  const days = Number(quotation.deliveryDays);
  const target = new Date();
  target.setUTCDate(target.getUTCDate() + (Number.isInteger(days) && days > 0 ? days : 14));
  return isoDay(target);
}

async function persistDecisions(connection, res, review, decisions, responderName) {
  await connection.beginTransaction();
  try {
    const [[locked]] = await connection.execute(
      'SELECT id FROM rfq_committee_reviews WHERE id = ? FOR UPDATE',
      [review.id]
    );
    if (!locked) {
      await connection.rollback();
      return res.status(404).json({ message: 'This committee decision link is invalid or has expired.' });
    }

    // Claiming the review before inserting decisions guarantees exactly one
    // submission set per emailed token, even under concurrent requests.
    const [claim] = await connection.execute(
      `UPDATE rfq_committee_reviews
          SET status = 'Submitted', submitted_at = UTC_TIMESTAMP(),
              opened_at = COALESCE(opened_at, UTC_TIMESTAMP())
        WHERE id = ? AND submitted_at IS NULL`,
      [review.id]
    );
    if (!claim.affectedRows) {
      await connection.rollback();
      return res.status(409).json({ message: 'A decision has already been submitted from this link.' });
    }

    for (const decision of decisions) {
      await connection.execute(
        `INSERT INTO rfq_committee_decisions
           (review_id, supplier_id, decision, reason, responder_name, decided_at)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [review.id, decision.supplierId, decision.decision, decision.reason,
          responderName || review.recipientName]
      );
    }

    await writeAudit(connection, null, 'committee_decision_submitted', 'rfq_committee_review', review.id, {
      reference: review.reference,
      recipientEmail: review.recipientEmail,
      responderName: responderName || review.recipientName,
      decisions: decisions.map((decision) => ({
        supplier: decision.supplier,
        decision: decision.decision === 'Rejected' ? 'Deny' : 'Accept',
        reason: decision.reason
      }))
    });
    const [managers] = await connection.execute(
      "SELECT id FROM users WHERE active = TRUE AND role IN ('admin', 'procurement')"
    );
    const submittedDecision = decisions[0];
    const outcome = submittedDecision?.decision === 'Rejected' ? 'Denied' : 'Accepted';
    const responder = responderName || review.recipientName;
    const reason = String(submittedDecision?.reason || '').trim().slice(0, 180);
    for (const manager of managers) {
      await createNotification(
        connection,
        manager.id,
        'Committee decision received',
        `${responder} ${outcome} the recommendation for ${review.reference}${reason ? `: ${reason}` : ''}.`,
        `#/admin/RFQs?rfq=${review.rfqId}`,
        'email'
      );
    }

    await applyCommitteeMajority(connection, review, managers);

    await connection.commit();
    return res.status(201).json({
      message: 'Your decisions were submitted to Procurement.',
      decisionCount: decisions.length
    });
  } catch (error) {
    try { await connection.rollback(); } catch { /* ignore rollback errors */ }
    throw error;
  }
}


async function loadMemberReviewForUser(reviewId, user, connection = pool) {
  const id = Number(reviewId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const email = String(user?.email || '').trim().toLowerCase();
  if (!email) return null;
  const [[review]] = await connection.execute(
    `SELECT r.id, r.rfq_id AS rfqId, r.token, r.recipient_name AS recipientName,
        r.recipient_email AS recipientEmail, r.report_snapshot AS snapshot,
        r.status, r.sent_at AS sentAt, r.opened_at AS openedAt,
        r.submitted_at AS submittedAt,
        f.reference, f.issued_at AS issuedAt, f.due_date AS dueDate, f.message,
        q.id AS requisitionId, q.reference AS requisitionReference, q.title,
        q.submitted_at AS requisitionSubmittedAt, q.created_at AS requisitionCreatedAt,
        (SELECT COUNT(*) FROM requisitions rr
          WHERE rr.requester_id = q.requester_id
            AND rr.department_id <=> q.department_id
            AND rr.id <= q.id) AS departmentSequence,
        d.name AS department
       FROM rfq_committee_reviews r
       JOIN rfqs f ON f.id = r.rfq_id
       JOIN requisitions q ON q.id = f.requisition_id
       LEFT JOIN departments d ON d.id = q.department_id
      WHERE r.id = ? AND LOWER(r.recipient_email) = ? LIMIT 1`,
    [id, email]
  );
  if (!review) return null;
  const snapshot = decodeSnapshot(review.snapshot);
  const [decisions] = await connection.execute(
    `SELECT d.id, d.supplier_id AS supplierId, s.name AS supplier, d.decision, d.reason,
        d.responder_name AS responderName, d.decided_at AS decidedAt
       FROM rfq_committee_decisions d
       JOIN suppliers s ON s.id = d.supplier_id
      WHERE d.review_id = ? ORDER BY d.id`,
    [review.id]
  );
  const quotationBySupplier = new Map((snapshot.suppliers || [])
    .map((supplier) => [Number(supplier.supplierId), supplier.quotationId || null]));
  return {
    ...review,
    snapshot,
    decisions: decisions.map((decision) => publicDecision({
      ...decision,
      quotationId: quotationBySupplier.get(Number(decision.supplierId))
    }))
  };
}

router.get('/committee-reviews/mine', authenticate, allowRoles('committee','admin','procurement'), async (req, res, next) => {
  try {
    const email = String(req.user?.email || '').trim().toLowerCase();
    if (!email) return res.json({ reviews: [] });
    const [rows] = await pool.execute(
      `SELECT r.id
         FROM rfq_committee_reviews r
        WHERE LOWER(r.recipient_email) = ?
        ORDER BY r.id DESC LIMIT 100`,
      [email]
    );
    const reviews = [];
    for (const row of rows) {
      const review = await loadMemberReviewForUser(row.id, req.user);
      if (review) reviews.push(reviewPayload(review));
    }
    return res.json({ reviews });
  } catch (error) {
    return next(error);
  }
});

router.post('/committee-reviews/:id/decision', authenticate, allowRoles('committee','admin'), async (req, res, next) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const review = await loadMemberReviewForUser(req.params.id, req.user, connection);
    if (!review) {
      await connection.rollback();
      return res.status(404).json({ message: 'Committee review not found for this account.' });
    }
    const decision = storedDecision(req.body?.decision);
    const reason = String(req.body?.reason || '').trim().slice(0, MAX_REASON_LENGTH);
    if (!decision) {
      await connection.rollback();
      return res.status(400).json({ message: 'Decision must be Accept or Deny.' });
    }
    if (!reason) {
      await connection.rollback();
      return res.status(400).json({ message: 'A reason is required for the selected decision.' });
    }
    const recommendation = withRecommendationCompany(review.snapshot?.recommendation, reviewPayload(review).responses);
    if (!recommendation?.supplierId) {
      await connection.rollback();
      return res.status(400).json({ message: 'No recommended supplier was found for this review.' });
    }
    const responder = req.user?.name || req.user?.fullName || review.recipientName || 'Committee member';
    await connection.execute(
      `INSERT INTO rfq_committee_decisions
         (review_id, supplier_id, decision, reason, responder_name, decided_at)
       VALUES (?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         decision = VALUES(decision),
         reason = VALUES(reason),
         responder_name = VALUES(responder_name),
         decided_at = VALUES(decided_at)`,
      [review.id, Number(recommendation.supplierId), decision, reason, responder]
    );
    await connection.execute(
      `UPDATE rfq_committee_reviews
          SET status = 'Submitted', submitted_at = COALESCE(submitted_at, NOW()), opened_at = COALESCE(opened_at, NOW())
        WHERE id = ?`,
      [review.id]
    );
    const [updatedRows] = await connection.execute('SELECT * FROM rfq_committee_reviews WHERE id = ? LIMIT 1', [review.id]);
    const updated = updatedRows[0];
    await applyCommitteeMajority(connection, { ...review, ...updated, decisions: review.decisions }, []);
    await writeAudit(connection, req.user?.id || null, 'Submitted', 'CommitteeReview', review.id,
      JSON.stringify({ decision, supplierId: recommendation.supplierId, portal: true }), req.ip);
    await connection.commit();
    const refreshed = await loadMemberReviewForUser(review.id, req.user);
    return res.json({ message: 'Decision saved.', review: reviewPayload(refreshed) });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});
router.get('/committee-review/:token', async (req, res, next) => {
  try {
    const review = await loadReview(req.params.token);
    if (!review) return res.status(404).json({ message: 'This committee decision link is invalid or has expired.' });
    await pool.execute(
      'UPDATE rfq_committee_reviews SET opened_at = COALESCE(opened_at, UTC_TIMESTAMP()) WHERE id = ?',
      [review.id]
    );
    return res.json({ review: reviewPayload(review) });
  } catch (error) { return next(error); }
});

router.post('/committee-review/:token/decisions', async (req, res, next) => {
  const connection = await pool.getConnection();
  try {
    const review = await loadReview(req.params.token, connection);
    if (!review) return res.status(404).json({ message: 'This committee decision link is invalid or has expired.' });

    const expected = (review.snapshot.suppliers || []).filter((supplier) =>
      supplier.responseAt || supplier.amount !== null || (supplier.items || []).length
    ).map((supplier) => ({
      supplierId: Number(supplier.supplierId),
      supplier: supplier.name || 'Supplier'
    }));
    if (!expected.length) {
      return res.status(409).json({ message: 'This RFQ has no supplier responses to decide.' });
    }

    // One committee member makes one decision on Procurement's recommendation,
    // not a separate decision for every supplier response. Older cached pages
    // may still post a decisions array, so its first entry is accepted too.
    const legacy = Array.isArray(req.body?.decisions) ? req.body.decisions[0] : null;
    const decision = storedDecision(req.body?.decision ?? legacy?.decision);
    const reason = String(req.body?.reason ?? legacy?.reason ?? '').trim().slice(0, MAX_REASON_LENGTH);
    const responderName = String(req.body?.responderName || '').trim().slice(0, 150);
    const errors = [];

    if (!decision) errors.push('Choose Accept or Deny for Procurement’s recommendation.');
    if (!reason) {
      errors.push(decision === 'Rejected'
        ? 'Give a reason for denying this recommendation.'
        : 'Give a reason for accepting this recommendation.');
    }
    if (errors.length) return res.status(400).json({ message: errors[0], errors });

    const recommendation = review.snapshot.recommendation
      || (review.snapshot.recommendations || {})[String(review.rfqId)]
      || null;
    const recommendedSupplierId = Number(recommendation?.supplierId);
    const target = expected.find((item) => item.supplierId === recommendedSupplierId)
      || expected[0];

    return await persistDecisions(connection, res, review, [{ ...target, decision, reason }], responderName);
  } catch (error) {
    try { await connection.rollback(); } catch { /* ignore rollback errors */ }
    return next(error);
  } finally {
    connection.release();
  }
});

export default router;
