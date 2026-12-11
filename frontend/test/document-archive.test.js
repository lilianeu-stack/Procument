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
