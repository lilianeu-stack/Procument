import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MONTH_NAMES, SOURCES, buildMonthCards, archiveSelection, createDocumentShare,
  documentShareDetail, listDocumentShares, resolveArchiveDocuments, shareRecipients
} from '../src/services/document-archive.js';
import { permissionsForApiRequest } from '../src/lib/route-permissions.js';

test('document archive always exposes twelve calendar months', () => {
  assert.deepEqual(MONTH_NAMES, [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ]);
});

test('year transitions keep all twelve months and never merge two years', () => {
  const december = buildMonthCards(2026, new Map([[12, 7]]));
  assert.equal(december.length, 12);
  assert.equal(december[11].total, 7);
  assert.equal(december[0].total, 0);
  assert.equal(december[0].name, 'January');
  assert.equal(december[0].year, 2026);

  const january = buildMonthCards(2027, new Map([[1, 3]]));
  assert.equal(january.length, 12);
  assert.equal(january[0].name, 'January');
  assert.equal(january[0].year, 2027);
  assert.equal(january[0].total, 3);
  assert.equal(january[11].total, 0);
});

test('every archive source is a read-only projection of an existing document table', () => {
  const keys = SOURCES.map((source) => source.key);
  assert.equal(new Set(keys).size, keys.length, 'source keys must be unique');
  for (const source of SOURCES) {
    assert.match(source.select, /\{\{scope\}\}/, `${source.key} must apply an authorization scope`);
    assert.match(source.select, /createdAt/, `${source.key} must expose its creation date`);
    assert.match(source.select, /reference/, `${source.key} must expose a document reference`);
    assert.ok(source.roles.length, `${source.key} must declare the roles that can see it`);
    assert.doesNotMatch(source.select, /INSERT|UPDATE|DELETE/i, `${source.key} must never modify a document`);
  }
  const categories = new Set(SOURCES.map((source) => source.key));
  for (const required of ['requisition', 'rfq', 'quotation', 'purchaseOrder', 'goodsReceipt',
    'stockMovement', 'paymentRequest', 'pettyInstruction', 'purchaseOrderApproval']) {
    assert.ok(categories.has(required), `missing ${required} from the archive`);
  }
});

test('the archive API is permission-gated but never requires a second document store', () => {
  const requirements = permissionsForApiRequest('GET', '/documents/archive/years/2026/months/12/documents');
  assert.ok(Array.isArray(requirements) && requirements.length, 'archive requests need a permission gate');
  assert.ok(permissionsForApiRequest('POST', '/documents/archive/shares'), 'share requests need a permission gate');
  assert.equal(permissionsForApiRequest('GET', '/unrelated'), null);
});

test('document sharing stores references and snapshots, never another file copy', () => {
  const schema = readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS document_shares \(/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS document_share_items \(/);
  assert.match(schema, /sender_id INT UNSIGNED NOT NULL/);
  assert.match(schema, /recipient_id INT UNSIGNED NOT NULL/);
  assert.match(schema, /source_key VARCHAR\(60\) NOT NULL/);
  assert.match(schema, /record_id BIGINT UNSIGNED NOT NULL/);
  assert.match(schema, /UNIQUE KEY uq_document_share_item \(share_id, source_key, record_id\)/);
  const itemTable = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS document_share_items'),
    schema.indexOf('CREATE TABLE IF NOT EXISTS store_requests'));
  assert.doesNotMatch(itemTable, /file_data|LONGBLOB|MEDIUMBLOB/);

  for (const fn of [archiveSelection, createDocumentShare, documentShareDetail,
    listDocumentShares, resolveArchiveDocuments, shareRecipients]) {
    assert.equal(typeof fn, 'function');
  }
});
