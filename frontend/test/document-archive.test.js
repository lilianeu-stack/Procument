import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canAccessPage, DOCUMENT_ARCHIVE_PAGE } from '../src/utils/access.js';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('every document-bearing role needs the Document Archive permission', () => {
  const archivePermission = { subject: 'DocumentArchive', action: 'read' };
  const cases = [
    ['admin', [{ subject: 'PurchaseOrder', action: 'manage' }, archivePermission]],
    ['procurement', [{ subject: 'RFQ', action: 'manage' }, archivePermission]],
    ['supervisor', [{ subject: 'Requisition', action: 'review' }, archivePermission]],
    ['requestor', [{ subject: 'Requisition', action: 'read', ownUserOnly: true }, archivePermission]],
    ['approver', [{ subject: 'Requisition', action: 'review' }, archivePermission]],
    ['storekeeper', [{ subject: 'Inventory', action: 'read' }, archivePermission]],
    ['finance', [{ subject: 'Payment', action: 'read' }, archivePermission]],
    ['petty_cash', [{ subject: 'Payment', action: 'read' }, archivePermission]],
    ['committee', [{ subject: 'Quotation', action: 'review' }, archivePermission]]
  ];
  for (const [role, permissions] of cases) {
    assert.equal(canAccessPage({ role, roles: [role], permissions }, DOCUMENT_ARCHIVE_PAGE), true,
      `${role} should reach the archive when granted`);
    assert.equal(canAccessPage({ role, roles: [role], permissions: permissions.filter((entry) => entry.subject !== 'DocumentArchive') }, DOCUMENT_ARCHIVE_PAGE), false,
      `${role} must not reach the archive without the independent permission`);
  }
});

test('Document Archive is available from every staff portal', async () => {
  const access = source('../src/utils/access.js');
  assert.match(access, /export const DOCUMENT_ARCHIVE_PAGE = 'Document Archive'/);
  for (const list of ['STOCKKEEPER_PAGES', 'SUPERVISOR_PAGES', 'FINANCE_PAGES', 'HOD_PAGES', 'PETTY_CASH_PAGES', 'PROCUREMENT_PAGES']) {
    assert.match(access, new RegExp(`${list} = \\[[\\s\\S]*?DOCUMENT_ARCHIVE_PAGE`), `${list} must include the archive`);
  }
  assert.match(access, /\[DOCUMENT_ARCHIVE_PAGE\]: \[\['read', 'DocumentArchive'\]\]/);
});

test('Document Archive navigation is appended once and opens the archive page', () => {
  const portalFrame = source('../src/components/portals/PortalSidebarFrame.jsx');
  const sidebar = source('../src/components/layout/Sidebar.jsx');
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  assert.match(portalFrame, /canAccessPage\(user, DOCUMENT_ARCHIVE_PAGE\)/);
  assert.match(portalFrame, /section: 'DOCUMENT CONTROL'/);
  assert.match(sidebar, /section: 'DOCUMENT CONTROL'/);
  assert.match(app, /activePage === DOCUMENT_ARCHIVE_PAGE[\s\S]*?<DocumentArchivePage/);
  assert.match(pageContent, /page === DOCUMENT_ARCHIVE_PAGE[\s\S]*?<DocumentArchivePage/);
});

test('Document Archive lists documents with search, filters and official actions', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  for (const heading of ['Document Reference', 'Document Title', 'Document Type', 'Department', 'Created By', 'Creation Date', 'Status', 'Actions']) {
    assert.ok(page.includes(heading), `missing archive table column: ${heading}`);
  }
  for (const action of ['Download PDF', 'Download Excel', 'Print']) {
    assert.ok(page.includes(action), `missing archive action: ${action}`);
  }
  assert.doesNotMatch(page, /title="View Document"/);
  assert.doesNotMatch(page, /title="View Details"/);
  assert.match(page, /\/documents\/archive\/years/);
  assert.match(page, /\/documents\/archive\/years\/\$\{selectedYear\}\/months\/\$\{selectedMonth\}\/days/);
  assert.match(page, /\/documents\/archive\/years\/\$\{selectedYear\}\/months\/\$\{selectedMonth\}\/days\/\$\{selectedDay\}\/documents/);
  assert.match(page, /filters\.category/);
  assert.match(page, /filters\.department/);
  assert.match(page, /filters\.createdBy/);
  assert.match(page, /filters\.status/);
  assert.match(page, /No documents available/);
  assert.match(page, /<RecordDocument document=\{detail\.official\}/);
  assert.match(page, /<td className="whitespace-nowrap px-3 py-3">\s*<div className="flex flex-nowrap gap-1\.5">/);
});

test('Finance can combine individual, day, month and year selections without duplicates', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  for (const label of ['Select All in Day', 'Select All in Month', 'Select All in Year', 'Clear Selection', 'Share Selected Documents']) {
    assert.ok(page.includes(label), `missing selection label: ${label}`);
  }
  assert.match(page, /useState\(\(\) => new Map\(\)\)/);
  assert.match(page, /function documentKey\(row\)/);
  assert.match(page, /for \(const key of keys\) next\.delete\(key\)/);
  assert.match(page, /next\.set\(documentKey\(row\), row\)/);
  assert.match(page, /function removeMonth\(/);
  assert.match(page, /function removeYear\(/);
  assert.match(page, /\/documents\/archive\/years\/\$\{entry\.year\}\/months\/\$\{entry\.month\}\/selection/);
  assert.match(page, /\/documents\/archive\/years\/\$\{year\}\/selection/);
  assert.match(page, /\/days\/\$\{entry\.day\}\/selection/);
  assert.match(page, /Select Document \$\{row\.reference \|\| row\.recordId\}/);
  assert.match(page, /Select All on This Page/);
});

test('opening a month shows document-bearing weeks, then days, before its documents', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /function WeekCard\(/);
  assert.match(page, /function DayCard\(/);
  assert.match(page, /function groupDaysIntoWeeks\(days\)/);
  assert.match(page, /function openWeek\(week\)/);
  assert.match(page, /function openDay\(day\)/);
  assert.match(page, /Week \{entry\.week\}/);
  assert.match(page, /weekRangeLabel\(entry\)/);
  assert.match(page, /dayName\(entry\.date\)/);
  assert.match(page, /<Breadcrumbs items=/);
  assert.match(page, /yearBreadcrumb/);
  assert.match(page, /monthBreadcrumb/);
  assert.match(page, /setSelectedDay\(null\)/);
  assert.doesNotMatch(page, /\/months\/\$\{selectedMonth\}\/weeks/);
  assert.match(page, /Documents in \{archivePeriod\}/);
  assert.match(page, /label: 'Document Archive', onClick: resetArchive/);
  assert.match(page, /No days available/);
  assert.match(page, /No weeks available/);
  assert.match(page, /No months available/);
  assert.match(page, /Months appear only when documents exist/);
});

test('only Admin can create or delete archive years', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /rolesForUser\(user\)\.includes\('admin'\)/);
  assert.match(page, /Create Year/);
  assert.match(page, /Delete Year/);
  assert.match(page, /method: 'POST', body: JSON\.stringify\(\{ year \}\)/);
  assert.match(page, /method: 'DELETE'/);
  assert.match(page, /Confirm Delete/);
  assert.match(page, /Archived documents are never deleted by this action/);
});

test('document sharing requires recipient review and backend confirmation', () => {
  const modal = source('../src/components/portals/DocumentShareModal.jsx');
  const inbox = source('../src/components/portals/DocumentSharesModal.jsx');
  assert.match(modal, /\/documents\/archive\/share\/recipients/);
  assert.match(modal, /method: 'POST'/);
  assert.match(modal, /\/documents\/archive\/shares/);
  assert.match(modal, /recipientId: recipient\.id/);
  assert.match(modal, /documents: uniqueDocuments\.map/);
  assert.match(modal, /Review before sharing/);
  assert.match(modal, /Send Documents/);
  assert.match(modal, /Final review/);
  assert.match(modal, /onError\?\.\(message\)/);
  assert.match(modal, /onShared\?\.\(result\)/);
  assert.match(inbox, /Documents shared with me/);
  assert.match(inbox, /Authorized/);
  assert.match(inbox, /Restricted/);
});

test('Review opens the complete procurement file in workflow order', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  const viewer = source('../src/components/portals/ProcurementReviewDocument.jsx');
  assert.match(page, /async function openReview\(row\)/);
  assert.match(page, /\/documents\/archive\/documents\/\$\{row\.sourceKey\}\/\$\{row\.recordId\}\/review/);
  assert.match(page, /<ClipboardCheck size=\{12\} \/>Review/);
  assert.match(page, /<ProcurementReviewDocument review=\{detail\.review\}/);
  assert.match(page, /\/documents\/archive\/documents\/\$\{row\.sourceKey\}\/\$\{row\.recordId\}\/review\/pdf/);
  assert.match(page, /review \? downloadReview\(detail\.document\) : download\(detail\.document, 'pdf'\)/);
  assert.match(page, /\['document', 'Document'\], \['details', 'Details'\]/);
  assert.match(viewer, /\{review\.stages\.map\(\(stage, stageIndex\)/);
  assert.match(viewer, /\{stage\.title\}/);
  assert.match(viewer, /stage\.applicable === false/);
  assert.match(viewer, /<RecordDocument document=\{official\} \/>/);
  assert.match(viewer, /entry\.message \|\| 'This workflow document has not been generated or uploaded yet\.'/);
});
