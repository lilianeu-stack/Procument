// Purchase order numbers use PO-DD-MM-YY-NNNNN (UTC creation date plus a
// unique daily 5-digit sequence), for example PO-29-12-26-00001.
export function poDateParts(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const day = String(value.getUTCDate()).padStart(2, '0');
  const month = String(value.getUTCMonth() + 1).padStart(2, '0');
  const year = String(value.getUTCFullYear()).slice(-2);
  return { day, month, year, dayKey: `${value.getUTCFullYear()}-${month}-${day}` };
}

export function normalizePoPrefix(prefix) {
  return String(prefix || 'PO').trim().toUpperCase() || 'PO';
}

export function formatPoReference(prefix = 'PO', date = new Date(), sequence = 1) {
  const { day, month, year } = poDateParts(date);
  return `${normalizePoPrefix(prefix)}-${day}-${month}-${year}-${String(Number(sequence) || 1).padStart(5, '0')}`;
}

const PO_REFERENCE_PATTERN = /^[A-Z][A-Z0-9-]*-\d{2}-\d{2}-\d{2}-\d{5}$/;

export function isFormattedPoReference(reference) {
  return PO_REFERENCE_PATTERN.test(String(reference || ''));
}

// Must run inside the same transaction as the PO insert. The per-day counter
// row is locked so concurrent PO creations cannot issue the same sequence, and
// the max existing sequence guards against any PO inserted outside this helper.
export async function nextPoReference(connection, { prefix = 'PO', date = new Date() } = {}) {
  const cleanPrefix = normalizePoPrefix(prefix);
  const { day, month, year, dayKey } = poDateParts(date);
  await connection.execute(
    'INSERT IGNORE INTO po_reference_sequences (day, last_sequence) VALUES (?, 0)',
    [dayKey]
  );
  const [counterRows] = await connection.execute(
    'SELECT last_sequence FROM po_reference_sequences WHERE day = ? FOR UPDATE',
    [dayKey]
  );
  const [existingRows] = await connection.execute(
    `SELECT MAX(CAST(SUBSTRING_INDEX(reference, '-', -1) AS UNSIGNED)) AS maxSequence
       FROM purchase_orders
      WHERE reference LIKE ?`,
    [`${cleanPrefix}-${day}-${month}-${year}-%`]
  );
  const sequence = Math.max(
    Number(counterRows[0]?.last_sequence) + 1,
    Number(existingRows[0]?.maxSequence) + 1,
    1
  );
  await connection.execute(
    'UPDATE po_reference_sequences SET last_sequence = ? WHERE day = ?',
    [sequence, dayKey]
  );
  return formatPoReference(cleanPrefix, date, sequence);
}
