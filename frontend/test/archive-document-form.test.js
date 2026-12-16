import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the archive form keeps the Document and Details sections and supports every type', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, />Document</);
  assert.match(form, />Details</);
  for (const type of [
    'RFQ', 'Purchase Order (PO)', 'Supplier Response / Quotation', 'Recommendation',
    'Recommendation Justification / Reason', 'Goods / Supplies Delivery Document',
    'Service Document', 'Other Procurement Document'
  ]) {
    assert.ok(form.includes(type), `missing archive document type: ${type}`);
  }
  for (const field of ['rfqReference', 'poReference', 'supplierName', 'quotationReference',
    'recommendationTitle', 'relatedRecommendation', 'relatedPurchaseOrder', 'serviceDescription',
    'documentCategory']) {
    assert.ok(form.includes(field), `missing type-specific field: ${field}`);
  }
});

test('the archive form validates and manages multiple uploads before submission', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /accept="\.pdf,\.doc,\.docx,\.xls,\.xlsx,\.jpg,\.jpeg,\.png"/);
  assert.match(form, /multiple/);
  assert.match(form, /MAX_FILES = 5/);
  assert.match(form, /MAX_FILE_BYTES = 5 \* 1024 \* 1024/);
  assert.match(form, /ALLOWED_FILE_TYPES/);
  assert.match(form, /formatFileSize\(file\.size\)/);
  assert.match(form, /Remove/);
  assert.match(form, /filesToAttachments\(files\)/);
  assert.match(form, /method: 'POST'/);
  assert.match(form, /\/documents\/archive\/entries/);
  assert.match(form, /onSaved\?\.\(result\)/);
  assert.match(form, /onError\?\.\(message\)/);
});

test('existing procurement records can be linked without creating a second record', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /\/documents\/archive\/linkable/);
  assert.match(form, /relatedSourceKey: linked\?\.sourceKey/);
  assert.match(form, /relatedRecordId: linked\?\.recordId/);
  assert.match(form, /Link an existing procurement record/);
  assert.match(form, /initialDocument/);
  assert.match(form, /archiveFormTypeForSource/);
  assert.match(form, /rfq: 'RFQ'/);
  assert.match(form, /purchaseOrder: 'Purchase Order \(PO\)'/);
  assert.match(form, /pricingResponse: 'Supplier Response \/ Quotation'/);
});

test('archive links from RFQ, PO and supplier response rows open the pre-filled form', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /archiveFormTypeForSource\(row\.sourceKey, row\.documentType\)/);
  assert.match(page, /onClick=\{\(\) => openArchiveForm\(row\)\}/);
  assert.match(page, /openArchiveForm\(detail\.document\)/);
  assert.match(page, /initialDocument=\{archiveSeed\}/);
});

test('the archive page exposes the form and renders archived attachments', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /import ArchiveDocumentForm/);
  assert.match(page, /Archive Document/);
  assert.match(page, /<ArchiveDocumentForm/);
  assert.match(page, /Supporting attachments/);
  assert.match(page, /previewBinary\(path, attachment\.fileName\)/);
  assert.match(page, /downloadBinary\(path, attachment\.fileName\)/);
});

test('every document type shows only its own fields, and Service documents capture acceptance evidence', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /const dynamicFields = FIELDS\[form\.documentType\] \|\| \[\]/);
  assert.match(form, /\{selectedType && <>/);
  assert.match(form, /key: 'serviceAcceptanceEvidence', label: 'Service Completion \/ Acceptance Evidence', type: 'textarea'/);
  assert.match(form, /reason.*minLength: 10/);
  assert.match(form, /stored as searchable text/);
});

test('the form fills in what the system already knows instead of asking again', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  // Logged-in user, department and archive date are read-only.
  assert.match(form, /Archived By\s*\n\s*<input readOnly value=\{user\?\.name/);
  assert.match(form, /Archive Date\s*\n\s*<input readOnly value=\{dateLabel\(new Date\(\)\)\}/);
  assert.match(form, /Department\s*\n\s*<input readOnly value=\{department/);
  // A justification is prepared by the current user today unless changed.
  assert.match(form, /preparedBy: user\?\.name \|\| '', recommendationDate: TODAY/);
  assert.match(form, /metadata: defaultMetadata\(value, user\)/);
  assert.doesNotMatch(form, /departmentId/);
});

test('linking an existing record retrieves its supplier, amount, date and reference without overwriting typed values', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /function linkedRecordMetadata\(type, record\)/);
  assert.match(form, /'Purchase Order \(PO\)': \{ supplier, poDate: date, totalAmount: amount \}/);
  assert.match(form, /'Supplier Response \/ Quotation': \{ supplierName: supplier, submissionDate: date, quotedAmount: amount \}/);
  assert.match(form, /Recommendation: \{ recommendedSupplier: supplier, recommendedAmount: amount \}/);
  assert.match(form, /if \(!String\(metadata\[key\] \?\? ''\)\.trim\(\)\) metadata\[key\] = value;/);
  assert.match(form, /metadata\[referenceField\] = record\.reference/);
  assert.match(form, /documentDate: record\.createdAt \? String\(record\.createdAt\)\.slice\(0, 10\)/);
  assert.match(form, /stay where they are/);
});

test('success is reported only after the backend confirms, and the page shows centered feedback', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  const submitBody = form.slice(form.indexOf('async function submit('), form.indexOf('const selectedType'));
  assert.ok(submitBody.indexOf("await api('/documents/archive/entries'") < submitBody.indexOf('onSaved?.(result)'));
  assert.match(submitBody, /catch \(exception\) \{[\s\S]*onError\?\.\(message\)/);
  assert.match(page, /fixed left-1\/2 top-6 z-\[200\][^"]*-translate-x-1\/2[^"]*text-center/);
  assert.match(page, /border-red-300 bg-red-50/);
  assert.match(page, /showFeedback\('success', `Document \$\{result\.reference/);
  assert.match(page, /onError=\{\(message\) => showFeedback\('error', message\)\}/);
});

test('an archived entry can open its linked original record instead of a copy', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /Open linked record/);
  assert.match(page, /openDetail\(detail\.related, 'document'\)/);
  assert.match(page, /Linked procurement record/);
});
