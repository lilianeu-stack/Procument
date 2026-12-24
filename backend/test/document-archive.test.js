import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MONTH_NAMES, SOURCES, ARCHIVE_DOCUMENT_TYPES, ARCHIVE_METADATA_FIELDS, ARCHIVE_METADATA_LABELS,
  ARCHIVE_REQUIRED_METADATA, prepareArchivedDocument,
  archiveDays, archiveDepartments, archiveDestinations, archiveDocuments, archiveMonths, archiveSelection, archiveYears, archivedDocumentAttachment, createArchiveYear,
  createArchivedDocument, createDocumentShare, deleteArchiveYear, documentShareDetail,
  listDocumentShares, resolveArchiveDocuments, searchLinkableDocuments, shareRecipients,
  visibleArchiveSources
} from '../src/services/document-archive.js';
import {
  enforceApiPermission, hasApiPermission, permissionsForApiRequest
} from '../src/lib/route-permissions.js';
import { permissions } from '../src/seeds/permissions.js';
import { rolePermissions } from '../src/seeds/role_permissions.js';
import pool from '../src/config/db.js';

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
    assert.match(source.select, /AS departmentId/i, `${source.key} must expose its stored department relationship`);
    assert.match(source.select, /AS rootRequisitionId/i, `${source.key} must expose its linked procurement workflow root`);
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
  assert.match(SOURCES.find((source) => source.key === 'archivedDocument').select, /ad\.department_id AS departmentId/);
  assert.match(SOURCES.find((source) => source.key === 'goodsReceipt').select,
    /BINARY receiving_department\.name = BINARY g\.receiving_department/);
});

test('archive departments include every registered department and authorized document counts', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('FROM departments ORDER BY name, id')) return [[
      { id: 31, name: 'Education' },
      { id: 35, name: 'Family' },
      { id: 14, name: 'Facility' },
      { id: 22, name: 'Finance' },
      { id: 24, name: 'HHR' },
      { id: 25, name: 'Leadership Institute' },
      { id: 27, name: 'Procurement' },
      { id: 30, name: 'Research & Innovation' }
    ]];
    return [[
      { departmentId: 14, total: '3' },
      { departmentId: null, total: '1' }
    ]];
  };
  try {
    const departments = await archiveDepartments({ id: 71, role: 'requestor', departmentId: 14 });
    assert.equal(calls.length, 2);
    assert.match(calls[0].sql, /FROM departments ORDER BY name, id/);
    assert.match(calls[1].sql, /COUNT\(DISTINCT CONCAT\(sourceKey, ':', recordId\)\)/);
    assert.match(calls[1].sql, /GROUP BY departmentId/);
    assert.ok(calls[1].params.includes(71), 'the requestor source scope must remain in the count query');
    assert.deepEqual(departments, [
      { id: 31, name: 'Education', total: 0 },
      { id: 35, name: 'Family', total: 0 },
      { id: 14, name: 'Facility', total: 3 },
      { id: 22, name: 'Finance', total: 0 },
      { id: 24, name: 'HHR', total: 0 },
      { id: 25, name: 'Leadership Institute', total: 0 },
      { id: 27, name: 'Procurement', total: 0 },
      { id: 30, name: 'Research & Innovation', total: 0 },
      { id: 'unassigned', name: 'Unassigned', total: 1 }
    ]);
  } finally {
    pool.query = originalQuery;
  }
});

test('a permitted archive user sees registered departments with zero when no source documents are in scope', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    assert.match(sql, /FROM departments ORDER BY name, id/);
    return [[{ id: 9, name: 'Leadership Institute' }, { id: 18, name: 'HHR' }]];
  };
  try {
    assert.deepEqual(await archiveDepartments({ id: 71, role: 'unknown' }), [
      { id: 9, name: 'Leadership Institute', total: 0 },
      { id: 18, name: 'HHR', total: 0 }
    ]);
  } finally {
    pool.query = originalQuery;
  }
});

test('archive date and document queries enforce the selected department in SQL', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('SELECT YEAR(createdAt) AS archiveYear')) return [[
      { archiveYear: 2026, archiveMonth: 11, archiveDay: 30, total: 4 },
      { archiveYear: 2026, archiveMonth: 12, archiveDay: 10, total: 2 },
      { archiveYear: 2027, archiveMonth: 1, archiveDay: 3, total: 7 }
    ]];
    if (sql.includes('SELECT COUNT(*) AS total')) return [[{ total: 2 }]];
    if (sql.includes('SELECT DISTINCT category')) return [[{ category: 'Procurement Requests' }]];
    if (sql.includes('SELECT DISTINCT department')) return [[{ department: 'IT Department' }]];
    if (sql.includes('SELECT DISTINCT createdBy')) return [[{ createdBy: 'Requester' }]];
    if (sql.includes('SELECT DISTINCT status')) return [[{ status: 'Submitted' }]];
    return [[
      { sourceKey: 'requisition', recordId: 5, reference: 'REQ-5', departmentId: 741 }
    ]];
  };
  try {
    const user = { id: 71, role: 'requestor', departmentId: 14 };
    const days = await archiveDays(user, 2026, 12, 741);
    assert.equal(days.days.length, 35);
    assert.equal(days.days[0].date, '2026-11-30');
    assert.equal(days.days[days.days.length - 1].date, '2027-01-03');
    assert.equal(days.days.find((day) => day.date === '2026-12-10').total, 2);
    assert.equal(days.days.find((day) => day.date === '2026-11-30').total, 4);
    assert.equal(days.days.find((day) => day.date === '2027-01-03').total, 7);
    assert.equal(days.total, 2, 'the month total excludes adjacent-month boundary dates');
    assert.match(calls[0].sql, /WHERE departmentId = \?/);
    assert.equal(calls[0].params[calls[0].params.length - 1], 741);
    assert.match(calls[0].sql, /GROUP BY YEAR\(createdAt\), MONTH\(createdAt\), DAY\(createdAt\)/);

    calls.length = 0;
    const listing = await archiveDocuments(user, 2026, 12, {
      day: 10, departmentId: 741, destination: 'Finance'
    });
    assert.equal(listing.total, 2);
    assert.equal(listing.destination, 'Finance');
    assert.ok(calls.length >= 6);
    assert.ok(calls.every(({ sql, params }) => sql.includes('departmentId = ?')
      && sql.includes('archiveDestination = ?') && params.includes(741) && params.includes('Finance')),
    'counts, rows and filter options must remain inside the selected department and destination');
  } finally {
    pool.query = originalQuery;
  }
});

test('day destinations count only authorized documents with confirmed requisition workflow routing', async () => {
  const originalQuery = pool.query;
  let observed;
  pool.query = async (sql, params) => {
    observed = { sql, params };
    return [[{ archiveDestination: 'Finance', total: '4' }]];
  };
  try {
    const result = await archiveDestinations(
      { id: 71, role: 'requestor', departmentId: 14 }, 2026, 12, 10, 741
    );
    assert.deepEqual(result.destinations, [
      { destination: 'Finance', total: 4 },
      { destination: 'Procurement', total: 0 }
    ]);
    assert.match(observed.sql, /finance_forwarded_at IS NOT NULL/);
    assert.match(observed.sql, /hod_destination = 'Finance'/);
    assert.match(observed.sql, /forwarded_by_supervisor IS NOT NULL/);
    assert.match(observed.sql, /hod_destination = 'Procurement'/);
    assert.match(observed.sql, /archive_documents\.rootRequisitionId/);
    assert.match(observed.sql, /departmentId = \?/);
    assert.ok(observed.params.includes(71), 'source visibility parameters must be retained');
    assert.ok(observed.params.includes(741), 'the selected department must be enforced');
    assert.equal(await archiveDestinations({ id: 71, role: 'requestor' }, 2026, 12, 10), null,
      'destination counts require a selected department');
    assert.equal(await archiveDocuments(
      { id: 71, role: 'requestor' }, 2026, 12, { day: 10, destination: 'Finance' }
    ), null, 'day document retrieval cannot omit the selected department');
    assert.equal(await archiveSelection(
      { id: 71, role: 'requestor' }, 2026, 12, 10, undefined, 'Finance'
    ), null, 'day bulk selection cannot omit the selected department');
  } finally {
    pool.query = originalQuery;
  }
});

test('every selected year returns twelve month cards with zero-count months', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    assert.match(sql, /SELECT MONTH\(createdAt\)/);
    return [[{ archiveMonth: 2, total: '5' }, { archiveMonth: 12, total: '3' }]];
  };
  try {
    const result = await archiveMonths({ id: 71, role: 'requestor', departmentId: 14 }, 2024, 741);
    assert.equal(result.months.length, 12);
    assert.deepEqual(result.months.slice(0, 3).map(({ name, total }) => [name, total]), [
      ['January', 0], ['February', 5], ['March', 0]
    ]);
    assert.deepEqual(result.months.slice(-1).map(({ name, total }) => [name, total]), [['December', 3]]);
    assert.equal(result.total, 8);
  } finally {
    pool.query = originalQuery;
  }
});

test('leap February produces complete Monday-through-Sunday weeks including adjacent dates', async () => {
  const result = await archiveDays({ id: 71, role: 'unknown' }, 2024, 2, 741);
  assert.equal(result.days.length, 35);
  assert.equal(result.days[0].date, '2024-01-29');
  assert.equal(result.days[result.days.length - 1].date, '2024-03-03');
  assert.ok(result.days.some((day) => day.date === '2024-02-29'));
  assert.equal(result.days.every((day) => day.total === 0), true);
});

test('the current year remains openable for departments with no accessible records', async () => {
  const currentYear = new Date().getUTCFullYear();
  const years = await archiveYears({ id: 71, role: 'unknown' }, 741);
  assert.deepEqual(years, [{
    year: currentYear,
    total: 0,
    monthsWithDocuments: 0,
    current: true,
    registered: false
  }]);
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
  assert.deepEqual(
    permissionsForApiRequest('GET', '/documents/archive/departments').map((entry) => entry.subject),
    ['DocumentArchive']
  );
  assert.equal(hasApiPermission(
    [{ subject: 'DocumentArchive', action: 'read', ownUserOnly: false }],
    permissionsForApiRequest('GET', '/documents/archive/departments')
  ), true);
  assert.equal(hasApiPermission(
    [{ subject: 'DocumentArchive', action: 'read', ownUserOnly: true }],
    permissionsForApiRequest('GET', '/documents/archive/departments')
  ), false, 'a direct department-list request still requires archive-wide permission');
  let denied;
  enforceApiPermission({
    method: 'GET',
    path: '/documents/archive/departments',
    user: { permissions: [{ subject: 'DocumentArchive', action: 'read', ownUserOnly: true }] }
  }, {}, (error) => { denied = error; });
  assert.equal(denied?.status, 403, 'a direct department-list request without archive-wide access is forbidden');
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
  const destinations = permissionsForApiRequest(
    'GET', '/documents/archive/years/2026/months/12/days/10/destinations'
  );
  const destinationDocuments = permissionsForApiRequest(
    'GET', '/documents/archive/years/2026/months/12/days/10/documents'
  );
  assert.deepEqual(destinations.map((entry) => entry.subject), ['DocumentArchive']);
  assert.deepEqual(destinationDocuments.map((entry) => entry.subject), ['DocumentArchive']);
});

test('archive Excel downloads use the archive-scoped record lookup and permission', async () => {
  const { permissionsForApiRequest } = await import('../src/lib/route-permissions.js');
  const route = readFileSync(new URL('../src/routes/document-archive.js', import.meta.url), 'utf8');
  assert.match(route, /router\.get\('\/documents\/archive\/documents\/:source\/:recordId\/xlsx'/);
  assert.match(route, /archiveDocumentRecord\(req\.user, req\.params\.source, req\.params\.recordId, req\.query\.departmentId\)[\s\S]*?renderRecordXlsx\(record\)/);
  const requirements = permissionsForApiRequest('GET', '/documents/archive/documents/requisition/1/xlsx');
  assert.deepEqual(requirements.map((entry) => entry.subject), ['DocumentArchive']);
});
