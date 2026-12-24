import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const messages = read('../src/components/portals/PortalMessages.jsx');
const app = read('../src/App.jsx');
const pageContent = read('../src/pages/PageContent.jsx');
const access = read('../src/utils/access.js');
const adminSidebar = read('../src/components/layout/Sidebar.jsx');
const stockSidebar = read('../src/components/portals/StockKeeperSidebar.jsx');
const css = read('../src/index.css');

test('Messages uses real filters, search and pagination from the shared API', () => {
  for (const filter of ["key: 'all'", "key: 'unread'", "key: 'read'", "key: 'sent'"]) {
    assert.ok(messages.includes(filter), `missing ${filter} filter`);
  }
  assert.ok(!messages.includes("key: 'archived'"), 'there is no safe archived state');
  assert.ok(messages.includes('Search sender or message…'));
  assert.ok(messages.includes('portalApi.getConversations({'));
  assert.ok(messages.includes('pageSize: PAGE_SIZE'));
  assert.ok(messages.includes('Load more conversations'));
  assert.ok(app.includes("api(`/messages/conversations${toQuery(params)}`)"));
});

test('Messages has a responsive three-panel shell with separate mobile views', () => {
  assert.ok(messages.includes("xl:grid-cols-[320px_minmax(0,1fr)"));
  assert.ok(messages.includes('_250px'));
  assert.ok(messages.includes("aria-label=\"Conversations\""));
  assert.ok(messages.includes("aria-label=\"Conversation\""));
  assert.ok(messages.includes("aria-label=\"Conversation details\""));
  assert.ok(messages.includes("setMobileView('thread')"));
  assert.ok(messages.includes("view === 'details' ? 'thread' : 'details'"));
});

test('unread styling is subtle, labelled, and independent from selection', () => {
  assert.ok(css.includes('.message-unread { background-color: var(--pims-interaction-row-tint); }'));
  assert.ok(messages.includes("unread ? 'message-unread' : 'bg-white'"));
  assert.ok(messages.includes("unread ? 'font-extrabold' : 'font-normal'"));
  assert.ok(messages.includes('>NEW<'));
  assert.ok(messages.includes('aria-hidden="true"'));
  assert.ok(messages.includes("active ? 'ring-1 ring-inset ring-brand' : 'hover:bg-hover'"));
  assert.ok(messages.includes('dateTimeLabel(conversation.lastAt)'));
});

test('message bodies stay hidden until explicitly opened', () => {
  assert.ok(messages.includes('const unread = !mine && !message.isRead'));
  assert.ok(messages.includes('data-message-id={message.id}'));
  assert.match(messages, /\{unread\s*\?\s*<button type="button"/);
  assert.ok(messages.includes('onClick={() => onOpen(message)}'));
  assert.ok(messages.includes('portalApi.markMessageRead(message.id)'));
  assert.ok(messages.includes('isRead: true'));
  assert.ok(messages.includes('{groups.length ? groups.map((group)'));
});

test('attachments are downloaded through the authenticated shared API', () => {
  assert.ok(messages.includes('onDownload={onDownloadAttachment} onError={onAttachmentError}'));
  assert.ok(messages.includes('await onDownload(attachment.id, attachment.name)'));
  assert.ok(app.includes("apiBlob(`/messages/attachments/${id}`)"));
  assert.ok(app.includes('downloadMessageAttachment,'));
});

test('every applicable portal routes to the shared Messages page', () => {
  assert.ok(pageContent.includes('page === \'Messages\''));
  assert.ok(pageContent.includes('portal="admin"'));
  assert.ok(app.includes('portal="stockkeeper"'));
  assert.ok(app.includes('portal="supervisor"'));
  assert.ok(access.includes("'Messages'"));
  assert.ok(adminSidebar.includes("{ name: 'Messages', icon: MessageSquare }"));
  assert.ok(!stockSidebar.includes('Messages: MessageSquare'));
  assert.ok(access.includes("'Messages'"), 'Stock Keeper message access should remain available');
});

test('Committee users do not receive the Administrator account as a messaging contact', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(service.includes("committee: ['procurement', 'committee']"));
  assert.ok(service.includes("if (viewerRole === 'committee' && otherRole === 'admin') return false"));
});

test('Finance messages are limited to Petty Cash and Procurement approval contacts', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(service.includes("finance: ['procurement', 'petty_cash']"));
  assert.ok(service.includes("return ['petty_cash', 'procurement'].includes(viewerRole === 'finance' ? otherRole : viewerRole)"));
  assert.ok(messages.includes('Approval conversations with Petty Cash and Procurement only.'));
  assert.ok(messages.includes('Active Petty Cash and Procurement accounts will appear here.'));
});

test('Petty Cash messages are limited to Finance and Procurement approval contacts', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(service.includes("petty_cash: ['finance', 'procurement']"));
  assert.ok(service.includes("return ['finance', 'procurement'].includes(viewerRole === 'petty_cash' ? otherRole : viewerRole)"));
  assert.ok(messages.includes('Approval conversations with Finance and Procurement only.'));
  assert.ok(messages.includes('Active Finance and Procurement accounts will appear here.'));
});

test('Approver messages are limited to their Reviewer and Procurement', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(service.includes("approver: ['supervisor', 'procurement']"));
  assert.ok(service.includes("if (viewerRole === 'approver' || otherRole === 'approver')"));
  assert.ok(service.includes('departmentIds.includes(reviewerDepartmentId)'));
  assert.ok(messages.includes('Approval conversations with your Reviewer (Supervisor) and Procurement only.'));
  assert.ok(messages.includes('Your Reviewer (Supervisor) and Procurement accounts will appear here.'));
});

test('message attachments are listed with a working authenticated download action', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(messages.includes('function MessageAttachments({ attachments, onPreview, onDownload, onError })'));
  assert.ok(messages.includes('attachments={message.attachments} onPreview={onPreviewAttachment}'));
  assert.ok(messages.includes('onDownload={onDownloadAttachment} onError={onAttachmentError}'));
  assert.ok(messages.includes('onDownloadAttachment={portalApi.downloadMessageAttachment}'));
  assert.ok(service.includes('attachments: attachmentMap.get(Number(row.id)) || []'));
  assert.ok(app.includes("apiBlob(`/messages/attachments/${id}`)"));
});

test('clicking a message attachment opens an in-app preview for browser-supported files', () => {
  assert.ok(messages.includes('onPreview(attachment)'));
  assert.ok(messages.includes('portalApi.getMessageAttachmentSpreadsheetPreview(attachment.id)'));
  assert.ok(messages.includes("attachmentPreview.kind === 'pdf'"));
  assert.ok(messages.includes("attachmentPreview.kind === 'image'"));
  assert.ok(messages.includes("attachmentPreview.kind === 'text'"));
  assert.ok(messages.includes("attachmentPreview.kind === 'spreadsheet'"));
  assert.ok(messages.includes('Preview is not available'));
  assert.ok(app.includes("api(`/messages/attachments/${id}/preview`)"));
});

test('message attachments accept and preview MP4 video files', () => {
  const attachmentUtils = read('../src/utils/attachments.js');
  assert.ok(attachmentUtils.includes("mp4: 'video/mp4'"));
  assert.ok(messages.includes('MESSAGE_ATTACHMENT_ACCEPT'));
  assert.ok(messages.includes("actualMimeType === 'video/mp4'"));
  assert.ok(messages.includes('attachmentPreview.kind === \'video\''));
  assert.ok(messages.includes('<video controls playsInline preload="metadata"'));
});

test('Messages can record voice notes, attach them, and play received audio', () => {
  const service = read('../../backend/src/services/message-service.js');
  assert.ok(messages.includes('Record voice note'));
  assert.ok(messages.includes('navigator.mediaDevices.getUserMedia({ audio: true })'));
  assert.ok(messages.includes('filesToAttachments(files)'));
  assert.ok(messages.includes("actualMimeType.startsWith('audio/')"));
  assert.ok(messages.includes('<audio controls preload="metadata"'));
  for (const mimeType of ["'audio/webm'", "'audio/ogg'", "'audio/mp4'"]) {
    assert.ok(service.includes(mimeType), `backend should support ${mimeType}`);
  }
});

test('message deletion uses the styled in-app confirmation dialog', () => {
  assert.ok(!messages.includes('window.confirm('));
  assert.ok(messages.includes('<Modal title="Delete message?"'));
  assert.ok(messages.includes('role="alertdialog"'));
  assert.ok(messages.includes('This action cannot be undone.'));
  assert.ok(messages.includes('onClick={confirmDeleteMessage}'));
  assert.ok(messages.includes("bg-red-50"));
  assert.ok(messages.includes("{deleteBusy ? 'Deleting…' : 'Delete message'}"));
});
