import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, notifyRoles, writeAudit } from '../lib/events.js';
import { READ_NOTIFICATION_SQL, VALID_NOTIFICATION_SQL, markNotificationRead } from '../lib/notification-reads.js';
import { allowRoles } from '../middleware/auth.js';
import {
  businessDate, businessDateTime, dateFilterClause, enforceDateOrder, parseDateFilter, toUtcDateTime
} from '../utils/dates.js';
import { PROCUREMENT_READY_STATUSES, REQUISITION_STATUS } from '../utils/requisition-status.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';
import { committeeTally } from '../services/committee-review.js';
import { buildPurchaseOrder, loadAwardedRfq } from '../services/purchase-order-builder.js';
import { parsePurchaseOrderAttachments } from '../lib/purchase-order-attachments.js';
import {
  createRfqEmailDeliveries, createRfqSharedLink, listRfqDeliveries, sendRfqDeliveries
} from '../services/rfq-email.js';
import {
  buildGoodReceivedNoteEmail, buildPurchaseOrderDecisionEmail,
  buildPurchaseOrderReviewEmail, sendEmail
} from '../services/email.js';
import { fetchRecord, renderRecordPdf } from '../services/exports.js';
import { getSettings } from '../services/settings.js';
import { emailConfigStatus, validEmail } from '../utils/email-config.js';

import { amountInWords, calculatePurchaseTotals, roundMoney } from '../utils/money.js';
import { normalizeSignature } from '../utils/signature.js';
import {
  createPurchaseOrderApprovalToken, hashPurchaseOrderApprovalToken,
  isValidPurchaseOrderApprovalToken
} from '../utils/purchase-order-approval-token.js';

const router = Router();
const procurement = ['admin', 'procurement'];
// A purchase order is approved by the Head of Department (Approver) or a
// Procurement Committee member chosen by Procurement when it is sent for
// approval. Administrators keep their direct decision rights.
const purchaseOrderDecisionRoles = ['admin', 'approver', 'committee'];
const HOD_ROLE_SQL = `(u.role = 'approver' OR EXISTS (
  SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
   WHERE ur.user_id = u.id AND r.slug = 'approver'))`;
// Committee people: accounts with the Committee role, or accounts whose email
// is registered on the Procurement Committee page.
const COMMITTEE_SQL = `(u.role = 'committee' OR EXISTS (
  SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
   WHERE ur.user_id = u.id AND r.slug = 'committee')
  OR EXISTS (SELECT 1 FROM procurement_committee_members cm WHERE LOWER(cm.email) = LOWER(u.email)))`;
const APPROVER_ROLE_SQL = `(${HOD_ROLE_SQL} OR ${COMMITTEE_SQL})`;
const committee = ['admin', 'committee'];
const finance = ['admin', 'finance'];
const stores = ['admin', 'storekeeper', 'procurement'];
const PO_APPROVAL_LINK_HOURS = 72;
const RFQ_STATUSES = ['Draft', 'Sent', 'Evaluating', 'Awarded', 'Closed', 'Completed'];
const RFQ_SORT_FIELDS = {
  reference: 'f.reference',
  requisition: 'r.reference',
  rfqDate: 'COALESCE(f.issued_at, f.created_at)',
  dueDate: 'f.due_date',
  invitedSuppliers: 'invitedSuppliers',
  quotations: 'quotations',
  status: 'f.status',
  createdAt: 'f.created_at'
};

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// The original requisition stays authoritative; sending an RFQ only advances
// its workflow stage once and records that transition in its own history.
async function markRequisitionInProcurement(connection, requisition, userId, rfqReference) {
  const nextStatus = [
    REQUISITION_STATUS.FORWARDED, REQUISITION_STATUS.APPROVED, REQUISITION_STATUS.UNDER_REVIEW,
    REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT
  ].includes(requisition.status) ? REQUISITION_STATUS.UNDER_REVIEW : 'In procurement';

  await connection.execute('UPDATE requisitions SET status = ? WHERE id = ?', [nextStatus, requisition.id]);
  await connection.execute(
    `INSERT INTO requisition_activity
       (requisition_id, user_id, action, details, previous_status, new_status)
     VALUES (?, ?, 'procurement_review_started', ?, ?, ?)`,
    [requisition.id, userId, JSON.stringify({ rfqReference }), requisition.status, nextStatus]
  );
  let displayReference = requisition.displayReference;
  if (!displayReference) {
    const [[row]] = await connection.execute(
      `SELECT r.submitted_at AS submittedAt, r.created_at AS createdAt,
         (SELECT COUNT(*) FROM requisitions rr
           WHERE rr.requester_id = r.requester_id
             AND rr.department_id <=> r.department_id
             AND rr.id <= r.id) AS departmentSequence
        FROM requisitions r WHERE r.id = ? LIMIT 1`,
      [requisition.id]
    );
    displayReference = requisitionDisplayReference(row || requisition);
  }
  await createNotification(connection, requisition.requesterId, 'Request under Procurement review',
    `${displayReference} is now being processed by Procurement.`,
    `#/requester/My%20Procurement%20Requests?request=${requisition.id}`);
  return nextStatus;
}

function reference(prefix) {
  return `${prefix}-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function configuredVatRate(settings) {
  const rate = Number(settings?.tax_rate);
  return Number.isFinite(rate) && rate >= 0 ? rate : 0;
}

function approvalLinkHours() {
  const configured = Number(process.env.PO_APPROVAL_LINK_HOURS);
  return Number.isFinite(configured) && configured >= 1 && configured <= 720 ? configured : PO_APPROVAL_LINK_HOURS;
}

function addHours(date, hours) {
  return new Date(new Date(date).getTime() + hours * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

async function recordEmailOutcome(userId, orderId, action, delivery, extra = {}) {
  await writeAudit(
    pool, userId, action, 'purchase_order', orderId,
    {
      ...extra,
      emailStatus: delivery?.status || 'Failed',
      emailReason: delivery?.reason || null,
      emailError: delivery?.error?.message || null,
      providerMessageId: delivery?.providerMessageId || null
    }
  );
}

export function emailFailureMessage(delivery, successMessage, subject = 'request') {
  if (delivery?.ok) return successMessage;
  const reason = delivery?.error?.message || delivery?.reason || 'unknown email error';
  return `${successMessage} The ${subject} was recorded, but the email was not delivered: ${reason}`;
}

function emailDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
}

async function loadLatestApproval(executor, purchaseOrderId) {
  const [rows] = await executor.execute(
    `SELECT a.id, a.status, a.sent_at AS sentAt, a.expires_at AS expiresAt,
       a.viewed_at AS viewedAt, a.decided_at AS decidedAt,
       a.decision_comment AS decisionComment, a.message,
       a.recipient_user_id AS recipientUserId, a.recipient_name AS recipientName,
       a.recipient_email AS recipientEmail, a.recipient_role AS recipientRole,
       a.sender_user_id AS senderUserId, a.sender_name AS senderName,
       a.sender_email AS senderEmail
      FROM purchase_order_approval_requests a
     WHERE a.purchase_order_id = ?
     ORDER BY a.created_at DESC, a.id DESC LIMIT 1`,
    [purchaseOrderId]
  );
  return rows[0] || null;
}

export async function loadPurchaseOrder(executor, id) {
  const [[order]] = await executor.execute(
    `SELECT p.id, p.reference, p.type, p.status,
      p.supplier_pricing_status AS supplierPricingStatus,
      p.delivery_date AS deliveryDate,
      p.supplier_id AS supplierId, p.supplier_contact AS supplierContact,
      p.supplier_address AS supplierAddress,
      COALESCE(creator.signature, p.prepared_signature) AS preparedSignature,
      p.approved_signature AS approvedSignature,
      p.subtotal, p.vat_rate AS vatRate, p.vat_amount AS vatAmount,
      p.amount_in_words AS amountInWords, p.total,
      p.approved_at AS approvedAt, p.created_at AS createdAt, p.updated_at AS updatedAt,
      s.name AS supplier, r.reference AS requisition, r.id AS requisitionId,
      ${REQUISITION_DISPLAY_SQL},
      f.reference AS rfq, f.id AS rfqId,
      creator.name AS preparedBy,
      COALESCE(reviewer.name, (SELECT ar.recipient_name FROM purchase_order_approval_requests ar
          WHERE ar.purchase_order_id = p.id AND ar.status = 'Approved' ORDER BY ar.id DESC LIMIT 1)) AS approvedBy
     FROM purchase_orders p
     JOIN suppliers s ON s.id = p.supplier_id
     JOIN rfqs f ON f.id = p.rfq_id
     JOIN requisitions r ON r.id = f.requisition_id
     JOIN users creator ON creator.id = p.created_by
     LEFT JOIN users reviewer ON reviewer.id = p.reviewed_by
     WHERE p.id = ?`,
    [id]
  );
  if (!order) throw httpError(404, 'Purchase order not found.');
  const [items] = await executor.execute(
    `SELECT id, item_name AS itemName, description, quantity, unit,
      unit_price AS unitPrice, line_total AS lineTotal
     FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`,
    [id]
  );
  const approval = await loadLatestApproval(executor, id);
  const [[pricingAwardRow]] = await executor.execute(
    `SELECT req.id AS requestId, req.reference AS requestReference,
       req.awarded_at AS awardedAt, req.award_comment AS awardComment,
       res.id AS responseId, res.supplier_id AS supplierId,
       res.supplier_name AS supplierName, res.supplier_email AS supplierEmail,
       res.supplier_contact AS supplierContact, res.supplier_address AS supplierAddress,
       res.currency, res.subtotal, res.vat_rate AS vatRate,
       res.vat_amount AS vatAmount, res.other_charges AS otherCharges, res.total,
       res.quotation_validity AS quotationValidity,
       res.delivery_lead_time AS deliveryLeadTime,
       res.comments, res.technical_remarks AS technicalRemarks
      FROM purchase_order_pricing_requests req
      JOIN purchase_order_pricing_responses res ON res.id = req.awarded_response_id
     WHERE req.purchase_order_id = ? AND req.status = 'Awarded'
     ORDER BY req.awarded_at DESC, req.id DESC LIMIT 1`,
    [id]
  );
  let supplierPricingAward = null;
  if (pricingAwardRow) {
    const [awardItems] = await executor.execute(
      `SELECT purchase_order_item_id AS purchaseOrderItemId, item_no AS itemNo,
         item_name AS itemName, description, quantity, unit,
         unit_price AS unitPrice, line_total AS lineTotal
        FROM purchase_order_pricing_response_items
       WHERE response_id = ? ORDER BY item_no, id`,
      [pricingAwardRow.responseId]
    );
    supplierPricingAward = {
      ...pricingAwardRow,
      subtotal: roundMoney(pricingAwardRow.subtotal),
      vatRate: roundMoney(pricingAwardRow.vatRate),
      vatAmount: roundMoney(pricingAwardRow.vatAmount),
      otherCharges: roundMoney(pricingAwardRow.otherCharges),
      total: roundMoney(pricingAwardRow.total),
      amountInWords: amountInWords(pricingAwardRow.total),
      items: awardItems.map((item) => ({
        ...item,
        quantity: Number(item.quantity),
        unitPrice: roundMoney(item.unitPrice),
        lineTotal: roundMoney(item.lineTotal)
      }))
    };
  }
  return {
    id: order.id,
    reference: order.reference,
    status: order.status,
    supplierPricingStatus: order.supplierPricingStatus || 'Not requested',
    supplierPricingAward,
    approval,
    decidedAt: approval?.decidedAt || order.approvedAt || null,
    type: order.type,
    deliveryDate: order.deliveryDate,
    supplier: order.supplier,
    supplierId: order.supplierId,
    supplierContact: order.supplierContact,
    supplierAddress: order.supplierAddress,
    preparedSignature: order.preparedSignature || null,
    approvedSignature: order.approvedSignature || null,
    preparedBy: order.preparedBy,
    approvedBy: order.approvedBy || null,
    approvedAt: order.approvedAt || null,
    requisition: order.requisition,
    requisitionDisplayReference: requisitionDisplayReference(order),
    requisitionId: order.requisitionId,
    rfq: order.rfq,
    rfqId: order.rfqId,
    subtotal: roundMoney(order.subtotal),
    vatRate: roundMoney(order.vatRate),
    vatAmount: roundMoney(order.vatAmount),
    total: roundMoney(order.total),
    amountInWords: order.amountInWords || amountInWords(order.total),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items: items.map((item) => ({
      id: item.id,
      itemName: item.itemName,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: roundMoney(item.unitPrice),
      lineTotal: roundMoney(item.lineTotal)
    }))
  };
}

async function configuredReference(settingKey, fallbackPrefix) {
  const settings = await getSettings();
  return reference(settings[settingKey] || fallbackPrefix);
}

async function duplicateRfqResponse(rfq) {
  const deliveries = await listRfqDeliveries(rfq.id);
  return {
    status: 200,
    body: {
      id: rfq.id,
      reference: rfq.reference,
      status: rfq.status || 'Sent',
      message: 'This RFQ was already submitted. Existing delivery statuses are shown; no duplicate was created.',
      emailDelivery: rfq.status === 'Draft' ? null : deliveries.summary,
      duplicate: true
    }
  };
}

export async function transaction(handler, res, next) {
  const connection = await pool.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();
    const result = await handler(connection);
    await connection.commit();
    committed = true;
    // Email sends run only after the RFQ is committed. Failure is recorded as a
    // delivery status, never as a rollback of the original procurement record.
    if (typeof result.afterCommit === 'function') await result.afterCommit();
    return res.status(result.status || 200).json(result.body);
  } catch (error) {
    if (!committed) await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
}

// Secure review links carry no database identifiers. The random token is
// hashed before lookup; only the matching approval record can reveal the PO.
export async function findApprovalByToken(executor, token) {
  if (!isValidPurchaseOrderApprovalToken(token)) return null;
  const [rows] = await executor.execute(
    `SELECT a.id, a.purchase_order_id AS purchaseOrderId, a.po_reference AS poReference,
       a.total, a.sender_user_id AS senderUserId, a.sender_name AS senderName,
       a.sender_email AS senderEmail, a.recipient_user_id AS recipientUserId,
       a.recipient_name AS recipientName, a.recipient_email AS recipientEmail,
       a.recipient_role AS recipientRole, a.token_hash AS tokenHash, a.status,
       a.message, a.sent_at AS sentAt, a.expires_at AS expiresAt,
       a.viewed_at AS viewedAt, a.decided_at AS decidedAt,
       a.decision_comment AS decisionComment, p.status AS purchaseOrderStatus
      FROM purchase_order_approval_requests a
      JOIN purchase_orders p ON p.id = a.purchase_order_id
     WHERE a.token_hash = ? LIMIT 1`,
    [hashPurchaseOrderApprovalToken(token)]
  );
  return rows[0] || null;
}

export function assertApprovalLinkUsable(approval) {
  if (!approval) throw httpError(404, 'This approval link is invalid.');
  if (approval.status === 'Revoked') throw httpError(410, 'This approval link has been revoked.');
  if (approval.status === 'Superseded') throw httpError(410, 'A newer approval link was sent for this purchase order.');
  if (approval.status === 'Expired' || (approval.status === 'Pending' && new Date(approval.expiresAt).getTime() <= Date.now())) {
    throw httpError(410, 'This approval link has expired. Ask the sender to issue a new one.');
  }
  if (approval.status === 'Pending' && approval.purchaseOrderStatus !== 'Pending approval') {
    throw httpError(409, 'This purchase order has already been decided.');
  }
  if (!['Pending', 'Approved', 'Rejected'].includes(approval.status)) {
    throw httpError(410, 'This approval link is no longer active.');
  }
}

export function assertApprovalRecipient(user, approval) {
  // A Procurement Committee member without a staff account approves from the
  // secret link alone: the link was emailed to that member only.
  if (!approval.recipientUserId) return;
  if (!user) {
    throw httpError(401, 'Sign in with the intended recipient account to open this approval link.');
  }
  // The chosen recipient, whatever their role, is the only account that may
  // use the link.
  if (Number(user.id) !== Number(approval.recipientUserId)) {
    throw httpError(403, 'This approval link is reserved for another registered user.');
  }

}

export async function expireApprovalIfNeeded(executor, approval) {
  if (approval?.status === 'Pending' && new Date(approval.expiresAt).getTime() <= Date.now()) {
    await executor.execute(
      "UPDATE purchase_order_approval_requests SET status = 'Expired' WHERE id = ? AND status = 'Pending'",
      [approval.id]
    );
    approval.status = 'Expired';
  }
  return approval;
}

// The approver reviews the official purchase order in full, including line
// amounts and totals, so the decision is made on the same document Procurement
// prints and sends to the supplier.
export async function approvalView(executor, approval) {
  const loadedOrder = await loadPurchaseOrder(executor, approval.purchaseOrderId);
  const purchaseOrder = { ...loadedOrder, items: loadedOrder.items.map((item) => ({ ...item })) };
  const sourceDocuments = await loadPurchaseOrderSourceDocuments(executor, purchaseOrder.rfqId);
  const [users] = await executor.execute(
    'SELECT id, name, email, role, active FROM users WHERE id IN (?, ?)',
    [approval.senderUserId || 0, approval.recipientUserId || 0]
  );
  const senderUser = users.find((row) => Number(row.id) === Number(approval.senderUserId));
  const recipientUser = users.find((row) => Number(row.id) === Number(approval.recipientUserId));
  return {
    id: approval.id,
    status: approval.status,
    message: approval.message || '',
    sentAt: approval.sentAt,
    expiresAt: approval.expiresAt,
    viewedAt: approval.viewedAt || null,
    decidedAt: approval.decidedAt || null,
    decisionComment: approval.decisionComment || '',
    sender: {
      id: approval.senderUserId,
      name: approval.senderName,
      email: approval.senderEmail,
      role: senderUser?.role || 'admin'
    },
    recipient: {
      id: approval.recipientUserId,
      name: approval.recipientName,
      email: approval.recipientEmail,
      role: recipientUser?.role || approval.recipientRole
    },
    purchaseOrder: { ...purchaseOrder, decidedAt: approval.decidedAt || purchaseOrder.decidedAt || null },
    sourceDocuments
  };
}

async function loadPurchaseOrderSourceDocuments(executor, rfqId) {
  const [[rfq]] = await executor.execute(
    `SELECT f.id, f.reference, f.status, f.message, f.instructions, f.terms,
       f.issued_at AS issuedAt, f.due_date AS dueDate,
       r.id AS requisitionId, r.reference AS requisitionReference,
       r.title, r.justification, r.location, r.requested_destination AS requestedDestination,
       r.request_type AS requestType, r.priority, r.required_by AS requiredBy,
       r.status AS requisitionStatus, r.submitted_at AS requisitionSubmittedAt,
       d.name AS department, requester.name AS requester
     FROM rfqs f
     JOIN requisitions r ON r.id = f.requisition_id
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN users requester ON requester.id = r.requester_id
     WHERE f.id = ? LIMIT 1`,
    [rfqId]
  );
  if (!rfq) return null;
  const [items] = await executor.execute(
    `SELECT item_name AS itemName, description, quantity, unit
       FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
    [rfq.requisitionId]
  );
  const [quotations] = await executor.execute(
    `SELECT q.id, q.supplier_id AS supplierId, s.name AS supplier,
       s.contact_name AS supplierContact, s.email AS supplierEmail, s.phone AS supplierPhone,
       q.amount, q.delivery_days AS deliveryDays, q.delivery_date AS deliveryDate,
       q.company, q.quality_score AS qualityScore, q.rating_score AS ratingScore,
       q.notes, q.submitted_at AS submittedAt,
       (f.selected_quotation_id = q.id) AS selected
     FROM quotations q
     JOIN suppliers s ON s.id = q.supplier_id
     JOIN rfqs f ON f.id = q.rfq_id
     WHERE q.rfq_id = ? ORDER BY q.amount, q.delivery_days, q.id`,
    [rfqId]
  );
  const [quotationItems] = await executor.execute(
    `SELECT qi.quotation_id AS quotationId, qi.item_name AS itemName,
       qi.description, qi.quantity, qi.unit, qi.unit_price AS unitPrice,
       qi.line_total AS lineTotal, qi.comment
     FROM quotation_items qi
     JOIN quotations q ON q.id = qi.quotation_id
     WHERE q.rfq_id = ? ORDER BY qi.quotation_id, qi.id`,
    [rfqId]
  );
  const itemsByQuotation = new Map();
  for (const item of quotationItems) {
    const key = Number(item.quotationId);
    if (!itemsByQuotation.has(key)) itemsByQuotation.set(key, []);
    itemsByQuotation.get(key).push({
      ...item,
      quantity: Number(item.quantity) || 0,
      unitPrice: Number(item.unitPrice) || 0,
      lineTotal: Number(item.lineTotal) || 0
    });
  }
  const [committeeReviews] = await executor.execute(
    `SELECT r.id, r.recipient_name AS recipientName, r.recipient_email AS recipientEmail,
       r.status, r.sent_at AS sentAt, r.opened_at AS openedAt, r.submitted_at AS submittedAt,
       r.recommended_supplier_id AS recommendedSupplierId, r.reason
     FROM rfq_committee_reviews r
     WHERE r.rfq_id = ? ORDER BY r.id`,
    [rfqId]
  );
  const reviewIds = committeeReviews.map((review) => review.id);
  const placeholders = reviewIds.map(() => '?').join(',');
  const [committeeDecisions] = reviewIds.length ? await executor.execute(
    `SELECT d.review_id AS reviewId, d.supplier_id AS supplierId, s.name AS supplier,
       d.decision, d.reason, d.responder_name AS responderName, d.decided_at AS decidedAt
     FROM rfq_committee_decisions d
     JOIN suppliers s ON s.id = d.supplier_id
     WHERE d.review_id IN (${placeholders}) ORDER BY d.review_id, d.id`,
    reviewIds
  ) : [[], []];
  const decisionsByReview = new Map();
  for (const decision of committeeDecisions) {
    if (!decisionsByReview.has(decision.reviewId)) decisionsByReview.set(decision.reviewId, []);
    decisionsByReview.get(decision.reviewId).push(decision);
  }
  return {
    rfq,
    requisitionItems: items,
    quotations: quotations.map((quotation) => ({
      ...quotation,
      amount: Number(quotation.amount) || 0,
      qualityScore: Number(quotation.qualityScore) || 0,
      ratingScore: Number(quotation.ratingScore) || 0,
      items: itemsByQuotation.get(Number(quotation.id)) || []
    })),
    committeeReviews: committeeReviews.map((review) => ({
      ...review,
      decisions: decisionsByReview.get(review.id) || []
    }))
  };
}

export async function recordPurchaseOrderDecision(connection, {
  id, approval = null, decision, comment = '', actorId
}) {
  const [[order]] = await connection.execute(
    `SELECT p.id, p.reference, p.status,
       p.supplier_pricing_status AS supplierPricingStatus,
       p.total, p.created_by AS createdBy,
       r.id AS requisitionId, r.hod_id AS hodId, r.department_id AS departmentId,
       f.reference AS rfq
      FROM purchase_orders p
      JOIN rfqs f ON f.id = p.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
     WHERE p.id = ? FOR UPDATE`,
    [id]
  );
  if (!order) throw httpError(404, 'Purchase order not found.');
  if (order.status !== 'Pending approval') throw httpError(409, 'This purchase order has already been decided.');

  if (approval) {
    if (approval.status !== 'Pending') throw httpError(409, 'This approval request is no longer pending.');
    if (approval.recipientUserId && Number(approval.recipientUserId) !== Number(actorId)) {
      throw httpError(403, 'Only the intended recipient can record this decision.');
    }
    if (new Date(approval.expiresAt).getTime() <= Date.now()) {
      throw httpError(410, 'This approval link has expired. Ask the sender to issue a new one.');
    }
  }

  const [result] = await connection.execute(
    `UPDATE purchase_orders
        SET status = ?, reviewed_by = ?, approved_at = IF(?, UTC_TIMESTAMP(), approved_at)
      WHERE id = ? AND status = 'Pending approval'`,
    [decision, actorId, decision === 'Approved' ? 1 : 0, id]
  );
  if (!result.affectedRows) throw httpError(409, 'This purchase order has already been decided.');

  const decisionComment = text(comment, 2000) || null;
  if (approval) {
    const [updated] = await connection.execute(
      `UPDATE purchase_order_approval_requests
          SET status = ?, decided_at = UTC_TIMESTAMP(), decision_comment = ?
        WHERE id = ? AND status = 'Pending'`,
      [decision, decisionComment, approval.id]
    );
    if (!updated.affectedRows) throw httpError(409, 'This approval request is no longer pending.');
  }

  await writeAudit(
    connection, actorId, decision.toLowerCase(), 'purchase_order', id,
    {
      reference: order.reference,
      comment: decisionComment,
      approvalRequestId: approval?.id || null,
      senderUserId: approval?.senderUserId || null,
      recipientUserId: approval?.recipientUserId || null
    },
    { previousStatus: 'Pending approval', newStatus: decision }
  );
  // Procurement (the sender and every Procurement user) learns of the decision.
  // When a Committee member approves, the Head of Department who approved the
  // original request is told as well; when the HOD approves, Procurement alone.
  const [[actor]] = actorId
    ? await connection.execute('SELECT name, role FROM users WHERE id = ? LIMIT 1', [actorId])
    : [[null]];
  const decidedBy = actor?.name || approval?.recipientName || 'the reviewer';
  const summary = `${order.reference} was ${decision.toLowerCase()} by ${decidedBy}${decisionComment ? `. Reason: ${decisionComment}` : '.'}`;
  const notified = new Set();
  async function tell(userId, link = `/purchase-orders/${id}`) {
    const key = Number(userId);
    if (!key || notified.has(key)) return;
    notified.add(key);
    await createNotification(connection, key, `Purchase order ${decision.toLowerCase()}`, summary, link);
  }
  if (approval?.senderUserId) await tell(approval.senderUserId);
  const [procurementUsers] = await connection.execute(
    `SELECT DISTINCT u.id FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
      WHERE u.active = TRUE AND (u.role = 'procurement' OR r.slug = 'procurement')`
  );
  for (const row of procurementUsers) await tell(row.id);
  const decidedByRole = actor?.role || approval?.recipientRole;
  if (decision === 'Approved' && decidedByRole === 'committee') {
    const hodLink = `#/hod/Payment%20Requests`;
    if (order.hodId) await tell(order.hodId, hodLink);
    if (order.departmentId) {
      const [hods] = await connection.execute(
        `SELECT DISTINCT u.id FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.active = TRUE AND (u.role = 'approver' OR r.slug = 'approver')
            AND (u.department_id = ? OR EXISTS (
              SELECT 1 FROM hod_department_assignments hda WHERE hda.user_id = u.id AND hda.department_id = ?))`,
        [order.departmentId, order.departmentId]
      );
      for (const row of hods) await tell(row.id, hodLink);
    }
  }
  return { order, approval };

}

export async function notifySenderOfDecision(actorId, approval, decision, decisionComment) {
  if (!approval?.senderUserId || !approval.senderEmail) return null;
  const delivery = await sendEmail(buildPurchaseOrderDecisionEmail({
    recipientName: approval.senderName,
    recipientEmail: approval.senderEmail,
    reviewerName: approval.recipientName,
    reference: approval.poReference,
    poNumber: approval.poReference,
    decision,
    comment: decisionComment || ''
  }));
  await recordEmailOutcome(
    actorId, approval.purchaseOrderId, 'decision_email_sent', delivery,
    { approvalRequestId: approval.id, to: approval.senderEmail, decision }
  );
  return delivery;
}

function rfqBaseQuery() {
  return `SELECT f.id, f.reference, f.status, f.due_date AS dueDate,
    f.instructions, f.terms,
    f.issued_at AS issuedAt, f.closed_at AS closedAt,
    f.created_at AS createdAt, f.updated_at AS updatedAt,
    r.reference AS requisition, r.id AS requisitionId, r.title AS requisitionTitle,
    ${REQUISITION_DISPLAY_SQL},
    q.supplier_id AS selectedSupplierId, q.amount AS awardedAmount,
    s.name AS selectedSupplier,
    s.contact_name AS selectedSupplierContactName,
    s.phone AS selectedSupplierPhone, s.email AS selectedSupplierEmail,
    s.address AS selectedSupplierAddress,
    CONCAT_WS(' / ', NULLIF(s.contact_name, ''), NULLIF(s.phone, ''), NULLIF(s.email, '')) AS selectedSupplierContact,
    CONCAT_WS(' / ', NULLIF(s.contact_name, ''), NULLIF(s.phone, ''), NULLIF(s.email, '')) AS awardedSupplierContact,
    s.address AS awardedSupplierAddress,
    COUNT(DISTINCT fs.supplier_id) AS invitedSuppliers,
    COUNT(DISTINCT qt.id) AS quotations
   FROM rfqs f JOIN requisitions r ON r.id = f.requisition_id
   LEFT JOIN rfq_suppliers fs ON fs.rfq_id = f.id
   LEFT JOIN quotations qt ON qt.rfq_id = f.id
   LEFT JOIN quotations q ON q.id = f.selected_quotation_id
   LEFT JOIN suppliers s ON s.id = q.supplier_id`;
}

router.get('/rfqs', async (req, res, next) => {
  try {
    const columns = { issued: 'f.issued_at', due: 'f.due_date', closed: 'f.closed_at', created: 'f.created_at' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'issued' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const dateClause = dateFilterClause(filter, columns, params).replace(/^\s*AND\s*/i, '');
    const where = dateClause ? [dateClause] : [];

    const reference = String(req.query.reference || '').trim().slice(0, 120);
    if (reference) { where.push('f.reference LIKE ?'); params.push(`%${reference}%`); }
    const supplier = String(req.query.supplier || '').trim().slice(0, 120);
    if (supplier) {
      where.push(`EXISTS (
        SELECT 1 FROM rfq_suppliers fsi JOIN suppliers si ON si.id = fsi.supplier_id
        WHERE fsi.rfq_id = f.id AND (si.name LIKE ? OR si.email LIKE ?)
      )`);
      params.push(`%${supplier}%`, `%${supplier}%`);
    }
    const requisition = String(req.query.requisition || '').trim().slice(0, 120);
    if (requisition) {
      where.push('(r.reference LIKE ? OR r.title LIKE ?)');
      params.push(`%${requisition}%`, `%${requisition}%`);
    }
    const status = String(req.query.status || '').trim().slice(0, 40);
    if (status) {
      if (!RFQ_STATUSES.includes(status)) return res.status(400).json({ message: 'Unsupported RFQ status.' });
      where.push('f.status = ?');
      params.push(status);
    }
    const hasResponses = String(req.query.hasResponses || '').trim().toLowerCase();
    let having = '';
    if (hasResponses === 'yes') having = 'HAVING COUNT(DISTINCT qt.id) > 0';
    if (hasResponses === 'no') having = 'HAVING COUNT(DISTINCT qt.id) = 0';

    const base = `${rfqBaseQuery()} WHERE ${where.length ? where.join(' AND ') : '1 = 1'} GROUP BY f.id ${having}`;
    const sort = RFQ_SORT_FIELDS[String(req.query.sort || '')] || RFQ_SORT_FIELDS.rfqDate;
    const direction = String(req.query.direction || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const paginated = req.query.page !== undefined || req.query.limit !== undefined;
    const page = positiveInt(req.query.page, 1);
    const limit = Math.min(positiveInt(req.query.limit, 10), 100);

    async function withResponses(rows) {
      if (!rows.length) return rows;
      const ids = rows.map((row) => Number(row.id));
      const [responseRows] = await pool.query(
        `SELECT q.id, q.rfq_id AS rfqId, q.amount, q.delivery_days AS deliveryDays, q.delivery_date AS deliveryDate, q.company AS company,
           q.notes, q.submitted_at AS submittedAt, s.name AS supplier
         FROM quotations q JOIN suppliers s ON s.id = q.supplier_id
        WHERE q.rfq_id IN (${ids.map(() => '?').join(',')})
        ORDER BY q.rfq_id, q.amount, q.delivery_days`,
        ids
      );
      const [responseItemRows] = await pool.query(
        `SELECT qi.quotation_id AS quotationId, qi.item_name AS itemName, qi.description,
           qi.quantity, qi.unit, qi.unit_price AS unitPrice, qi.line_total AS lineTotal, qi.comment
         FROM quotation_items qi
        WHERE qi.quotation_id IN (${responseRows.map((row) => row.id).join(',') || '0'})
        ORDER BY qi.quotation_id, qi.id`
      );
      const responsesByRfq = new Map();
      for (const row of responseRows) {
        const rfqId = Number(row.rfqId);
        if (!responsesByRfq.has(rfqId)) responsesByRfq.set(rfqId, []);
        responsesByRfq.get(rfqId).push({
          id: row.id,
          supplier: row.supplier,
          amount: Number(row.amount) || 0,
          deliveryDays: Number(row.deliveryDays) || 0,
          notes: row.notes || '',
          submittedAt: row.submittedAt,
          items: []
        });
      }
      for (const item of responseItemRows) {
        for (const response of responsesByRfq.values()) {
          const quote = response.find((entry) => Number(entry.id) === Number(item.quotationId));
          if (quote) {
            quote.items.push({
              itemName: item.itemName,
              description: item.description || '',
              quantity: Number(item.quantity) || 0,
              unit: item.unit || 'unit',
              unitPrice: Number(item.unitPrice) || 0,
              lineTotal: Number(item.lineTotal) || 0,
              comment: item.comment || ''
            });
            break;
          }
        }
      }
      return rows.map((rfq) => ({
        ...rfq,
        requisitionDisplayReference: requisitionDisplayReference(rfq),
        responses: responsesByRfq.get(Number(rfq.id)) || []
      }));
    }

    if (!paginated) {
      const [rfqs] = await pool.query(`${base} ORDER BY ${sort} ${direction}, f.id DESC`, params);
      return res.json({ rfqs: await withResponses(rfqs) });
    }

    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM (${base}) counted`, params);
    const [rfqs] = await pool.execute(
      `${base} ORDER BY ${sort} ${direction}, f.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const total = Number(countRow?.total) || 0;
    return res.json({
      rfqs: await withResponses(rfqs),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (error) { return next(error); }
});

router.get('/rfqs/stats', async (_req, res, next) => {
  try {
    const [[row]] = await pool.execute(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(f.status = 'Draft'), 0) AS draft,
        COALESCE(SUM(f.status = 'Sent'), 0) AS sent,
        COALESCE(SUM(f.status = 'Evaluating'), 0) AS evaluating,
        COALESCE(SUM(f.status = 'Awarded'), 0) AS awarded,
        COALESCE(SUM(f.status = 'Completed'), 0) AS completed,
        COALESCE(SUM(f.status = 'Sent' AND COALESCE(qc.responses, 0) = 0), 0) AS awaitingResponses,
        COALESCE(SUM(COALESCE(qc.responses, 0) > 0), 0) AS receivedQuotations,
        COALESCE(SUM(f.status = 'Closed'), 0) AS closed
       FROM rfqs f
       LEFT JOIN (
         SELECT rfq_id, COUNT(*) AS responses FROM quotations GROUP BY rfq_id
       ) qc ON qc.rfq_id = f.id`
    );
    return res.json({
      stats: {
        total: Number(row?.total) || 0,
        draft: Number(row?.draft) || 0,
        sent: Number(row?.sent) || 0,
        evaluating: Number(row?.evaluating) || 0,
        awarded: Number(row?.awarded) || 0,
        completed: Number(row?.completed) || 0,
        awaitingResponses: Number(row?.awaitingResponses) || 0,
        receivedQuotations: Number(row?.receivedQuotations) || 0,
        closed: Number(row?.closed) || 0
      }
    });
  } catch (error) { return next(error); }
});

router.post('/rfqs', allowRoles(...procurement), async (req, res, next) => {
  const requisitionId = Number(req.body.requisitionId);
  const supplierIds = [...new Set((Array.isArray(req.body.supplierIds) ? req.body.supplierIds : []).map(Number))];
  if (!Number.isInteger(requisitionId) || supplierIds.length < 1 ||
      supplierIds.some((id) => !Number.isInteger(id) || id < 1)) {
    return res.status(400).json({ message: 'Select an approved requisition and at least one valid supplier.' });
  }
  let startDate;
  let dueDate;
  try {
    startDate = businessDateTime(req.body.startDate, 'Send start date', { allowPast: false });
    dueDate = businessDateTime(req.body.dueDate, 'End date (deadline)', { allowPast: false });
    enforceDateOrder(
      { 'Send start date': startDate, 'End date (deadline)': dueDate },
      [['Send start date', 'End date (deadline)']]
    );
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  const saveAsDraft = req.body.saveAsDraft === true;
  const instructions = text(req.body.instructions, 4000);
  const terms = text(req.body.terms, 4000);
  const idempotencyKey = String(req.body.idempotencyKey || '').trim().slice(0, 80);
  const message = String(req.body.message || '').trim().slice(0, 2000);
  if (idempotencyKey) {
    const [existingRows] = await pool.execute('SELECT id, reference FROM rfqs WHERE idempotency_key = ?', [idempotencyKey]);
    if (existingRows[0]) {
      const duplicate = await duplicateRfqResponse(existingRows[0]);
      return res.status(duplicate.status).json(duplicate.body);
    }
  }
  return transaction(async (connection) => {
    // The supplier receives the Procurement sign-off with the RFQ. Drafts may
    // be saved before it is uploaded; a live send must carry a real image.
    const senderName = String(req.body.senderName || req.user.name || '').trim().slice(0, 150);
    const senderSignature = await normalizeSignature(req.body.senderSignature, 'Sender');
    if (!saveAsDraft && !senderSignature) {
      throw httpError(400, 'Upload a Procurement signature before sending the RFQ.');
    }
    const readyPlaceholders = PROCUREMENT_READY_STATUSES.map(() => '?').join(',');
    const [requests] = await connection.execute(
      `SELECT id, reference, requester_id AS requesterId, status,
        supervisor_id AS supervisorId, forwarded_by_supervisor AS forwardedBySupervisor,
        hod_id AS hodId, hod_decision AS hodDecision, hod_destination AS hodDestination
       FROM requisitions WHERE id = ? AND status IN (${readyPlaceholders}) FOR UPDATE`,
      [requisitionId, ...PROCUREMENT_READY_STATUSES]
    );
    const requisition = requests[0];
    if (!requisition) {
      const error = new Error('A request routed through the Department approval workflow is required to create an RFQ.');
      error.status = 409;
      throw error;
    }
    const approvedByHod = requisition.hodId != null
      && requisition.hodDecision === 'Approved'
      && requisition.hodDestination === 'Procurement';
    if (requisition.supervisorId != null && requisition.forwardedBySupervisor == null && !approvedByHod) {
      const error = new Error('This request has not been approved by the Head of Department for Procurement.');
      error.status = 409;
      throw error;
    }
    const placeholders = supplierIds.map(() => '?').join(',');
    const [suppliers] = await connection.execute(
      `SELECT id FROM suppliers WHERE status = 'Active' AND id IN (${placeholders})`,
      supplierIds
    );
    if (suppliers.length !== supplierIds.length) {
      const error = new Error('One or more selected suppliers are unavailable.');
      error.status = 400;
      throw error;
    }
    if (idempotencyKey) {
      const [existingRows] = await connection.execute(
        'SELECT id, reference FROM rfqs WHERE idempotency_key = ?', [idempotencyKey]
      );
      if (existingRows[0]) return duplicateRfqResponse(existingRows[0]);
    }
    const rfqReference = reference('RFQ');
    let result;
    try {
      [result] = await connection.execute(
        `INSERT INTO rfqs
           (reference, idempotency_key, requisition_id, due_date, instructions, terms, message,
            sender_name, sender_signature, status, issued_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          rfqReference, idempotencyKey || null, requisitionId, dueDate,
          instructions || null, terms || null, message || null,
          senderName || null, senderSignature || null,
          saveAsDraft ? 'Draft' : 'Sent', saveAsDraft ? null : startDate, req.user.id
        ]
      );
    } catch (error) {
      // A concurrent double-click can race the pre-check. The unique key makes
      // the second request return the original RFQ instead of creating another.
      if (error?.code === 'ER_DUP_ENTRY' && idempotencyKey) {
        const [existingRows] = await pool.execute(
          'SELECT id, reference FROM rfqs WHERE idempotency_key = ?', [idempotencyKey]
        );
        if (existingRows[0]) return duplicateRfqResponse(existingRows[0]);
      }
      throw error;
    }
    for (const supplierId of supplierIds) {
      await connection.execute('INSERT INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)', [result.insertId, supplierId]);
    }
    let nextStatus = requisition.status;
    let emailDeliveries = [];
    if (!saveAsDraft) {
      emailDeliveries = await createRfqEmailDeliveries(connection, {
        rfqId: result.insertId,
        reference: rfqReference,
        supplierIds
      });
      nextStatus = await markRequisitionInProcurement(connection, requisition, req.user.id, rfqReference);
      await notifyRoles(connection, ['admin', 'procurement'], 'New request for quotation',
        `${rfqReference} was issued to ${supplierIds.length} suppliers.`, `/rfqs/${result.insertId}`);
    }
    await writeAudit(
      connection, req.user.id, saveAsDraft ? 'draft_created' : 'created', 'rfq', result.insertId,
      { reference: rfqReference, requisitionReference: requisition.reference, supplierCount: supplierIds.length },
      { previousStatus: requisition.status, newStatus: saveAsDraft ? 'Draft' : nextStatus }
    );
    const responseBody = {
      id: result.insertId,
      reference: rfqReference,
      status: saveAsDraft ? 'Draft' : 'Sent',
      message: saveAsDraft
        ? 'RFQ saved as a draft. No supplier email has been sent yet.'
        : 'RFQ created. Supplier email delivery was attempted; see email delivery status for the result.',
      emailDelivery: saveAsDraft ? null : { total: emailDeliveries.length }
    };
    return {
      status: 201,
      body: responseBody,
      afterCommit: saveAsDraft ? undefined : async () => {
        responseBody.emailDelivery = await sendRfqDeliveries({ rfqId: result.insertId });
      }
    };
  }, res, next);
});

async function rfqDetail(rfqId) {
  const [[rfq]] = await pool.execute(
    `SELECT f.id, f.reference, f.status, f.due_date AS dueDate, f.instructions, f.terms,
      f.issued_at AS issuedAt, f.closed_at AS closedAt, f.created_at AS createdAt,
      f.requisition_id AS requisitionId, r.reference AS requisition, r.title AS requisitionTitle,
      r.justification, r.priority, r.required_by AS requiredBy,
      ${REQUISITION_DISPLAY_SQL},
      d.name AS department, u.name AS createdBy,
      q.id AS selectedQuotationId, q.amount AS awardedAmount, s.name AS selectedSupplier
     FROM rfqs f
     JOIN requisitions r ON r.id = f.requisition_id
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN users u ON u.id = f.created_by
     LEFT JOIN quotations q ON q.id = f.selected_quotation_id
     LEFT JOIN suppliers s ON s.id = q.supplier_id
    WHERE f.id = ?`,
    [rfqId]
  );
  if (!rfq) return null;
  const [items] = await pool.execute(
    `SELECT id, item_name AS itemName, description, quantity, unit
     FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
    [rfq.requisitionId]
  );
  const [suppliers] = await pool.execute(
    `SELECT s.id, s.name, s.contact_name AS contactName, s.email, s.phone, s.status,
      (SELECT d.status FROM rfq_email_deliveries d
        WHERE d.rfq_id = ? AND d.supplier_id = s.id ORDER BY d.id DESC LIMIT 1) AS emailStatus,
      (SELECT COUNT(*) FROM rfq_email_deliveries d
        WHERE d.rfq_id = ? AND d.supplier_id = s.id) AS emailAttempts,
      (SELECT COUNT(*) FROM quotations q
        WHERE q.rfq_id = ? AND q.supplier_id = s.id) AS responses
     FROM rfq_suppliers fs JOIN suppliers s ON s.id = fs.supplier_id
    WHERE fs.rfq_id = ? ORDER BY s.name`,
    [rfqId, rfqId, rfqId, rfqId]
  );
  const [quotations] = await pool.execute(
    `SELECT q.id, q.supplier_id AS supplierId, s.name AS supplier, q.amount,
      q.delivery_days AS deliveryDays, q.delivery_date AS deliveryDate, q.company AS company, q.quality_score AS qualityScore,
      q.rating_score AS ratingScore, q.notes, q.submitted_at AS submittedAt,
      (f.selected_quotation_id = q.id) AS selected
     FROM quotations q JOIN suppliers s ON s.id = q.supplier_id JOIN rfqs f ON f.id = q.rfq_id
    WHERE q.rfq_id = ? ORDER BY q.amount, q.delivery_days`,
    [rfqId]
  );
  const [activity] = await pool.execute(
    `SELECT a.id, a.action, a.details, a.created_at AS createdAt,
      a.previous_status AS previousStatus, a.new_status AS newStatus,
      COALESCE(u.name, 'System') AS actor
     FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.entity_type = 'rfq' AND a.entity_id = ? ORDER BY a.created_at, a.id`,
    [rfqId]
  );
  return {
    rfq: {
      ...rfq,
      requisitionDisplayReference: requisitionDisplayReference(rfq),
      invitedSuppliers: suppliers.length,
      quotations: quotations.length
    },
    items,
    suppliers,
    quotations,
    activity
  };
}

router.get('/rfqs/:id', allowRoles(...procurement, ...committee), async (req, res, next) => {
  try {
    const detail = await rfqDetail(req.params.id);
    if (!detail) return res.status(404).json({ message: 'RFQ not found.' });
    return res.json(detail);
  } catch (error) { return next(error); }
});

router.patch('/rfqs/:id', allowRoles(...procurement), async (req, res, next) => {
  try {
    const [[rfq]] = await pool.execute("SELECT id, reference, requisition_id AS requisitionId FROM rfqs WHERE id = ? AND status = 'Draft'", [req.params.id]);
    if (!rfq) return res.status(404).json({ message: 'Only a draft RFQ can be edited.' });
    const requisitionId = req.body.requisitionId === undefined ? rfq.requisitionId : Number(req.body.requisitionId);
    if (!Number.isInteger(requisitionId) || requisitionId < 1) return res.status(400).json({ message: 'Choose a valid procurement request.' });
    const [[ready]] = await pool.execute(
      `SELECT id, reference, status, supervisor_id AS supervisorId,
          forwarded_by_supervisor AS forwardedBySupervisor,
          hod_id AS hodId, hod_decision AS hodDecision, hod_destination AS hodDestination
       FROM requisitions WHERE id = ? AND status IN (${PROCUREMENT_READY_STATUSES.map(() => '?').join(',')})`,
      [requisitionId, ...PROCUREMENT_READY_STATUSES]
    );
    if (!ready) return res.status(409).json({ message: 'Choose a request forwarded by a Department Supervisor.' });
    const approvedByHod = ready.hodId != null && ready.hodDecision === 'Approved' && ready.hodDestination === 'Procurement';
    if (ready.supervisorId != null && ready.forwardedBySupervisor == null && !approvedByHod) {
      return res.status(409).json({ message: 'Choose a request approved by the Head of Department for Procurement.' });
    }
    let dueDate = null;
    if (req.body.dueDate !== undefined) {
      try { dueDate = businessDate(req.body.dueDate, 'Quotation due date', { allowPast: false }); }
      catch (error) { return res.status(error.status || 400).json({ message: error.message }); }
    }
    let supplierIds = null;
    if (req.body.supplierIds !== undefined) {
      supplierIds = [...new Set((Array.isArray(req.body.supplierIds) ? req.body.supplierIds : []).map(Number))];
      if (!supplierIds.length || supplierIds.some((id) => !Number.isInteger(id) || id < 1)) {
        return res.status(400).json({ message: 'Select at least one valid supplier.' });
      }
    }
    await pool.execute(
      'UPDATE rfqs SET requisition_id = ?, due_date = ?, instructions = ?, terms = ? WHERE id = ?',
      [
        requisitionId, dueDate,
        req.body.instructions === undefined ? null : text(req.body.instructions, 4000) || null,
        req.body.terms === undefined ? null : text(req.body.terms, 4000) || null,
        rfq.id
      ]
    );
    if (supplierIds) {
      const placeholders = supplierIds.map(() => '?').join(',');
      const [active] = await pool.execute(`SELECT id FROM suppliers WHERE status = 'Active' AND id IN (${placeholders})`, supplierIds);
      if (active.length !== supplierIds.length) return res.status(400).json({ message: 'One or more selected suppliers are unavailable.' });
      await pool.execute('DELETE FROM rfq_suppliers WHERE rfq_id = ?', [rfq.id]);
      for (const supplierId of supplierIds) {
        await pool.execute('INSERT INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)', [rfq.id, supplierId]);
      }
    }
    await writeAudit(pool, req.user.id, 'draft_updated', 'rfq', rfq.id, { reference: rfq.reference });
    return res.json({ message: 'Draft RFQ updated.', id: Number(rfq.id) });
  } catch (error) { return next(error); }
});

router.delete('/rfqs/:id', allowRoles(...procurement), async (req, res, next) => {
  return transaction(async (connection) => {
    const [[rfq]] = await connection.execute("SELECT id, reference FROM rfqs WHERE id = ? AND status = 'Draft' FOR UPDATE", [req.params.id]);
    if (!rfq) throw httpError(404, 'Only a draft RFQ can be deleted.');
    await connection.execute('DELETE FROM rfq_suppliers WHERE rfq_id = ?', [rfq.id]);
    await connection.execute("DELETE FROM audit_logs WHERE entity_type = 'rfq' AND entity_id = ?", [String(rfq.id)]);
    await connection.execute('DELETE FROM rfqs WHERE id = ?', [rfq.id]);
    return { body: { message: `Draft ${rfq.reference} was deleted.` } };
  }, res, next);
});

router.post('/rfqs/:id/shared-link', allowRoles(...procurement), async (req, res, next) => {
  try {
    const rfqId = positiveInt(req.params.id, 0);
    if (!rfqId) return res.status(400).json({ message: 'Invalid RFQ identifier.' });
    const link = await createRfqSharedLink(rfqId);
    await writeAudit(pool, req.user.id, 'shared_link_generated', 'rfq', rfqId);
    return res.json(link);
  } catch (error) { return next(error); }
});

router.post('/rfqs/:id/send', allowRoles(...procurement), async (req, res, next) => {
  try {
    const [[rfq]] = await pool.execute("SELECT id, reference, requisition_id AS requisitionId FROM rfqs WHERE id = ? AND status = 'Draft'", [req.params.id]);
    if (!rfq) return res.status(404).json({ message: 'Only a draft RFQ can be sent.' });
    const [[requisition]] = await pool.execute(
      `SELECT id, reference, requester_id AS requesterId, status,
        supervisor_id AS supervisorId, forwarded_by_supervisor AS forwardedBySupervisor,
        hod_id AS hodId, hod_decision AS hodDecision, hod_destination AS hodDestination
       FROM requisitions WHERE id = ?`, [rfq.requisitionId]
    );
    if (!requisition) return res.status(409).json({ message: 'The related procurement request no longer exists.' });
    const approvedByHod = requisition.hodId != null
      && requisition.hodDecision === 'Approved'
      && requisition.hodDestination === 'Procurement';
    if (requisition.supervisorId != null && requisition.forwardedBySupervisor == null && !approvedByHod) {
      return res.status(409).json({ message: 'This request was not approved by the Head of Department for Procurement.' });
    }
  } catch (error) { return next(error); }

  return transaction(async (connection) => {
    const [[rfq]] = await connection.execute(
      `SELECT id, reference, requisition_id AS requisitionId, idempotency_key AS idempotencyKey,
         sender_name AS senderName, sender_signature AS senderSignature
       FROM rfqs WHERE id = ? AND status = 'Draft' FOR UPDATE`,
      [req.params.id]
    );
    if (!rfq) throw httpError(404, 'Only a draft RFQ can be sent.');
    const [[requisition]] = await connection.execute('SELECT * FROM requisitions WHERE id = ? FOR UPDATE', [rfq.requisitionId]);
    const [suppliers] = await connection.execute(
      `SELECT s.id FROM rfq_suppliers fs JOIN suppliers s ON s.id = fs.supplier_id
       WHERE fs.rfq_id = ? AND s.status = 'Active' ORDER BY s.id`, [rfq.id]
    );
    if (!suppliers.length) throw httpError(400, 'Add at least one active supplier before sending the RFQ.');
    const uploadedSignature = Object.prototype.hasOwnProperty.call(req.body, 'senderSignature')
      ? await normalizeSignature(req.body.senderSignature, 'Sender')
      : null;
    const senderSignature = uploadedSignature || (rfq.senderSignature ? String(rfq.senderSignature) : null);
    if (!senderSignature) {
      throw httpError(400, 'Upload a Procurement signature before sending the RFQ.');
    }
    const senderName = String(req.body.senderName || rfq.senderName || req.user.name || '').trim().slice(0, 150);
    const [[existingDeliveries]] = await connection.execute(
      'SELECT COUNT(*) AS total FROM rfq_email_deliveries WHERE rfq_id = ?', [rfq.id]
    );
    if (!Number(existingDeliveries?.total)) {
      await createRfqEmailDeliveries(connection, {
        rfqId: rfq.id,
        reference: rfq.reference,
        supplierIds: suppliers.map((supplier) => supplier.id)
      });
    }
    await connection.execute(
      `UPDATE rfqs
         SET status = 'Sent', issued_at = UTC_TIMESTAMP(),
           sender_name = ?, sender_signature = ?
       WHERE id = ?`,
      [senderName || null, senderSignature, rfq.id]
    );
    const nextStatus = await markRequisitionInProcurement(connection, requisition, req.user.id, rfq.reference);
    await notifyRoles(connection, ['admin', 'procurement'], 'New request for quotation',
      `${rfq.reference} was issued to ${suppliers.length} suppliers.`, `/rfqs/${rfq.id}`);
    await writeAudit(connection, req.user.id, 'sent', 'rfq', rfq.id,
      { reference: rfq.reference, supplierCount: suppliers.length },
      { previousStatus: 'Draft', newStatus: nextStatus }
    );
    const responseBody = { id: Number(rfq.id), reference: rfq.reference, status: 'Sent' };
    return {
      status: 200,
      body: responseBody,
      afterCommit: async () => {
        responseBody.emailDelivery = await sendRfqDeliveries({ rfqId: rfq.id });
      }
    };
  }, res, next);
});

router.post('/rfqs/:id/close', allowRoles(...procurement), async (req, res, next) => {
  return transaction(async (connection) => {
    const [[rfq]] = await connection.execute(
      "SELECT id, reference, status FROM rfqs WHERE id = ? AND status IN ('Sent','Evaluating') FOR UPDATE",
      [req.params.id]
    );
    if (!rfq) throw httpError(404, 'Only an open RFQ can be closed.');
    await connection.execute("UPDATE rfqs SET status = 'Closed', closed_at = UTC_TIMESTAMP() WHERE id = ?", [rfq.id]);
    await writeAudit(connection, req.user.id, 'closed', 'rfq', rfq.id, { reference: rfq.reference },
      { previousStatus: rfq.status, newStatus: 'Closed' });
    return { body: { message: `${rfq.reference} was closed.`, id: Number(rfq.id) } };
  }, res, next);
});

router.get('/rfqs/:id/quotations', async (req, res, next) => {
  try {
    const [[rfq]] = await pool.execute(
      `SELECT f.id, f.reference, f.status, f.message, f.issued_at AS issuedAt,
        f.due_date AS dueDate, r.id AS requisitionId,
        r.reference AS requisitionReference, r.title,
        r.submitted_at AS submittedAt, r.created_at AS createdAt,
        (SELECT COUNT(*) FROM requisitions rr
          WHERE rr.requester_id = r.requester_id
            AND rr.department_id <=> r.department_id
            AND rr.id <= r.id) AS departmentSequence,
        d.name AS department
       FROM rfqs f
       JOIN requisitions r ON r.id = f.requisition_id
       LEFT JOIN departments d ON d.id = r.department_id
       WHERE f.id = ?`,
      [req.params.id]
    );
    if (!rfq) return res.status(404).json({ message: 'RFQ not found.' });

    const [requestedItems] = await pool.execute(
      `SELECT item_name AS itemName, quantity, unit
       FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [rfq.requisitionId]
    );
    const [quotations] = await pool.execute(
      `SELECT q.id, q.rfq_id AS rfqId, q.supplier_id AS supplierId, s.name AS supplier,
        s.contact_name AS supplierContact, s.email AS supplierEmail, s.phone AS supplierPhone,
        q.amount, q.delivery_days AS deliveryDays, q.delivery_date AS deliveryDate, q.company AS company, q.quality_score AS qualityScore,
        q.rating_score AS ratingScore, q.notes, q.submitted_at AS submittedAt,
        (rf.selected_quotation_id = q.id) AS selected
       FROM quotations q JOIN suppliers s ON s.id = q.supplier_id
       JOIN rfqs rf ON rf.id = q.rfq_id WHERE q.rfq_id = ? ORDER BY q.amount, q.delivery_days`,
      [req.params.id]
    );
    let items = [];
    if (quotations.length) {
      const [rows] = await pool.execute(
        `SELECT qi.quotation_id AS quotationId, qi.item_name AS itemName, qi.description,
           qi.quantity, qi.unit, qi.unit_price AS unitPrice, qi.line_total AS lineTotal, qi.comment
         FROM quotation_items qi JOIN quotations q ON q.id = qi.quotation_id
         WHERE q.rfq_id = ? ORDER BY qi.quotation_id, qi.id`,
        [req.params.id]
      );
      items = rows.map((item) => ({
        ...item,
        unitPrice: Number(item.unitPrice) || 0,
        lineTotal: Number(item.lineTotal) || 0
      }));
    }
    return res.json({
      rfq: {
        ...rfq,
        requisitionDisplayReference: requisitionDisplayReference(rfq),
        requestedItems: requestedItems.map((item) => ({
          ...item,
          quantity: Number(item.quantity) || 0
        }))
      },
      quotations: quotations.map((quote) => ({
        ...quote,
        items: items.filter((item) => item.quotationId === quote.id)
      }))
    });
  } catch (error) { return next(error); }
});

router.post('/rfqs/:id/quotations', allowRoles(...committee, ...procurement), (_req, res) =>
  res.status(403).json({ message: 'Only invited suppliers can submit quotations through their RFQ link.' })
);

router.post('/rfqs/:id/award', allowRoles(...committee), async (req, res, next) => {
  const quotationId = Number(req.body.quotationId);
  if (!Number.isInteger(quotationId)) return res.status(400).json({ message: 'Choose a quotation to award.' });
  return transaction(async (connection) => {
    const [[quote]] = await connection.execute(
      `SELECT q.id, q.rfq_id, q.supplier_id, rf.reference
       FROM quotations q JOIN rfqs rf ON rf.id = q.rfq_id
       WHERE q.id = ? AND q.rfq_id = ? AND rf.status IN ('Sent', 'Evaluating') FOR UPDATE`,
      [quotationId, req.params.id]
    );
    if (!quote) {
      const error = new Error('The quotation is not available for this RFQ.');
      error.status = 404;
      throw error;
    }
    await connection.execute("UPDATE rfqs SET selected_quotation_id = ?, status = 'Awarded', closed_at = UTC_TIMESTAMP() WHERE id = ?", [quotationId, req.params.id]);
    await writeAudit(
      connection, req.user.id, 'awarded', 'rfq', req.params.id,
      { quotationId }, { previousStatus: 'Evaluating', newStatus: 'Awarded' }
    );
    await notifyRoles(connection, ['admin', 'procurement'], 'Quotation evaluation complete', `${quote.reference} has a recommended supplier and is ready for purchase order creation.`, `/rfqs/${req.params.id}`);
    return { body: { message: 'Supplier selected. Procurement can now prepare the purchase order.' } };
  }, res, next);
});

router.get('/purchase-orders', async (req, res, next) => {
  try {
    const columns = { created: 'p.created_at', approved: 'p.approved_at', delivery: 'p.delivery_date' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, columns, params);
    const [orders] = await pool.query(
      `SELECT p.id, p.reference, p.type, p.status,
        (SELECT pr.status FROM payment_requests pr
          WHERE pr.purchase_order_id = p.id ORDER BY pr.id DESC LIMIT 1) AS paymentStatus,
        p.supplier_pricing_status AS supplierPricingStatus,
        p.delivery_date AS deliveryDate,
        p.supplier_contact AS supplierContact, p.supplier_address AS supplierAddress,
        p.subtotal, p.vat_rate AS vatRate, p.vat_amount AS vatAmount,
        p.amount_in_words AS amountInWords, p.total,
        p.approved_at AS approvedAt, p.created_at AS createdAt, p.updated_at AS updatedAt,
        p.supplier_id AS supplierId,
        s.name AS supplier, r.reference AS requisition, r.id AS requisitionId,
        ${REQUISITION_DISPLAY_SQL},
        f.reference AS rfq, f.id AS rfqId,
        (SELECT cr.recommended_supplier_id FROM rfq_committee_reviews cr
          WHERE cr.rfq_id = f.id AND cr.recommended_supplier_id IS NOT NULL
          ORDER BY cr.id DESC LIMIT 1) AS recommendedSupplierId,
        (SELECT rs.name FROM rfq_committee_reviews cr
          JOIN suppliers rs ON rs.id = cr.recommended_supplier_id
          WHERE cr.rfq_id = f.id ORDER BY cr.id DESC LIMIT 1) AS recommendedSupplier,
        (SELECT GROUP_CONCAT(CONCAT(poi.item_name, ' × ', poi.quantity, ' @ ', FORMAT(poi.unit_price, 2)) SEPARATOR ', ')
         FROM purchase_order_items poi WHERE poi.purchase_order_id = p.id) AS items
       FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
       JOIN rfqs f ON f.id = p.rfq_id JOIN requisitions r ON r.id = f.requisition_id
       WHERE 1 = 1 ${clause}
       ORDER BY p.created_at DESC`,
      params
    );
    const approvals = new Map();
    if (orders.length) {
      const placeholders = orders.map(() => '?').join(',');
      const [rows] = await pool.query(
        `SELECT a.purchase_order_id AS purchaseOrderId, a.id, a.status,
           a.sent_at AS sentAt, a.decided_at AS decidedAt,
           a.decision_comment AS decisionComment, a.recipient_name AS recipientName,
           a.sender_name AS senderName
          FROM purchase_order_approval_requests a
          JOIN (SELECT purchase_order_id, MAX(id) AS id
                  FROM purchase_order_approval_requests GROUP BY purchase_order_id) latest
            ON latest.id = a.id
         WHERE a.purchase_order_id IN (${placeholders})`,
        orders.map((order) => order.id)
      );
      for (const row of rows) approvals.set(Number(row.purchaseOrderId), row);
    }
    return res.json({
      purchaseOrders: orders.map((order) => ({
        ...order,
        requisitionDisplayReference: requisitionDisplayReference(order),
        approval: approvals.get(Number(order.id)) || null
      }))
    });
  } catch (error) { return next(error); }
});

router.post('/purchase-orders', allowRoles(...procurement), async (req, res, next) => {
  const rfqId = Number(req.body.rfqId);
  if (!Number.isInteger(rfqId)) return res.status(400).json({ message: 'Choose an awarded RFQ.' });
  let attachments;
  try {
    attachments = parsePurchaseOrderAttachments(req.body.attachments);
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  // Procurement may create the PO directly from its committee-recommended
  // supplier. Without an explicit supplier the awarded quotation stays authoritative.
  const supplierId = req.body.supplierId === undefined || req.body.supplierId === null || req.body.supplierId === ''
    ? null
    : Number(req.body.supplierId);
  if (supplierId !== null && !Number.isInteger(supplierId)) {
    return res.status(400).json({ message: 'Choose a valid recommended supplier.' });
  }
  const type = text(req.body.type, 50) || 'Standard';
  let deliveryDate;
  let preparedSignature = null;
  let approvedSignature = null;
  try {
    deliveryDate = businessDate(req.body.deliveryDate, 'Delivery date', { allowPast: false });
    preparedSignature = await normalizeSignature(req.body.preparedBySignature, 'Prepared by');
    approvedSignature = await normalizeSignature(req.body.approvedBySignature, 'Approved by');
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  return transaction(async (connection) => {
    // The Prepared by line carries the Procurement officer's saved profile
    // signature, so nothing has to be uploaded on the form.
    if (!preparedSignature) {
      const [[profile]] = await connection.execute('SELECT signature FROM users WHERE id = ? LIMIT 1', [req.user.id]);
      preparedSignature = profile?.signature || null;
    }
    if (supplierId !== null) {
      const [[recommendation]] = await connection.execute(
        'SELECT id FROM rfq_committee_reviews WHERE rfq_id = ? AND recommended_supplier_id = ? LIMIT 1',
        [rfqId, supplierId]
      );
      if (!recommendation) {
        throw httpError(409, 'That supplier is not Procurement’s recommendation for this RFQ.');
      }
      // The recommendation only becomes a purchase order once at least 3
      // committee members have voted YES (Accepted), or the RFQ was already awarded.
      const [[awardedToSupplier]] = await connection.execute(
        `SELECT f.id FROM rfqs f
           JOIN quotations q ON q.id = f.selected_quotation_id
          WHERE f.id = ? AND f.status = 'Awarded' AND q.supplier_id = ? LIMIT 1`,
        [rfqId, supplierId]
      );
      if (!awardedToSupplier) {
        const tally = await committeeTally(connection, rfqId);
        if (!tally.approved) {
          throw httpError(409, `At least 3 Procurement Committee members must vote YES before a PO can be created (${tally.accepted} of ${tally.total} voted YES so far).`);
        }
      }
    }
    const rfq = await loadAwardedRfq(connection, rfqId, supplierId);
    if (!rfq) {
      throw httpError(409, supplierId !== null
        ? 'The recommended supplier has no quotation for this RFQ.'
        : 'Only an awarded RFQ can be converted to a purchase order.');
    }
    if (supplierId !== null) {
      await connection.execute(
        "UPDATE rfqs SET selected_quotation_id = ?, status = 'Awarded' WHERE id = ?",
        [rfq.selected_quotation_id, rfqId]
      );
    }
    const created = await buildPurchaseOrder(connection, {
      rfq, type, deliveryDate, preparedSignature, approvedSignature, userId: req.user.id
    });
    for (const attachment of attachments) {
      await connection.execute(
        `INSERT INTO purchase_order_attachments
           (purchase_order_id, uploader_id, file_name, mime_type, file_size, file_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [created.id, req.user.id, attachment.fileName, attachment.mimeType, attachment.fileData.length, attachment.fileData]
      );
    }
    return {
      status: 201,
      body: {
        id: created.id,
        reference: created.reference,
        type,
        subtotal: created.totals.subtotal,
        vatRate: created.totals.vatRate,
        vatAmount: created.totals.vatAmount,
        total: created.totals.total,
        amountInWords: created.totals.amountInWords,
        supplierPricingStatus: 'Required',
        message: 'Purchase order saved. Select Suppliers to request pricing before internal approval.'
      }
    };
  }, res, next);
});

// Heads of Department (Approvers) and Procurement Committee members may be
// chosen to approve a purchase order. Procurement prepares the document and is
// intentionally not in this list.
router.get('/purchase-orders/approvers', allowRoles(...procurement), async (req, res, next) => {
  try {
    // Heads of Department first; "Other user" then offers the Procurement
    // Committee members who have an account to sign in with.
    const [users] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.role, u.active, d.name AS department
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.active = TRUE AND ${HOD_ROLE_SQL} AND u.id <> ?
        ORDER BY u.name, u.id`,
      [req.user.id]
    );
    // Every member registered on the Procurement Committee page is selectable,
    // with or without a staff account: the approval link is emailed to them.
    const [members] = await pool.execute(
      `SELECT cm.id AS committeeMemberId, CONCAT(cm.first_name, ' ', cm.last_name) AS name,
              cm.email, cm.phone,
              (SELECT u.id FROM users u WHERE LOWER(u.email) = LOWER(cm.email) AND u.active = TRUE LIMIT 1) AS userId
         FROM procurement_committee_members cm
        ORDER BY cm.first_name, cm.last_name, cm.id`
    );
    const others = members
      .filter((member) => Number(member.userId) !== Number(req.user.id))
      .map((member) => ({
        id: `committee:${member.committeeMemberId}`,
        committeeMemberId: Number(member.committeeMemberId),
        userId: member.userId ? Number(member.userId) : null,
        kind: 'committee',
        name: member.name,
        email: member.email,
        role: 'committee',
        roleLabel: 'Procurement Committee member'
      }));
    return res.json({ users, others });
  } catch (error) { return next(error); }
});

router.post('/purchase-orders/:id/send-for-approval', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  const recipientId = Number(req.body.recipientId);
  const committeeMemberId = Number(req.body.committeeMemberId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid purchase order identifier.' });
  if ((!Number.isInteger(recipientId) || recipientId < 1) && (!Number.isInteger(committeeMemberId) || committeeMemberId < 1)) {
    return res.status(400).json({ message: 'Choose a Head of Department or a Procurement Committee member.' });
  }
  const message = text(req.body.message, 1000);

  return transaction(async (connection) => {
    const [[order]] = await connection.execute(
      `SELECT p.id, p.reference, COALESCE(pricing.total, p.total) AS total, p.status,
         p.supplier_pricing_status AS supplierPricingStatus,
         p.delivery_date AS deliveryDate,
         COALESCE(pricing.supplier_name, s.name) AS supplier
        FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN purchase_order_pricing_requests req
          ON req.purchase_order_id = p.id AND req.status = 'Awarded'
        LEFT JOIN purchase_order_pricing_responses pricing
          ON pricing.id = req.awarded_response_id
       WHERE p.id = ? FOR UPDATE`,
      [id]
    );
    if (!order) throw httpError(404, 'Purchase order not found.');
    if (order.status !== 'Pending approval') {
      throw httpError(409, 'Only a pending purchase order can be sent for review.');
    }

    let recipient;
    if (committeeMemberId > 0) {
      const [[member]] = await connection.execute(
        `SELECT cm.id, CONCAT(cm.first_name, ' ', cm.last_name) AS name, cm.email,
                (SELECT u.id FROM users u WHERE LOWER(u.email) = LOWER(cm.email) AND u.active = TRUE LIMIT 1) AS userId
           FROM procurement_committee_members cm WHERE cm.id = ? LIMIT 1`,
        [committeeMemberId]
      );
      if (!member) throw httpError(400, 'Choose a member registered on the Procurement Committee page.');
      recipient = { id: member.userId ? Number(member.userId) : null, name: member.name, email: member.email, role: 'committee' };
    } else {
      const [[user]] = await connection.execute(
        `SELECT u.id, u.name, u.email, u.role, u.active FROM users u
          WHERE u.id = ? AND u.active = TRUE AND ${APPROVER_ROLE_SQL}`,
        [recipientId]
      );
      if (!user) throw httpError(400, 'Choose an active Head of Department or Procurement Committee member.');
      recipient = user;
    }
    if (recipient.id && Number(recipient.id) === Number(req.user.id)) {
      throw httpError(400, 'Choose another authorized user; you cannot review a purchase order you prepared.');
    }
    if (!validEmail(recipient.email)) {
      throw httpError(400, 'The chosen reviewer has no valid email address to receive the approval link.');
    }

    const [previous] = await connection.execute(
      `SELECT id, recipient_email AS recipientEmail, status
         FROM purchase_order_approval_requests
        WHERE purchase_order_id = ? AND status = 'Pending'`,
      [id]
    );
    for (const row of previous) {
      await connection.execute(
        "UPDATE purchase_order_approval_requests SET status = 'Superseded' WHERE id = ? AND status = 'Pending'",
        [row.id]
      );
      await writeAudit(
        connection, req.user.id, 'approval_link_superseded', 'purchase_order', id,
        { approvalRequestId: row.id, previousRecipient: row.recipientEmail, reference: order.reference }
      );
    }

    const sender = {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email
    };
    const rawToken = createPurchaseOrderApprovalToken();
    const sentAt = new Date();
    const expiresAt = addHours(sentAt, approvalLinkHours());
    const [inserted] = await connection.execute(
      `INSERT INTO purchase_order_approval_requests
        (purchase_order_id, po_reference, total, sender_user_id, sender_name, sender_email,
         recipient_user_id, recipient_name, recipient_email, recipient_role,
         token_hash, status, message, sent_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
      [id, order.reference, order.total, sender.id, sender.name, sender.email,
        recipient.id || null, recipient.name, recipient.email, recipient.role,
        hashPurchaseOrderApprovalToken(rawToken), message || null,
        addHours(sentAt, 0), expiresAt]
    );

    await writeAudit(
      connection, sender.id, 'sent_for_approval', 'purchase_order', id,
      {
        reference: order.reference,
        approvalRequestId: Number(inserted.insertId),
        recipientUserId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        recipientRole: recipient.role,
        message: message || null,
        expiresAt,
        tokenHashPrefix: hashPurchaseOrderApprovalToken(rawToken).slice(0, 8)
      },
      { previousStatus: 'Pending approval', newStatus: 'Pending approval' }
    );
    if (recipient.id) {
      // A Head of Department decides from the PO Approvals page of their
      // portal; anyone else uses the secure link from the email.
      const inPortal = recipient.role === 'approver';
      await createNotification(
        connection, recipient.id, 'Purchase order awaiting your approval',
        `${order.reference} was sent to you for approval by ${sender.name}. ${inPortal
          ? 'Open PO Approvals to approve or reject it.'
          : 'Open the secure link in your email to approve or reject it.'}`,
        inPortal
          ? `#/hod/PO%20Approvals?approval=${Number(inserted.insertId)}`
          : `/po-approval/${encodeURIComponent(rawToken)}`
      );
    }


    const approvalRow = {
      id: Number(inserted.insertId),
      purchaseOrderId: id,
      status: 'Pending',
      message,
      sentAt: addHours(sentAt, 0),
      expiresAt,
      viewedAt: null,
      decidedAt: null,
      decisionComment: null,
      senderUserId: sender.id,
      senderName: sender.name,
      senderEmail: sender.email,
      recipientUserId: recipient.id || null,
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      recipientRole: recipient.role
    };
    const body = {
      message: 'Sent for approval.',
      approval: await approvalView(connection, approvalRow),
      emailDelivery: null
    };
    return {
      body,
      afterCommit: async () => {
        const delivery = await sendEmail(buildPurchaseOrderReviewEmail({
          recipientName: recipient.name,
          recipientEmail: recipient.email,
          reference: order.reference,
          supplier: order.supplier,
          deliveryDate: emailDate(order.deliveryDate),
          message,
          rawToken
        }));
        body.emailDelivery = delivery;
        body.message = emailFailureMessage(delivery, 'Sent for approval.');
        await recordEmailOutcome(sender.id, id, 'review_email_sent', delivery, {
          approvalRequestId: Number(inserted.insertId), to: recipient.email, reference: order.reference
        });
      }
    };
  }, res, next);
});

router.patch('/purchase-orders/:id/approvals/:approvalId/revoke', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  const approvalId = Number(req.params.approvalId);
  if (!Number.isInteger(id) || id < 1 || !Number.isInteger(approvalId) || approvalId < 1) {
    return res.status(400).json({ message: 'Invalid approval request identifier.' });
  }
  return transaction(async (connection) => {
    const [[approval]] = await connection.execute(
      `SELECT a.*, p.reference AS poReference
         FROM purchase_order_approval_requests a
         JOIN purchase_orders p ON p.id = a.purchase_order_id
        WHERE a.id = ? AND a.purchase_order_id = ? FOR UPDATE`,
      [approvalId, id]
    );
    if (!approval) throw httpError(404, 'Approval request not found.');
    if (approval.status !== 'Pending') throw httpError(409, 'Only a pending approval link can be revoked.');
    if (req.user.role !== 'admin' && Number(approval.sender_user_id) !== Number(req.user.id)) {
      throw httpError(403, 'Only the sender or an Administrator can revoke this link.');
    }
    await connection.execute(
      "UPDATE purchase_order_approval_requests SET status = 'Revoked' WHERE id = ?",
      [approvalId]
    );
    await writeAudit(
      connection, req.user.id, 'approval_link_revoked', 'purchase_order', id,
      { approvalRequestId: approvalId, reference: approval.poReference, recipientEmail: approval.recipient_email },
      { previousStatus: 'Pending approval', newStatus: 'Pending approval' }
    );
    if (approval.recipient_user_id) {
      await createNotification(
        connection, approval.recipient_user_id, 'Purchase order review link revoked',
        `The review link for ${approval.poReference} was revoked by ${req.user.name}.`,
        `/purchase-orders/${id}`
      );
    }
    return { body: { message: 'Approval link revoked. The purchase order remains pending approval.' } };
  }, res, next);
});

router.get('/purchase-orders/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid purchase order identifier.' });
  try {
    const purchaseOrder = await loadPurchaseOrder(pool, id);
    return res.json({ purchaseOrder, ...purchaseOrder });
  } catch (error) { return next(error); }
});

// Procurement may correct a pending document, but approval locks it forever.
// All monetary fields are recalculated here; client-supplied totals are ignored.
router.patch('/purchase-orders/:id', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid purchase order identifier.' });
  if (Object.prototype.hasOwnProperty.call(req.body, 'items')) {
    return res.status(400).json({ message: 'Purchase order items and supplier prices cannot be edited.' });
  }
  let deliveryDate;
  try {
    if (req.body.deliveryDate !== undefined && req.body.deliveryDate !== null && req.body.deliveryDate !== '') {
      deliveryDate = businessDate(req.body.deliveryDate, 'Delivery date', { allowPast: false });
    }
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  return transaction(async (connection) => {
    const [[order]] = await connection.execute(
      `SELECT id, reference, type, status,
         supplier_pricing_status AS supplierPricingStatus,
         supplier_contact AS supplierContact, supplier_address AS supplierAddress
        FROM purchase_orders WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (!order) throw httpError(404, 'Purchase order not found.');
    if (order.status !== 'Pending approval') {
      throw httpError(409, 'Only a purchase order pending approval can be edited.');
    }
    if (['Collecting', 'Awarded'].includes(order.supplierPricingStatus)) {
      throw httpError(409, 'A Purchase Order cannot be edited after Supplier pricing has started.');
    }

    const [currentRows] = await connection.execute(
      `SELECT id, item_name AS itemName, description, quantity, unit, unit_price AS unitPrice
       FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`,
      [id]
    );
    const finalLines = currentRows.map((row) => ({
      id: Number(row.id),
      itemName: row.itemName,
      description: row.description,
      quantity: Number(row.quantity),
      unit: row.unit || 'unit',
      unitPrice: Number(row.unitPrice)
    }));
    if (!finalLines.length) throw httpError(400, 'Add at least one item to the purchase order.');

    const settings = await getSettings();
    const totals = calculatePurchaseTotals(finalLines, configuredVatRate(settings));
    const type = req.body.type === undefined ? order.type : (text(req.body.type, 50) || 'Standard');
    const supplierContact = req.body.supplierContact === undefined
      ? order.supplierContact : (text(req.body.supplierContact, 150) || null);
    const supplierAddress = req.body.supplierAddress === undefined
      ? order.supplierAddress : (text(req.body.supplierAddress, 255) || null);

    await connection.execute(
      `UPDATE purchase_orders
          SET type = ?, supplier_contact = ?, supplier_address = ?,
            subtotal = ?, vat_rate = ?, vat_amount = ?, amount_in_words = ?, total = ?,
            delivery_date = COALESCE(?, delivery_date)
        WHERE id = ? AND status = 'Pending approval'`,
      [type, supplierContact, supplierAddress, totals.subtotal, totals.vatRate,
        totals.vatAmount, totals.amountInWords, totals.total, deliveryDate || null, id]
    );

    await writeAudit(
      connection, req.user.id, 'updated', 'purchase_order', id,
      { reference: order.reference, subtotal: totals.subtotal, vatAmount: totals.vatAmount, total: totals.total }
    );
    const purchaseOrder = await loadPurchaseOrder(connection, id);
    return { body: { message: 'Purchase order updated.', purchaseOrder, ...purchaseOrder } };
  }, res, next);
});

// Signature images belong to the official document, not to the financial
// editing flow. Procurement signs the prepared block; approvers sign the
// approved block; administrators may complete either one.
router.patch('/purchase-orders/:id/signatures', allowRoles('admin', 'procurement'), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid purchase order identifier.' });
  const updates = {};
  try {
    if (Object.prototype.hasOwnProperty.call(req.body, 'preparedBySignature')) {
      if (!procurement.includes(req.user.role)) {
        return res.status(403).json({ message: 'Only Procurement may upload the prepared-by signature.' });
      }
      updates.prepared_signature = await normalizeSignature(req.body.preparedBySignature, 'Prepared by');
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'approvedBySignature')) {
      if (!purchaseOrderDecisionRoles.includes(req.user.role)) {
        return res.status(403).json({ message: 'Only an Administrator may upload the approved-by signature.' });
      }
      updates.approved_signature = await normalizeSignature(req.body.approvedBySignature, 'Approved by');
    }
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  const columns = Object.keys(updates);
  if (!columns.length) {
    return res.status(400).json({ message: 'Choose a signature image to upload.' });
  }
  try {
    const [[order]] = await pool.execute('SELECT reference FROM purchase_orders WHERE id = ?', [id]);
    if (!order) return res.status(404).json({ message: 'Purchase order not found.' });
    await pool.execute(
      `UPDATE purchase_orders SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
      [...columns.map((column) => updates[column]), id]
    );
    await writeAudit(pool, req.user.id, 'signature_uploaded', 'purchase_order', id, {
      reference: order.reference,
      signatures: columns.map((column) => (column === 'prepared_signature' ? 'preparedBy' : 'approvedBy'))
    });
    const purchaseOrder = await loadPurchaseOrder(pool, id);
    return res.json({ message: 'Signature saved.', purchaseOrder, ...purchaseOrder });
  } catch (error) { return next(error); }
});

router.patch('/purchase-orders/:id/decision', allowRoles(...purchaseOrderDecisionRoles), async (req, res, next) => {
  const decision = req.body.decision;
  const id = Number(req.params.id);
  if (!['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ message: 'Decision must be Approved or Rejected.' });
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid purchase order identifier.' });
  return transaction(async (connection) => {
    const [[approval]] = await connection.execute(
      `SELECT * FROM purchase_order_approval_requests
        WHERE purchase_order_id = ?
        ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (approval) {
      await expireApprovalIfNeeded(connection, approval);
      if (approval.status === 'Pending') {
        assertApprovalLinkUsable(approval);
        assertApprovalRecipient(req.user, approval);
      } else if (['Revoked', 'Expired', 'Superseded'].includes(approval.status)) {
        throw httpError(409, 'The last review link is no longer active. Send a new link before recording a decision.');
      }
    }
    const { order } = await recordPurchaseOrderDecision(connection, {
      id,
      approval: approval || null,
      decision,
      comment: req.body.comment,
      actorId: req.user.id
    });
    const body = {
      message: `Purchase order ${decision.toLowerCase()}.`,
      reference: order.reference,
      emailDelivery: null
    };
    return {
      body,
      afterCommit: approval ? async () => {
        body.emailDelivery = await notifySenderOfDecision(
          req.user.id, approval, decision, text(req.body.comment, 2000)
        );
        body.message = emailFailureMessage(body.emailDelivery, body.message, 'decision');
      } : undefined
    };
  }, res, next);
});

router.post('/goods-receipts', allowRoles(...stores), async (req, res, next) => {
  const itemId = Number(req.body.itemId);
  const quantity = Number(req.body.quantity);
  const purchaseOrderId = req.body.purchaseOrderId ? Number(req.body.purchaseOrderId) : null;
  const source = String(req.body.source || '').trim();
  if (!Number.isInteger(itemId) || !Number.isInteger(quantity) || quantity < 1 || !source ||
      (purchaseOrderId !== null && !Number.isInteger(purchaseOrderId))) {
    return res.status(400).json({ message: 'Choose an item, quantity, and source. Purchase order is optional for direct receipts.' });
  }
  const expectedAt = toUtcDateTime(req.body.expectedAt);
  if (req.body.expectedAt && !expectedAt) {
    return res.status(400).json({ message: 'Expected delivery time must be a valid ISO date or datetime.' });
  }
  return transaction(async (connection) => {
    if (purchaseOrderId) {
      const [[order]] = await connection.execute(
        "SELECT id, reference FROM purchase_orders WHERE id = ? AND status IN ('Approved', 'Partially received') FOR UPDATE",
        [purchaseOrderId]
      );
      if (!order) {
        const error = new Error('Goods can only be received against an approved purchase order.');
        error.status = 409;
        throw error;
      }
      const [orderLines] = await connection.execute(
        'SELECT item_name, quantity FROM purchase_order_items WHERE purchase_order_id = ?',
        [purchaseOrderId]
      );
      const [[catalogItem]] = await connection.execute('SELECT name FROM items WHERE id = ?', [itemId]);
      const matchingLines = orderLines.filter((line) => line.item_name.toLowerCase() === String(catalogItem?.name || '').toLowerCase());
      const expectedQuantity = matchingLines.reduce((sum, line) => sum + line.quantity, 0);
      const [[received]] = await connection.execute(
        `SELECT COALESCE(SUM(gri.quantity), 0) AS quantity
         FROM goods_receipt_items gri JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
         WHERE gr.purchase_order_id = ? AND gri.item_id = ?`,
        [purchaseOrderId, itemId]
      );
      if (!expectedQuantity || received.quantity + quantity > expectedQuantity) {
        const error = new Error('The received item or quantity does not match the outstanding purchase order.');
        error.status = 409;
        throw error;
      }
      if (req.body.isFinal === true) {
        const expectedByName = new Map();
        for (const line of orderLines) {
          const itemName = line.item_name.toLowerCase();
          expectedByName.set(itemName, (expectedByName.get(itemName) || 0) + line.quantity);
        }
        for (const [itemName, expected] of expectedByName) {
          const [[catalogLine]] = await connection.execute('SELECT id, name FROM items WHERE LOWER(name) = ? LIMIT 1', [itemName]);
          if (!catalogLine) {
            const error = new Error(`Add "${itemName}" to the inventory catalogue before finalizing this receipt.`);
            error.status = 409;
            throw error;
          }
          const [[lineReceived]] = await connection.execute(
            `SELECT COALESCE(SUM(gri.quantity), 0) AS quantity
             FROM goods_receipt_items gri JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
             WHERE gr.purchase_order_id = ? AND gri.item_id = ?`,
            [purchaseOrderId, catalogLine.id]
          );
          const addThisDelivery = catalogLine.id === itemId ? quantity : 0;
          if (lineReceived.quantity + addThisDelivery < expected) {
            const error = new Error(`There are still ${expected - lineReceived.quantity - addThisDelivery} units of "${catalogLine.name}" outstanding.`);
            error.status = 409;
            throw error;
          }
        }
      }
    }
    const [[item]] = await connection.execute('SELECT id, name, quantity FROM items WHERE id = ? FOR UPDATE', [itemId]);
    if (!item) {
      const error = new Error('Inventory item not found.');
      error.status = 404;
      throw error;
    }
    const grnReference = await configuredReference('goods_receipt_prefix', 'GRN');
    const [receipt] = await connection.execute(
      'INSERT INTO goods_receipts (reference, purchase_order_id, source, received_by, expected_at) VALUES (?, ?, ?, ?, ?)',
      [grnReference, purchaseOrderId, source, req.user.id, expectedAt]
    );
    const balance = item.quantity + quantity;
    await connection.execute('INSERT INTO goods_receipt_items (goods_receipt_id, item_id, quantity) VALUES (?, ?, ?)', [receipt.insertId, itemId, quantity]);
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [balance, itemId]);
    await connection.execute(
      "INSERT INTO inventory_movements (item_id, user_id, movement_type, direction, quantity, reference_no, source, balance_after, movement_at) VALUES (?, ?, 'Receipt', 'In', ?, ?, ?, ?, UTC_TIMESTAMP())",
      [itemId, req.user.id, quantity, grnReference, grnReference, balance]
    );
    if (purchaseOrderId) {
      await connection.execute(
        'UPDATE purchase_orders SET status = ? WHERE id = ?',
        [req.body.isFinal === true ? 'Received' : 'Partially received', purchaseOrderId]
      );
    }
    await writeAudit(
      connection, req.user.id, 'received', 'goods_receipt', receipt.insertId,
      { reference: grnReference, itemId, quantity }, { newStatus: 'Received' }
    );
    await notifyRoles(connection, ['admin', 'procurement'], 'Goods received', `${grnReference}: ${quantity} units were added to stock.`, `/inventory/movements`);
    const [stockkeepers] = await connection.execute(
      "SELECT id FROM users WHERE role = 'storekeeper' AND active = TRUE"
    );
    for (const stockkeeper of stockkeepers) {
      await createNotification(
        connection, stockkeeper.id, 'Stock received',
        `${quantity} ${item.name || 'units'} were added · ${grnReference}.`,
        `#/stockkeeper/Bin%20Card?item=${itemId}`, 'stock_in'
      );
    }
    return { status: 201, body: { id: receipt.insertId, reference: grnReference, balance, message: 'Goods receipt recorded and stock updated.' } };
  }, res, next);
});

function composedSupplierAddress(row) {
  if (row?.supplierAddress) return String(row.supplierAddress);
  if (row?.poSupplierAddress) return String(row.poSupplierAddress);
  return [row?.city, row?.district, row?.sector, row?.cell].filter(Boolean).join(', ');
}

// Procurement's Allow/Deny gate for the GRN workspace. A denied order is hidden
// from sent suppliers; only an allowed order can produce a Good Received Note.
router.post('/goods-receipts/supplier-decision', allowRoles(...stores), async (req, res, next) => {
  const purchaseOrderId = Number(req.body.purchaseOrderId);
  const decision = String(req.body.decision || '').trim();
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1 ||
      !['Allowed', 'Denied'].includes(decision)) {
    return res.status(400).json({ message: 'Choose a sent purchase order and an Allow or Deny decision.' });
  }
  const reason = text(req.body.reason, 2000);

  return transaction(async (connection) => {
    const [[order]] = await connection.execute(
      `SELECT p.id, p.reference, s.name AS supplierName
         FROM purchase_orders p LEFT JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.id = ?`,
      [purchaseOrderId]
    );
    if (!order) throw httpError(404, 'Purchase order not found.');
    const [[queued]] = await connection.execute(
      'SELECT COUNT(*) AS total FROM purchase_order_delivery_items WHERE purchase_order_id = ?',
      [purchaseOrderId]
    );
    if (!Number(queued.total)) {
      throw httpError(409, 'This purchase order has not been sent to a supplier yet.');
    }

    await connection.execute(
      `INSERT INTO grn_supplier_decisions
         (purchase_order_id, status, reason, decided_by, decided_by_name)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status), reason = VALUES(reason),
         decided_by = VALUES(decided_by), decided_by_name = VALUES(decided_by_name)`,
      [purchaseOrderId, decision, decision === 'Denied' ? reason || null : null,
        req.user.id, req.user.name || null]
    );
    await writeAudit(
      connection, req.user.id,
      decision === 'Allowed' ? 'grn_supplier_allowed' : 'grn_supplier_denied',
      'purchase_order', purchaseOrderId,
      {
        reference: order.reference, supplier: order.supplierName || null,
        decision, reason: decision === 'Denied' ? reason || null : null
      },
      { newStatus: decision }
    );
    await notifyRoles(
      connection, ['admin', 'procurement', 'storekeeper'], `Supplier ${decision.toLowerCase()} for a Good Received Note`,
      `${order.reference} (${order.supplierName || 'supplier'}) was ${decision.toLowerCase()} for GRN creation.`,
      '/goods-receipts', 'grn_supplier_decision'
    );

    return {
      status: 200,
      body: {
        purchaseOrderId,
        decision,
        message: decision === 'Allowed'
          ? 'Supplier allowed. You can now create a Good Received Note.'
          : 'Supplier denied. This purchase order was removed from the GRN workspace.'
      }
    };
  }, res, next);
});

const FINANCE_DOC_MIME_TYPES = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream'
]);

function parseFinanceDocument(input) {
  if (!input) return null;
  const fileName = String(input.fileName || input.name || '').trim().slice(0, 255);
  const mimeType = String(input.mimeType || input.type || '').trim().toLowerCase().slice(0, 150);
  const encoded = String(input.data || '').replace(/^data:[^,]*;base64,/, '');
  if (!fileName || !encoded) return null;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(encoded)) throw new Error('Attached document is not valid.');
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) throw new Error('Attached document must be smaller than 5 MB.');
  return { fileName, mimeType: FINANCE_DOC_MIME_TYPES.has(mimeType) ? mimeType : 'application/octet-stream', buffer };
}

// Purchase orders become visible to the GRN workspace at the moment they are
async function financePackageForPurchaseOrder(connection, purchaseOrderId) {
  const [[po]] = await connection.execute(
    `SELECT po.id, po.reference, po.rfq_id AS rfqId, po.quotation_id AS quotationId,
        po.supplier_id AS supplierId, po.total, po.delivery_date AS deliveryDate,
        s.name AS supplierName, r.id AS requisitionId, r.reference AS requisitionReference,
        r.department_id AS departmentId, r.requester_id AS requesterId, r.justification AS purpose,
        d.name AS departmentName
       FROM purchase_orders po
       LEFT JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN rfqs rfq ON rfq.id = po.rfq_id
       LEFT JOIN requisitions r ON r.id = rfq.requisition_id
       LEFT JOIN departments d ON d.id = r.department_id
      WHERE po.id = ? LIMIT 1`,
    [purchaseOrderId]
  );
  if (!po) return null;
  const [[grn]] = await connection.execute(
    `SELECT id, reference FROM goods_receipts WHERE purchase_order_id = ? ORDER BY id DESC LIMIT 1`,
    [purchaseOrderId]
  );
  const [[delivery]] = await connection.execute(
    `SELECT id FROM purchase_order_delivery_items WHERE purchase_order_id = ? LIMIT 1`,
    [purchaseOrderId]
  );
  const [[quoteCount]] = await connection.execute(
    `SELECT COUNT(*) AS count FROM quotations WHERE rfq_id = ?`,
    [po.rfqId]
  );
  const [paymentRequests] = await connection.execute(
    `SELECT id, reference, status, finance_decision AS financeDecision,
        finance_reason AS financeReason
       FROM payment_requests WHERE purchase_order_id = ? ORDER BY id DESC`,
    [purchaseOrderId]
  );
  const paymentRequest = paymentRequests[0] || null;
  const [uploads] = paymentRequest
    ? await connection.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, created_at AS createdAt
         FROM payment_documents WHERE payment_request_id = ? ORDER BY id`,
      [paymentRequest.id]
    )
    : [[]];
  const documentUrl = (kind) => `/goods-receipts/finance-package/${purchaseOrderId}/document/${kind}`;
  const requisition = po.requisitionId
    ? { found: true, reference: po.requisitionReference || `REQ-${po.requisitionId}`, viewUrl: documentUrl('requisition') }
    : { found: false };
  const quotations = Number(quoteCount?.count || 0) > 0
    ? { found: true, reference: `${quoteCount.count} quotation(s)`, viewUrl: documentUrl('quotations') }
    : { found: false };
  const contractOrPo = { found: true, reference: po.reference, viewUrl: documentUrl('contractOrPo') };
  const grnOrDeliveryNote = grn?.id
    ? { found: true, reference: grn.reference || `GRN-${grn.id}`, viewUrl: documentUrl('grnOrDeliveryNote') }
    : (delivery?.id ? { found: true, reference: 'Delivery record found', viewUrl: documentUrl('grnOrDeliveryNote') } : { found: false });
  return {
    purchaseOrderId: po.id,
    purchaseOrderReference: po.reference,
    requisition,
    quotations,
    contractOrPo,
    grnOrDeliveryNote,
    canSend: requisition.found && quotations.found && contractOrPo.found && grnOrDeliveryNote.found,
    documentUrl,
    paymentRequest,
    uploads: uploads.map((file) => ({
      ...file,
      viewUrl: `/goods-receipts/finance-package/${purchaseOrderId}/uploaded/${file.id}`
    })),
    po
  };
}

router.get('/goods-receipts/finance-packages', allowRoles('finance'), async (_req, res, next) => {
  try {
    const [packages] = await pool.execute(
      `SELECT pr.id AS paymentRequestId, pr.reference AS paymentReference,
          pr.purchase_order_id AS purchaseOrderId, pr.status,
          po.reference AS purchaseOrderReference, po.total AS amount,
          COALESCE(pr.supplier_name, s.name) AS supplierName, d.name AS department,
          sent.sentAt,
          (SELECT COUNT(*) FROM payment_documents pd
            WHERE pd.payment_request_id = pr.id AND pd.document_type = 'Supporting') AS documentCount
         FROM payment_requests pr
         JOIN purchase_orders po ON po.id = pr.purchase_order_id
         LEFT JOIN suppliers s ON s.id = po.supplier_id
         LEFT JOIN departments d ON d.id = pr.department_id
         JOIN (
           SELECT payment_request_id, MAX(created_at) AS sentAt
             FROM payment_activity
            WHERE destination = 'Finance'
              AND (action = 'sent_to_finance'
                OR comments LIKE 'Sent to Finance from goods receipt for %')
            GROUP BY payment_request_id
         ) sent ON sent.payment_request_id = pr.id
        ORDER BY sent.sentAt DESC, pr.id DESC`
    );
    return res.json({ packages });
  } catch (error) { return next(error); }
});

router.get('/goods-receipts/finance-package/:purchaseOrderId', allowRoles(...stores, 'finance'), async (req, res, next) => {
  try {
    const purchaseOrderId = Number(req.params.purchaseOrderId);
    if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
      return res.status(400).json({ message: 'Invalid purchase order.' });
    }
    const pkg = await financePackageForPurchaseOrder(pool, purchaseOrderId);
    if (!pkg) return res.status(404).json({ message: 'Purchase order not found.' });
    return res.json({ package: {
      purchaseOrderId: pkg.purchaseOrderId,
      purchaseOrderReference: pkg.purchaseOrderReference,
      requisition: pkg.requisition,
      quotations: pkg.quotations,
      contractOrPo: pkg.contractOrPo,
      grnOrDeliveryNote: pkg.grnOrDeliveryNote,
      canSend: pkg.canSend,
      paymentRequest: pkg.paymentRequest,
      financeFormUrl: pkg.paymentRequest ? pkg.documentUrl('financeForm') : null,
      uploads: pkg.uploads
    } });
  } catch (error) { return next(error); }
});

router.get('/goods-receipts/finance-package/:purchaseOrderId/document/:kind', allowRoles(...stores, 'finance'), async (req, res, next) => {
  try {
    const purchaseOrderId = Number(req.params.purchaseOrderId);
    if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
      return res.status(400).json({ message: 'Invalid purchase order.' });
    }
    const pkg = await financePackageForPurchaseOrder(pool, purchaseOrderId);
    if (!pkg) return res.status(404).json({ message: 'Purchase order not found.' });
    const kind = String(req.params.kind || '');
    const privilegedUser = { ...req.user, role: 'admin', roles: ['admin'] };

    if (kind.startsWith('upload/')) {
      const documentId = Number(kind.slice('upload/'.length));
      const [[file]] = await pool.execute(
        `SELECT file_name AS fileName, mime_type AS mimeType, file_data AS fileData
           FROM payment_documents WHERE id = ? AND payment_request_id = ? LIMIT 1`,
        [documentId, pkg.paymentRequest?.id || 0]
      );
      if (!file) return res.status(404).json({ message: 'Uploaded document not found.' });
      const content = Buffer.from(file.fileData || []);
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${String(file.fileName || 'document').replace(/["\\\r\n]/g, '_')}"`);
      res.setHeader('Content-Length', content.length);
      return res.send(content);
    }

    const targets = {
      requisition: pkg.requisition.found ? ['requisition', pkg.po.requisitionId] : null,
      quotations: pkg.quotations.found ? ['rfqQuotation', pkg.po.quotationId || (await pool.execute(
        `SELECT id FROM quotations WHERE rfq_id = ? ORDER BY id LIMIT 1`, [pkg.po.rfqId]
      ))[0][0]?.id] : null,
      contractOrPo: ['purchaseOrder', purchaseOrderId],
      grnOrDeliveryNote: kind === 'grnOrDeliveryNote' && pkg.grnOrDeliveryNote.found
        && !pkg.grnOrDeliveryNote.reference.startsWith('GRN-')
        ? 'deliveryNote'
        : (pkg.grnOrDeliveryNote.found && pkg.grnOrDeliveryNote.reference.startsWith('GRN-')
          ? ['goodsReceipt', (await pool.execute(
            `SELECT id FROM goods_receipts WHERE purchase_order_id = ? ORDER BY id DESC LIMIT 1`, [purchaseOrderId]
          ))[0][0]?.id]
          : null),
      financeForm: pkg.paymentRequest ? ['paymentRequest', pkg.paymentRequest.id] : null
    };
    const target = targets[kind];
    if (target === 'deliveryNote') {
      const [lines] = await pool.execute(
        `SELECT item_name AS itemName, quantity, unit, delivery_date AS deliveryDate, status
           FROM purchase_order_delivery_items WHERE purchase_order_id = ? ORDER BY id`,
        [purchaseOrderId]
      );
      const text = [
        `DELIVERY NOTE - ${pkg.purchaseOrderReference}`,
        `Supplier: ${pkg.po.supplierName || '-'}`,
        '',
        ...lines.map((line, index) => `${index + 1}. ${line.itemName} - ${line.quantity} ${line.unit} (${line.status})`)
      ].join('\n');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="delivery-note.txt"');
      return res.send(text);
    }
    if (!target || !target[1]) return res.status(404).json({ message: 'Document not available for this purchase order.' });
    const record = await fetchRecord(target[0], target[1], privilegedUser);
    const content = await renderRecordPdf(record);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="finance-package.pdf"');
    res.setHeader('Content-Length', content.length);
    return res.send(content);
  } catch (error) { return next(error); }
});

router.get('/goods-receipts/finance-package/:purchaseOrderId/uploaded/:documentId', allowRoles(...stores, 'finance'), async (req, res, next) => {
  const purchaseOrderId = Number(req.params.purchaseOrderId);
  const documentId = Number(req.params.documentId);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1
    || !Number.isInteger(documentId) || documentId < 1) {
    return res.status(400).json({ message: 'Invalid purchase order or document.' });
  }
  try {
    const pkg = await financePackageForPurchaseOrder(pool, purchaseOrderId);
    if (!pkg) return res.status(404).json({ message: 'Purchase order not found.' });
    const [[file]] = await pool.execute(
      `SELECT file_name AS fileName, mime_type AS mimeType, file_data AS fileData
         FROM payment_documents
        WHERE id = ? AND payment_request_id = ? AND document_type = 'Supporting'
        LIMIT 1`,
      [documentId, pkg.paymentRequest?.id || 0]
    );
    if (!file) return res.status(404).json({ message: 'Uploaded document not found.' });
    const content = Buffer.from(file.fileData || []);
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${String(file.fileName || 'document').replace(/["\\\r\n]/g, '_')}"`);
    res.setHeader('Content-Length', content.length);
    return res.send(content);
  } catch (error) { return next(error); }
});

router.post('/goods-receipts/finance-package/:purchaseOrderId/documents', allowRoles(...stores, 'finance'), async (req, res, next) => {
  const purchaseOrderId = Number(req.params.purchaseOrderId);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    return res.status(400).json({ message: 'Invalid purchase order.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const pkg = await financePackageForPurchaseOrder(connection, purchaseOrderId);
    if (!pkg) {
      await connection.rollback();
      return res.status(404).json({ message: 'Purchase order not found.' });
    }
    const docs = req.body?.documents || req.body || {};
    const uploads = [
      ['EBM', parseFinanceDocument(docs.ebm)],
      ['CIT', parseFinanceDocument(docs.cit)],
      ['Evaluation Report', parseFinanceDocument(docs.evaluationReport)]
    ].filter(([, doc]) => doc);
    if (!uploads.length) {
      await connection.rollback();
      return res.status(400).json({ message: 'Choose at least one of EBM, CIT, or Evaluation Report to upload.' });
    }
    const po = pkg.po;
    let requestId = pkg.paymentRequest?.id ? Number(pkg.paymentRequest.id) : null;
    if (!requestId) {
      const reference = `PAY-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
      const [created] = await connection.execute(
        `INSERT INTO payment_requests
          (reference, requisition_id, purchase_order_id, original_document_ref, department_id, requester_id,
           title, purpose, amount, currency, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RWF', 'Pending Finance Review')`,
        [reference, po.requisitionId || null, po.id, po.reference, po.departmentId || null, po.requesterId || null,
          `Payment for ${po.reference}`, po.purpose || `Payment request for purchase order ${po.reference}`, Number(po.total || 0)]
      );
      requestId = Number(created.insertId);
      await connection.execute(
        `INSERT INTO payment_activity
          (payment_request_id, user_id, user_role, action, comments, previous_status, new_status, destination)
         VALUES (?, ?, ?, 'payment_request_created', ?, NULL, 'Pending Finance Review', 'Finance')`,
        [requestId, req.user?.id || null, req.user?.role || null, `Finance documents uploaded for ${po.reference}.`]
      );
    }
    for (const [label, doc] of uploads) {
      await connection.execute(
        `INSERT INTO payment_documents
          (payment_request_id, document_type, file_name, mime_type, file_size, file_data, uploaded_by)
         VALUES (?, 'Supporting', ?, ?, ?, ?, ?)`,
        [requestId, `[${label}] ${doc.fileName}`.slice(0, 255), doc.mimeType, doc.buffer.length, doc.buffer, req.user?.id || null]
      );
    }
    await connection.commit();
    return res.json({ ok: true, message: `${uploads.length} document(s) uploaded.`, paymentRequestId: requestId });
  } catch (error) {
    await connection.rollback();
    if (String(error?.message || '').includes('valid') || String(error?.message || '').includes('smaller than')) {
      return res.status(400).json({ message: error.message });
    }
    return next(error);
  } finally {
    connection.release();
  }
});

router.delete('/goods-receipts/finance-package/:purchaseOrderId/documents/:documentId', allowRoles(...stores, 'finance'), async (req, res, next) => {
  const purchaseOrderId = Number(req.params.purchaseOrderId);
  const documentId = Number(req.params.documentId);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1
    || !Number.isInteger(documentId) || documentId < 1) {
    return res.status(400).json({ message: 'Invalid purchase order or document.' });
  }
  try {
    const pkg = await financePackageForPurchaseOrder(pool, purchaseOrderId);
    if (!pkg) return res.status(404).json({ message: 'Purchase order not found.' });
    if (!pkg.paymentRequest?.id) return res.status(404).json({ message: 'Uploaded document not found.' });

    const [result] = await pool.execute(
      `DELETE FROM payment_documents
        WHERE id = ? AND payment_request_id = ? AND document_type = 'Supporting'
          AND (file_name LIKE '[EBM] %' OR file_name LIKE '[CIT] %'
            OR file_name LIKE '[Evaluation Report] %')`,
      [documentId, pkg.paymentRequest.id]
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Uploaded document not found.' });
    return res.json({ ok: true, message: 'Uploaded document removed.' });
  } catch (error) { return next(error); }
});

router.post('/goods-receipts/send-to-finance', allowRoles(...stores), async (req, res, next) => {
  const purchaseOrderId = Number(req.body?.purchaseOrderId);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    return res.status(400).json({ message: 'Invalid purchase order.' });
  }
  const parseOptionalDoc = parseFinanceDocument;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const pkg = await financePackageForPurchaseOrder(connection, purchaseOrderId);
    if (!pkg) {
      await connection.rollback();
      return res.status(404).json({ message: 'Purchase order not found.' });
    }
    if (!pkg.canSend) {
      await connection.rollback();
      return res.status(400).json({ message: 'Required documents are missing. Requisition, Quotations, Contract/PO, and GRN/Delivery Note must be found before sending to Finance.' });
    }

    const po = pkg.po;
    const [existing] = await connection.execute(
      `SELECT id, reference, status FROM payment_requests WHERE purchase_order_id = ? ORDER BY id DESC LIMIT 1`,
      [purchaseOrderId]
    );
    let requestId = existing[0]?.id ? Number(existing[0].id) : null;
    let reference = existing[0]?.reference || null;
    if (!requestId) {
      reference = `PAY-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
      const [created] = await connection.execute(
        `INSERT INTO payment_requests
          (reference, requisition_id, purchase_order_id, original_document_ref, department_id, requester_id,
           title, purpose, amount, currency, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RWF', 'Pending Finance Review')`,
        [
          reference,
          po.requisitionId || null,
          po.id,
          po.reference,
          po.departmentId || null,
          po.requesterId || null,
          `Payment for ${po.reference}`,
          po.purpose || `Payment request for purchase order ${po.reference}`,
          Number(po.total || 0)
        ]
      );
      requestId = Number(created.insertId);
      await connection.execute(
        `INSERT INTO payment_activity
          (payment_request_id, user_id, user_role, action, comments, previous_status, new_status, destination)
         VALUES (?, ?, ?, 'payment_request_created', ?, NULL, 'Pending Finance Review', 'Finance')`,
        [requestId, req.user?.id || null, req.user?.role || null, `Sent to Finance from goods receipt for ${po.reference}.`]
      );
    } else {
      await connection.execute(
        `UPDATE payment_requests SET status = 'Pending Finance Review', updated_at = NOW() WHERE id = ?`,
        [requestId]
      );
      await connection.execute(
        `INSERT INTO payment_activity
          (payment_request_id, user_id, user_role, action, comments, previous_status, new_status, destination)
         VALUES (?, ?, ?, 'sent_to_finance', ?, ?, 'Pending Finance Review', 'Finance')`,
        [requestId, req.user?.id || null, req.user?.role || null,
          `Sent to Finance from goods receipt for ${po.reference}.`, existing[0]?.status || null]
      );
    }

    const docs = req.body?.documents || {};
    const uploads = [
      ['EBM', parseOptionalDoc(docs.ebm)],
      ['CIT', parseOptionalDoc(docs.cit)],
      ['Evaluation Report', parseOptionalDoc(docs.evaluationReport)]
    ].filter(([, doc]) => doc);
    for (const [label, doc] of uploads) {
      await connection.execute(
        `INSERT INTO payment_documents
          (payment_request_id, document_type, file_name, mime_type, file_size, file_data, uploaded_by)
         VALUES (?, 'Supporting', ?, ?, ?, ?, ?)`,
        [requestId, `[${label}] ${doc.fileName}`.slice(0, 255), doc.mimeType, doc.buffer.length, doc.buffer, req.user?.id || null]
      );
    }

    await connection.commit();
    return res.json({
      ok: true,
      message: uploads.length
        ? `Sent to Finance (${reference}). ${uploads.length} document(s) uploaded.`
        : `Sent to Finance (${reference}).`,
      paymentRequestId: requestId,
      reference
    });
  } catch (error) {
    await connection.rollback();
    if (String(error?.message || '').includes('valid') || String(error?.message || '').includes('smaller than')) {
      return res.status(400).json({ message: error.message });
    }
    return next(error);
  } finally {
    connection.release();
  }
});

// sent to the supplier. The delivery queue is therefore the source of truth for
// "sent" and for the Storekeeper decision that is allowed into stock.
router.get('/goods-receipts/sent-suppliers', allowRoles(...stores), async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT d.purchase_order_id AS purchaseOrderId, d.purchase_order_item_id AS purchaseOrderItemId,
         d.po_reference AS poReference, d.item_name AS itemName, d.description, d.quantity,
         d.unit, d.unit_price AS unitPrice, d.line_total AS lineTotal, d.delivery_date AS deliveryDate,
         d.status AS deliveryStatus, d.inventory_item_id AS itemId,
         d.department_id AS departmentId, d.department_name AS departmentName,
         d.supplier_name AS queueSupplierName, d.supplier_email AS queueSupplierEmail,
         p.reference AS orderReference, p.status AS purchaseOrderStatus,
         p.supplier_id AS supplierId, p.supplier_contact AS poSupplierContact,
         p.supplier_address AS poSupplierAddress,
         s.name AS supplierName, s.contact_name AS supplierContact,
         s.email AS supplierEmail, s.phone AS supplierPhone,
         s.address AS supplierAddress, s.city, s.district, s.sector, s.cell,
         gd.status AS grnDecision, gd.reason AS decisionReason,
         COALESCE(d.received_quantity, 0) + COALESCE(d.rejected_quantity, 0)
           + COALESCE(gr.pendingGrnQuantity, 0) AS receivedQuantity
        FROM purchase_order_delivery_items d
        JOIN purchase_orders p ON p.id = d.purchase_order_id
        LEFT JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN grn_supplier_decisions gd ON gd.purchase_order_id = d.purchase_order_id
        LEFT JOIN (
          SELECT gr.purchase_order_id, gri.purchase_order_item_id,
              SUM(GREATEST(
                COALESCE(gri.reported_quantity, gri.quantity)
                  - COALESCE(gri.accepted_quantity, 0)
                  - COALESCE(gri.stockkeeper_rejected_quantity, 0), 0
              )) AS pendingGrnQuantity
          FROM goods_receipts gr
          JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
          WHERE gr.purchase_order_id IS NOT NULL
            AND gr.receipt_method = 'supplier_grn'
            AND gri.stockkeeper_status IN ('Pending','Partially accepted','Clarification')
          GROUP BY gr.purchase_order_id, gri.purchase_order_item_id
        ) gr ON gr.purchase_order_id = d.purchase_order_id
          AND gr.purchase_order_item_id = d.purchase_order_item_id
        WHERE gd.status IS NULL OR gd.status <> 'Denied'
        ORDER BY d.supplier_name, p.reference, d.purchase_order_item_id`
    );

    const suppliers = new Map();
    for (const row of rows) {
      const supplierKey = row.supplierId ? `id-${row.supplierId}` : `name-${row.queueSupplierName}`;
      if (!suppliers.has(supplierKey)) {
        suppliers.set(supplierKey, {
          supplierId: row.supplierId || null,
          supplierName: row.supplierName || row.queueSupplierName,
          supplierContact: row.supplierContact || row.poSupplierContact || '',
          supplierEmail: row.supplierEmail || row.queueSupplierEmail || '',
          supplierPhone: row.supplierPhone || '',
          supplierAddress: composedSupplierAddress(row),
          purchaseOrders: []
        });
      }
      const supplier = suppliers.get(supplierKey);
      let order = supplier.purchaseOrders.find((entry) => entry.id === Number(row.purchaseOrderId));
      if (!order) {
        order = {
          id: Number(row.purchaseOrderId),
          reference: row.orderReference || row.poReference,
          status: row.purchaseOrderStatus,
          deliveryDate: row.deliveryDate ? String(row.deliveryDate).slice(0, 10) : '',
          departmentName: row.departmentName || '',
          grnDecision: row.grnDecision || '',
          decisionReason: row.decisionReason || '',
          goodsReceipts: [],
          lines: []
        };
        supplier.purchaseOrders.push(order);
      }
      const quantity = Number(row.quantity) || 0;
      const receivedQuantity = Number(row.receivedQuantity) || 0;
      order.lines.push({
        purchaseOrderItemId: Number(row.purchaseOrderItemId),
        itemId: row.itemId ? Number(row.itemId) : null,
        itemName: row.itemName,
        description: row.description || '',
        quantity,
        unit: row.unit,
        unitPrice: Number(row.unitPrice) || 0,
        lineTotal: Number(row.lineTotal) || 0,
        deliveryStatus: row.deliveryStatus,
        receivedQuantity,
        outstandingQuantity: Math.max(0, quantity - receivedQuantity)
      });
    }

    const orders = [...suppliers.values()].flatMap((supplier) => supplier.purchaseOrders);
    if (orders.length) {
      const placeholders = orders.map(() => '?').join(', ');
      const [receiptRows] = await pool.execute(
        `SELECT g.id, g.purchase_order_id AS purchaseOrderId, g.reference,
          g.signature_workflow_status AS signatureWorkflowStatus, g.grn_date AS grnDate,
          g.receiving_department AS receivingDepartment, g.supplied_by AS suppliedBy,
          g.verified_by_name AS verifiedByName, g.verified_signature AS verifiedSignature,
          g.supervisor_signed_at AS reviewerSignedAt,
          g.received_by_name AS receivedByName, g.received_signature AS receivedSignature,
          g.procurement_signed_at AS procurementSignedAt,
          g.stockkeeper_submitted_at AS stockkeeperSubmittedAt,
          i.name AS itemName, i.unit, gi.quantity, gi.reported_quantity AS reportedQuantity,
          gi.accepted_quantity AS acceptedQuantity, gi.comment
         FROM goods_receipts g
         LEFT JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
         LEFT JOIN items i ON i.id = gi.item_id
         WHERE g.purchase_order_id IN (${placeholders})
         ORDER BY g.purchase_order_id, g.received_at, g.id, gi.id`,
        orders.map((order) => order.id)
      );
      const ordersById = new Map(orders.map((order) => [order.id, order]));
      const receiptsById = new Map();
      for (const row of receiptRows) {
        let receipt = receiptsById.get(Number(row.id));
        if (!receipt) {
          receipt = {
            id: Number(row.id),
            reference: row.reference,
            signatureWorkflowStatus: row.signatureWorkflowStatus,
            grnDate: row.grnDate,
            receivingDepartment: row.receivingDepartment,
            suppliedBy: row.suppliedBy,
            verifiedByName: row.verifiedByName,
            verifiedSignature: row.verifiedSignature,
            reviewerSignedAt: row.reviewerSignedAt,
            receivedByName: row.receivedByName,
            receivedSignature: row.receivedSignature,
            procurementSignedAt: row.procurementSignedAt,
            stockkeeperSubmittedAt: row.stockkeeperSubmittedAt,
            items: []
          };
          receiptsById.set(Number(row.id), receipt);
          ordersById.get(Number(row.purchaseOrderId))?.goodsReceipts.push(receipt);
        }
        if (row.itemName) {
          receipt.items.push({
            itemName: row.itemName,
            quantity: Number(row.reportedQuantity ?? row.quantity),
            acceptedQuantity: Number(row.acceptedQuantity) || 0,
            unit: row.unit || 'unit',
            comment: row.comment
          });
        }
      }
    }
    return res.json({ sentSuppliers: [...suppliers.values()] });
  } catch (error) { return next(error); }
});

// The signed supplier Good Received Note is a receipt proposal. Only the
// assigned Stock Keeper's physical acceptance creates inventory movements.
router.post('/goods-receipts/from-supplier', allowRoles(...stores), async (req, res, next) => {
  const purchaseOrderId = Number(req.body.purchaseOrderId);
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    return res.status(400).json({ message: 'Choose the sent purchase order for this Good Received Note.' });
  }
  const requestedLines = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!requestedLines.length) {
    return res.status(400).json({ message: 'Choose at least one accepted item for the Good Received Note.' });
  }
  const aggregated = new Map();
  for (const raw of requestedLines) {
    const purchaseOrderItemId = Number(raw?.purchaseOrderItemId);
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(purchaseOrderItemId) || purchaseOrderItemId < 1 ||
        !Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).json({ message: 'Every Good Received Note line needs a valid item and quantity.' });
    }
    const current = aggregated.get(purchaseOrderItemId) || { quantity: 0, comments: [] };
    current.quantity += quantity;
    const comment = text(raw?.comment, 500);
    if (comment) current.comments.push(comment);
    aggregated.set(purchaseOrderItemId, current);
  }

  let grnDate;
  try {
    grnDate = businessDate(req.body.grnDate || new Date().toISOString().slice(0, 10), 'Received date');
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  return transaction(async (connection) => {
    const [orders] = await connection.execute(
      `SELECT p.id, p.reference, p.supplier_id, reviewer.id AS supervisorId,
         p.supplier_address AS poSupplierAddress,
         s.name AS supplierName, s.contact_name AS supplierContact,
         s.phone AS supplierPhone, s.email AS supplierEmail,
         s.address AS supplierAddress, s.city, s.district, s.sector, s.cell,
         d.department_name AS departmentName
        FROM purchase_orders p
        LEFT JOIN rfqs q ON q.id = p.rfq_id
        LEFT JOIN requisitions r ON r.id = q.requisition_id
        LEFT JOIN users reviewer ON reviewer.id = r.supervisor_id AND reviewer.active = TRUE
        LEFT JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN purchase_order_delivery_items d ON d.purchase_order_id = p.id
        WHERE p.id = ?
        ORDER BY d.id
        LIMIT 1`,
      [purchaseOrderId]
    );
    const order = orders[0];
    if (!order) throw httpError(404, 'Purchase order not found.');
    if (!order.supervisorId) {
      throw httpError(409, 'Assign an active Reviewer (Supervisor) to the requisition before creating this GRN.');
    }
    const [[decision]] = await connection.execute(
      'SELECT status FROM grn_supplier_decisions WHERE purchase_order_id = ?',
      [purchaseOrderId]
    );
    if (decision?.status !== 'Allowed') {
      throw httpError(409, 'Allow this supplier before creating a Good Received Note.');
    }

    const preparedLines = [];
    for (const [purchaseOrderItemId, requested] of aggregated) {
      const [deliveries] = await connection.execute(
        `SELECT d.* FROM purchase_order_delivery_items d
         WHERE d.purchase_order_id = ? AND d.purchase_order_item_id = ? FOR UPDATE`,
        [purchaseOrderId, purchaseOrderItemId]
      );
      const delivery = deliveries[0];
      if (!delivery) throw httpError(404, 'That purchase order item was not sent to the supplier.');
      if (delivery.status === 'Rejected') {
        throw httpError(409, `Rejected items cannot appear on a Good Received Note. ${delivery.itemName} was rejected.`);
      }

      let itemId = delivery.inventory_item_id ? Number(delivery.inventory_item_id) : null;
      if (!itemId) {
        const [assignedSubStocks] = delivery.assigned_user_id
          ? await connection.execute(
            `SELECT s.id, s.department_id AS departmentId
               FROM sub_stock_assignments a
               JOIN sub_stocks s ON s.id = a.sub_stock_id AND s.status = 'Active'
               JOIN users u ON u.id = a.user_id AND u.active = TRUE
              WHERE a.user_id = ? AND a.assignment_role = 'storekeeper'
                AND (u.role = 'storekeeper' OR EXISTS (
                  SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.user_id = u.id AND r.slug = 'storekeeper'
                ))
              ORDER BY s.id`,
            [delivery.assigned_user_id]
          )
          : [[]];
        if (!assignedSubStocks.length) {
          throw httpError(409, `Assign an active Stock Keeper Sub-Stock to ${delivery.item_name} before creating its GRN.`);
        }
        const assignedIds = assignedSubStocks.map((stock) => Number(stock.id));
        const [matches] = await connection.execute(
          `SELECT id, sub_stock_id AS subStockId
             FROM items
            WHERE name = ? AND unit = ?
              AND sub_stock_id IN (${assignedIds.map(() => '?').join(',')})
            ORDER BY id FOR UPDATE`,
          [delivery.item_name, delivery.unit, ...assignedIds]
        );
        if (matches.length > 1) {
          throw httpError(409, `${delivery.item_name} exists in more than one assigned Sub-Stock. Link the purchase-order line to its intended inventory item.`);
        }
        if (matches[0]) {
          itemId = Number(matches[0].id);
        } else if (assignedSubStocks.length === 1) {
          const subStock = assignedSubStocks[0];
          const sku = `PO-${Number(delivery.purchase_order_item_id)}-${randomBytes(3).toString('hex').toUpperCase()}`;
          const [created] = await connection.execute(
            `INSERT INTO items (department_id, sub_stock_id, sku, name, category, unit, quantity, reorder_level, unit_cost)
             VALUES (?, ?, ?, ?, 'Purchased', ?, 0, 10, ?)`,
            [subStock.departmentId, subStock.id, sku, delivery.item_name,
              delivery.unit, Number(delivery.unit_price) || 0]
          );
          itemId = Number(created.insertId);
        } else {
          throw httpError(409, `${delivery.item_name} has no matching inventory item in the assigned Sub-Stocks. Add it to the intended Sub-Stock before creating this GRN.`);
        }
        await connection.execute(
          'UPDATE purchase_order_delivery_items SET inventory_item_id = ? WHERE id = ?',
          [itemId, delivery.id]
        );
      }
      const [[documented]] = await connection.execute(
        `SELECT COALESCE(SUM(GREATEST(
            COALESCE(gri.reported_quantity, gri.quantity)
              - COALESCE(gri.accepted_quantity, 0)
              - COALESCE(gri.stockkeeper_rejected_quantity, 0), 0
          )), 0) AS pendingQuantity
         FROM goods_receipt_items gri
         JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
         WHERE gr.purchase_order_id = ? AND gri.purchase_order_item_id = ?
           AND gr.receipt_method = 'supplier_grn'
           AND gri.stockkeeper_status IN ('Pending','Partially accepted','Clarification')`,
        [purchaseOrderId, delivery.purchase_order_item_id]
      );
      const alreadyAccounted = Number(delivery.received_quantity) +
        Number(delivery.rejected_quantity) + Number(documented.pendingQuantity);
      if (alreadyAccounted + requested.quantity > Number(delivery.quantity)) {
        throw httpError(409, `The Good Received Note quantity for ${delivery.itemName} exceeds the ordered quantity.`);
      }
      preparedLines.push({
        delivery,
        itemId,
        quantity: requested.quantity,
        comment: requested.comments.join(' · ')
      });
    }

    const supplierAddress = composedSupplierAddress(order);
    const suppliedBy = text([
      order.supplierName, order.supplierContact, order.supplierPhone,
      order.supplierEmail, supplierAddress, req.body.suppliedBy
    ].filter(Boolean).join(' · '), 190);
    const source = text(req.body.source, 180) || `${order.reference || `PO-${purchaseOrderId}`} · ${order.supplierName || 'supplier'}`;
    const grnReference = await configuredReference('goods_receipt_prefix', 'GRN');
    let signatureWorkflowStatus = 'Pending forwarding';
    const [receipt] = await connection.execute(
      `INSERT INTO goods_receipts
         (reference, purchase_order_id, source, received_by, expected_at,
          supplier_id, supplied_by, receiving_department, received_by_name,
          verified_by_name, received_signature, verified_signature, grn_date,
          supervisor_id, signature_workflow_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        grnReference, purchaseOrderId, source, req.user.id, toUtcDateTime(grnDate),
        order.supplier_id || null, suppliedBy || null, order.departmentName || null,
        null, null, null, null, grnDate,
        order.supervisorId || null, signatureWorkflowStatus
      ]
    );
    for (const line of preparedLines) {
      await connection.execute(
        `INSERT INTO goods_receipt_items
           (goods_receipt_id, purchase_order_item_id, item_id, quantity, reported_quantity, comment)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [receipt.insertId, line.delivery.purchase_order_item_id, line.itemId,
          line.quantity, line.quantity, line.comment || null]
      );
    }

    await writeAudit(
      connection, req.user.id, 'created', 'goods_receipt', receipt.insertId,
      {
        reference: grnReference, purchaseOrderId, supplier: order.supplierName || null,
        lines: preparedLines.map((line) => ({
          purchaseOrderItemId: Number(line.delivery.purchase_order_item_id),
          itemId: line.itemId, quantity: line.quantity
        }))
      }
    );
    if (signatureWorkflowStatus === 'Pending forwarding') {
      await connection.execute(
        `UPDATE goods_receipts SET signature_workflow_status = 'Pending supervisor' WHERE id = ?`,
        [receipt.insertId]
      );
      await createNotification(
        connection, order.supervisorId, 'Good Received Note awaiting your signature',
        `${grnReference} is ready for your review and Verified by signature.`,
        '#/supervisor/Good%20Received%20Notes', 'goods_receipt'
      );
      await writeAudit(connection, req.user.id, 'forwarded_to_reviewer', 'goods_receipt', receipt.insertId, {
        reference: grnReference, supervisorId: Number(order.supervisorId)
      }, { previousStatus: 'Pending forwarding', newStatus: 'Pending supervisor' });
      signatureWorkflowStatus = 'Pending supervisor';
    }
    await notifyRoles(
      connection, ['admin', 'procurement'], 'Good Received Note recorded',
      `${grnReference}: ${preparedLines.length} line${preparedLines.length === 1 ? '' : 's'} recorded for ${order.supplierName || 'the supplier'}.`,
      '/goods-receipts'
    );
    const body = {
      id: Number(receipt.insertId),
      reference: grnReference,
      purchaseOrderId,
      supplier: order.supplierName || null,
      emailRecipient: order.supplierEmail || '',
      signatureWorkflowStatus,
      lines: preparedLines.map((line) => ({
        purchaseOrderItemId: Number(line.delivery.purchase_order_item_id),
        itemId: line.itemId,
        itemName: line.delivery.item_name,
        quantity: line.quantity,
        unit: line.delivery.unit,
        comment: line.comment
      })),
      message: signatureWorkflowStatus === 'Pending supervisor'
        ? 'Good Received Note recorded and forwarded to the Reviewer for the Verified by signature.'
        : 'Good Received Note recorded from the sent purchase order.'
    };

    return {
      status: 201,
      body,
      // Notes assigned to a Supervisor wait for both signatures before email.
      // Notes without a Supervisor keep the existing no-review workflow.
      afterCommit: async () => {
        if (signatureWorkflowStatus === 'Pending supervisor') {
          body.emailDelivery = null;
          body.message = 'Good Received Note recorded and forwarded to the Supervisor for the Verified by signature.';
          return;
        }
        let delivery;
        try {
          const record = await fetchRecord('goodsReceipt', Number(receipt.insertId), req.user);
          const pdf = await renderRecordPdf(record);
          const filename = `${grnReference.replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`;
          const email = buildGoodReceivedNoteEmail({
            supplierName: order.supplierName,
            recipientEmail: order.supplierEmail,
            reference: grnReference,
            purchaseOrderReference: order.reference,
            lines: body.lines
          });
          delivery = await sendEmail({
            ...email,
            attachments: [{ filename, contentType: 'application/pdf', content: pdf }]
          });
        } catch (error) {
          delivery = {
            ok: false, status: 'Failed', reason: 'grn_email_error',
            error: { code: 'GRN_EMAIL_ERROR', message: error.message || 'Could not prepare the Good Received Note email.' }
          };
        }
        try {
          await writeAudit(
            pool, req.user.id, 'grn_email_sent', 'goods_receipt', receipt.insertId,
            {
              reference: grnReference, recipientEmail: order.supplierEmail || null,
              emailStatus: delivery.status, reason: delivery.reason || null
            }
          );
        } catch {
          // The email outcome is still returned even if audit logging fails.
        }
        body.emailDelivery = delivery;
        body.message = emailFailureMessage(delivery, body.message, 'GRN email');
      }
    };
  }, res, next);
});

router.post('/goods-receipts/:id/forward-to-reviewer', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ message: 'Invalid Good Received Note identifier.' });
  }
  return transaction(async (connection) => {
    const [receipts] = await connection.execute(
      `SELECT id, reference, supervisor_id AS supervisorId,
        signature_workflow_status AS signatureWorkflowStatus,
        purchase_order_id AS purchaseOrderId
       FROM goods_receipts WHERE id = ? FOR UPDATE`,
      [id]
    );
    const receipt = receipts[0];
    if (!receipt) throw httpError(404, 'Good Received Note not found.');
    if (!receipt.supervisorId) throw httpError(409, 'This Good Received Note has no assigned Reviewer.');
    if (receipt.signatureWorkflowStatus !== 'Pending forwarding') {
      throw httpError(409, 'This Good Received Note is not awaiting forwarding.');
    }
    await connection.execute(
      `UPDATE goods_receipts SET signature_workflow_status = 'Pending supervisor' WHERE id = ?`,
      [id]
    );
    await createNotification(
      connection, receipt.supervisorId, 'Good Received Note awaiting your signature',
      `${receipt.reference} is ready for your review and Verified by signature.`,
      '#/supervisor/Good%20Received%20Notes', 'goods_receipt'
    );
    await writeAudit(connection, req.user.id, 'forwarded_to_reviewer', 'goods_receipt', id, {
      reference: receipt.reference, supervisorId: Number(receipt.supervisorId)
    }, { previousStatus: 'Pending forwarding', newStatus: 'Pending supervisor' });
    return {
      body: { id, reference: receipt.reference, signatureWorkflowStatus: 'Pending supervisor', message: 'Good Received Note forwarded to the Reviewer.' }
    };
  }, res, next);
});

router.patch('/goods-receipts/:id/procurement-signature', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ message: 'Invalid Good Received Note identifier.' });
  }
  let signature;
  try {
    signature = await normalizeSignature(req.body.signature, 'Received by');
    if (!signature) throw httpError(400, 'Upload the Received by signature before completing the Good Received Note.');
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  return transaction(async (connection) => {
    const [receipts] = await connection.execute(
      `SELECT g.id, g.reference, g.supervisor_id AS supervisorId,
        g.signature_workflow_status AS signatureWorkflowStatus,
        g.supervisor_signed_at AS supervisorSignedAt,
        p.reference AS purchaseOrderReference, s.name AS supplierName,
        s.email AS supplierEmail
       FROM goods_receipts g
       LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id
       WHERE g.id = ? FOR UPDATE`,
      [id]
    );
    const receipt = receipts[0];
    if (!receipt) throw httpError(404, 'Good Received Note not found.');
    if (receipt.signatureWorkflowStatus !== 'Pending procurement') {
      throw httpError(409, 'This Good Received Note is not awaiting Procurement’s signature.');
    }
    await connection.execute(
      `UPDATE goods_receipts
       SET received_signature = ?, received_by_name = ?, procurement_signature = ?,
           procurement_signed_by = ?, procurement_signed_at = NOW(),
           signature_workflow_status = 'Completed'
       WHERE id = ?`,
      [signature, req.user.name, signature, req.user.id, id]
    );
    if (receipt.supervisorId) {
      await createNotification(
        connection, receipt.supervisorId, 'Good Received Note completed',
        `${receipt.reference} has been signed by Procurement.`,
        '#/supervisor/Good%20Received%20Notes', 'goods_receipt'
      );
    }
    await writeAudit(connection, req.user.id, 'procurement_signed', 'goods_receipt', id, {
      reference: receipt.reference
    }, { newStatus: 'Completed' });
    const [[signedReceipt]] = await connection.execute(
      'SELECT procurement_signed_at AS procurementSignedAt FROM goods_receipts WHERE id = ?',
      [id]
    );
    const body = {
      id,
      reference: receipt.reference,
      signatureWorkflowStatus: 'Completed',
      supervisorSignedAt: receipt.supervisorSignedAt,
      procurementSignedAt: signedReceipt.procurementSignedAt,
      emailRecipient: receipt.supplierEmail || '',
      emailDelivery: null,
      message: 'Good Received Note signatures completed.'
    };
    return {
      body,
      afterCommit: async () => {
        let delivery;
        try {
          const record = await fetchRecord('goodsReceipt', id, req.user);
          const pdf = await renderRecordPdf(record);
          const filename = `${String(receipt.reference).replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`;
          const email = buildGoodReceivedNoteEmail({
            supplierName: receipt.supplierName,
            recipientEmail: receipt.supplierEmail,
            reference: receipt.reference,
            purchaseOrderReference: receipt.purchaseOrderReference,
            lines: record.items.map((item) => ({
              itemName: item['Description item received'],
              quantity: item.Quantity,
              unit: item.Unit,
              comment: item.Comment
            }))
          });
          delivery = await sendEmail({
            ...email,
            attachments: [{ filename, contentType: 'application/pdf', content: pdf }]
          });
        } catch (error) {
          delivery = {
            ok: false,
            status: 'Failed',
            reason: 'grn_email_error',
            error: {
              code: 'GRN_EMAIL_ERROR',
              message: error.message || 'Could not prepare the signed Good Received Note email.'
            }
          };
        }
        try {
          await writeAudit(pool, req.user.id, 'grn_email_sent', 'goods_receipt', id, {
            reference: receipt.reference,
            recipientEmail: receipt.supplierEmail || null,
            emailStatus: delivery.status,
            reason: delivery.reason || null
          });
        } catch {
          // Keep the signature and email outcome visible if audit storage is unavailable.
        }
        body.emailDelivery = delivery;
        body.message = emailFailureMessage(
          delivery,
          'Good Received Note signatures completed and the signed PDF was emailed to the supplier.',
          'GRN email'
        );
      }
    };
  }, res, next);
});

router.post('/goods-receipts/:id/send-to-stockkeeper', allowRoles(...procurement), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ message: 'Invalid Good Received Note identifier.' });
  }
  return transaction(async (connection) => {
    const [receipts] = await connection.execute(
      `SELECT id, reference, supplied_by AS suppliedBy,
          signature_workflow_status AS signatureWorkflowStatus,
          receipt_method AS receiptMethod, purchase_order_id AS purchaseOrderId,
          stockkeeper_submitted_at AS stockkeeperSubmittedAt
         FROM goods_receipts WHERE id = ? FOR UPDATE`,
      [id]
    );
    const receipt = receipts[0];
    if (!receipt) throw httpError(404, 'Good Received Note not found.');
    if (receipt.signatureWorkflowStatus !== 'Completed') {
      throw httpError(409, 'Both Reviewer and Procurement signatures are required before sending this GRN to Stock Keepers.');
    }
    if (receipt.receiptMethod !== 'supplier_grn') {
      throw httpError(409, 'Only supplier Good Received Notes can be sent to Stock Keepers.');
    }
    if (!receipt.purchaseOrderId) {
      throw httpError(409, 'Link this supplier GRN to a purchase order before sending it to Stock Keepers.');
    }
    if (receipt.stockkeeperSubmittedAt) {
      throw httpError(409, 'This Good Received Note has already been sent to Stock Keepers.');
    }

    const [lines] = await connection.execute(
      `SELECT gi.id, gi.item_id AS itemId, gi.purchase_order_item_id AS purchaseOrderItemId,
          i.name AS itemName, i.sub_stock_id AS subStockId, s.name AS subStockName,
          s.status AS subStockStatus, d.name AS subDepartmentName, parent.name AS departmentName,
          delivery.assigned_user_id AS assignedUserId
       FROM goods_receipt_items gi
       JOIN items i ON i.id = gi.item_id
       LEFT JOIN sub_stocks s ON s.id = i.sub_stock_id
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN departments parent ON parent.id = d.parent_id
       LEFT JOIN purchase_order_delivery_items delivery
         ON delivery.purchase_order_item_id = gi.purchase_order_item_id
       WHERE gi.goods_receipt_id = ? ORDER BY gi.id FOR UPDATE`,
      [id]
    );
    if (!lines.length) throw httpError(409, 'This Good Received Note has no item lines to send.');
    if (lines.some((line) => !line.purchaseOrderItemId)) {
      throw httpError(409, 'Every GRN line must link to its purchase-order item before physical receipt.');
    }

    const recipients = new Map();
    for (const line of lines) {
      if (!line.subStockId || line.subStockStatus !== 'Active') {
        throw httpError(409, `${line.itemName} must belong to an active Sub-Stock before this GRN can be sent.`);
      }
      const [assignments] = await connection.execute(
        `SELECT DISTINCT u.id, u.name
           FROM sub_stock_assignments a
           JOIN users u ON u.id = a.user_id AND u.active = TRUE
          WHERE a.sub_stock_id = ? AND a.assignment_role = 'storekeeper'
            AND (u.role = 'storekeeper' OR EXISTS (
              SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
               WHERE ur.user_id = u.id AND r.slug = 'storekeeper'
            ))
          ORDER BY u.id`,
        [line.subStockId]
      );
      if (!assignments.length) {
        throw httpError(409, `${line.subStockName} has no active assigned Stock Keeper.`);
      }
      if (line.assignedUserId && !assignments.some((user) => Number(user.id) === Number(line.assignedUserId))) {
        throw httpError(409, `${line.itemName} is assigned to a Stock Keeper who is not authorized for ${line.subStockName}.`);
      }
      const lineRecipients = line.assignedUserId
        ? assignments.filter((user) => Number(user.id) === Number(line.assignedUserId))
        : assignments;
      for (const user of lineRecipients) {
        const recipientId = Number(user.id);
        const recipient = recipients.get(recipientId) || { ...user, lines: [] };
        recipient.lines.push(`${line.itemName} · ${line.subStockName}`);
        recipients.set(recipientId, recipient);
      }
    }

    await connection.execute(
      `UPDATE goods_receipts
          SET stockkeeper_submitted_by = ?, stockkeeper_submitted_at = UTC_TIMESTAMP()
        WHERE id = ? AND stockkeeper_submitted_at IS NULL`,
      [req.user.id, id]
    );
    await connection.execute(
      `UPDATE goods_receipt_items
          SET reported_quantity = COALESCE(reported_quantity, quantity),
              stockkeeper_status = 'Pending'
        WHERE goods_receipt_id = ?`,
      [id]
    );
    for (const user of recipients.values()) {
      await createNotification(
        connection, user.id, 'Good Received Note awaiting physical receipt',
        `${receipt.reference} from ${receipt.suppliedBy || 'supplier'} includes ${user.lines.join('; ')}. Verify the physical delivery and record accepted/rejected quantities.`,
        `#/stockkeeper/Pending%20GRNs?grn=${id}`, 'goods_receipt'
      );
    }
    await writeAudit(connection, req.user.id, 'sent_to_stockkeeper', 'goods_receipt', id, {
      reference: receipt.reference,
      assignedStockkeepers: [...recipients.keys()],
      lines: lines.map((line) => ({
        lineId: Number(line.id),
        itemId: Number(line.itemId),
        subStockId: Number(line.subStockId)
      }))
    }, { previousStatus: 'Completed', newStatus: 'Pending Stock Keeper receipt' });
    return {
      body: {
        id,
        reference: receipt.reference,
        stockkeeperSubmittedAt: new Date().toISOString(),
        assignedStockkeepers: recipients.size,
        message: 'The signed Good Received Note was sent to the assigned Stock Keepers.'
      }
    };
  }, res, next);
});

router.get('/goods-receipts/pending-reviewer-forward', allowRoles(...procurement), async (_req, res, next) => {
  try {
    const [goodsReceipts] = await pool.execute(
      `SELECT g.id, g.reference, g.signature_workflow_status AS signatureWorkflowStatus,
        g.grn_date AS grnDate, g.receiving_department AS receivingDepartment,
        g.supplied_by AS suppliedBy, p.reference AS purchaseOrder, s.name AS supplier,
        GROUP_CONCAT(CONCAT(i.name, ' × ', gi.quantity) SEPARATOR ', ') AS items
       FROM goods_receipts g
       LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id
       LEFT JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
       LEFT JOIN items i ON i.id = gi.item_id
       WHERE g.signature_workflow_status = 'Pending forwarding'
       GROUP BY g.id ORDER BY g.received_at ASC, g.id`,
      []
    );
    return res.json({ goodsReceipts });
  } catch (error) { return next(error); }
});

router.get('/goods-receipts/pending-procurement-signatures', allowRoles(...procurement), async (_req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT g.id, g.reference, g.signature_workflow_status AS signatureWorkflowStatus,
        g.grn_date AS grnDate, g.receiving_department AS receivingDepartment,
        g.supplied_by AS suppliedBy, g.verified_signature AS verifiedSignature,
        g.verified_by_name AS verifiedByName, g.supervisor_signed_at AS supervisorSignedAt,
        p.reference AS purchaseOrder, s.name AS supplier,
        i.name AS itemName, i.unit AS unit, gi.quantity, gi.comment
       FROM goods_receipts g
       LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id
       LEFT JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
       LEFT JOIN items i ON i.id = gi.item_id
       WHERE g.signature_workflow_status = 'Pending procurement'
       ORDER BY g.supervisor_signed_at ASC, g.id, gi.id`,
      []
    );
    const receiptsById = new Map();
    for (const row of rows) {
      let receipt = receiptsById.get(Number(row.id));
      if (!receipt) {
        receipt = {
          id: Number(row.id),
          reference: row.reference,
          signatureWorkflowStatus: row.signatureWorkflowStatus,
          grnDate: row.grnDate,
          receivingDepartment: row.receivingDepartment,
          suppliedBy: row.suppliedBy,
          verifiedSignature: row.verifiedSignature,
          verifiedByName: row.verifiedByName,
          supervisorSignedAt: row.supervisorSignedAt,
          purchaseOrder: row.purchaseOrder,
          supplier: row.supplier,
          items: []
        };
        receiptsById.set(Number(row.id), receipt);
      }
      if (row.itemName) {
        receipt.items.push({
          itemName: row.itemName,
          quantity: Number(row.quantity),
          unit: row.unit || 'unit',
          comment: row.comment
        });
      }
    }
    return res.json({ goodsReceipts: [...receiptsById.values()] });
  } catch (error) { return next(error); }
});

router.get('/goods-receipts', async (req, res, next) => {
  try {
    const columns = { received: 'g.received_at', expected: 'g.expected_at' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'received' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, columns, params);
    const [receipts] = await pool.query(
      `SELECT g.id, g.reference, g.source, g.expected_at AS expectedAt,
        g.received_at AS receivedAt, g.updated_at AS updatedAt,
        g.supplied_by AS suppliedBy, g.receiving_department AS receivingDepartment,
        g.received_by_name AS receivedByName, g.verified_by_name AS verifiedByName,
        g.grn_date AS grnDate, g.signature_workflow_status AS signatureWorkflowStatus,
        p.reference AS purchaseOrder, s.name AS supplier, u.name AS receivedBy,
        GROUP_CONCAT(CONCAT(i.name, ' × ', gi.quantity) SEPARATOR ', ') AS items
       FROM goods_receipts g
       LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id
       JOIN users u ON u.id = g.received_by
       JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
       JOIN items i ON i.id = gi.item_id
       WHERE 1 = 1 ${clause}
       GROUP BY g.id ORDER BY g.received_at DESC`,
      params
    );
    return res.json({ goodsReceipts: receipts });
  } catch (error) { return next(error); }
});

router.get('/invoices', async (req, res, next) => {
  try {
    const filter = parseDateFilter(req.query, {
      created: 'i.created_at', submitted: 'i.submitted_at',
      approved: 'i.approved_at', paid: 'i.paid_at', due: 'i.due_date'
    }, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, {
      created: 'i.created_at', submitted: 'i.submitted_at',
      approved: 'i.approved_at', paid: 'i.paid_at', due: 'i.due_date'
    }, params);
    const [invoices] = await pool.query(
      `SELECT i.id, i.reference, i.amount, i.status, i.invoice_date AS invoiceDate,
        i.due_date AS dueDate, i.submitted_at AS submittedAt,
        i.approved_at AS approvedAt, i.paid_at AS paidAt,
        i.created_at AS createdAt, i.updated_at AS updatedAt,
        p.reference AS purchaseOrder, s.name AS supplier, u.name AS submittedBy
       FROM invoices i JOIN purchase_orders p ON p.id = i.purchase_order_id
       JOIN suppliers s ON s.id = p.supplier_id JOIN users u ON u.id = i.submitted_by
       WHERE 1 = 1 ${clause}
       ORDER BY COALESCE(i.submitted_at, i.created_at) DESC`,
      params
    );
    return res.json({ invoices });
  } catch (error) { return next(error); }
});

router.post('/invoices', allowRoles(...procurement), async (req, res, next) => {
  const purchaseOrderId = Number(req.body.purchaseOrderId);
  const invoiceReference = String(req.body.reference || '').trim();
  const amount = Number(req.body.amount);
  if (!Number.isInteger(purchaseOrderId) || !invoiceReference || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Choose a purchase order and enter an invoice reference and positive amount.' });
  }
  let invoiceDate;
  let dueDate;
  try {
    invoiceDate = businessDate(req.body.invoiceDate, 'Invoice date', { required: true });
    dueDate = businessDate(req.body.dueDate, 'Payment due date');
    enforceDateOrder({ 'Invoice date': invoiceDate, 'Payment due date': dueDate }, [['Invoice date', 'Payment due date']]);
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  try {
    const [[order]] = await pool.execute(
      `SELECT p.id FROM purchase_orders p
       WHERE p.id = ? AND p.status IN ('Approved', 'Partially received', 'Received')
         AND EXISTS (SELECT 1 FROM goods_receipts g WHERE g.purchase_order_id = p.id)`,
      [purchaseOrderId]
    );
    if (!order) return res.status(409).json({ message: 'The purchase order must be approved and have a goods receipt before invoicing.' });
    const [result] = await pool.execute(
      `INSERT INTO invoices
         (reference, purchase_order_id, amount, submitted_by, invoice_date, due_date, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [invoiceReference, purchaseOrderId, amount, req.user.id, invoiceDate, dueDate]
    );
    await pool.execute(
      "INSERT INTO notifications (user_id, title, body, link) VALUES (NULL, 'Invoice submitted', ?, '/invoices')",
      [`Invoice ${invoiceReference} is ready for finance review.`]
    );
    return res.status(201).json({ id: result.insertId, message: 'Invoice submitted to finance.' });
  } catch (error) { return next(error); }
});

router.patch('/invoices/:id/decision', allowRoles(...finance), async (req, res, next) => {
  const decision = req.body.decision;
  if (!['Approved', 'Rejected', 'Paid'].includes(decision)) {
    return res.status(400).json({ message: 'Decision must be Approved, Rejected, or Paid.' });
  }
  const allowedPrevious = decision === 'Paid' ? 'Approved' : 'Pending';
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `UPDATE invoices
         SET status = ?, reviewed_by = ?,
             approved_at = IF(?, UTC_TIMESTAMP(), approved_at),
             paid_at = IF(?, UTC_TIMESTAMP(), paid_at)
       WHERE id = ? AND status = ?`,
      [
        decision, req.user.id,
        decision === 'Approved' || decision === 'Paid' ? 1 : 0,
        decision === 'Paid' ? 1 : 0,
        req.params.id, allowedPrevious
      ]
    );
    if (!result.affectedRows) {
      const error = new Error(`Invoice cannot be marked ${decision.toLowerCase()} from its current status.`);
      error.status = 409;
      throw error;
    }
    await writeAudit(
      connection, req.user.id, decision.toLowerCase(), 'invoice', req.params.id,
      {}, { previousStatus: allowedPrevious, newStatus: decision }
    );
    await createNotification(
      connection, null, `Invoice ${decision.toLowerCase()}`,
      `Invoice ${req.params.id} was marked ${decision.toLowerCase()}.`, '/invoices'
    );
    await connection.commit();
    return res.json({ message: `Invoice ${decision.toLowerCase()}.` });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.get('/notifications', async (req, res, next) => {
  try {
    const [notifications] = await pool.execute(
      `SELECT n.id, n.title, n.body, n.link, n.category,
         CASE WHEN ${READ_NOTIFICATION_SQL} THEN TRUE ELSE FALSE END AS isRead,
         n.created_at AS createdAt
       FROM notifications n
       WHERE (n.user_id = ? OR n.user_id IS NULL) AND ${VALID_NOTIFICATION_SQL}
       ORDER BY n.created_at DESC LIMIT 50`,
      [req.user.id, req.user.id]
    );
    return res.json({ notifications });
  } catch (error) { return next(error); }
});

router.patch('/notifications/:id/read', async (req, res, next) => {
  try {
    const notificationId = Number(req.params.id);
    if (!Number.isInteger(notificationId) || notificationId < 1) {
      return res.status(400).json({ message: 'Invalid notification identifier.' });
    }
    const [[notification]] = await pool.execute(
      'SELECT id FROM notifications WHERE id = ? AND (user_id = ? OR user_id IS NULL) LIMIT 1',
      [notificationId, req.user.id]
    );
    if (!notification) return res.status(404).json({ message: 'Notification not found.' });
    const ids = await markNotificationRead(pool, req.user.id, notificationId);
    return res.json({ message: 'Notification marked as read.', updated: ids.length });
  } catch (error) { return next(error); }
});

export default router;
