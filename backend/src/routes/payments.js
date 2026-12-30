import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, notifyRoles, writeAudit } from '../lib/events.js';
import { completeProcurementWorkflow } from '../lib/procurement-completion.js';
import { allowRoles, apiError } from '../middleware/auth.js';
import { createMessage } from '../services/message-service.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';
import { hodDepartmentIds, placeholderList } from '../utils/department-family.js';
import {
  sendEmail, buildEmergencyPaymentApprovalEmail, buildPettyCashPaymentConfirmationEmail,
  pettyCashPaymentConfirmationLink, pettyCashPaymentMethodLabel
} from '../services/email.js';
import { createEmergencyPaymentApprovalToken, hashEmergencyPaymentApprovalToken } from './emergency-payment-approvals.js';
import {
  createPettyCashPaymentConfirmationToken, hashPettyCashPaymentConfirmationToken
} from './petty-cash-payment-confirmations.js';

const router = Router();
const FINANCE_ROLES = ['finance'];
const PETTY_CASH_ROLES = ['petty_cash'];
const PAYMENT_APPROVAL_PERMISSION = 'approve';
const DOCUMENT_TYPES = new Set([
  'application/pdf', 'text/plain', 'text/csv', 'image/png', 'image/jpeg', 'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const PROCUREMENT_FINANCE_TRANSFER_SQL = `EXISTS (
  SELECT 1 FROM payment_activity procurementTransfer
   WHERE procurementTransfer.payment_request_id = pr.id
     AND procurementTransfer.destination = 'Finance'
     AND (procurementTransfer.action = 'sent_to_finance'
       OR procurementTransfer.comments LIKE 'Sent to Finance from goods receipt for %')
)`;

// Attach the HHR/<department>/<MM>/<YY>/<0001> display reference of the
// originating requisition. Stored PR-/PAY- references are left untouched.
function withRequisitionDisplay(row) {
  if (!row || !row.requisitionReference) return row;
  return { ...row, requisitionDisplayReference: requisitionDisplayReference(row) };
}

function assignedRolesFor(user) {
  return new Set(Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role]);
}

function hasPaymentApprovalPermission(user) {
  return Array.isArray(user?.permissions) && user.permissions.some((permission) =>
    permission.action === PAYMENT_APPROVAL_PERMISSION
      && permission.subject === 'Payment' && !permission.ownUserOnly
  );
}

function isFinanceReviewRoute(method, path) {
  if (method === 'GET') {
    return path === '/finance/summary' || path === '/finance/requests'
      || /^\/finance\/requests\/\d+$/.test(path)
      || /^\/finance\/requests\/\d+\/source-documents\/\d+$/.test(path);
  }
  if (method === 'POST') {
    return /^\/finance\/requests\/\d+\/(decision|payment-method|forward)$/.test(path);
  }
  return false;
}

function requireFinanceRoleForNonEmergencyRouting(row, user) {
  if (assignedRolesFor(user).has('finance') || !hasPaymentApprovalPermission(user)) return;
  if (!row.isEmergency || Number(row.financeReviewerId) !== Number(user.id)) {
    throw httpError(403, 'Only the assigned approver may route this emergency payment request.');
  }
}

router.use((req, _res, next) => {
  const assignedRoles = assignedRolesFor(req.user);
  if (assignedRoles.has('admin')) return next();

  let requiredRoles = [];
  if (req.path.startsWith('/finance/')) {
    requiredRoles = ['finance'];
    if (!assignedRoles.has('finance') && hasPaymentApprovalPermission(req.user)
        && isFinanceReviewRoute(req.method, req.path)) return next();
  }
  else if (req.path.startsWith('/petty-cash/')) requiredRoles = ['petty_cash'];
  else if (req.path.startsWith('/hod/')) requiredRoles = ['approver'];
  else if (req.path.startsWith('/documents/')) requiredRoles = ['finance', 'petty_cash'];

  if (!requiredRoles.length || requiredRoles.some((role) => assignedRoles.has(role))) return next();
  return next(apiError(403, 'This payment workspace is not available to your assigned roles.', 'FORBIDDEN'));
});

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function id(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function text(value, limit = 1000) {
  return String(value ?? '').trim().slice(0, limit);
}

function validMomoPhoneNumber(value) {
  const digits = value.replace(/\D/g, '');
  const minimumDigits = value.startsWith('+') ? 8 : 7;
  return /^\+?[0-9](?:[0-9\s()-]*[0-9])?$/.test(value)
    && digits.length >= minimumDigits && digits.length <= 15;
}

function moneyCents(value, label = 'Amount') {
  const raw = String(value ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) throw httpError(400, `${label} must be a positive amount with up to two decimal places.`);
  const cents = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw httpError(400, `${label} must be greater than zero.`);
  return cents;
}

function amountFromCents(value) {
  return (value / 100).toFixed(2);
}

function sendStoredDocument(res, document) {
  const fileData = Buffer.from(document.fileData || []);
  if (!fileData.length || fileData.length !== Number(document.fileSize)) {
    return res.status(410).json({ message: 'This document is empty or incomplete. Contact Finance for a replacement.' });
  }
  const fileName = String(document.fileName || 'payment-document').replace(/["\\\r\n]/g, '_');
  res.setHeader('Content-Type', document.mimeType || 'application/octet-stream');
  res.setHeader('Content-Length', fileData.length);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(fileData);
}

async function transaction(res, next, work) {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const body = await work(connection);
    await connection.commit();
    return res.json(body);
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); }
      catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    if (error.code === 'ER_DUP_ENTRY') {
      return next(httpError(409, 'This payment reference or submission has already been recorded.'));
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}

// Procurement sends some requests on to Finance after HOD approval. When such a
// request is paid and closed, every Procurement user is told so they can close
// their side of the file.
async function notifyProcurementIfSent(connection, row, title, body, key) {
  if (row.hodDestination !== 'Procurement' || !row.requisitionId) return;
  await notifyRoles(connection, ['procurement'], title, body,
    `#/admin/Requests%20Received%20from%20Departments?request=${row.requisitionId}`, 'payment', {
      module: 'Payments',
      relatedRecordId: String(key),
      dedupeKey: `payment:${key}:procurement:${title}`.slice(0, 191)
    });
}

async function notifyUser(connection, userId, title, body, link, key) {
  if (!userId) return;
  await createNotification(connection, userId, title, body, link, 'payment', {
    module: 'Payments',
    relatedRecordId: String(key),
    dedupeKey: `payment:${key}:user:${userId}:${title}`.slice(0, 191)
  });
}

async function activity(connection, requestId, instructionId, paymentId, user, action, comments, previous, nextStatus, destination) {
  await connection.execute(
    `INSERT INTO payment_activity
      (payment_request_id, instruction_id, payment_id, user_id, user_role, action, comments,
       previous_status, new_status, destination)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [requestId, instructionId || null, paymentId || null, user?.id || null, user?.role || null,
      action, comments || null, previous || null, nextStatus || null, destination || null]
  );
}

async function requestById(connection, requestId, lock = false) {
  const [rows] = await connection.execute(
    `SELECT pr.id, pr.reference, pr.requisition_id AS requisitionId,
       pr.purchase_order_id AS purchaseOrderId, pr.original_document_ref AS originalDocumentRef,
       pr.department_id AS departmentId, pr.requester_id AS requesterId,
       pr.finance_reviewer_id AS financeReviewerId, pr.is_emergency AS isEmergency,
       pr.supervisor_id AS supervisorId,
       pr.hod_id AS hodId, pr.title, pr.purpose, pr.amount, pr.amount_paid AS amountPaid,
       pr.currency, pr.required_payment_date AS requiredPaymentDate, pr.supplier_id AS supplierId,
       pr.supplier_name AS supplierName, pr.recipient_name AS recipientName, pr.status,
       pr.finance_decision AS financeDecision, pr.finance_decision_at AS financeDecisionAt,
       pr.finance_decided_by AS financeDecidedBy, pr.finance_reason AS financeReason,
       pr.payment_method AS paymentMethod, pr.payment_method_selected_by AS paymentMethodSelectedBy,
       pr.bank_name AS bankName, pr.bank_transfer_number AS bankTransferNumber,
       pr.payment_method_selected_at AS paymentMethodSelectedAt, methodBy.name AS paymentMethodSelectedByName,
       pr.forwarded_to_petty_cash_at AS forwardedToPettyCashAt,
       pr.created_at AS createdAt, ${REQUISITION_DISPLAY_SQL},
       r.reference AS requisitionReference, r.title AS requisitionTitle, r.status AS requisitionStatus,
       r.hod_decision AS hodDecision, r.hod_decision_at AS hodDecisionAt,
       r.hod_comments AS hodComments, r.hod_rejection_reason AS hodRejectionReason,
       r.finance_review_status AS financeReviewStatus, r.finance_reviewed_at AS financeReviewedAt,
       r.finance_notes AS financeNotes,
       r.justification, r.required_by AS requisitionRequiredBy, r.hod_destination AS hodDestination,
       r.finance_forwarded_at AS financeForwardedAt,
       ${PROCUREMENT_FINANCE_TRANSFER_SQL} AS procurementFinanceForwarded,
       d.name AS department, requester.name AS requesterName, supervisor.name AS supervisorName,
       hod.name AS hodName, finance.name AS financeName, financeReviewer.name AS financeReviewerName,
       i.id AS instructionId,
       pettyForwarder.name AS forwardedByName,
       i.reference AS instructionReference, i.status AS instructionStatus,
       i.forwarded_at AS instructionForwardedAt, i.accepted_at AS instructionAcceptedAt,
       COALESCE((SELECT SUM(pay.amount) FROM petty_cash_payments pay
          JOIN petty_cash_instructions pi ON pi.id = pay.instruction_id
         WHERE pi.payment_request_id = pr.id), 0) AS paidAmount
     FROM payment_requests pr
     LEFT JOIN requisitions r ON r.id = pr.requisition_id
     LEFT JOIN departments d ON d.id = pr.department_id
     LEFT JOIN users requester ON requester.id = pr.requester_id
     LEFT JOIN users supervisor ON supervisor.id = pr.supervisor_id
     LEFT JOIN users hod ON hod.id = pr.hod_id
     LEFT JOIN users finance ON finance.id = pr.finance_decided_by
     LEFT JOIN users financeReviewer ON financeReviewer.id = pr.finance_reviewer_id
     LEFT JOIN users methodBy ON methodBy.id = pr.payment_method_selected_by
     LEFT JOIN users pettyForwarder ON pettyForwarder.id = pr.forwarded_to_petty_cash_by
     LEFT JOIN petty_cash_instructions i ON i.payment_request_id = pr.id
     WHERE pr.id = ?
     LIMIT 1`,
    [requestId]
  );
  const row = rows[0];
  if (row && lock) {
    await connection.execute('SELECT id FROM payment_requests WHERE id = ? FOR UPDATE', [requestId]);
    if (row.instructionId) await connection.execute('SELECT id FROM petty_cash_instructions WHERE id = ? FOR UPDATE', [row.instructionId]);
  }
  return withRequisitionDisplay(row) || null;
}

async function paymentDetail(connection, row, { includeMomoIdentification = false } = {}) {
  const [items] = row.requisitionId
    ? await connection.execute(
      `SELECT item_name AS itemName, description, quantity, unit, estimated_unit_cost AS estimatedUnitCost
         FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [row.requisitionId]
    )
    : await connection.execute(
      `SELECT item_name AS itemName, description, quantity, unit, NULL AS estimatedUnitCost
         FROM payment_request_items WHERE payment_request_id = ? ORDER BY id`,
      [row.id]
    );
  const [documents] = await connection.execute(
    `SELECT id, instruction_id AS instructionId, payment_id AS paymentId, document_type AS documentType,
       file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, created_at AS createdAt
     FROM payment_documents
      WHERE payment_request_id = ? AND source_requisition_attachment_id IS NULL
      ORDER BY created_at, id`,
    [row.id]
  );
  const [sourceDocuments] = row.requisitionId
    ? await connection.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize,
          created_at AS createdAt, TRUE AS isSourceDocument
         FROM requisition_attachments WHERE requisition_id = ? ORDER BY created_at, id`,
      [row.requisitionId]
    )
    : [[]];
  const [payments] = row.instructionId
    ? await connection.execute(
      `SELECT p.id, p.amount, p.payment_method AS paymentMethod,
          ${includeMomoIdentification
    ? 'p.momo_identification_type AS momoIdentificationType, p.momo_identification_value AS momoIdentificationValue'
    : 'NULL AS momoIdentificationType, NULL AS momoIdentificationValue'},
          p.payment_date AS paymentDate, p.recipient_name AS recipientName,
          p.payment_reference AS paymentReference, p.remarks, p.paid_by AS paidBy, payer.name AS paidByName,
          p.created_at AS createdAt
         FROM petty_cash_payments p LEFT JOIN users payer ON payer.id = p.paid_by
        WHERE p.instruction_id = ? ORDER BY p.created_at, p.id`,
      [row.instructionId]
    )
    : [[]];
  // Who actually paid: the Petty Cash officer(s) who disbursed, or the Finance
  // officer who completed the bank transfer.
  const pettyCashPaid = payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  let paidByName = [...new Set(payments.map((payment) => payment.paidByName).filter(Boolean))].join(', ') || null;
  if (!paidByName && row.paymentMethod === 'Bank Transfer') {
    const [[completion]] = await connection.execute(
      `SELECT u.name FROM payment_activity pa JOIN users u ON u.id = pa.user_id
        WHERE pa.payment_request_id = ? AND pa.action = 'Payment completed by bank transfer'
        ORDER BY pa.id DESC LIMIT 1`,
      [row.id]
    );
    paidByName = completion?.name || null;
  }
  const [history] = await connection.execute(
    `SELECT pa.id, pa.action, pa.comments, pa.previous_status AS previousStatus,
        pa.new_status AS newStatus, pa.destination, pa.created_at AS createdAt,
        u.name AS userName, u.role AS userRole
       FROM payment_activity pa LEFT JOIN users u ON u.id = pa.user_id
      WHERE pa.payment_request_id = ? ORDER BY pa.created_at, pa.id`,
    [row.id]
  );
  return {
    ...row, items, documents, sourceDocuments, payments, history,
    paidByName,
    pettyCashPaidAmount: payments.length ? pettyCashPaid.toFixed(2) : null
  };
}

function parseDocument(input, required = false) {
  if (!input && !required) return null;
  if (!input || typeof input !== 'object') throw httpError(400, 'Attach the payment proof document.');
  const fileName = text(input.fileName || input.name, 255);
  const mimeType = text(input.mimeType || input.type, 150).toLowerCase();
  const encoded = String(input.data || '').replace(/^data:[^,]*;base64,/, '');
  if (!fileName || !DOCUMENT_TYPES.has(mimeType)) throw httpError(400, 'The attached document type is not supported.');
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw httpError(400, 'The attached document is not valid base64 data.');
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > MAX_DOCUMENT_BYTES) throw httpError(400, 'The attached document must be smaller than 5 MB.');
  return { fileName, mimeType, buffer };
}

async function assertFinanceRequest(connection, requestId, user, lock = false) {
  const row = await requestById(connection, requestId, lock);
  const isAssignedEmergency = row?.isEmergency &&
    Number(row.financeReviewerId) === Number(user?.id);
  const isProcurementForwarded = Number(row?.procurementFinanceForwarded) === 1;
  if (!row || (!row.financeForwardedAt && !isAssignedEmergency && !isProcurementForwarded)) {
    throw httpError(404, 'Finance payment request not found.');
  }
  return row;
}

async function assertHodRequest(connection, requestId, user) {
  const hodIds = await hodDepartmentIds(connection, user.id, user.departmentId);
  const [rows] = hodIds.length ? await connection.execute(
    `SELECT pr.id
       FROM payment_requests pr
       JOIN requisitions r ON r.id = pr.requisition_id
      WHERE pr.id = ? AND r.hod_destination = 'Finance'
        AND pr.department_id IN (${placeholderList(hodIds)})`,
    [requestId, ...hodIds]
  ) : [[]];
  if (!rows.length) throw httpError(404, 'Payment request not found.');
  return requestById(connection, requestId);
}

router.post('/hod/requests/:id/resubmit', allowRoles('approver'), (_req, res) =>
  res.status(410).json({ message: 'HOD payment request resubmission is no longer available.' }));

router.get('/hod/requests', allowRoles('approver'), async (req, res, next) => {
  try {
    const hodIds = await hodDepartmentIds(pool, req.user.id, req.user.departmentId);
    if (!hodIds.length) return res.json({ requests: [] });
    const [requests] = await pool.execute(
      `SELECT pr.id, pr.reference, pr.original_document_ref AS originalDocumentRef, pr.title,
          pr.purpose, pr.amount, pr.amount_paid AS amountPaid, pr.currency, pr.status,
          pr.recipient_name AS recipientName, pr.required_payment_date AS requiredPaymentDate,
          pr.created_at AS createdAt, r.id AS requisitionId, r.reference AS requisitionReference, ${REQUISITION_DISPLAY_SQL},
          d.name AS department, requester.name AS requesterName,
          i.id AS instructionId, i.reference AS instructionReference, i.status AS instructionStatus,
          COALESCE((SELECT SUM(pay.amount) FROM petty_cash_payments pay
            JOIN petty_cash_instructions pi ON pi.id = pay.instruction_id
           WHERE pi.payment_request_id = pr.id), 0) AS paidAmount
         FROM payment_requests pr JOIN requisitions r ON r.id = pr.requisition_id
         LEFT JOIN departments d ON d.id = pr.department_id
         LEFT JOIN users requester ON requester.id = pr.requester_id
         LEFT JOIN petty_cash_instructions i ON i.payment_request_id = pr.id
        WHERE r.hod_destination = 'Finance'
          AND pr.department_id IN (${placeholderList(hodIds)})
        ORDER BY pr.created_at DESC, pr.id DESC`,
      hodIds
    );
    return res.json({ requests: requests.map(withRequisitionDisplay) });
  } catch (error) { return next(error); }
});

router.get('/hod/requests/:id', allowRoles('approver'), async (req, res, next) => {
  const requestId = id(req.params.id);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  try {
    const row = await assertHodRequest(pool, requestId, req.user);
    return res.json({ request: await paymentDetail(pool, row) });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/emergency-requests', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const [requests] = await pool.execute(
      `SELECT pr.id, pr.reference, pr.title, pr.purpose AS description, pr.request_type AS requestType, pr.amount,
          pr.currency, pr.required_payment_date AS requestedDate, pr.status,
          pr.finance_decision AS financeDecision, pr.finance_reason AS financeReason,
          pr.created_at AS createdAt,
          approval.recipient_name AS approverName,
          approval.recipient_email AS approverEmail,
          approval.status AS approvalStatus,
          approval.decided_at AS approvedAt,
          d.name AS displayDepartment,
          (SELECT COUNT(*) FROM payment_requests rr
            WHERE rr.is_emergency = 1 AND rr.requester_id = pr.requester_id AND rr.id <= pr.id)
            AS displayDepartmentSequence,
          CASE
            WHEN approval.payment_method = 'MoMo' AND approval.momo_identification_type = 'PHONE_NUMBER'
              THEN CONCAT('MoMo (Phone: ', approval.momo_identification_value, ')')
            WHEN approval.payment_method = 'MoMo' AND approval.momo_identification_type = 'MOMO_CODE'
              THEN CONCAT('MoMo (Code: ', approval.momo_identification_value, ')')
            WHEN approval.payment_method = 'In hand' THEN 'In hand'
            ELSE NULL
          END AS requestedPaymentMethod,
          (SELECT GROUP_CONCAT(
              CONCAT(
                DATE_FORMAT(p.payment_date, '%Y-%m-%d'), ': ',
                p.amount, ' ', pr.currency, ' via ',
                CASE
                  WHEN p.payment_method = 'MoMo' AND p.momo_identification_type = 'PHONE_NUMBER'
                    THEN CONCAT('MoMo (Phone: ', p.momo_identification_value, ')')
                  WHEN p.payment_method = 'MoMo' AND p.momo_identification_type = 'MOMO_CODE'
                    THEN CONCAT('MoMo (Code: ', p.momo_identification_value, ')')
                  WHEN p.payment_method = 'In hand' AND COALESCE(p.handover_details, '') <> ''
                    THEN CONCAT('In hand (', p.handover_details, ')')
                  ELSE COALESCE(p.payment_method, 'Not recorded')
                END
              )
              ORDER BY p.payment_date, p.id SEPARATOR '; '
            )
             FROM petty_cash_payments p
             JOIN petty_cash_instructions i ON i.id = p.instruction_id
            WHERE i.payment_request_id = pr.id) AS paymentMethodUsed
         FROM payment_requests pr
         LEFT JOIN users requester ON requester.id = pr.requester_id
         LEFT JOIN departments d ON d.id = COALESCE(pr.department_id, requester.department_id)
         LEFT JOIN emergency_payment_approval_requests approval
           ON approval.payment_request_id = pr.id
        WHERE pr.is_emergency = 1 AND pr.requester_id = ?
        ORDER BY pr.created_at DESC, pr.id DESC`,
      [req.user.id]
    );
    return res.json({ requests: requests.map((row) => {
      const displayReference = requisitionDisplayReference(row);
      return { ...row, reference: displayReference, displayReference };
    }) });
  } catch (error) { return next(error); }
});

router.post('/petty-cash/emergency-requests', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  const title = text(req.body?.title, 180);
  const description = text(req.body?.description, 5000);
  const requestedDate = text(req.body?.requestedDate, 10);
  const recipientName = text(req.body?.recipientName, 150);
  const recipientEmail = text(req.body?.recipientEmail, 190);
  const paymentMethod = text(req.body?.paymentMethod, 40);
  const momoIdentificationType = text(req.body?.momoIdentificationType, 20);
  const rawMomoIdentificationValue = req.body?.momoIdentificationValue;
  let momoIdentificationValue = null;
  if (!['MoMo', 'In hand'].includes(paymentMethod)) {
    return res.status(400).json({ message: 'Choose a payment method: phone number, in hand, or MoMo code.' });
  }
  if (paymentMethod === 'MoMo') {
    if (!['PHONE_NUMBER', 'MOMO_CODE'].includes(momoIdentificationType)) {
      return res.status(400).json({ message: 'Choose a MoMo phone number or MoMo code.' });
    }
    if (typeof rawMomoIdentificationValue !== 'string' || !rawMomoIdentificationValue.trim()) {
      return res.status(400).json({ message: 'Enter the selected MoMo phone number or code.' });
    }
    momoIdentificationValue = rawMomoIdentificationValue.trim();
    if (momoIdentificationType === 'PHONE_NUMBER' && !validMomoPhoneNumber(momoIdentificationValue)) {
      return res.status(400).json({ message: 'Enter a valid MoMo phone number with 7 to 15 digits, including its country code when applicable.' });
    }
    if (momoIdentificationType === 'MOMO_CODE' && momoIdentificationValue.length > 120) {
      return res.status(400).json({ message: 'The MoMo code must be 120 characters or fewer.' });
    }
  } else if (momoIdentificationType || (typeof rawMomoIdentificationValue === 'string' && rawMomoIdentificationValue.trim())) {
    return res.status(400).json({ message: 'Phone number and MoMo code details are only valid for MoMo payments.' });
  }
  const parsedRequestedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
    ? new Date(`${requestedDate}T00:00:00Z`) : null;
  let amountCents;
  try {
    amountCents = moneyCents(req.body?.amount, 'Amount');
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  const requestType = String(req.body?.requestType || '').trim().toUpperCase();
  const isService = requestType === 'SERVICE';
  const isGoods = requestType === 'GOODS';
  if (!isGoods && !isService) {
    return res.status(400).json({ message: 'Select Goods or Service as the request type.' });
  }
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const items = rawItems
    .map((item) => ({
      itemName: text(item?.itemName ?? item?.item_name ?? item?.name, 255),
      description: text(item?.description, 2000),
      quantity: Number(item?.quantity),
      unit: text(item?.unit, 50) || 'unit',
      remarks: text(item?.remarks, 500)
    }))
    .filter((item) => item.itemName || item.description || item.remarks || (Number.isFinite(item.quantity) && item.quantity > 0));
  if (isGoods && items.length === 0) {
    return res.status(400).json({ message: 'Add at least one item for a goods emergency request.' });
  }
  for (const [index, item] of items.entries()) {
    if (!item.itemName) return res.status(400).json({ message: `Item ${index + 1} needs a name.` });
    if (!Number.isFinite(item.quantity) || item.quantity < 1) return res.status(400).json({ message: `Item ${index + 1} needs a quantity of at least 1.` });
  }
  if (!title) return res.status(400).json({ message: 'Enter a title for the emergency payment request.' });
  if (!description) return res.status(400).json({ message: 'Enter a description for the emergency payment request.' });
  if (!recipientName) return res.status(400).json({ message: 'Enter the name of the person who will approve or reject the request.' });
  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return res.status(400).json({ message: 'Enter a valid email address for the approval recipient.' });
  }
  if (!parsedRequestedDate || Number.isNaN(parsedRequestedDate.getTime())
      || parsedRequestedDate.toISOString().slice(0, 10) !== requestedDate) {
    return res.status(400).json({ message: 'Enter a valid requested payment date.' });
  }
  const reference = `PCER-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [created] = await connection.execute(
      `INSERT INTO payment_requests
        (reference, original_document_ref, requester_id, finance_reviewer_id, is_emergency,
         title, purpose, request_type, amount, currency, required_payment_date, status)
       VALUES (?, 'Petty Cash Emergency', ?, NULL, 1, ?, ?, ?, ?, 'RWF', ?, 'Pending Finance Review')`,
      [reference, req.user.id, title, description, requestType, amountFromCents(amountCents), requestedDate]
    );
    const requestId = Number(created.insertId);
    for (const item of items) {
      await connection.execute(
        `INSERT INTO payment_request_items
          (payment_request_id, item_name, description, quantity, unit, remarks)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [requestId, item.itemName, item.description || null, item.quantity, item.unit || null, item.remarks || null]
      );
    }
    const [[displayData]] = await connection.execute(
      `SELECT pr.created_at AS createdAt, d.name AS displayDepartment,
          (SELECT COUNT(*) FROM payment_requests rr
            WHERE rr.is_emergency = 1 AND rr.requester_id = pr.requester_id AND rr.id <= pr.id)
            AS displayDepartmentSequence
         FROM payment_requests pr
         LEFT JOIN users requester ON requester.id = pr.requester_id
         LEFT JOIN departments d ON d.id = COALESCE(pr.department_id, requester.department_id)
        WHERE pr.id = ?`,
      [requestId]
    );
    const displayReference = requisitionDisplayReference(displayData);
    await activity(connection, requestId, null, null, req.user,
      'Emergency Petty Cash request submitted', description, 'Draft', 'Pending Finance Review', recipientName);
    await writeAudit(connection, req.user.id, 'emergency_payment_requested', 'payment_request', requestId,
      { reference, title, amount: amountFromCents(amountCents), requestedDate, recipientName, recipientEmail },
      { previousStatus: 'Draft', newStatus: 'Pending Finance Review' });
    const rawToken = createEmergencyPaymentApprovalToken();
    const sentAt = new Date();
    const expiresAt = new Date(sentAt.getTime() + (7 * 24 * 60 * 60 * 1000));
    await connection.execute(
      `INSERT INTO emergency_payment_approval_requests
        (payment_request_id, payment_reference, sender_user_id, sender_name, sender_email,
         recipient_name, recipient_email, payment_method, momo_identification_type,
         momo_identification_value, token_hash, status, sent_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [requestId, reference, req.user.id, req.user.name, req.user.email,
        recipientName, recipientEmail, paymentMethod, momoIdentificationType || null,
        momoIdentificationValue, hashEmergencyPaymentApprovalToken(rawToken),
        sentAt, expiresAt]
    );
    const delivery = await sendEmail(buildEmergencyPaymentApprovalEmail({
      recipientName,
      recipientEmail,
      reference: displayReference,
      title,
      amount: amountFromCents(amountCents),
      requestedDate,
      paymentMethod,
      momoIdentificationType,
      momoIdentificationValue,
      senderName: req.user.name,
      rawToken
    }));
    await connection.commit();
    return res.status(201).json({
      requestId,
      reference: displayReference,
      displayReference,
      status: 'Pending Finance Review',
      message: delivery.ok ? `Emergency payment request sent for approval to ${recipientName}.`
        : `Emergency payment request saved, but the approval email could not be delivered: ${delivery.reason || delivery.error?.message || 'email provider error'}.`,
      emailDelivery: delivery
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.get('/finance/summary', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  try {
    const [[stats]] = await pool.execute(
      `SELECT COUNT(*) AS total,
          COALESCE(SUM(pr.status IN ('Pending Finance Review','Returned for Clarification')), 0) AS pending,
          COALESCE(SUM(pr.status = 'Finance Approved'), 0) AS approved,
          COALESCE(SUM(pr.status IN ('Sent to Petty Cash','Pending Petty Cash Acceptance','Petty Cash Accepted','Payment in Progress','Partially Paid')), 0) AS withPettyCash,
          COALESCE(SUM(pr.status = 'Payment Completed'), 0) AS completed,
          COALESCE(SUM(pr.status = 'Finance Rejected'), 0) AS rejected
         FROM payment_requests pr LEFT JOIN requisitions r ON r.id = pr.requisition_id
        WHERE r.finance_forwarded_at IS NOT NULL
           OR ${PROCUREMENT_FINANCE_TRANSFER_SQL}
           OR (pr.is_emergency = 1 AND pr.finance_reviewer_id = ?)`,
      [req.user.id]
    );
    const [requestsByDepartment] = await pool.execute(
      `SELECT d.name AS department, COUNT(r.id) AS total
         FROM departments d
         LEFT JOIN departments request_department
           ON request_department.id = d.id OR request_department.parent_id = d.id
         LEFT JOIN requisitions r
           ON r.department_id = request_department.id AND r.finance_forwarded_at IS NOT NULL
        WHERE LOWER(TRIM(d.name)) NOT IN (
          'administration', 'it', 'procurement', 'procurement committee', 'stores'
        )
          AND d.parent_id IS NULL
        GROUP BY d.id, d.name
        ORDER BY d.name ASC`
    );
    return res.json({
      stats: Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, Number(value) || 0])),
      requestsByDepartment: requestsByDepartment.map((row) => ({
        department: row.department,
        total: Number(row.total) || 0
      }))
    });
  } catch (error) { return next(error); }
});

router.get('/finance/requests', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  try {
    const status = text(req.query.status, 80);
    const search = text(req.query.search, 120);
    const conditions = [`(r.finance_forwarded_at IS NOT NULL OR ${PROCUREMENT_FINANCE_TRANSFER_SQL}
      OR (pr.is_emergency = 1 AND pr.finance_reviewer_id = ?))`];
    const params = [req.user.id];
    if (status && status.toLowerCase() !== 'all') {
      const statuses = status.split(',').map((item) => item.trim()).filter(Boolean);
      if (statuses.length) {
        conditions.push(`pr.status IN (${statuses.map(() => '?').join(',')})`);
        params.push(...statuses);
      }
    }
    if (search) {
      const pattern = `%${search}%`;
      conditions.push('(pr.reference LIKE ? OR pr.original_document_ref LIKE ? OR pr.title LIKE ? OR pr.recipient_name LIKE ? OR d.name LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    const [rows] = await pool.execute(
      `SELECT pr.id, pr.reference, pr.original_document_ref AS originalDocumentRef,
          pr.title, pr.purpose, pr.amount, pr.amount_paid AS amountPaid, pr.currency,
          pr.required_payment_date AS requiredPaymentDate, pr.recipient_name AS recipientName,
          pr.supplier_name AS supplierName, pr.status, pr.finance_decision AS financeDecision,
          pr.is_emergency AS isEmergency, pr.finance_reviewer_id AS financeReviewerId,
          pr.finance_reason AS financeReason, pr.payment_method AS paymentMethod,
          pr.created_at AS createdAt, pr.updated_at AS updatedAt, r.id AS requisitionId,
          r.reference AS requisitionReference, ${REQUISITION_DISPLAY_SQL}, d.name AS department,
          requester.name AS requesterName, supervisor.name AS supervisorName, hod.name AS hodName,
          reviewer.name AS financeReviewerName,
          i.id AS instructionId, i.reference AS instructionReference, i.status AS instructionStatus,
          COALESCE((SELECT SUM(pay.amount) FROM petty_cash_payments pay
            JOIN petty_cash_instructions pi ON pi.id = pay.instruction_id
           WHERE pi.payment_request_id = pr.id), 0) AS paidAmount
       FROM payment_requests pr
       LEFT JOIN requisitions r ON r.id = pr.requisition_id
       LEFT JOIN departments d ON d.id = pr.department_id
       LEFT JOIN users requester ON requester.id = pr.requester_id
       LEFT JOIN users supervisor ON supervisor.id = pr.supervisor_id
       LEFT JOIN users hod ON hod.id = pr.hod_id
       LEFT JOIN users reviewer ON reviewer.id = pr.finance_reviewer_id
       LEFT JOIN petty_cash_instructions i ON i.payment_request_id = pr.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY pr.created_at DESC, pr.id DESC`,
      params
    );
    return res.json({ requests: rows.map(withRequisitionDisplay) });
  } catch (error) { return next(error); }
});

router.get('/finance/emergency-payments', allowRoles(...FINANCE_ROLES), async (_req, res, next) => {
  try {
    const [payments] = await pool.execute(
      `SELECT pr.id, pr.reference, pr.title, pr.purpose AS description, pr.currency,
          pr.amount, pr.amount_paid AS amountPaid, pr.status AS paymentStatus,
          pr.required_payment_date AS requestedDate, pr.created_at AS createdAt,
          approval.status AS approvalStatus, approval.decided_at AS approvedAt,
          approval.decision_comment AS approvalComment,
          approval.recipient_name AS approverName, approval.recipient_email AS approverEmail,
          emergencyDepartment.name AS displayDepartment,
          (SELECT COUNT(*) FROM payment_requests rr
            WHERE rr.is_emergency = 1 AND rr.requester_id = pr.requester_id AND rr.id <= pr.id)
            AS displayDepartmentSequence,
          CASE
            WHEN approval.payment_method = 'MoMo' AND approval.momo_identification_type = 'PHONE_NUMBER'
              THEN CONCAT('MoMo (Phone: ', approval.momo_identification_value, ')')
            WHEN approval.payment_method = 'MoMo' AND approval.momo_identification_type = 'MOMO_CODE'
              THEN CONCAT('MoMo (Code: ', approval.momo_identification_value, ')')
            WHEN approval.payment_method = 'In hand' THEN 'In hand'
            ELSE NULL
          END AS requestedPaymentMethod,
          requester.name AS requesterName,
          (SELECT instruction.reference FROM petty_cash_instructions instruction
            WHERE instruction.payment_request_id = pr.id
            ORDER BY instruction.id DESC LIMIT 1) AS instructionReference,
          (SELECT GROUP_CONCAT(payment.payment_reference ORDER BY payment.id SEPARATOR ', ')
             FROM petty_cash_payments payment
             JOIN petty_cash_instructions instruction ON instruction.id = payment.instruction_id
            WHERE instruction.payment_request_id = pr.id) AS paymentReferences,
          (SELECT GROUP_CONCAT(DISTINCT officer.name ORDER BY officer.name SEPARATOR ', ')
             FROM petty_cash_payments payment
             JOIN petty_cash_instructions instruction ON instruction.id = payment.instruction_id
             JOIN users officer ON officer.id = payment.paid_by
            WHERE instruction.payment_request_id = pr.id) AS paidByName,
          (SELECT MAX(payment.payment_date)
             FROM petty_cash_payments payment
             JOIN petty_cash_instructions instruction ON instruction.id = payment.instruction_id
            WHERE instruction.payment_request_id = pr.id) AS paidAt,
          (SELECT GROUP_CONCAT(
              CONCAT(
                DATE_FORMAT(payment.payment_date, '%Y-%m-%d'), ': ',
                payment.amount, ' ', pr.currency, ' via ',
                CASE
                  WHEN payment.payment_method = 'MoMo' AND payment.momo_identification_type = 'PHONE_NUMBER'
                    THEN CONCAT('MoMo (Phone: ', payment.momo_identification_value, ')')
                  WHEN payment.payment_method = 'MoMo' AND payment.momo_identification_type = 'MOMO_CODE'
                    THEN CONCAT('MoMo (Code: ', payment.momo_identification_value, ')')
                  WHEN payment.payment_method = 'In hand' AND COALESCE(payment.handover_details, '') <> ''
                    THEN CONCAT('In hand (', payment.handover_details, ')')
                  ELSE COALESCE(payment.payment_method, 'Not recorded')
                END
              )
              ORDER BY payment.payment_date, payment.id SEPARATOR '; '
            )
             FROM petty_cash_payments payment
             JOIN petty_cash_instructions instruction ON instruction.id = payment.instruction_id
            WHERE instruction.payment_request_id = pr.id) AS paymentMethodUsed,
          (SELECT GROUP_CONCAT(DISTINCT confirmation.status ORDER BY confirmation.status SEPARATOR ', ')
             FROM petty_cash_payment_confirmations confirmation
            WHERE confirmation.payment_request_id = pr.id) AS confirmationStatus
         FROM payment_requests pr
         LEFT JOIN users requester ON requester.id = pr.requester_id
         LEFT JOIN departments emergencyDepartment
           ON emergencyDepartment.id = COALESCE(pr.department_id, requester.department_id)
         JOIN emergency_payment_approval_requests approval
           ON approval.payment_request_id = pr.id AND approval.status = 'Approved'
        WHERE pr.is_emergency = 1
        ORDER BY pr.created_at DESC, pr.id DESC`
    );
    return res.json({ payments: payments.map((row) => {
      const displayReference = requisitionDisplayReference(row);
      return { ...row, reference: displayReference, displayReference };
    }) });
  } catch (error) { return next(error); }
});

router.get('/finance/requests/:id', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  try {
    const row = await assertFinanceRequest(pool, requestId, req.user);
    return res.json({ request: await paymentDetail(pool, row, { includeMomoIdentification: true }) });
  } catch (error) { return next(error); }
});

router.get('/finance/requests/:id/source-documents/:attachmentId', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  const attachmentId = id(req.params.attachmentId);
  if (!requestId || !attachmentId) return res.status(400).json({ message: 'Invalid document identifier.' });
  try {
    const request = await assertFinanceRequest(pool, requestId, req.user);
    const [rows] = await pool.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, file_data AS fileData
         FROM requisition_attachments WHERE id = ? AND requisition_id = ? LIMIT 1`,
      [attachmentId, request.requisitionId]
    );
    const doc = rows[0];
    if (!doc) return res.status(404).json({ message: 'Document not found.' });
    return sendStoredDocument(res, doc);
  } catch (error) { return next(error); }
});

router.get('/hod/requests/:id/source-documents/:attachmentId', allowRoles('approver'), async (req, res, next) => {
  const requestId = id(req.params.id);
  const attachmentId = id(req.params.attachmentId);
  if (!requestId || !attachmentId) return res.status(400).json({ message: 'Invalid document identifier.' });
  try {
    const request = await assertHodRequest(pool, requestId, req.user);
    const [rows] = await pool.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType,
          file_size AS fileSize, file_data AS fileData
         FROM requisition_attachments WHERE id = ? AND requisition_id = ? LIMIT 1`,
      [attachmentId, request.requisitionId]
    );
    const document = rows[0];
    if (!document) return res.status(404).json({ message: 'Original request document not found.' });
    return sendStoredDocument(res, document);
  } catch (error) { return next(error); }
});

router.post('/finance/requests/:id/decision', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  const decision = text(req.body.decision, 40);
  const reason = text(req.body.reason ?? req.body.comments, 3000);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  if (!['Approved', 'Rejected', 'Returned for Clarification'].includes(decision)) {
    return res.status(400).json({ message: 'Choose Accept, Reject, or Return for Clarification.' });
  }
  if (!reason) return res.status(400).json({ message: 'A comment is required for every Finance decision.' });
  return transaction(res, next, async (connection) => {
    const row = await assertFinanceRequest(connection, requestId, req.user, true);
    if (!['Pending Finance Review', 'Returned for Clarification'].includes(row.status)) {
      throw httpError(409, 'This payment request has already received a Finance decision.');
    }
    // Finance approves on the comment alone; the payment amount is entered
    // when the payment method is chosen. An amount sent here is still kept.
    let amount = row.amount;
    const submittedAmount = text(req.body.amount, 30);
    if (decision === 'Approved' && submittedAmount) {
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(submittedAmount) || Number(submittedAmount) <= 0) {
        throw httpError(400, 'The payment amount must be a positive amount with up to two decimal places.');
      }
      amount = Number(submittedAmount).toFixed(2);
    }
    const status = decision === 'Approved' ? 'Finance Approved'
      : decision === 'Rejected' ? 'Finance Rejected' : 'Returned for Clarification';
    await connection.execute(
      `UPDATE payment_requests SET amount = ?, status = ?, finance_decision = ?, finance_decision_at = NOW(),
          finance_decided_by = ?, finance_reason = ?, finance_comments = ? WHERE id = ?`,
      [amount, status, decision, req.user.id, reason || null, reason || null, requestId]
    );
    if (row.requisitionId) {
      await connection.execute(
        `UPDATE requisitions SET status = ?, finance_review_status = ?,
            finance_reviewed_by = ?, finance_reviewed_at = NOW(), finance_notes = ?
          WHERE id = ?`,
        [status, decision === 'Approved' ? 'Completed' : 'Pending',
          req.user.id, reason || null, row.requisitionId]
      );
    }
    const decisionLabel = decision === 'Approved' ? 'Accepted'
      : decision === 'Rejected' ? 'Rejected' : 'Returned for Clarification';
    await activity(connection, requestId, null, null, req.user,
      `Finance ${decisionLabel}`, reason, row.status, status, 'Finance');
    await writeAudit(connection, req.user.id, `finance_payment_${decision.toLowerCase().replaceAll(' ', '_')}`,
      'payment_request', requestId, { reference: row.reference, reason }, { previousStatus: row.status, newStatus: status });
    const title = decision === 'Approved' ? 'Payment request accepted by Finance'
      : decision === 'Rejected' ? 'Payment request rejected by Finance' : 'Payment request returned for clarification';
    const bodyDecision = decision === 'Approved' ? 'accepted' : decision.toLowerCase();
    const body = `${row.reference} (${row.requisitionDisplayReference || row.originalDocumentRef || row.reference}) was ${bodyDecision} by ${req.user.name}.${reason ? ` ${reason}` : ''}`;
    const destination = `#/hod/Payment%20Requests?request=${requestId}`;
    await notifyUser(connection, row.hodId, title, body, destination, requestId);
    await notifyUser(connection, row.supervisorId, title, body, `#/supervisor/Procurement%20Requests?request=${row.requisitionId}`, requestId);
    await notifyUser(connection, row.requesterId, title, body,
      row.isEmergency ? '#/petty-cash/Requests%20from%20Finance'
        : `#/requester/My%20Procurement%20Requests?request=${row.requisitionId}`, requestId);
    return { requestId, status, decision };
  });
});

router.post('/finance/requests/:id/payment-method', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  const method = text(req.body.method, 40);
  const bankName = text(req.body.bankName, 150);
  const bankTransferNumber = text(req.body.bankTransferNumber, 100);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  if (!['Petty Cash', 'Bank Transfer'].includes(method)) {
    return res.status(400).json({ message: 'Choose Petty Cash or Bank Transfer as the payment method.' });
  }
  if (method === 'Bank Transfer' && (!bankName || !bankTransferNumber)) {
    return res.status(400).json({ message: 'Enter the bank name and the bank transfer number.' });
  }
  const submittedAmount = text(req.body.amount, 30);
  return transaction(res, next, async (connection) => {
    const row = await assertFinanceRequest(connection, requestId, req.user, true);
    requireFinanceRoleForNonEmergencyRouting(row, req.user);
    if (row.status !== 'Finance Approved') throw httpError(409, 'Only a Finance-accepted request can be assigned a payment method.');
    if (row.isEmergency && method !== 'Petty Cash') {
      throw httpError(400, 'Emergency Petty Cash requests must be assigned to Petty Cash for payment.');
    }
    // A bank transfer carries the amount Finance pays, so it is required here.
    // Petty Cash records the amount when the officer disburses, so Finance may skip it.
    if (method === 'Bank Transfer' || submittedAmount) {
      const amountCents = moneyCents(submittedAmount || row.amount, 'Payment amount');
      await connection.execute('UPDATE payment_requests SET amount = ? WHERE id = ?', [amountFromCents(amountCents), requestId]);
    }
    if (method === 'Petty Cash') {
      await connection.execute(
        `UPDATE payment_requests SET payment_method = ?, bank_name = NULL, bank_transfer_number = NULL,
            payment_method_selected_by = ?, payment_method_selected_at = NOW()
          WHERE id = ?`,
        [method, req.user.id, requestId]
      );
      await activity(connection, requestId, null, null, req.user, 'Payment method selected', method, row.status, row.status, method);
      await writeAudit(connection, req.user.id, 'payment_method_selected', 'payment_request', requestId,
        { method }, { previousStatus: row.status, newStatus: row.status });
      return { requestId, paymentMethod: method };
    }
    // Bank Transfer is paid by Finance directly. This step only records the
    // transfer details; Finance reviews them and then completes the request.
    await connection.execute(
      `UPDATE payment_requests
          SET payment_method = ?, bank_name = ?, bank_transfer_number = ?,
              payment_method_selected_by = ?, payment_method_selected_at = NOW()
        WHERE id = ?`,
      [method, bankName, bankTransferNumber, req.user.id, requestId]
    );
    const comments = `Bank transfer ${bankTransferNumber} via ${bankName}`;
    await activity(connection, requestId, null, null, req.user, 'Bank transfer recorded', comments, row.status, row.status, method);
    await writeAudit(connection, req.user.id, 'payment_bank_transfer_recorded', 'payment_request', requestId,
      { method, bankName, bankTransferNumber }, { previousStatus: row.status, newStatus: row.status });
    return { requestId, paymentMethod: method, bankName, bankTransferNumber };
  });
});

// Finance confirms a recorded bank transfer: the request is marked paid in full
// and closed without a Petty Cash instruction.
router.post('/finance/requests/:id/complete', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  return transaction(res, next, async (connection) => {
    const row = await assertFinanceRequest(connection, requestId, req.user, true);
    if (row.status !== 'Finance Approved') throw httpError(409, 'Only a Finance-accepted request can be completed.');
    if (row.paymentMethod !== 'Bank Transfer' || !row.bankName || !row.bankTransferNumber) {
      throw httpError(409, 'Record the bank transfer details before completing the request.');
    }
    const amountCents = moneyCents(row.amount, 'Payment amount');
    const newStatus = 'Payment Completed';
    await connection.execute(
      `UPDATE payment_requests SET amount_paid = ?, status = ?, completed_at = NOW() WHERE id = ?`,
      [amountFromCents(amountCents), newStatus, requestId]
    );
    await completeProcurementWorkflow(connection, {
      requisitionId: row.requisitionId,
      purchaseOrderId: row.purchaseOrderId
    });
    const comments = `Bank transfer ${row.bankTransferNumber} via ${row.bankName}`;
    await activity(connection, requestId, null, null, req.user, 'Payment completed by bank transfer', comments, row.status, newStatus, 'Bank Transfer');
    await writeAudit(connection, req.user.id, 'payment_completed_bank_transfer', 'payment_request', requestId,
      { bankName: row.bankName, bankTransferNumber: row.bankTransferNumber, amount: amountFromCents(amountCents) },
      { previousStatus: row.status, newStatus });
    const body = `${row.reference} (${row.requisitionDisplayReference || row.originalDocumentRef || row.reference}) was paid by bank transfer ${row.bankTransferNumber} via ${row.bankName}.`;
    await notifyUser(connection, row.requesterId, 'Payment completed by bank transfer', body,
      `#/requester/My%20Procurement%20Requests?request=${row.requisitionId}`, `${requestId}-bank`);
    await notifyUser(connection, row.hodId, 'Payment completed by bank transfer', body,
      `#/hod/Payment%20Requests?request=${requestId}`, `${requestId}-bank`);
    await notifyUser(connection, row.supervisorId, 'Payment completed by bank transfer', body,
      `#/supervisor/Procurement%20Requests?request=${row.requisitionId}`, `${requestId}-bank`);
    await notifyProcurementIfSent(connection, row, 'Request you sent to Finance was paid',
      `${body} Amount paid: ${amountFromCents(amountCents)} ${row.currency}.`, `${requestId}-bank`);
    return { requestId, status: newStatus, amountPaid: amountFromCents(amountCents) };
  });
});

router.get('/finance/petty-cash-users', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  try {
    const [users] = await pool.execute(
      `SELECT u.id, u.name, u.email FROM users u
        WHERE u.active = TRUE
          AND (u.role = 'petty_cash' OR EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.slug = 'petty_cash'))
        ORDER BY u.name, u.id`
    );
    return res.json({ users });
  } catch (error) { return next(error); }
});

router.post('/finance/requests/:id/forward', allowRoles(...FINANCE_ROLES), async (req, res, next) => {
  const requestId = id(req.params.id);
  const assignedTo = id(req.body.assignedUserId);
  if (!requestId) return res.status(400).json({ message: 'Invalid payment request identifier.' });
  if (!assignedTo) return res.status(400).json({ message: 'Assign this payment instruction to a Petty Cash officer.' });
  return transaction(res, next, async (connection) => {
    const row = await assertFinanceRequest(connection, requestId, req.user, true);
    requireFinanceRoleForNonEmergencyRouting(row, req.user);
    if (row.status !== 'Finance Approved' || row.paymentMethod !== 'Petty Cash') {
      throw httpError(409, 'Accept the request and select Petty Cash before forwarding it.');
    }
    const [[assignee]] = await connection.execute(
      `SELECT u.id, u.name FROM users u
        WHERE u.id = ? AND u.active = TRUE
          AND (u.role = 'petty_cash' OR EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.slug = 'petty_cash'))`,
      [assignedTo]
    );
    if (!assignee) throw httpError(400, 'The selected Petty Cash officer is not active or authorized.');
    if (row.isEmergency && assignedTo !== Number(row.requesterId)) {
      throw httpError(400, 'Emergency payment instructions must be returned to the Petty Cash requester.');
    }
    // Finance may forward without an amount; Petty Cash then records the amount disbursed.
    const amountCents = Number(row.amount) > 0 ? moneyCents(row.amount, 'Payment amount') : 0;
    const instructionReference = `PCI-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const [existingInstructions] = await connection.execute(
      'SELECT id, reference, status FROM petty_cash_instructions WHERE payment_request_id = ? FOR UPDATE',
      [requestId]
    );
    let instructionId;
    let effectiveReference = instructionReference;
    if (existingInstructions[0]) {
      if (existingInstructions[0].status !== 'Clarification Requested') {
        throw httpError(409, 'A Petty Cash instruction already exists for this request.');
      }
      instructionId = Number(existingInstructions[0].id);
      effectiveReference = existingInstructions[0].reference;
      await connection.execute(
        `UPDATE petty_cash_instructions SET amount = ?, currency = ?, required_payment_date = ?,
            recipient_name = ?, purpose = ?, status = 'Pending', forwarded_by = ?, assigned_to = ?, forwarded_at = NOW(),
            accepted_by = NULL, accepted_at = NULL, rejected_by = NULL, rejected_at = NULL,
            rejection_reason = NULL WHERE id = ?`,
        [amountFromCents(amountCents), row.currency, row.requiredPaymentDate,
          row.recipientName, row.purpose, req.user.id, assignedTo, instructionId]
      );
    } else {
      const [result] = await connection.execute(
        `INSERT INTO petty_cash_instructions
          (reference, payment_request_id, requisition_id, department_id, amount, currency,
           required_payment_date, recipient_name, purpose, status, forwarded_by, assigned_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        [instructionReference, requestId, row.requisitionId, row.departmentId, amountFromCents(amountCents),
          row.currency, row.requiredPaymentDate, row.recipientName, row.purpose, req.user.id, assignedTo]
      );
      instructionId = Number(result.insertId);
    }
    await connection.execute(`UPDATE payment_requests
      SET status = 'Pending Petty Cash Acceptance', forwarded_to_petty_cash_by = ?, forwarded_to_petty_cash_at = NOW()
      WHERE id = ?`, [req.user.id, requestId]);
    if (row.requisitionId) {
      await connection.execute(`UPDATE requisitions SET status = 'Pending Petty Cash Acceptance' WHERE id = ?`, [row.requisitionId]);
    }
    await activity(connection, requestId, instructionId, null, req.user,
      'Forwarded to Petty Cash', null, row.status, 'Pending Petty Cash Acceptance', 'Petty Cash');
    await writeAudit(connection, req.user.id, 'payment_forwarded_to_petty_cash', 'payment_request', requestId,
      { reference: row.reference, instructionReference: effectiveReference }, { previousStatus: row.status, newStatus: 'Pending Petty Cash Acceptance' });
    await notifyUser(connection, assignedTo, 'New Petty Cash payment instruction',
      `${effectiveReference} is ready for acceptance. Payment ${row.reference} is for ${row.recipientName || row.department || 'the stated recipient'}.`,
      `#/petty-cash/Instructions?instruction=${instructionId}`, `${instructionId}-${Date.now()}`);
    const trackingBody = `${row.reference} was forwarded to ${assignee.name} in Petty Cash for processing.`;
    await notifyUser(connection, row.hodId, 'Payment instruction sent to Petty Cash', trackingBody,
      `#/hod/Payment%20Requests?request=${requestId}`, requestId);
    await notifyUser(connection, row.supervisorId, 'Payment instruction sent to Petty Cash', trackingBody,
      `#/supervisor/Procurement%20Requests?request=${row.requisitionId}`, requestId);
    return { requestId, instructionId, instructionReference: effectiveReference, status: 'Pending Petty Cash Acceptance' };
  });
});

async function pettyInstruction(connection, instructionId, userId, lock = false) {
  const [rows] = await connection.execute(
    `SELECT i.id, i.reference AS instructionReference, i.payment_request_id AS paymentRequestId,
        i.requisition_id AS requisitionId, i.department_id AS departmentId, i.amount,
        i.currency, i.required_payment_date AS requiredPaymentDate, i.recipient_name AS recipientName,
        i.purpose, i.status AS instructionStatus, i.forwarded_by AS forwardedBy,
        i.forwarded_at AS forwardedAt, i.accepted_by AS acceptedBy, i.accepted_at AS acceptedAt,
        i.rejection_reason AS rejectionReason, pr.reference AS paymentReference,
        pr.original_document_ref AS originalDocumentRef, pr.title, pr.status AS paymentStatus,
        pr.amount_paid AS amountPaid, pr.requester_id AS requesterId, pr.supervisor_id AS supervisorId,
        pr.hod_id AS hodId, pr.department_id AS paymentDepartmentId, pr.finance_decided_by AS financeId,
        pr.finance_decision AS financeDecision, pr.finance_decision_at AS financeDecisionAt,
        pr.finance_reason AS financeReason, pr.created_at AS receivedAt,
        r.reference AS requisitionReference, ${REQUISITION_DISPLAY_SQL}, r.hod_decision AS hodDecision,
        r.hod_decision_at AS hodDecisionAt, r.hod_comments AS hodComments,
        r.hod_rejection_reason AS hodRejectionReason, r.hod_destination AS hodDestination,
        r.finance_review_status AS financeReviewStatus, r.finance_reviewed_at AS financeReviewedAt,
        r.finance_notes AS financeNotes,
        i.assigned_to AS assignedTo,
        d.name AS department, requester.name AS requesterName, requester.email AS requesterEmail,
        pr.recipient_name AS requestRecipientName, finance.name AS financeName,
        finance.active AS financeActive, hod.name AS hodName, forwarder.name AS forwardedByName,
        COALESCE((SELECT SUM(p.amount) FROM petty_cash_payments p WHERE p.instruction_id = i.id), 0) AS paidAmount
       FROM petty_cash_instructions i
       JOIN payment_requests pr ON pr.id = i.payment_request_id
       LEFT JOIN requisitions r ON r.id = pr.requisition_id
       LEFT JOIN departments d ON d.id = i.department_id
       LEFT JOIN users requester ON requester.id = pr.requester_id
       LEFT JOIN users finance ON finance.id = pr.finance_decided_by
       LEFT JOIN users hod ON hod.id = r.hod_id
       LEFT JOIN users forwarder ON forwarder.id = i.forwarded_by
      WHERE i.id = ? AND i.assigned_to = ?`,
    [instructionId, userId]
  );
  const row = rows[0];
  if (row && lock) {
    await connection.execute('SELECT id FROM petty_cash_instructions WHERE id = ? FOR UPDATE', [instructionId]);
    await connection.execute('SELECT id FROM payment_requests WHERE id = ? FOR UPDATE', [row.paymentRequestId]);
  }
  return withRequisitionDisplay(row) || null;
}

async function pettyDetail(connection, row) {
  const [documents] = await connection.execute(
    `SELECT id, payment_id AS paymentId, document_type AS documentType, file_name AS fileName,
        mime_type AS mimeType, file_size AS fileSize, created_at AS createdAt
       FROM payment_documents
        WHERE instruction_id = ? AND source_requisition_attachment_id IS NULL
        ORDER BY created_at, id`,
    [row.id]
  );
  const [sourceDocuments] = row.requisitionId
    ? await connection.execute(
      `SELECT a.id, a.file_name AS fileName, a.mime_type AS mimeType, a.file_size AS fileSize,
          a.created_at AS createdAt, uploader.name AS uploadedByName, TRUE AS isSourceDocument
         FROM requisition_attachments a
         LEFT JOIN users uploader ON uploader.id = a.uploader_id
        WHERE a.requisition_id = ? ORDER BY a.created_at, a.id`,
      [row.requisitionId]
    )
    : [[]];
  const [payments] = await connection.execute(
    `SELECT p.id, p.amount, p.payment_method AS paymentMethod,
        p.momo_identification_type AS momoIdentificationType,
        p.momo_identification_value AS momoIdentificationValue,
        p.handover_details AS handoverDetails,
        p.payment_date AS paymentDate, p.recipient_name AS recipientName,
        p.payment_reference AS paymentReference, p.remarks, u.name AS paidByName,
        p.created_at AS createdAt
       FROM petty_cash_payments p JOIN users u ON u.id = p.paid_by
      WHERE p.instruction_id = ? ORDER BY p.created_at, p.id`,
    [row.id]
  );
  const [confirmations] = await connection.execute(
    `SELECT c.id, c.status, c.recipient_name AS recipientName, c.recipient_email AS recipientEmail,
        c.payment_method AS paymentMethod, c.momo_identification_type AS momoIdentificationType,
        c.momo_identification_value AS momoIdentificationValue, c.handover_details AS handoverDetails,
        c.sent_at AS sentAt, c.viewed_at AS viewedAt, c.decided_at AS decidedAt,
        c.decision_comment AS decisionComment
       FROM petty_cash_payment_confirmations c
      WHERE c.instruction_id = ? ORDER BY c.created_at, c.id`,
    [row.id]
  );
  const [history] = await connection.execute(
    `SELECT pa.id, pa.action, pa.comments, pa.previous_status AS previousStatus,
        pa.new_status AS newStatus, pa.destination, pa.created_at AS createdAt, u.name AS userName, u.role AS userRole
       FROM payment_activity pa LEFT JOIN users u ON u.id = pa.user_id
      WHERE pa.payment_request_id = ? OR pa.instruction_id = ? ORDER BY pa.created_at, pa.id`,
    [row.paymentRequestId, row.id]
  );
  return { ...row, documents, sourceDocuments, payments, confirmations, history };
}

router.get('/petty-cash/summary', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const [[stats]] = await pool.execute(
      `SELECT COUNT(*) AS total,
          COALESCE(SUM(i.status NOT IN ('Completed','Rejected','Cancelled')), 0) AS pending,
          COALESCE(SUM(i.status = 'Pending'), 0) AS pendingAcceptance,
          COALESCE(SUM(i.status IN ('Accepted','In Progress')), 0) AS readyToPay,
          COALESCE(SUM(i.status = 'Partially Paid'), 0) AS partiallyPaid,
          COALESCE(SUM(i.status = 'Completed'), 0) AS completed
         FROM petty_cash_instructions i WHERE i.assigned_to = ?`,
      [req.user.id]
    );
    const [paymentComparisonByDepartment] = await pool.execute(
      `SELECT d.name AS department,
          COALESCE(completed.financePayments, 0) AS financePayments,
          COALESCE(completed.emergencyPayments, 0) AS emergencyPayments
         FROM departments d
         LEFT JOIN (
           SELECT COALESCE(parent.id, requestDepartment.id) AS departmentId,
               SUM(pr.is_emergency = 0) AS financePayments,
               SUM(pr.is_emergency = 1) AS emergencyPayments
             FROM petty_cash_instructions i
             JOIN payment_requests pr ON pr.id = i.payment_request_id
             LEFT JOIN users requester ON requester.id = pr.requester_id
             JOIN departments requestDepartment
               ON requestDepartment.id = COALESCE(i.department_id, pr.department_id, requester.department_id)
             LEFT JOIN departments parent ON parent.id = requestDepartment.parent_id
            WHERE i.assigned_to = ? AND i.status = 'Completed'
            GROUP BY COALESCE(parent.id, requestDepartment.id)
         ) completed ON completed.departmentId = d.id
        WHERE d.parent_id IS NULL
          AND LOWER(TRIM(d.name)) NOT IN (
            'administration', 'it', 'procurement', 'procurement committee', 'stores'
          )
        ORDER BY d.name ASC`,
      [req.user.id]
    );
    return res.json({
      stats: Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, Number(value) || 0])),
      paymentComparisonByDepartment: paymentComparisonByDepartment.map((row) => ({
        department: row.department,
        financePayments: Number(row.financePayments) || 0,
        emergencyPayments: Number(row.emergencyPayments) || 0
      }))
    });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/instructions', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const status = text(req.query.status, 60);
    const search = text(req.query.search, 120);
    const conditions = ['i.assigned_to = ?'];
    const params = [req.user.id];
    if (status && status.toLowerCase() !== 'all') {
      const statuses = status.split(',').map((item) => item.trim()).filter(Boolean);
      if (statuses.length) {
        conditions.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
        params.push(...statuses);
      }
    }
    if (search) {
      const pattern = `%${search}%`;
      conditions.push('(i.reference LIKE ? OR pr.reference LIKE ? OR pr.original_document_ref LIKE ? OR pr.title LIKE ? OR i.recipient_name LIKE ? OR d.name LIKE ? OR requester.name LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const [rows] = await pool.execute(
      `SELECT i.id, i.reference AS instructionReference, i.payment_request_id AS paymentRequestId,
          i.amount, i.currency, i.required_payment_date AS requiredPaymentDate,
          i.recipient_name AS recipientName, i.purpose, i.status AS instructionStatus,
          i.forwarded_at AS forwardedAt, pr.reference AS paymentReference,
          pr.original_document_ref AS originalDocumentRef, pr.title, pr.created_at AS receivedAt,
          pr.status AS paymentStatus,
          pr.amount_paid AS amountPaid, d.name AS department, requester.name AS requesterName,
          finance.name AS financeName, r.reference AS requisitionReference, ${REQUISITION_DISPLAY_SQL},
          COALESCE((SELECT SUM(p.amount) FROM petty_cash_payments p WHERE p.instruction_id = i.id), 0) AS paidAmount
         FROM petty_cash_instructions i JOIN payment_requests pr ON pr.id = i.payment_request_id
         LEFT JOIN requisitions r ON r.id = pr.requisition_id
         LEFT JOIN departments d ON d.id = i.department_id
         LEFT JOIN users requester ON requester.id = pr.requester_id
         LEFT JOIN users finance ON finance.id = pr.finance_decided_by
        ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
        ORDER BY i.forwarded_at DESC, i.id DESC`,
      params
    );
    return res.json({ instructions: rows.map(withRequisitionDisplay) });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/instructions/:id', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  const instructionId = id(req.params.id);
  if (!instructionId) return res.status(400).json({ message: 'Invalid instruction identifier.' });
  try {
    const row = await pettyInstruction(pool, instructionId, req.user.id);
    if (!row) return res.status(404).json({ message: 'Petty Cash instruction not found.' });
    return res.json({ instruction: await pettyDetail(pool, row) });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/payments', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const [payments] = await pool.execute(
      `SELECT p.id, p.amount, p.payment_method AS paymentMethod,
          p.momo_identification_type AS momoIdentificationType,
          p.momo_identification_value AS momoIdentificationValue,
          p.handover_details AS handoverDetails,
          p.payment_date AS paymentDate, p.recipient_name AS recipientName,
          p.payment_reference AS paymentReference, p.remarks, p.created_at AS createdAt,
          i.id AS instructionId, i.reference AS instructionReference, pr.reference AS paymentRequestReference,
          pr.original_document_ref AS originalDocumentRef, pr.currency, d.name AS department,
          u.name AS paidByName, pr.status AS paymentStatus, requester.name AS requesterName,
          r.reference AS requisitionReference, ${REQUISITION_DISPLAY_SQL}
         FROM petty_cash_payments p
         JOIN petty_cash_instructions i ON i.id = p.instruction_id
         JOIN payment_requests pr ON pr.id = p.payment_request_id
         LEFT JOIN requisitions r ON r.id = pr.requisition_id
         LEFT JOIN departments d ON d.id = i.department_id
         LEFT JOIN users requester ON requester.id = pr.requester_id
         JOIN users u ON u.id = p.paid_by
        WHERE i.assigned_to = ? ORDER BY p.payment_date DESC, p.id DESC`,
      [req.user.id]
    );
    return res.json({ payments: payments.map(withRequisitionDisplay) });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/ledger', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const [entries] = await pool.execute(
      `SELECT l.id, l.entry_type AS entryType, l.direction, l.amount, l.balance_after AS balanceAfter,
          l.reference, l.description, l.created_at AS createdAt, i.reference AS instructionReference,
          p.payment_reference AS paymentReference, u.name AS createdByName
         FROM petty_cash_ledger l
         LEFT JOIN petty_cash_instructions i ON i.id = l.instruction_id
         LEFT JOIN petty_cash_payments p ON p.id = l.payment_id
         LEFT JOIN users u ON u.id = l.created_by
        WHERE l.instruction_id IS NULL OR i.assigned_to = ?
        ORDER BY l.created_at DESC, l.id DESC LIMIT 500`
      , [req.user.id]
    );
    return res.json({ entries, balanceTracked: false });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/documents', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  try {
    const [documents] = await pool.execute(
      `SELECT pd.id, pd.instruction_id AS instructionId, pd.payment_id AS paymentId,
          pd.payment_request_id AS paymentRequestId, pd.document_type AS documentType,
          pd.file_name AS fileName, pd.mime_type AS mimeType, pd.file_size AS fileSize,
          pd.created_at AS createdAt, i.reference AS instructionReference,
          pr.reference AS paymentReference, pr.original_document_ref AS originalDocumentRef,
          FALSE AS isSourceDocument
         FROM payment_documents pd
         JOIN petty_cash_instructions i ON i.id = pd.instruction_id
         JOIN payment_requests pr ON pr.id = i.payment_request_id
        WHERE i.assigned_to = ? AND pd.source_requisition_attachment_id IS NULL
       UNION ALL
       SELECT a.id, i.id AS instructionId, NULL AS paymentId, pr.id AS paymentRequestId,
          'Original Request Document' AS documentType, a.file_name AS fileName,
          a.mime_type AS mimeType, a.file_size AS fileSize, a.created_at AS createdAt,
          i.reference AS instructionReference, pr.reference AS paymentReference,
          pr.original_document_ref AS originalDocumentRef, TRUE AS isSourceDocument
         FROM requisition_attachments a
         JOIN petty_cash_instructions i ON i.requisition_id = a.requisition_id
         JOIN payment_requests pr ON pr.id = i.payment_request_id
        WHERE i.assigned_to = ?
        ORDER BY createdAt DESC`,
      [req.user.id, req.user.id]
    );
    return res.json({ documents });
  } catch (error) { return next(error); }
});

router.get('/petty-cash/instructions/:instructionId/source-documents/:attachmentId', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  const instructionId = id(req.params.instructionId);
  const attachmentId = id(req.params.attachmentId);
  if (!instructionId || !attachmentId) return res.status(400).json({ message: 'Invalid document identifier.' });
  try {
    const [rows] = await pool.execute(
      `SELECT a.id, a.file_name AS fileName, a.mime_type AS mimeType,
          a.file_size AS fileSize, a.file_data AS fileData
         FROM petty_cash_instructions i
         JOIN requisition_attachments a ON a.requisition_id = i.requisition_id
        WHERE i.id = ? AND i.assigned_to = ? AND a.id = ? LIMIT 1`,
      [instructionId, req.user.id, attachmentId]
    );
    const document = rows[0];
    if (!document) return res.status(404).json({ message: 'Original request document not found.' });
    return sendStoredDocument(res, document);
  } catch (error) { return next(error); }
});

router.post('/petty-cash/instructions/:id/action', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  const instructionId = id(req.params.id);
  const action = text(req.body.action, 30);
  const reason = text(req.body.reason ?? req.body.comments, 3000);
  if (!instructionId) return res.status(400).json({ message: 'Invalid instruction identifier.' });
  if (!['Accept', 'Reject', 'Clarification', 'Start Payment'].includes(action)) {
    return res.status(400).json({ message: 'Choose Accept, Reject, Clarification, or Start Payment.' });
  }
  if (['Accept', 'Reject', 'Clarification'].includes(action) && !reason) {
    return res.status(400).json({ message: 'A comment to Finance is required to accept, reject, or request clarification.' });
  }
  return transaction(res, next, async (connection) => {
    const row = await pettyInstruction(connection, instructionId, req.user.id, true);
    if (!row) throw httpError(404, 'Petty Cash instruction not found.');
    let instructionStatus;
    let paymentStatus = row.paymentStatus;
    if (action === 'Accept') {
      if (row.instructionStatus !== 'Pending') throw httpError(409, 'This instruction is no longer waiting for acceptance.');
      instructionStatus = 'Accepted';
      paymentStatus = 'Petty Cash Accepted';
      await connection.execute(`UPDATE petty_cash_instructions SET status = 'Accepted', accepted_by = ?, accepted_at = NOW(), notes = ? WHERE id = ?`,
        [req.user.id, reason, instructionId]);
    } else if (action === 'Reject') {
      if (row.instructionStatus !== 'Pending') throw httpError(409, 'Only a pending instruction can be rejected.');
      instructionStatus = 'Rejected';
      paymentStatus = 'Petty Cash Rejected';
      await connection.execute(
        `UPDATE petty_cash_instructions SET status = 'Rejected', rejected_by = ?, rejected_at = NOW(), rejection_reason = ? WHERE id = ?`,
        [req.user.id, reason, instructionId]
      );
    } else if (action === 'Clarification') {
      if (!['Pending', 'Accepted'].includes(row.instructionStatus)) throw httpError(409, 'Clarification cannot be requested in the current status.');
      if (!row.financeId || !row.financeActive) {
        throw httpError(409, 'The assigned Finance officer is no longer active. Contact an administrator before requesting clarification.');
      }
      instructionStatus = 'Clarification Requested';
      await connection.execute(`UPDATE petty_cash_instructions SET status = ?, notes = ? WHERE id = ?`,
        [instructionStatus, reason, instructionId]);
      await createMessage(req.user, {
        recipientId: row.financeId,
        body: reason,
        referenceType: 'payment_request',
        referenceId: row.paymentRequestId,
        referenceLabel: row.instructionReference
      }, connection);
      paymentStatus = 'Returned for Clarification';
    } else {
      if (row.instructionStatus !== 'Accepted') throw httpError(409, 'Only an accepted instruction can be started for payment.');
      instructionStatus = 'In Progress';
      paymentStatus = 'Payment in Progress';
      await connection.execute(`UPDATE petty_cash_instructions SET status = 'In Progress', started_by = ?, started_at = COALESCE(started_at, NOW()) WHERE id = ?`,
        [req.user.id, instructionId]);
    }
    await connection.execute('UPDATE payment_requests SET status = ? WHERE id = ?', [paymentStatus, row.paymentRequestId]);
    if (row.requisitionId) await connection.execute('UPDATE requisitions SET status = ? WHERE id = ?', [paymentStatus, row.requisitionId]);
    await activity(connection, row.paymentRequestId, instructionId, null, req.user,
      `Petty Cash ${action}`, reason, row.instructionStatus, instructionStatus, 'Petty Cash');
    await writeAudit(connection, req.user.id, `petty_cash_${action.toLowerCase().replaceAll(' ', '_')}`,
      'payment_request', row.paymentRequestId, { instructionReference: row.instructionReference, reason },
      { previousStatus: row.instructionStatus, newStatus: instructionStatus });
    const title = action === 'Accept' ? 'Petty Cash accepted payment instruction'
      : action === 'Reject' ? 'Petty Cash rejected payment instruction'
        : action === 'Clarification' ? 'Petty Cash requested clarification' : 'Petty Cash payment started';
    const outcome = action === 'Accept' ? 'accepted' : action === 'Reject' ? 'rejected'
      : action === 'Clarification' ? 'returned for clarification' : 'started';
    const body = `${row.instructionReference} for ${row.paymentReference} was ${outcome} by ${req.user.name}.${reason ? ` Comment: ${reason}` : ''}`;
    const financeLink = `#/finance/Payment%20Requests?request=${row.paymentRequestId}`;
    if (action !== 'Clarification') {
      await notifyUser(connection, row.financeId, title, body, financeLink, instructionId);
    }
    await notifyUser(connection, row.hodId, title, body, `#/hod/Payment%20Requests?request=${row.paymentRequestId}`, instructionId);
    return { instructionId, instructionStatus, paymentStatus };
  });
});

router.post('/petty-cash/instructions/:id/payments', allowRoles(...PETTY_CASH_ROLES), async (req, res, next) => {
  const instructionId = id(req.params.id);
  const key = text(req.body.idempotencyKey, 64);
  if (!instructionId) return res.status(400).json({ message: 'Invalid instruction identifier.' });
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return res.status(400).json({ message: 'A valid payment submission key is required.' });
  let amountCents;
  let document;
  try {
    amountCents = moneyCents(req.body.amount);
    document = parseDocument(req.body.proof, false);
  } catch (error) { return res.status(error.status || 400).json({ message: error.message }); }
  const paymentDate = text(req.body.paymentDate, 10);
  const parsedPaymentDate = /^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
    ? new Date(`${paymentDate}T00:00:00Z`) : null;
  if (!parsedPaymentDate || Number.isNaN(parsedPaymentDate.getTime())
    || parsedPaymentDate.toISOString().slice(0, 10) !== paymentDate) {
    return res.status(400).json({ message: 'Enter a valid payment date.' });
  }
  const reference = text(req.body.paymentReference, 120) || null;
  // How the officer handed over the cash: mobile money or in hand.
  const PETTY_CASH_METHODS = ['MoMo', 'In hand'];
  const paymentMethod = text(req.body.paymentMethod, 40);
  if (!PETTY_CASH_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ message: 'Choose how the payment was made: MoMo or In hand.' });
  }
  const momoIdentificationType = text(req.body.momoIdentificationType, 20);
  const rawMomoIdentificationValue = req.body.momoIdentificationValue;
  const hasMomoIdentificationValue = rawMomoIdentificationValue !== undefined
    && rawMomoIdentificationValue !== null
    && !(typeof rawMomoIdentificationValue === 'string' && !rawMomoIdentificationValue.trim());
  let momoIdentificationValue = null;
  if (paymentMethod === 'MoMo') {
    if (!['PHONE_NUMBER', 'MOMO_CODE'].includes(momoIdentificationType)) {
      return res.status(400).json({ message: 'Choose a MoMo identification type.' });
    }
    if (typeof rawMomoIdentificationValue !== 'string' || !rawMomoIdentificationValue.trim()) {
      return res.status(400).json({ message: 'Enter the selected MoMo identification value.' });
    }
    if (momoIdentificationType === 'PHONE_NUMBER') {
      momoIdentificationValue = rawMomoIdentificationValue.trim();
      if (momoIdentificationValue.length > 50 || !validMomoPhoneNumber(momoIdentificationValue)) {
        return res.status(400).json({ message: 'Enter a valid MoMo phone number with 7 to 15 digits, including its country code when applicable.' });
      }
    } else {
      if (rawMomoIdentificationValue.length > 120) {
        return res.status(400).json({ message: 'MoMo Code must be 120 characters or fewer.' });
      }
      momoIdentificationValue = rawMomoIdentificationValue;
    }
  } else if (momoIdentificationType || hasMomoIdentificationValue) {
    return res.status(400).json({ message: 'MoMo identification details are only valid for MoMo payments.' });
  }
  const recipientName = text(req.body.recipientName, 190);
  const remarks = text(req.body.remarks, 3000);
  const confirmationEmail = text(req.body.recipientEmail, 190);
  if (confirmationEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(confirmationEmail)) {
    return res.status(400).json({ message: 'Enter a valid confirmation recipient email address.' });
  }
  const confirmationMessage = text(req.body.confirmationMessage, 1000);
  // In-hand handovers have no phone number or code, so the officer records who
  // received the cash and where it was handed over instead.
  const handoverDetails = paymentMethod === 'In hand' ? text(req.body.handoverDetails, 1000) : null;
  if (paymentMethod !== 'In hand' && text(req.body.handoverDetails, 1000)) {
    return res.status(400).json({ message: 'Handover details are only valid for in-hand payments.' });
  }
  return transaction(res, next, async (connection) => {
    const row = await pettyInstruction(connection, instructionId, req.user.id, true);
    if (!row) throw httpError(404, 'Petty Cash instruction not found.');
    const [existingRows] = await connection.execute(
      `SELECT p.id, p.instruction_id AS instructionId, p.amount, p.payment_date AS paymentDate,
          p.payment_reference AS paymentReference, p.payment_method AS paymentMethod,
          p.momo_identification_type AS momoIdentificationType,
          p.momo_identification_value AS momoIdentificationValue, pr.status AS paymentStatus
         FROM petty_cash_payments p JOIN payment_requests pr ON pr.id = p.payment_request_id
        WHERE p.idempotency_key = ? LIMIT 1`,
      [key]
    );
    if (existingRows[0]) {
      if (Number(existingRows[0].instructionId) !== instructionId) throw httpError(409, 'This payment submission key was already used for a different instruction.');
      return { payment: existingRows[0], duplicate: true };
    }
    // Multiple partial disbursements may be recorded while earlier recipient
    // forms are still pending. Each one gets its own confirmation link.
    if (!['In Progress', 'Partially Paid', 'Awaiting Payment Confirmation'].includes(row.instructionStatus)) {
      throw httpError(409, 'Start payment before recording an actual disbursement.');
    }
    // An instruction forwarded without an amount is open: the officer's single
    // disbursement fixes the amount and closes the request.
    const openAmount = Number(row.amount || 0) <= 0;
    const totalCents = openAmount ? amountCents : moneyCents(row.amount, 'Authorized amount');
    const alreadyPaid = Math.round(Number(row.paidAmount || 0) * 100);
    const remaining = totalCents - alreadyPaid;
    if (!openAmount && amountCents > remaining) throw httpError(400, `The payment exceeds the remaining authorized amount of ${amountFromCents(remaining)} ${row.currency}.`);
    const paymentReference = reference || `PC-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const [result] = await connection.execute(
      `INSERT INTO petty_cash_payments
        (instruction_id, payment_request_id, idempotency_key, amount, payment_method,
         momo_identification_type, momo_identification_value, payment_date, recipient_name,
         purpose, payment_reference, remarks, handover_details, paid_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [instructionId, row.paymentRequestId, key, amountFromCents(amountCents), paymentMethod,
        momoIdentificationType || null, momoIdentificationValue, paymentDate,
         recipientName || row.recipientName, row.purpose, paymentReference, remarks || null,
        handoverDetails || null, req.user.id]
    );
    const paymentId = Number(result.insertId);
    // Proof of payment is optional; store it only when Petty Cash attached one.
    if (document) {
      await connection.execute(
        `INSERT INTO payment_documents
          (payment_request_id, instruction_id, payment_id, document_type, file_name, mime_type,
           file_size, file_data, uploaded_by)
         VALUES (?, ?, ?, 'Payment Proof', ?, ?, ?, ?, ?)`,
        [row.paymentRequestId, instructionId, paymentId, document.fileName, document.mimeType,
          document.buffer.length, document.buffer, req.user.id]
      );
    }
    const newPaid = alreadyPaid + amountCents;
    const isComplete = newPaid === totalCents;
    if (openAmount) {
      await connection.execute('UPDATE petty_cash_instructions SET amount = ? WHERE id = ?', [amountFromCents(amountCents), instructionId]);
      await connection.execute('UPDATE payment_requests SET amount = ? WHERE id = ?', [amountFromCents(amountCents), row.paymentRequestId]);
    }
    // The disbursement is recorded, but the request does not close until the
    // recipient confirms it from the signed form. "Pending" is deliberate: the
    // money has left Petty Cash, while the workflow awaits the recipient.
    const status = 'Pending';
    const instructionStatus = 'Awaiting Payment Confirmation';
    await connection.execute(
      `UPDATE petty_cash_instructions SET status = ?, notes = COALESCE(?, notes) WHERE id = ?`,
      [instructionStatus, remarks || null, instructionId]
    );
    await connection.execute(
      `UPDATE payment_requests SET amount_paid = ?, status = ?, completed_at = NULL WHERE id = ?`,
      [amountFromCents(newPaid), status, row.paymentRequestId]
    );
    if (row.requisitionId) await connection.execute('UPDATE requisitions SET status = ? WHERE id = ?', [status, row.requisitionId]);
    const [[ledger]] = await connection.execute(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'In' THEN amount ELSE -amount END), 0) AS balance
         FROM petty_cash_ledger`
    );
    const balanceAfter = Number(ledger?.balance || 0) - Number(amountFromCents(amountCents));
    await connection.execute(
      `INSERT INTO petty_cash_ledger
        (entry_type, direction, amount, balance_after, instruction_id, payment_id, reference, description, created_by)
       VALUES ('Payment', 'Out', ?, ?, ?, ?, ?, ?, ?)`,
      [amountFromCents(amountCents), balanceAfter.toFixed(2), instructionId, paymentId,
        paymentReference, `${isComplete ? 'Final' : 'Partial'} payment for ${row.paymentReference} awaiting recipient confirmation`, req.user.id]
    );

    const methodDetails = pettyCashPaymentMethodLabel({
      paymentMethod, momoIdentificationType, momoIdentificationValue, handoverDetails
    });
    await activity(connection, row.paymentRequestId, instructionId, paymentId, req.user,
      isComplete ? 'Payment submitted for confirmation' : 'Partial payment submitted for confirmation',
      [`Paid via ${methodDetails}`, remarks].filter(Boolean).join('. '), row.instructionStatus, instructionStatus, 'Petty Cash');
    await writeAudit(connection, req.user.id,
      isComplete ? 'petty_cash_payment_pending_confirmation' : 'petty_cash_partial_payment_pending_confirmation',
      'payment_request', row.paymentRequestId, {
        instructionReference: row.instructionReference,
        paymentReference,
        amount: amountFromCents(amountCents),
        amountPaid: amountFromCents(newPaid),
        remaining: amountFromCents(totalCents - newPaid)
      }, { previousStatus: row.paymentStatus, newStatus: status });

    const confirmationRecipientName = recipientName || row.requestRecipientName || row.requesterName || 'the recipient';
    const confirmationRecipientEmail = confirmationEmail || row.requesterEmail || '';
    const confirmationRecipientId = confirmationEmail ? null : row.requesterId;
    const rawConfirmationToken = createPettyCashPaymentConfirmationToken();
    await connection.execute(
      `INSERT INTO petty_cash_payment_confirmations
        (payment_id, instruction_id, payment_request_id, payment_reference, payment_request_reference,
         sender_user_id, sender_name, sender_email, recipient_user_id, recipient_name, recipient_email,
         token_hash, status, message, amount, currency, payment_method, momo_identification_type,
         momo_identification_value, handover_details, sent_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?,
               UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY))`,
      [paymentId, instructionId, row.paymentRequestId, paymentReference, row.paymentReference,
        req.user.id, req.user.name, req.user.email || '', confirmationRecipientId,
        confirmationRecipientName, confirmationRecipientEmail,
        hashPettyCashPaymentConfirmationToken(rawConfirmationToken), confirmationMessage || null,
        amountFromCents(amountCents), row.currency, paymentMethod, momoIdentificationType || null,
        momoIdentificationValue, handoverDetails || null]
    );

    let confirmationLink = '';
    try {
      confirmationLink = pettyCashPaymentConfirmationLink(rawConfirmationToken);
    } catch (_) {
      confirmationLink = `#/petty-cash-payment-confirmation?token=${encodeURIComponent(rawConfirmationToken)}`;
    }
    let emailDelivery = null;
    if (confirmationRecipientEmail) {
      try {
        emailDelivery = await sendEmail(buildPettyCashPaymentConfirmationEmail({
          recipientName: confirmationRecipientName,
          recipientEmail: confirmationRecipientEmail,
          reference: paymentReference,
          paymentRequestReference: row.paymentReference,
          instructionReference: row.instructionReference,
          amount: amountFromCents(amountCents),
          currency: row.currency,
          paymentDate,
          paymentMethod,
          momoIdentificationType: momoIdentificationType || null,
          momoIdentificationValue,
          handoverDetails,
          recipient: confirmationRecipientName,
          senderName: req.user.name,
          rawToken: rawConfirmationToken,
          message: confirmationMessage
        }));
      } catch (error) {
        emailDelivery = { ok: false, reason: 'PUBLIC_FRONTEND_UNAVAILABLE', error: { message: error.message } };
      }
    }

    const title = isComplete ? 'Petty Cash payment awaiting your confirmation' : 'Partial Petty Cash payment awaiting your confirmation';
    const paidText = `${amountFromCents(amountCents)} ${row.currency} via ${methodDetails}`;
    const body = isComplete
      ? `${req.user.name} recorded payment of ${paidText} for ${row.paymentReference} (${row.requisitionDisplayReference || row.originalDocumentRef || row.paymentReference}) to ${confirmationRecipientName}. Confirm it from the secure form to close the request.`
      : `${req.user.name} recorded a partial payment of ${paidText} for ${row.paymentReference}. ${amountFromCents(totalCents - newPaid)} ${row.currency} remains. Confirm this payment from the secure form.`;
    await notifyUser(connection, row.requesterId, title, body, confirmationLink, paymentId);
    await notifyUser(connection, row.financeId, title, body, `#/finance/Payment%20Requests?request=${row.paymentRequestId}`, paymentId);
    await notifyUser(connection, row.hodId, title, body, `#/hod/Payment%20Requests?request=${row.paymentRequestId}`, paymentId);
    await notifyUser(connection, row.supervisorId, title, body,
      `#/supervisor/Procurement%20Requests?request=${row.requisitionId}`, paymentId);
    await notifyProcurementIfSent(connection, row, 'Request you sent to Finance has a pending payment', body, paymentId);

    return {
      payment: {
        id: paymentId, instructionId, amount: amountFromCents(amountCents), paymentDate,
        paymentMethod, momoIdentificationType: momoIdentificationType || null,
        momoIdentificationValue, handoverDetails, paymentReference, amountPaid: amountFromCents(newPaid),
        remaining: amountFromCents(totalCents - newPaid), status
      },
      confirmation: {
        status: 'Pending',
        recipientName: confirmationRecipientName,
        recipientEmail: confirmationRecipientEmail,
        link: confirmationLink,
        emailDelivery
      },
      duplicate: false
    };
  });
});

router.get('/documents/:documentId', allowRoles('finance', 'petty_cash'), async (req, res, next) => {
  const documentId = id(req.params.documentId);
  if (!documentId) return res.status(400).json({ message: 'Invalid document identifier.' });
  try {
    const [rows] = await pool.execute(
      `SELECT pd.id, pd.payment_request_id AS paymentRequestId, pd.instruction_id AS instructionId,
          pd.payment_id AS paymentId, pd.source_requisition_attachment_id AS sourceAttachmentId,
          pd.file_name AS fileName, pd.mime_type AS mimeType, pd.file_size AS fileSize, pd.file_data AS fileData,
          pr.requisition_id AS requisitionId, r.hod_destination AS hodDestination,
          r.finance_forwarded_at AS financeForwardedAt, i.status AS instructionStatus
         FROM payment_documents pd
         LEFT JOIN payment_requests pr ON pr.id = pd.payment_request_id
         LEFT JOIN requisitions r ON r.id = pr.requisition_id
         LEFT JOIN petty_cash_instructions i ON i.id = pd.instruction_id
        WHERE pd.id = ? LIMIT 1`,
      [documentId]
    );
    const doc = rows[0];
    if (!doc) return res.status(404).json({ message: 'Document not found.' });
    const assignedRoles = new Set(
      Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role]
    );
    const canReadFinanceDocument = assignedRoles.has('finance')
      && Boolean(doc.financeForwardedAt);
    let canReadPettyCashDocument = false;
    if (assignedRoles.has('petty_cash') && doc.instructionId && doc.instructionStatus) {
      const [assignments] = await pool.execute(
        'SELECT id FROM petty_cash_instructions WHERE id = ? AND assigned_to = ? LIMIT 1',
        [doc.instructionId, req.user.id]
      );
      canReadPettyCashDocument = assignments.length > 0;
    }
    if (!canReadFinanceDocument && !canReadPettyCashDocument) {
      return res.status(404).json({ message: 'Document not found.' });
    }
    return sendStoredDocument(res, doc);
  } catch (error) { return next(error); }
});

export default router;
