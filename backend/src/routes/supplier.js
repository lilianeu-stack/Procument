import { Router, } from 'express';
import { timingSafeEqual } from 'node:crypto';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { log } from '../lib/logger.js';
import { findSentToken } from '../services/google-email.js';
import { markRfqLinkOpened } from '../services/rfq-email.js';
import { validateBusinessDateTime } from '../utils/dates.js';
import { normalizeEmail, validEmail } from '../utils/email-config.js';
import { createRfqToken, extractRfqIdentity, hashRfqToken, parseRfqToken } from '../utils/rfq-link.js';
import { extractRfqSharedId, hashRfqSharedToken, parseRfqSharedToken } from '../utils/rfq-shared-link.js';
import { REQUISITION_DISPLAY_SQL, supplierRequisitionDisplayReference } from '../utils/requisition-display.js';

const router = Router();

// 'YYYY-MM-DD' for a valid date, null when not provided, false when invalid.
// Suppliers enter a delivery date and time (sent as a UTC instant). A plain
// YYYY-MM-DD value is still accepted from older forms. Returns the MySQL
// DATETIME text, null when empty, or false when the value is invalid.
function parseDeliveryDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const result = validateBusinessDateTime(value, 'Delivery date', { allowPast: true });
  if (result.error) return false;
  // A date-time earlier than today (UTC) is rejected; later today is fine.
  if (result.value.slice(0, 10) < new Date().toISOString().slice(0, 10)) return false;
  return result.value;
}

const toIso = (value) => (value ? new Date(value).toISOString() : null);

// Whole days from today (UTC) to the date; a same-day delivery counts as one day.
function daysFromToday(dateTime) {
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const target = new Date(`${String(dateTime).slice(0, 10)}T00:00:00Z`);
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  return days < 0 ? 0 : Math.max(1, days);
}
const OPEN_STATUSES = ['Sent', 'Evaluating'];

function normalizeSupplierName(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

async function recoverLegacyRfqToken(token) {
  const identity = extractRfqIdentity(token);
  if (!identity) return null;
  // The payload is untrusted until Gmail proves the exact token was sent. Even
  // then the RFQ and its invited supplier must still exist before this token is
  // cached; otherwise a stale link must fail cleanly instead of breaking on a
  // foreign key.
  const [[pair]] = await pool.execute(
    `SELECT 1 FROM rfq_suppliers fs
       JOIN rfqs f ON f.id = fs.rfq_id
       JOIN suppliers s ON s.id = fs.supplier_id
      WHERE fs.rfq_id = ? AND fs.supplier_id = ? LIMIT 1`,
    [identity.rfqId, identity.supplierId]
  );
  if (!pair) return null;
  const tokenHash = hashRfqToken(token);
  const [[cached]] = await pool.execute(
    `SELECT rfq_id AS rfqId, supplier_id AS supplierId
       FROM rfq_link_tokens WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  if (cached) {
    return { rfqId: Number(cached.rfqId), supplierId: Number(cached.supplierId) };
  }
  let sentByMailbox = false;
  try {
    sentByMailbox = await findSentToken(token);
  } catch (error) {
    log('WARN', `Could not verify a legacy RFQ link against sent mail: ${error.message}`);
    return null;
  }
  if (!sentByMailbox) return null;
  await pool.execute(
    `INSERT INTO rfq_link_tokens (token_hash, rfq_id, supplier_id)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE rfq_id = VALUES(rfq_id), supplier_id = VALUES(supplier_id)`,
    [tokenHash, identity.rfqId, identity.supplierId]
  );
  return identity;
}

async function invitedRfq(token) {
  let identity = parseRfqToken(token);
  if (!identity) identity = await recoverLegacyRfqToken(token);
  if (!identity) return { error: 404, message: 'This quotation link is invalid or has expired.' };
  const tokenHash = hashRfqToken(token);
  const [[link]] = await pool.execute(
    `SELECT rfq_id AS rfqId, supplier_id AS supplierId, revoked_at AS revokedAt,
        (expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()) AS expired
       FROM rfq_link_tokens WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  if (!link || Number(link.rfqId) !== identity.rfqId || Number(link.supplierId) !== identity.supplierId) {
    return { error: 404, message: 'This quotation link is invalid or has expired.' };
  }
  if (link.revokedAt) {
    return { error: 410, message: 'This quotation link has been revoked. Contact Procurement for a replacement link.' };
  }
  if (Number(link.expired)) {
    return { error: 410, message: 'This quotation link has expired. Contact Procurement for a replacement link.' };
  }
  const [rows] = await pool.execute(
    `SELECT f.id, f.reference, f.created_at AS createdAt, f.due_date AS dueDate, f.status,
       f.instructions, f.terms, f.message,
       f.sender_name AS senderName, f.sender_signature AS senderSignature,
       r.id AS requisitionId, r.reference AS requisitionReference, r.title,
       ${REQUISITION_DISPLAY_SQL},
       r.priority, r.required_by AS requiredBy,
       s.id AS supplierId, s.name AS supplierName, s.contact_name AS contactName,
       s.company AS supplierCompany
     FROM rfqs f
     JOIN rfq_suppliers fs ON fs.rfq_id = f.id AND fs.supplier_id = ?
     JOIN requisitions r ON r.id = f.requisition_id
     JOIN suppliers s ON s.id = fs.supplier_id
     WHERE f.id = ?`,
    [identity.supplierId, identity.rfqId]
  );
  const rfq = rows[0];
  if (!rfq) return { error: 404, message: 'This quotation link is invalid or has expired.' };
  if (!OPEN_STATUSES.includes(rfq.status)) return { error: 410, message: 'This RFQ is closed and no longer accepts quotations.' };
  return { rfq, identity };
}

async function sharedRfq(token) {
  const rfqId = parseRfqSharedToken(token) || extractRfqSharedId(token);
  if (!rfqId) return { error: 404, message: 'This shared RFQ link is invalid or has expired.' };
  const [[link]] = await pool.execute(
    `SELECT rfq_id AS rfqId, revoked_at AS revokedAt,
        (expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()) AS expired
       FROM rfq_shared_link_tokens WHERE token_hash = ? LIMIT 1`,
    [hashRfqSharedToken(token)]
  );
  if (!link || Number(link.rfqId) !== rfqId) {
    return { error: 404, message: 'This shared RFQ link is invalid or has expired.' };
  }
  if (link.revokedAt || Number(link.expired)) {
    return { error: 410, message: 'This shared RFQ link has expired. Contact Procurement for a replacement link.' };
  }
  const [[rfq]] = await pool.execute(
    'SELECT id, reference, status FROM rfqs WHERE id = ? LIMIT 1',
    [rfqId]
  );
  if (!rfq) return { error: 404, message: 'This shared RFQ link is invalid or has expired.' };
  if (!OPEN_STATUSES.includes(rfq.status)) {
    return { error: 410, message: 'This RFQ is closed and no longer accepts quotations.' };
  }
  return { rfq };
}

router.get('/supplier/rfq/shared/:token', async (req, res, next) => {
  try {
    const result = await sharedRfq(req.params.token);
    if (result.error) return res.status(result.error).json({ message: result.message });
    const [[rfq]] = await pool.execute(
      `SELECT f.id, f.reference, f.created_at AS createdAt, f.due_date AS dueDate, f.status,
          f.instructions, f.terms, f.message, f.sender_name AS senderName,
          f.sender_signature AS senderSignature, r.id AS requisitionId,
          r.reference AS requisitionReference, r.title, ${REQUISITION_DISPLAY_SQL},
          r.priority, r.required_by AS requiredBy
         FROM rfqs f JOIN requisitions r ON r.id = f.requisition_id
        WHERE f.id = ?`,
      [result.rfq.id]
    );
    const [items] = await pool.execute(
      `SELECT id AS requisitionItemId, item_name AS itemName, description, quantity, unit
         FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [rfq.requisitionId]
    );
    return res.json({
      rfq: {
        ...rfq,
        supplierDisplayReference: supplierRequisitionDisplayReference(rfq),
        supplier: null,
        items: items.map((item) => ({
          ...item,
          requisitionItemId: Number(item.requisitionItemId),
          quantity: Number(item.quantity) || 0
        })),
        quotation: null
      }
    });
  } catch (error) { return next(error); }
});

router.post('/supplier/rfq/shared/:token/select-supplier', async (req, res, next) => {
  try {
    const result = await sharedRfq(req.params.token);
    if (result.error) return res.status(result.error).json({ message: result.message });
    const supplierName = String(req.body?.supplierName || '').trim();
    const company = String(req.body?.company || '').trim();
    if (!supplierName || supplierName.length > 180) {
      return res.status(400).json({ message: 'Enter your supplier name.' });
    }
    if (company.length > 180) {
      return res.status(400).json({ message: 'Company name must be 180 characters or fewer.' });
    }

    const connection = await pool.getConnection();
    let supplierId;
    try {
      await connection.beginTransaction();
      const [invitations] = await connection.execute(
        `SELECT s.id, s.name, s.company
           FROM rfq_suppliers fs JOIN suppliers s ON s.id = fs.supplier_id
          WHERE fs.rfq_id = ? FOR UPDATE`,
        [result.rfq.id]
      );
      const normalizedName = normalizeSupplierName(supplierName);
      const matches = invitations.filter((supplier) => (
        normalizeSupplierName(supplier.name) === normalizedName ||
        normalizeSupplierName(supplier.company) === normalizedName
      ));
      if (matches.length > 1) {
        await connection.rollback();
        return res.status(409).json({ message: 'That supplier name is ambiguous. Contact Procurement for help.' });
      }

      if (matches.length === 1) {
        supplierId = Number(matches[0].id);
      } else {
        const [existingSuppliers] = await connection.execute(
          'SELECT id, name, company FROM suppliers WHERE name = ? FOR UPDATE',
          [supplierName]
        );
        const normalizedCompany = normalizeSupplierName(company);
        const existing = existingSuppliers.filter((supplier) => (
          normalizeSupplierName(supplier.name) === normalizedName &&
          (!normalizedCompany || normalizeSupplierName(supplier.company) === normalizedCompany)
        ));
        if (existing.length === 1) {
          supplierId = Number(existing[0].id);
        } else {
          const [created] = await connection.execute(
            'INSERT INTO suppliers (name, company) VALUES (?, ?)',
            [supplierName, company || null]
          );
          supplierId = Number(created.insertId);
        }
      }

      await connection.execute(
        'INSERT IGNORE INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)',
        [result.rfq.id, supplierId]
      );
      const supplierToken = createRfqToken(result.rfq.id, supplierId);
      await connection.execute(
        `INSERT INTO rfq_link_tokens (token_hash, rfq_id, supplier_id, expires_at)
         SELECT ?, id, ?, due_date FROM rfqs WHERE id = ?
         ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at), revoked_at = NULL`,
        [hashRfqToken(supplierToken), supplierId, result.rfq.id]
      );
      const [[submitted]] = await connection.execute(
        'SELECT 1 FROM quotations WHERE rfq_id = ? AND supplier_id = ? LIMIT 1',
        [result.rfq.id, supplierId]
      );
      await connection.commit();
      return res.json({ supplierToken, alreadySubmitted: Boolean(submitted) });
    } catch (error) {
      await connection.rollback();
      return next(error);
    } finally {
      connection.release();
    }
  } catch (error) { return next(error); }
});

// Public but token-gated: a Supplier never authenticates as a system user and
// can only ever see the RFQ identified by their own signed link.
router.get('/supplier/rfq/:token', async (req, res, next) => {
  try {
    const result = await invitedRfq(req.params.token);
    if (result.error) return res.status(result.error).json({ message: result.message });
    const { rfq, identity } = result;
    await markRfqLinkOpened(rfq.id, identity.supplierId);

    const [items] = await pool.execute(
      `SELECT id AS requisitionItemId, item_name AS itemName, description, quantity, unit
       FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
      [rfq.requisitionId]
    );
    const [quotations] = await pool.execute(
      `SELECT id, amount, company, delivery_days AS deliveryDays, delivery_date AS deliveryDate,
          validity_days AS validityDays, notes, submitted_at AS submittedAt
       FROM quotations WHERE rfq_id = ? AND supplier_id = ?`,
      [rfq.id, identity.supplierId]
    );
    let quotation = quotations[0] || null;
    if (quotation) {
      const [quotedItems] = await pool.execute(
        `SELECT requisition_item_id AS requisitionItemId, unit_price AS unitPrice,
           line_total AS lineTotal, comment
         FROM quotation_items WHERE quotation_id = ? ORDER BY id`,
        [quotation.id]
      );
      quotation = {
        ...quotation,
        id: undefined,
        amount: Number(quotation.amount) || 0,
        deliveryDays: Number(quotation.deliveryDays) || null,
        deliveryDate: toIso(quotation.deliveryDate),
        validityDays: Number(quotation.validityDays) || null,
        items: quotedItems.map((item) => ({
          ...item,
          requisitionItemId: Number(item.requisitionItemId),
          unitPrice: Number(item.unitPrice) || 0,
          lineTotal: Number(item.lineTotal) || 0
        }))
      };
    }
    return res.json({
      rfq: {
        reference: rfq.reference,
        createdAt: rfq.createdAt,
        dueDate: rfq.dueDate,
        status: rfq.status,
        instructions: rfq.instructions || '',
        terms: rfq.terms || '',
        message: rfq.message || '',
        senderName: rfq.senderName || '',
        senderSignature: rfq.senderSignature || null,
        requisitionReference: rfq.requisitionReference,
        supplierDisplayReference: supplierRequisitionDisplayReference(rfq),
        title: rfq.title,
        priority: rfq.priority,
        requiredBy: rfq.requiredBy,
        supplier: { name: rfq.supplierName, contactName: rfq.contactName, company: rfq.supplierCompany || null },
        items: items.map((item) => ({
          ...item,
          requisitionItemId: Number(item.requisitionItemId),
          quantity: Number(item.quantity) || 0
        })),
        quotation
      }
    });
  } catch (error) { return next(error); }
});

router.post('/supplier/rfq/:token/quotation', async (req, res, next) => {
  try {
    const result = await invitedRfq(req.params.token);
    if (result.error) return res.status(result.error).json({ message: result.message });
    const { rfq, identity } = result;
    if (!Array.isArray(req.body.items)) {
      return res.status(400).json({ message: 'Submit a unit price for every requested item.' });
    }
    // Suppliers enter a delivery date; the day count is derived from it so the
    // existing comparisons keep working. A plain day count is still accepted.
    const deliveryDate = parseDeliveryDate(req.body.deliveryDate);
    if (deliveryDate === false) {
      return res.status(400).json({ message: 'Enter a valid delivery date and time (today or later).' });
    }
    const deliveryDays = deliveryDate
      ? daysFromToday(deliveryDate)
      : (req.body.deliveryDays === undefined ? 0 : Number(req.body.deliveryDays));
    const validityDays = req.body.validityDays === undefined || req.body.validityDays === null || req.body.validityDays === ''
      ? null : Number(req.body.validityDays);
    const notes = String(req.body.notes || '').trim().slice(0, 2000);
    const company = String(req.body.company || '').trim().slice(0, 180) || null;
    if (!Number.isInteger(deliveryDays) || deliveryDays < 1) {
      return res.status(400).json({
        message: deliveryDate ? 'Enter a valid delivery date (today or later).' : 'Enter a delivery time of at least one day.'
      });
    }
    if (validityDays !== null && (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 3650)) {
      return res.status(400).json({ message: 'Enter a quotation validity between 1 and 3650 days.' });
    }

    let pricedItems = [];
    let quoteAmount;
    const [requestedItems] = await pool.execute(
        `SELECT id, item_name AS itemName, description, quantity, unit
         FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
        [rfq.requisitionId]
    );
    const submittedItems = req.body.items;
    const submittedById = new Map();
    for (const item of submittedItems) {
      if (!item || typeof item !== 'object') {
        return res.status(400).json({ message: 'Enter a valid unit price for every requested item.' });
      }
      const itemId = Number(item.requisitionItemId);
      const unitPrice = Number(item.unitPrice);
      if (!Number.isInteger(itemId) || !Number.isFinite(unitPrice) || unitPrice <= 0 || submittedById.has(itemId)) {
        return res.status(400).json({ message: 'Enter a valid unit price for every requested item.' });
      }
      const normalizedUnitPrice = Math.round((unitPrice + Number.EPSILON) * 100) / 100;
      if (normalizedUnitPrice <= 0) {
        return res.status(400).json({ message: 'Enter a valid unit price for every requested item.' });
      }
      submittedById.set(itemId, {
        unitPrice: normalizedUnitPrice,
        comment: String(item.comment || '').trim().slice(0, 2000)
      });
    }
    if (!requestedItems.length || submittedById.size !== requestedItems.length ||
        requestedItems.some((item) => !submittedById.has(Number(item.id)))) {
      return res.status(400).json({ message: 'Enter a unit price for every requested item.' });
    }
    pricedItems = requestedItems.map((item) => {
      const submitted = submittedById.get(Number(item.id));
      const quantity = Number(item.quantity) || 0;
      const lineTotal = Math.round((quantity * submitted.unitPrice + Number.EPSILON) * 100) / 100;
      return {
        requisitionItemId: item.id,
        itemName: item.itemName,
        description: item.description,
        quantity,
        unit: item.unit,
        unitPrice: submitted.unitPrice,
        lineTotal,
        comment: submitted.comment
      };
    });
    quoteAmount = Math.round((pricedItems.reduce((sum, item) => sum + item.lineTotal, 0) + Number.EPSILON) * 100) / 100;
    if (!Number.isFinite(quoteAmount) || quoteAmount <= 0) {
      return res.status(400).json({ message: 'The quotation total must be positive.' });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [[existingQuote]] = await connection.execute(
        'SELECT id FROM quotations WHERE rfq_id = ? AND supplier_id = ? FOR UPDATE',
        [rfq.id, identity.supplierId]
      );
      if (existingQuote) {
        await connection.rollback();
        return res.status(409).json({ message: 'A quotation has already been submitted for this RFQ.' });
      }
      const [insertedQuote] = await connection.execute(
        `INSERT INTO quotations
           (rfq_id, supplier_id, company, amount, delivery_days, delivery_date, validity_days, notes, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [rfq.id, identity.supplierId, company, quoteAmount, deliveryDays, deliveryDate, validityDays, notes || null]
      );
      // Keep the company on the supplier record when it was not known yet.
      if (company) {
        await connection.execute(
          "UPDATE suppliers SET company = ? WHERE id = ? AND (company IS NULL OR company = '')",
          [company, identity.supplierId]
        );
      }
      for (const item of pricedItems) {
        await connection.execute(
          `INSERT INTO quotation_items
             (quotation_id, requisition_item_id, item_name, description, quantity, unit, unit_price, line_total, comment)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [insertedQuote.insertId, item.requisitionItemId, item.itemName, item.description, item.quantity,
            item.unit, item.unitPrice, item.lineTotal, item.comment || null]
        );
      }
      await connection.execute("UPDATE rfqs SET status = 'Evaluating' WHERE id = ?", [rfq.id]);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ message: 'A quotation has already been submitted for this RFQ.' });
      }
      throw error;
    } finally {
      connection.release();
    }
    await markRfqLinkOpened(rfq.id, identity.supplierId);
    await writeAudit(
      pool, null, 'submitted', 'quotation', rfq.id,
      {
        rfqReference: rfq.reference, supplierId: identity.supplierId,
        supplierName: rfq.supplierName, company, amount: quoteAmount, deliveryDays, deliveryDate, validityDays

      }
    );
    await createNotification(
      pool, null, 'Supplier quotation received',
      `${rfq.supplierName} submitted a quotation for ${rfq.reference}.`,
      `#/admin/RFQs?rfq=${rfq.id}`
    );
    return res.status(200).json({ message: 'Quotation submitted successfully.', reference: rfq.reference });
  } catch (error) { return next(error); }
});

// Optional provider-agnostic delivery webhook. Delivered/Bounced/Opened are
// only recorded when a trusted provider calls this endpoint with the secret.
const WEBHOOK_STATUSES = {
  delivered: { status: 'Delivered', column: 'delivered_at' },
  delivered_to_recipient: { status: 'Delivered', column: 'delivered_at' },
  bounce: { status: 'Bounced', column: 'bounced_at' },
  bounced: { status: 'Bounced', column: 'bounced_at' },
  hard_bounce: { status: 'Bounced', column: 'bounced_at' },
  open: { status: 'Opened', column: 'opened_at' },
  opened: { status: 'Opened', column: 'opened_at' }
};

function secretMatches(provided) {
  const configured = String(process.env.EMAIL_WEBHOOK_SECRET || '');
  if (!configured) return false;
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(configured);
  return a.length === b.length && timingSafeEqual(a, b);
}

router.post('/email/webhooks/generic', async (req, res, next) => {
  try {
    if (!secretMatches(req.headers['x-email-webhook-secret'])) {
      return res.status(401).json({ message: 'Invalid webhook secret.' });
    }
    const event = WEBHOOK_STATUSES[String(req.body.status || '').toLowerCase()];
    const messageId = String(req.body.providerMessageId || '').trim();
    const recipient = normalizeEmail(req.body.recipient);
    if (!event || !messageId) return res.status(400).json({ message: 'A supported status and providerMessageId are required.' });

    const params = [event.status, messageId];
    let recipientClause = '';
    if (validEmail(recipient)) { recipientClause = ' AND recipient_email = ?'; params.push(recipient); }
    const [result] = await pool.execute(
      `UPDATE rfq_email_deliveries
          SET status = ?, ${event.column} = COALESCE(${event.column}, UTC_TIMESTAMP()), updated_at = UTC_TIMESTAMP()
        WHERE provider_message_id = ?${recipientClause}`,
      params
    );
    const rfqUpdated = Number(result.affectedRows) || 0;
    if (rfqUpdated > 0) {
      log('INFO', `Email webhook updated ${rfqUpdated} RFQ delivery record(s) to ${event.status}.`);
    }

    // Supplier pricing invitations use the same provider message id. Keep the
    // private response status untouched; only the truthful email status and
    // provider timestamps change, and every change is audited.
    const pricingRecipientClause = validEmail(recipient) ? ' AND supplier_email = ?' : '';
    const pricingIdentityParams = validEmail(recipient) ? [messageId, recipient] : [messageId];
    const [pricingRows] = await pool.execute(
      `SELECT id, request_id AS requestId, supplier_id AS supplierId, supplier_name AS supplierName
         FROM purchase_order_pricing_responses
        WHERE provider_message_id = ?${pricingRecipientClause}`,
      pricingIdentityParams
    );
    let pricingUpdated = 0;
    if (pricingRows.length) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [pricingResult] = await connection.execute(
          `UPDATE purchase_order_pricing_responses
              SET email_status = ?, ${event.column} = COALESCE(${event.column}, UTC_TIMESTAMP()),
                updated_at = UTC_TIMESTAMP()
            WHERE provider_message_id = ?${pricingRecipientClause}`,
          [event.status, ...pricingIdentityParams]
        );
        pricingUpdated = Number(pricingResult.affectedRows) || 0;
        for (const row of pricingRows) {
          await writeAudit(
            connection, null, `pricing_email_${event.status.toLowerCase()}`,
            'supplier_pricing_response', row.id,
            {
              requestId: row.requestId, supplierId: row.supplierId,
              supplierName: row.supplierName, recipient, providerMessageId: messageId,
              status: event.status
            }
          );
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
      log('INFO', `Email webhook updated ${pricingUpdated} supplier pricing response(s) to ${event.status}.`);
    }
    return res.status(202).json({ message: 'Webhook accepted.', updated: rfqUpdated + pricingUpdated });
  } catch (error) { return next(error); }
});

export default router;
