import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MONTH_NAMES, SOURCES, ARCHIVE_DOCUMENT_TYPES, ARCHIVE_METADATA_FIELDS, ARCHIVE_METADATA_LABELS,
  ARCHIVE_REQUIRED_METADATA, prepareArchivedDocument,
  archiveDays, archiveSelection, archivedDocumentAttachment, createArchiveYear,
  createArchivedDocument, createDocumentShare, deleteArchiveYear, documentShareDetail,
  listDocumentShares, resolveArchiveDocuments, searchLinkableDocuments, shareRecipients,
  visibleArchiveSources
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

test('Auditors with the archive permission can see all archive sources', () => {
  const auditor = {
    role: 'auditor',
    roles: ['auditor'],
    permissions: [{ action: 'read', subject: 'DocumentArchive', ownUserOnly: false }]
  };
  assert.equal(visibleArchiveSources(auditor).length, SOURCES.length);
  assert.deepEqual(visibleArchiveSources({ ...auditor, permissions: [] }), []);
  assert.deepEqual(visibleArchiveSources({
    ...auditor,
    permissions: [{ action: 'read', subject: 'DocumentArchive', ownUserOnly: true }]
  }), []);
});

test('Finance can access archive stages only when their request was forwarded to Finance', () => {
  const financeSources = new Map(visibleArchiveSources({
    role: 'finance',
    roles: ['finance']
  }).map((source) => [source.key, source]));

  for (const key of ['requisition', 'rfq', 'quotation', 'goodsReceipt', 'purchaseOrderApproval', 'committeeReview']) {
    const source = financeSources.get(key);
    assert.ok(source, `Finance should be able to open the ${key} stage`);
    assert.equal(source.scope.sql, 'r.finance_forwarded_at IS NOT NULL');
  }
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

// ---------------------------------------------------------------------------
// Archive form validation per document type (no database required)
// ---------------------------------------------------------------------------

const PDF = Buffer.from('%PDF-1.4 archive test').toString('base64');
const PNG = Buffer.from('png-bytes').toString('base64');

function submission(documentType, metadata, extra = {}) {
  return {
    documentType,
    title: `${documentType} title`,
    reference: `${documentType.replace(/[^A-Z0-9]/gi, '')}-2026-001`,
    description: 'Archived for the test suite',
    documentDate: '2026-03-15',
    attachments: [{ fileName: 'document.pdf', mimeType: 'application/pdf', data: PDF }],
    metadata,
    ...extra
  };
}

function expectArchiveError(payload, status, pattern) {
  assert.throws(() => prepareArchivedDocument(payload), (error) => {
    assert.equal(error.status, status, `${error.message} should be a ${status} error`);
    assert.match(error.message, pattern);
    return true;
  });
}

test('an RFQ document can be archived with its RFQ-specific details', () => {
  const prepared = prepareArchivedDocument(submission('RFQ', {
    rfqReference: 'RFQ-2026-014', relatedPurchaseRequest: 'PR-2026-030', rfqDate: '2026-03-10',
    submissionDeadline: '2026-03-20', invitedSuppliers: 'Alpha Ltd, Beta Ltd', poReference: 'ignored'
  }));
  assert.equal(prepared.documentType, 'RFQ');
  assert.equal(prepared.documentDate, '2026-03-15');
  assert.deepEqual(prepared.metadata, {
    rfqReference: 'RFQ-2026-014', relatedPurchaseRequest: 'PR-2026-030', rfqDate: '2026-03-10',
    submissionDeadline: '2026-03-20', invitedSuppliers: 'Alpha Ltd, Beta Ltd'
  });
  assert.equal(prepared.attachments.length, 1);
  assert.equal(prepared.attachments[0].mimeType, 'application/pdf');
  expectArchiveError(submission('RFQ', {}), 400, /RFQ Reference is required for RFQ/);
});

test('a Purchase Order document can be archived with supplier, amount and currency', () => {
  const prepared = prepareArchivedDocument(submission('Purchase Order (PO)', {
    poReference: 'PO-2026-009', relatedRfq: 'RFQ-2026-014', supplier: 'Alpha Ltd',
    poDate: '2026-03-12', totalAmount: '1250000', currency: 'RWF'
  }));
  assert.deepEqual(Object.keys(prepared.metadata), ['poReference', 'relatedRfq', 'supplier', 'poDate', 'totalAmount', 'currency']);
  expectArchiveError(submission('Purchase Order (PO)', { supplier: 'Alpha Ltd' }), 400, /PO Reference is required/);
});

test('a Supplier Response / Quotation can be archived', () => {
  const prepared = prepareArchivedDocument(submission('Supplier Response / Quotation', {
    supplierName: 'Beta Ltd', relatedRfq: 'RFQ-2026-014', quotationReference: 'QT-77',
    submissionDate: '2026-03-18', quotedAmount: '990000', currency: 'RWF'
  }));
  assert.equal(prepared.metadata.supplierName, 'Beta Ltd');
  assert.equal(prepared.metadata.quotationReference, 'QT-77');
  expectArchiveError(submission('Supplier Response / Quotation', { supplierName: 'Beta Ltd' }), 400, /Quotation Reference is required/);
  expectArchiveError(submission('Supplier Response / Quotation', { quotationReference: 'QT-77' }), 400, /Supplier Name is required/);
});

test('a Recommendation and its justification can be archived, with the reason as searchable text', () => {
  const recommendation = prepareArchivedDocument(submission('Recommendation', {
    recommendationTitle: 'Award to Beta Ltd', relatedReference: 'RFQ-2026-014',
    recommendedSupplier: 'Beta Ltd', recommendedAmount: '990000', currency: 'RWF'
  }));
  assert.equal(recommendation.metadata.recommendationTitle, 'Award to Beta Ltd');
  assert.equal(recommendation.justification, '');

  const justification = prepareArchivedDocument(submission('Recommendation Justification / Reason', {
    relatedRecommendation: 'REC-2026-003',
    reason: 'Beta Ltd offered the lowest compliant price and the shortest delivery period.',
    preparedBy: 'Procurement Officer', recommendationDate: '2026-03-19'
  }, { attachments: [] }));
  assert.equal(justification.justification,
    'Beta Ltd offered the lowest compliant price and the shortest delivery period.');
  assert.equal(justification.metadata.reason, justification.justification);

  expectArchiveError(submission('Recommendation Justification / Reason', {
    relatedRecommendation: 'REC-2026-003', reason: 'ok'
  }), 400, /meaningful recommendation justification/);
  expectArchiveError(submission('Recommendation Justification / Reason', {
    reason: 'A long enough justification text.'
  }), 400, /Related Recommendation is required/);
});

test('Goods delivery and Service documents can be archived with their own details', () => {
  const goods = prepareArchivedDocument(submission('Goods / Supplies Delivery Document', {
    relatedPurchaseOrder: 'PO-2026-009', supplier: 'Alpha Ltd', deliveryDate: '2026-03-25',
    itemsDelivered: 'Printer paper A4', deliveredQuantities: '40 boxes'
  }));
  assert.equal(goods.metadata.deliveredQuantities, '40 boxes');
  expectArchiveError(submission('Goods / Supplies Delivery Document', { supplier: 'Alpha Ltd' }), 400, /Related Purchase Order is required/);

  const service = prepareArchivedDocument(submission('Service Document', {
    relatedReference: 'PO-2026-011', serviceProvider: 'Gamma Services', serviceDescription: 'Generator maintenance',
    serviceDatePeriod: 'March 2026', serviceAcceptanceEvidence: 'Signed completion certificate attached'
  }));
  assert.equal(service.metadata.serviceAcceptanceEvidence, 'Signed completion certificate attached');
  assert.equal(ARCHIVE_METADATA_LABELS.serviceAcceptanceEvidence, 'Service Completion / Acceptance Evidence');
  expectArchiveError(submission('Service Document', { relatedReference: 'PO-2026-011' }), 400, /Service Description is required/);

  const other = prepareArchivedDocument(submission('Other Procurement Document', {
    documentTitle: 'Market survey', documentCategory: 'Survey', relatedReference: 'PR-2026-030', descriptionOther: 'Three vendors visited'
  }));
  assert.equal(other.metadata.documentCategory, 'Survey');
  expectArchiveError(submission('Other Procurement Document', { documentTitle: 'Market survey' }), 400, /Document Category is required/);
});

test('every document type declares its required fields within its own field list', () => {
  for (const type of ARCHIVE_DOCUMENT_TYPES) {
    const fields = ARCHIVE_METADATA_FIELDS[type];
    assert.ok(fields?.length, `${type} must list its fields`);
    for (const key of ARCHIVE_REQUIRED_METADATA[type] || []) {
      assert.ok(fields.includes(key), `${type} requires ${key}, which it must also display`);
    }
    for (const key of fields) assert.ok(ARCHIVE_METADATA_LABELS[key], `${key} needs a label`);
  }
});

test('multiple supporting attachments are accepted and invalid uploads are rejected on the backend', () => {
  const prepared = prepareArchivedDocument(submission('RFQ', { rfqReference: 'RFQ-1' }, {
    attachments: [
      { fileName: 'rfq.pdf', mimeType: 'application/pdf', data: PDF },
      { fileName: 'scan.png', mimeType: 'image/png', data: `data:image/png;base64,${PNG}` },
      { fileName: 'bid-table.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: PDF }
    ]
  }));
  assert.deepEqual(prepared.attachments.map((file) => file.fileName), ['rfq.pdf', 'scan.png', 'bid-table.xlsx']);
  assert.equal(prepared.attachments[1].buffer.toString(), 'png-bytes');

  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, {
    attachments: [{ fileName: 'virus.exe', mimeType: 'application/x-msdownload', data: PDF }]
  }), 400, /Unsupported archive attachment type/);
  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, {
    attachments: [{ fileName: 'big.pdf', mimeType: 'application/pdf', data: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') }]
  }), 400, /smaller than 5 MB/);
  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, {
    attachments: Array.from({ length: 6 }, (_, index) => ({ fileName: `f${index}.pdf`, mimeType: 'application/pdf', data: PDF }))
  }), 400, /maximum of 5 archive attachments/);
  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, { attachments: 'not json' }), 400, /not valid JSON/);
});

test('archive submissions reject unknown types, missing details and invalid document dates', () => {
  expectArchiveError(submission('Invoice', {}), 400, /valid Document Type/);
  expectArchiveError({ ...submission('RFQ', { rfqReference: 'RFQ-1' }), title: '  ' }, 400, /Document Title is required/);
  expectArchiveError({ ...submission('RFQ', { rfqReference: 'RFQ-1' }), reference: '' }, 400, /Document Reference is required/);
  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, { documentDate: '2026-02-30' }), 400, /valid date/);
  expectArchiveError(submission('RFQ', { rfqReference: 'RFQ-1' }, { documentDate: '15/03/2026' }), 400, /valid date/);
  const defaulted = prepareArchivedDocument(submission('RFQ', { rfqReference: 'RFQ-1' }, { documentDate: '' }));
  assert.match(defaulted.documentDate, /^\d{4}-\d{2}-\d{2}$/);
});

test('linking an existing record never duplicates it and stays unique per archived type', () => {
  const service = readFileSync(new URL('../src/services/document-archive.js', import.meta.url), 'utf8');
  assert.match(service, /resolveArchiveDocuments\(user, \[\{\s*sourceKey: payload\.relatedSourceKey/);
  assert.match(service, /ONE_ARCHIVE_PER_LINKED_RECORD\.has\(documentType\)/);
  assert.match(service, /WHERE document_type = \? AND related_source_key = \? AND related_record_id = \?/);
  assert.match(service, /archiveError\(409/);
  assert.match(service, /ER_DUP_ENTRY/);
  assert.doesNotMatch(service.slice(service.indexOf('export async function createArchivedDocument')),
    /INSERT INTO (rfqs|purchase_orders|quotations|requisitions)/,
    'archiving must never insert a second procurement record');
});

test('the review viewer assembles the procurement file from real workflow records', () => {
  const service = readFileSync(new URL('../src/services/procurement-review.js', import.meta.url), 'utf8');
  for (const step of [
    'STEP 1: Original Purchase Request and Approval',
    'STEP 2: Request for Quotation (RFQ)',
    'STEP 3: All Supplier Responses / Quotations',
    'STEP 4: Recommendation and Justification',
    'STEP 5: Purchase Order (PO) and Approval',
    'STEP 6: Goods Received Note (GRN)'
  ]) assert.ok(service.includes(step), `missing workflow stage: ${step}`);
  // The root is always the purchase request reached through real foreign keys.
  assert.match(service, /rfqs WHERE id = \?[\s\S]*?requisition_id/);
  assert.match(service, /JOIN rfqs f ON f\.id = p\.rfq_id/);
  assert.match(service, /JOIN rfqs f ON f\.id = q\.rfq_id/);
  assert.match(service, /FROM quotations q[\s\S]*?WHERE f\.requisition_id = \?/);
  assert.match(service, /FROM goods_receipts gr[\s\S]*?WHERE f\.requisition_id = \?/);
  assert.match(service, /archivedDocument/);
  assert.match(service, /procurementReview/);
  assert.match(service, /authorizeStages\(user, \[reqStage/);
  assert.match(service, /visibleArchiveSources\(user\)/);
  assert.doesNotMatch(service, /INSERT|UPDATE|DELETE/i, 'the review viewer must be read-only');
});

test('the review route is protected by the Document Archive permission', async () => {
  const { permissionsForApiRequest } = await import('../src/lib/route-permissions.js');
  const requirements = permissionsForApiRequest('GET', '/documents/archive/documents/requisition/1/review');
  assert.deepEqual(requirements.map((entry) => entry.subject), ['DocumentArchive']);
});

test('archive Excel downloads use the archive-scoped record lookup and permission', async () => {
  const { permissionsForApiRequest } = await import('../src/lib/route-permissions.js');
  const route = readFileSync(new URL('../src/routes/document-archive.js', import.meta.url), 'utf8');
  assert.match(route, /router\.get\('\/documents\/archive\/documents\/:source\/:recordId\/xlsx'/);
  assert.match(route, /archiveDocumentRecord\(req\.user, req\.params\.source, req\.params\.recordId\)[\s\S]*?renderRecordXlsx\(record\)/);
  const requirements = permissionsForApiRequest('GET', '/documents/archive/documents/requisition/1/xlsx');
  assert.deepEqual(requirements.map((entry) => entry.subject), ['DocumentArchive']);
});
