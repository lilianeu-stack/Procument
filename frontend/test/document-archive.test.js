import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canAccessPage, DOCUMENT_ARCHIVE_PAGE } from '../src/utils/access.js';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('every document-bearing role can open the archive it is authorized for', () => {
  const cases = [
    ['admin', 'users', [{ subject: 'PurchaseOrder', action: 'manage' }]],
    ['procurement', 'rfqs', [{ subject: 'RFQ', action: 'manage' }]],
    ['supervisor', 'approvals', [{ subject: 'Requisition', action: 'review' }]],
    ['requestor', 'requests', [{ subject: 'Requisition', action: 'read', ownUserOnly: true }]],
    ['approver', 'hod', [{ subject: 'Requisition', action: 'review' }]],
    ['storekeeper', 'stock', [{ subject: 'Inventory', action: 'read' }]],
    ['finance', 'finance', [{ subject: 'Payment', action: 'read' }]],
    ['petty_cash', 'petty', [{ subject: 'Payment', action: 'read' }]],
    ['committee', 'committee', [{ subject: 'Quotation', action: 'review' }]]
  ];
  for (const [role, _label, permissions] of cases) {
    assert.equal(canAccessPage({ role, roles: [role], permissions }, DOCUMENT_ARCHIVE_PAGE), true,
      `${role} should reach the archive`);
  }
});

test('Document Archive is available from every staff portal', async () => {
  const access = source('../src/utils/access.js');
  assert.match(access, /export const DOCUMENT_ARCHIVE_PAGE = 'Document Archive'/);
  for (const list of ['STOCKKEEPER_PAGES', 'SUPERVISOR_PAGES', 'FINANCE_PAGES', 'HOD_PAGES', 'PETTY_CASH_PAGES', 'PROCUREMENT_PAGES']) {
    assert.match(access, new RegExp(`${list} = \\[[\\s\\S]*?DOCUMENT_ARCHIVE_PAGE`), `${list} must include the archive`);
  }
  assert.match(access, /\[DOCUMENT_ARCHIVE_PAGE\]: \[/);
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
  for (const action of ['View Document', 'Download PDF', 'Print', 'View Details']) {
    assert.ok(page.includes(action), `missing archive action: ${action}`);
  }
  assert.match(page, /\/documents\/archive\/years/);
  assert.match(page, /\/documents\/archive\/years\/\$\{selectedYear\}\/months\/\$\{selectedMonth\}\/documents/);
  assert.match(page, /filters\.category/);
  assert.match(page, /filters\.department/);
  assert.match(page, /filters\.createdBy/);
  assert.match(page, /filters\.status/);
  assert.match(page, /No documents available/);
  assert.match(page, /<RecordDocument document=\{detail\.official\}/);
});

test('Finance can combine individual, month and year selections without duplicates', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  for (const label of ['Select All in Month', 'Select All in Year', 'Clear Selection', 'Share Selected Documents']) {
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
  assert.match(page, /Select Document \$\{row\.reference \|\| row\.recordId\}/);
  assert.match(page, /Select All on This Page/);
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

