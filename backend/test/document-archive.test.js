import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MONTH_NAMES, SOURCES, ARCHIVE_DOCUMENT_TYPES, ARCHIVE_METADATA_LABELS,
  archiveDays, archiveSelection, archivedDocumentAttachment, createArchiveYear,
  createArchivedDocument, createDocumentShare, deleteArchiveYear, documentShareDetail,
  listDocumentShares, resolveArchiveDocuments, searchLinkableDocuments, shareRecipients
} from '../src/services/document-archive.js';
import { permissionsForApiRequest } from '../src/lib/route-permissions.js';
import { permissions } from '../src/seeds/permissions.js';
import { rolePermissions } from '../src/seeds/role_permissions.js';

test('document archive uses the twelve calendar month names', () => {
  assert.deepEqual(MONTH_NAMES, [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ]);
});

test('every archive source is a read-only projection of an existing document table', () => {
  const keys = SOURCES.map((source) => source.key);
  assert.equal(new Set(keys).size, keys.length, 'source keys must be unique');
  for (const source of SOURCES) {
    assert.match(source.select, /\{\{scope\}\}/, `${source.key} must apply an authorization scope`);
    assert.match(source.select, /createdAt/, `${source.key} must expose its creation date`);
    assert.match(source.select, /reference/, `${source.key} must expose a document reference`);
    assert.match(source.dateColumn, /\./, `${source.key} must expose a real date column`);
    assert.ok(source.roles.length, `${source.key} must declare the roles that can see it`);
    assert.doesNotMatch(source.select, /INSERT|UPDATE|DELETE/i, `${source.key} must never modify a document`);
  }
  const categories = new Set(SOURCES.map((source) => source.key));
  for (const required of ['requisition', 'rfq', 'quotation', 'purchaseOrder', 'goodsReceipt',
    'stockMovement', 'paymentRequest', 'pettyInstruction', 'purchaseOrderApproval']) {
    assert.ok(categories.has(required), `missing ${required} from the archive`);
  }
});

test('Document Archive is an independent permission, not an automatic Finance grant', () => {
  const permission = permissions.find((entry) => entry[0] === 'read_document_archive');
  assert.ok(permission, 'read_document_archive must be seeded');
  assert.equal(permission[1], 'read');
  assert.equal(permission[2], 'DocumentArchive');
  assert.ok(rolePermissions.admin.includes('read_document_archive'));
  assert.ok(!(rolePermissions.finance || []).includes('read_document_archive'),
    'Finance must receive Document Archive only through an explicit grant');

  const requirements = permissionsForApiRequest('GET', '/documents/archive/years');
  assert.deepEqual(requirements.map((entry) => entry.subject), ['DocumentArchive']);
  assert.ok(permissionsForApiRequest('POST', '/documents/archive/shares'));
  assert.equal(permissionsForApiRequest('GET', '/unrelated'), null);
});

test('archive year registry stores only years; months and days stay document-derived', () => {
  const schema = readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS document_archive_years \(/);
  assert.match(schema, /year SMALLINT UNSIGNED NOT NULL PRIMARY KEY/);
  assert.doesNotMatch(schema, /document_archive_months|document_archive_days/);
});

test('the archive form supports every procurement document type and stores real attachments', () => {
  assert.deepEqual(ARCHIVE_DOCUMENT_TYPES, [
    'RFQ',
    'Purchase Order (PO)',
    'Supplier Response / Quotation',
    'Recommendation',
    'Recommendation Justification / Reason',
    'Goods / Supplies Delivery Document',
    'Service Document',
    'Other Procurement Document'
  ]);
  assert.equal(ARCHIVE_METADATA_LABELS.reason, 'Reason / Justification');
  assert.ok(SOURCES.some((source) => source.key === 'archivedDocument'),
    'manually archived documents must join the existing hierarchy');

  const schema = readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS archived_documents \(/);
  assert.match(schema, /justification TEXT NULL/);
  assert.match(schema, /metadata JSON NULL/);
  assert.match(schema, /UNIQUE KEY uq_archived_document_type_reference \(document_type, reference\)/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS archived_document_attachments \(/);
  assert.match(schema, /file_data LONGBLOB NOT NULL/);
  assert.match(schema, /ON DELETE CASCADE/);

  for (const fn of [createArchivedDocument, searchLinkableDocuments, archivedDocumentAttachment]) {
    assert.equal(typeof fn, 'function');
  }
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
});
