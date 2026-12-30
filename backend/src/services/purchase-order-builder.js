import { notifyRoles, writeAudit } from '../lib/events.js';
import { getSettings } from './settings.js';
import { calculatePurchaseTotals, roundMoney } from '../utils/money.js';
import { formatPoReference, nextPoReference } from '../utils/po-reference.js';

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

export function referenceFor(prefix, date = new Date(), sequence = 1) {
  return formatPoReference(prefix, date, sequence);
}

export function configuredVatRate(settings) {
  const rate = Number(settings?.tax_rate);
  return Number.isFinite(rate) && rate >= 0 ? rate : 0;
}

// Loads the awarded RFQ together with the supplier whose quotation it was
// awarded to. The row is locked so two PO creations cannot race.
export async function loadAwardedRfq(connection, rfqId, supplierId = null) {
  const [[rfq]] = supplierId !== null
    ? await connection.execute(
      `SELECT f.id, f.reference, f.requisition_id, q.id AS selected_quotation_id,
          q.supplier_id, q.amount,
          s.name AS supplier_name, s.contact_name AS supplier_contact_name,
          s.phone AS supplier_phone, s.email AS supplier_email, s.address AS supplier_address
         FROM rfqs f
         JOIN quotations q ON q.rfq_id = f.id AND q.supplier_id = ?
         JOIN suppliers s ON s.id = q.supplier_id
        WHERE f.id = ?
        ORDER BY q.id DESC LIMIT 1 FOR UPDATE`,
      [supplierId, rfqId]
    )
    : await connection.execute(
      `SELECT f.id, f.reference, f.requisition_id, f.selected_quotation_id,
          q.supplier_id, q.amount,
          s.name AS supplier_name, s.contact_name AS supplier_contact_name,
          s.phone AS supplier_phone, s.email AS supplier_email, s.address AS supplier_address
         FROM rfqs f
         JOIN quotations q ON q.id = f.selected_quotation_id
         JOIN suppliers s ON s.id = q.supplier_id
        WHERE f.id = ? AND f.status = 'Awarded' FOR UPDATE`,
      [rfqId]
    );
  return rfq || null;
}

// Builds the official purchase order from the awarded quotation: one line per
// requested item, totals recalculated on the server, status Pending approval.
// Shared by the Create PO form and the automatic creation that follows a
// Procurement Committee majority.
export async function buildPurchaseOrder(connection, {
  rfq, type = 'Standard', deliveryDate, preparedSignature = null, approvedSignature = null, userId,
  notificationBody
}) {
  const rfqId = Number(rfq.id);
  const [[existing]] = await connection.execute('SELECT id FROM purchase_orders WHERE rfq_id = ?', [rfqId]);
  if (existing) throw httpError(409, 'A purchase order already exists for this RFQ.');

  const [requestItems] = await connection.execute(
    'SELECT id FROM requisition_items WHERE requisition_id = ? ORDER BY id',
    [rfq.requisition_id]
  );
  if (!requestItems.length) {
    throw httpError(409, 'The requisition has no items to put on the purchase order.');
  }
  const [quotationLines] = await connection.execute(
    `SELECT qi.requisition_item_id AS requisitionItemId, qi.item_name AS itemName,
        qi.description, qi.quantity, qi.unit, qi.unit_price AS unitPrice,
        qi.line_total AS lineTotal
     FROM quotation_items qi
     JOIN requisition_items ri ON ri.id = qi.requisition_item_id
     WHERE qi.quotation_id = ? AND ri.requisition_id = ?
     ORDER BY ri.id`,
    [rfq.selected_quotation_id, rfq.requisition_id]
  );
  if (quotationLines.length !== requestItems.length ||
      quotationLines.some((line, index) => Number(line.requisitionItemId) !== Number(requestItems[index].id))) {
    throw httpError(409, 'The selected supplier quotation must include itemized prices for every requested item.');
  }
  const lines = quotationLines.map((line) => ({
    itemName: line.itemName,
    description: line.description,
    quantity: Number(line.quantity),
    unit: line.unit || 'unit',
    unitPrice: Number(line.unitPrice),
    lineTotal: roundMoney(line.lineTotal)
  }));
  const subtotal = roundMoney(lines.reduce((sum, line) => sum + line.lineTotal, 0));
  if (subtotal <= 0 || subtotal !== roundMoney(rfq.amount)) {
    throw httpError(409, 'The selected supplier quotation total does not match its itemized prices.');
  }
  const settings = await getSettings();
  const totals = calculatePurchaseTotals(lines, configuredVatRate(settings));
  const supplierContact = text([
    rfq.supplier_contact_name, rfq.supplier_phone, rfq.supplier_email
  ].filter(Boolean).join(' / '), 150) || null;
  const supplierAddress = text(rfq.supplier_address, 255) || null;
  const poReference = await nextPoReference(connection, {
    prefix: settings.purchase_order_prefix || 'PO'
  });

  const [result] = await connection.execute(
    `INSERT INTO purchase_orders
     (reference, rfq_id, quotation_id, supplier_id, type, supplier_contact, supplier_address,
      prepared_signature, approved_signature, subtotal, vat_rate, vat_amount, amount_in_words,
      total, delivery_date, supplier_pricing_status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Required', ?)`,
    [poReference, rfqId, rfq.selected_quotation_id, rfq.supplier_id, type,
      supplierContact, supplierAddress, preparedSignature, approvedSignature, totals.subtotal, totals.vatRate,
      totals.vatAmount, totals.amountInWords, totals.total, deliveryDate, userId ?? null]
  );
  for (const line of lines) {
    await connection.execute(
      `INSERT INTO purchase_order_items
        (purchase_order_id, item_name, description, quantity, unit, unit_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [result.insertId, line.itemName, line.description || null, line.quantity,
        line.unit, line.unitPrice, line.lineTotal]
    );
  }
  await writeAudit(
    connection, userId ?? null, 'created', 'purchase_order', result.insertId,
    { reference: poReference, type, supplier: rfq.supplier_name, subtotal: totals.subtotal, vatAmount: totals.vatAmount, total: totals.total },
    { newStatus: 'Pending approval' }
  );
  await notifyRoles(
    connection, ['admin', 'procurement'], 'Purchase order prepared',
    notificationBody || `${poReference} is saved and ready for Supplier pricing requests.`,
    `/purchase-orders/${result.insertId}`
  );
  return { id: result.insertId, reference: poReference, type, totals };
}
