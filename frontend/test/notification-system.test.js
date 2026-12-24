import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

const main = read('../src/main.jsx');
const app = read('../src/App.jsx');
const provider = read('../src/notifications/NotificationProvider.jsx');
const portalUi = read('../src/components/portals/PortalUi.jsx');
const errorBoundary = read('../src/components/ui/ErrorBoundary.jsx');
const paymentWorkspace = read('../src/components/portals/PaymentWorkspace.jsx');
const center = read('../src/notifications/NotificationCenter.jsx');
const page = read('../src/notifications/NotificationsPage.jsx');
const issuanceCard = read('../src/notifications/StockIssuanceNotification.jsx');
const requestDetail = read('../src/components/portals/RequestDetail.jsx');
const apiClient = read('../src/services/api.js');
const topbar = read('../src/components/layout/Topbar.jsx');
const sharedHeader = read('../src/components/portals/SharedHeader.jsx');
const pageContent = read('../src/pages/PageContent.jsx');
const access = read('../src/utils/access.js');
const adminSidebar = read('../src/components/layout/Sidebar.jsx');
const packageJson = read('../package.json');
const viteConfig = read('../vite.config.js');

test('one root provider supplies notifications to every portal and public page', () => {
  assert.match(main, /<NotificationProvider>[\s\S]*<App \/>[\s\S]*<\/NotificationProvider>/);
  assert.ok(main.includes("from './notifications/NotificationProvider.jsx'"));
  assert.ok(provider.includes('<FeedbackViewport toasts={toasts} onDismiss={dismiss} />'));
  assert.ok(provider.includes('aria-label="Action feedback"'));
  assert.ok(provider.includes('aria-live="polite"'));
  assert.ok(app.includes("import { useNotifications } from './notifications/NotificationProvider.jsx'"));
  assert.ok(app.includes('if (activePortal === PORTALS.SUPPLIER)'));
  for (const file of [
    '../src/components/portals/SupplierRfqPage.jsx',
    '../src/components/portals/SupplierPricingPage.jsx',
    '../src/components/portals/PurchaseOrderApprovalPage.jsx'
  ]) {
    assert.doesNotMatch(read(file), /NotificationCenter|useNotifications/);
  }
});

test('toast surface carries severity, icon, title, message, timestamp, module and guidance', () => {
  for (const [type, label, background] of [
    ['error', 'Error', '#FEF2F2'],
    ['warning', 'Warning', '#FFFBEB'],
    ['success', 'Success', '#F0FDF4'],
    ['information', 'Information', '#EFF6FF']
  ]) {
    assert.ok(provider.includes(`${type}: { label: '${label}'`), `missing ${type} toast metadata`);
    assert.ok(provider.includes(background), `missing ${type} surface tint`);
  }
  assert.ok(provider.includes('data-notification-type={toast.type}'));
  assert.ok(provider.includes("role={isError ? 'alert' : 'status'}"));
  assert.ok(provider.includes('className="text-[10px] font-extrabold uppercase tracking-wide text-black"'));
  assert.ok(provider.includes('{toast.title}'));
  assert.ok(provider.includes('{toast.message}'));
  assert.ok(provider.includes('{toast.module ? `${toast.module} · ` : \'\'}{toast.timeLabel}'));
  assert.ok(provider.includes('{toast.recommendedAction && !toast.action'));
  assert.ok(provider.includes('{toast.action.label}'));
  assert.ok(provider.includes("month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'"));
});

test('toasts deduplicate and offline failures are queued without claiming success', () => {
  assert.ok(provider.includes("const QUEUE_KEY = 'pims-pending-notifications'"));
  assert.ok(provider.includes('const DEDUPE_WINDOW_MS = 90000'));
  assert.ok(provider.includes('if (recent && now - recent < DEDUPE_WINDOW_MS) return null;'));
  assert.ok(provider.includes('persist: false,'));
  assert.doesNotMatch(provider, /persist: offline/);
  assert.ok(provider.includes('readQueue().filter((item) => !isTransientNotice(item))'));
  assert.ok(provider.includes('suppressGlobalError: true'));
  assert.ok(provider.includes('void flushQueue();'));
  assert.ok(provider.includes("window.addEventListener('online', onOnline)"));
  assert.doesNotMatch(provider, /path === '\/notifications'|path === '\/sidebar-counts'/);
  assert.ok(provider.includes("if (path.startsWith('/auth/')) return;"));
  assert.ok(provider.includes("if (value.startsWith('/payments')) return 'Payments';"));
  assert.ok(provider.includes('writeQueue(queue.slice(-25));'));
});

test('notification persistence retries transient failures but drops permanent 4xx failures', () => {
  assert.match(provider, /function shouldRetryPersistence\(error\)/);
  assert.match(provider, /error\.status === 408 \|\| error\.status >= 500/);
  assert.match(provider, /if \(!shouldRetryPersistence\(error\)\) return;/);
  assert.match(provider, /remaining\.push\(\.\.\.queue\.slice\(index\)\)/);
});

test('inline, global and render-boundary failures use red safe error feedback', () => {
  assert.ok(portalUi.includes('border-red-300 bg-red-50'));
  assert.ok(provider.includes("type: 'error'"));
  assert.ok(errorBoundary.includes('border-red-300 bg-red-50'));
  assert.doesNotMatch(errorBoundary, /<pre|this\.state\.error\?\.message/);
});

test('Petty Cash instructions expose source-document preview, print, full metadata and linked clarification', () => {
  for (const label of [
    'Document title', 'Finance officer', 'Received date', 'Required by',
    'Original requisition documents', 'Approval and routing details',
    'Send clarification to Finance', 'Payment history'
  ]) {
    assert.ok(paymentWorkspace.includes(label), `missing Petty Cash detail: ${label}`);
  }
  assert.ok(paymentWorkspace.includes('downloadPettyCashSourceDocument'));
  assert.ok(paymentWorkspace.includes('<iframe ref={previewFrame}'));
  assert.ok(paymentWorkspace.includes('<Printer size={14} /> Print'));
  assert.ok(paymentWorkspace.includes('isSourceDocument'));
  assert.ok(paymentWorkspace.includes('openInstruction(item.instructionId, { history: true })'));
});

test('Petty Cash payment submission pays the full remaining amount to the instruction recipient', () => {
  // An instruction forwarded without an amount takes the amount the officer enters.
  assert.match(paymentWorkspace, /recordPettyCashPayment\(detail\.id,\s*\{\s*amount: openAmount \? Number\(amount\)\.toFixed\(2\) : remaining\.toFixed\(2\),\s*paymentDate,\s*paymentMethod: pettyMethod,\s*paymentReference,\s*recipientName:\s*recipient,/);
  assert.match(paymentWorkspace, /<option value="MoMo">MoMo<\/option>\s*<option value="In hand">In hand<\/option>/);
});

test('HOD requisition decisions route automatically from the saved request type', () => {
  assert.ok(paymentWorkspace.includes('Request Type'));
  assert.ok(paymentWorkspace.includes('Recommended Destination'));
  assert.ok(paymentWorkspace.includes('Approve and send to'));
  assert.ok(paymentWorkspace.includes("decision: 'Approve', reason"));
  assert.doesNotMatch(paymentWorkspace, /destination: 'Procurement'|destination: 'Finance'/);
  assert.doesNotMatch(paymentWorkspace, /Payment amount \(required for Finance\)|financeCurrency/);
  assert.ok(!paymentWorkspace.includes('Payment amount (required for Finance review)'), 'approval still asks for the amount');
  assert.ok(paymentWorkspace.includes("decision: 'Approved', reason }"));
  assert.ok(paymentWorkspace.includes("setPaymentMethod(detail.id, { method: paymentMethod })"));
  assert.doesNotMatch(paymentWorkspace, /hasFinanceEstimate/);
  assert.ok(paymentWorkspace.includes('Send to Petty Cash'));
  assert.doesNotMatch(paymentWorkspace, /Forward to Petty Cash/);
  assert.ok(paymentWorkspace.includes("detail.status === 'Finance Approved' && financeStep === 'payment'"));
  assert.ok(paymentWorkspace.includes('Return for clarification'));
  assert.ok(paymentWorkspace.includes('>Reject</button>'));
  assert.doesNotMatch(paymentWorkspace, /label: '(Authorized amount|Paid to date|Remaining)'/);
  assert.doesNotMatch(app, /resubmitHodPaymentRequest/);
});

test('non-document views hide money while supplier and Finance-to-Petty-Cash documents retain it', () => {
  const requestDetail = read('../src/components/portals/RequestDetail.jsx');
  const inventory = read('../src/pages/InventoryPage.jsx');
  const supervisorStock = read('../src/components/portals/SupervisorStock.jsx');
  const stockDeliveries = read('../src/components/portals/StockKeeperDisplayBeforeDelivery.jsx');
  const purchaseOrder = read('../src/components/documents/PurchaseOrderDocument.jsx');
  const supplierQuote = read('../src/components/portals/SupplierResponsesPage.jsx');

  for (const [name, source] of [
    ['request detail', requestDetail],
    ['inventory', inventory],
    ['supervisor stock', supervisorStock],
    ['stock delivery', stockDeliveries],
    ['purchase order', purchaseOrder]
  ]) {
    assert.doesNotMatch(source, /Unit cost|Unit Price|Total Price|Total Amount|currency\(.*(?:amount|total|unitCost|estimatedUnitCost)/i, `${name} exposes a money value`);
  }
  assert.doesNotMatch(paymentWorkspace, /Estimated unit cost|Payment reference', 'Instruction', 'Original request', 'Recipient', 'Amount'/);
  assert.ok(paymentWorkspace.includes("'Department', 'Amount', 'Received'"), 'Petty Cash instruction document must retain its amount');
  assert.ok(supplierQuote.includes('money(item.unitPrice'), 'supplier-origin quotations must retain their prices');
});

test('API client reports network and timeout failures once with request metadata', () => {
  assert.ok(apiClient.includes('const REQUEST_TIMEOUT_MS = 20000'));
  assert.ok(apiClient.includes('const controller = new AbortController()'));
  assert.ok(apiClient.includes('function apiError(message, status, data, path, method, code)'));
  assert.ok(apiClient.includes('error.code = code'));
  assert.ok(apiClient.includes("'TIMEOUT'"));
  assert.ok(apiClient.includes("'NETWORK_ERROR'"));
  assert.ok(apiClient.includes('error.path = path'));
  assert.ok(apiClient.includes('error.method = method'));
  assert.ok(apiClient.includes('error.requestId = data?.requestId'));
  assert.ok(apiClient.includes('setApiErrorHandler'));
  assert.ok(apiClient.includes('setApiSuccessHandler'));
  assert.ok(apiClient.includes('if (options.suppressGlobalError) return;'));
  assert.ok(apiClient.includes('error.reported = true'));
});

test('both authenticated shells expose the shared notification bell and actions', () => {
  assert.ok(topbar.includes('NotificationCenter'));
  assert.ok(sharedHeader.includes('NotificationCenter'));
  assert.ok(center.includes('aria-label={`Notifications'));
  assert.ok(center.includes('aria-expanded={Boolean(open)}'));
  assert.ok(center.includes("event.key === 'Escape'"));
  assert.ok(center.includes("document.addEventListener('pointerdown', onPointerDown)"));
  assert.ok(center.includes('onMarkAllRead?.()'));
  assert.ok(center.includes('onMarkRead?.(notice.id)'));
  assert.ok(center.includes('onDelete?.(notice.id)'));
  assert.ok(center.includes('View all notifications'));
  assert.ok(center.includes('disabled={busy || !unread}'));
  // The bell card has no filter buttons; unread notices are marked in green.
  assert.ok(!center.includes("role=\"tablist\""), 'dropdown still shows filter buttons');
  assert.ok(!center.includes("['error', 'Errors']"), 'dropdown still defines per-type filters');
  assert.ok(center.includes('pims-notification-unread-title'), 'unread titles are not green');
  assert.ok(center.includes('pims-notification-unread-label text-[9px] font-extrabold uppercase">Unread'), 'unread label is not green');
});

test('full page filters render authoritative backend counts', () => {
  for (const [name, source] of [['page', page]]) {
    assert.ok(source.includes('counts?.notificationCounts'), `${name} ignores backend counts`);
    assert.ok(source.includes("value === 'all' ? backendCounts.total"), `${name} has no total count`);
    assert.ok(source.includes("value === 'unread' ? unread : backendCounts[value]"), `${name} has no typed counts`);
    assert.ok(source.includes('filterCount(value) ?'), `${name} does not display counts`);
  }
});

test('stock issuance notifications have a distinct filter, transaction details and authorized request links', () => {
  // The header dropdown has no filters; the full page filters by read state
  // only (All / Unread / Read). Both still render the issuance card.
  assert.ok(page.includes("['read', 'Read']"), 'page lacks the Read filter option');
  assert.ok(page.includes("['unread', 'Unread']"), 'page lacks the Unread filter option');
  assert.ok(!page.includes("['error', 'Errors']"), 'page still shows the per-type filter buttons');
  assert.ok(page.includes('<select value={filter}'), 'page filter is not a dropdown');
  for (const [name, source] of [['dropdown', center], ['page', page]]) {
    assert.ok(source.includes('type === \'stock_issuance\''), `${name} does not render the dedicated issuance card`);
  }
  assert.ok(provider.includes("'stock_issuance'"));
  assert.ok(issuanceCard.includes('STOCK ISSUANCE'));
  assert.ok(issuanceCard.includes('PARTIAL STOCK ISSUANCE'));
  assert.ok(issuanceCard.includes('ISSUED FROM'));
  assert.ok(issuanceCard.includes('GOING TO'));
  assert.ok(issuanceCard.includes('View Issuance Details'));
  assert.ok(issuanceCard.includes('Remaining Quantity'));
  assert.ok(requestDetail.includes('Stock Issuance Details'));
  assert.ok(requestDetail.includes('issuanceReference'));
  assert.ok(requestDetail.includes('Selected Issuance'));
});

test('one notification page is reachable and actionable in every authenticated portal', () => {
  assert.ok(page.includes('title="All notifications"'));
  assert.ok(page.includes('>Mark all as read'));
  assert.ok(page.includes('Delete all'));
  assert.ok(page.includes('portalApi.deleteAllNotifications()'));
  assert.ok(page.includes('portalApi.markNotificationRead(notification.id)'));
  assert.ok(page.includes('portalApi.markAllNotificationsRead()'));
  assert.ok(page.includes('portalApi.deleteNotification(notification.id)'));
  assert.ok(page.includes('ErrorState'));
  assert.ok(page.includes('EmptyState'));
  assert.ok(page.includes('busyId === notification.id'));
  assert.ok(page.includes('busyAll'));
  assert.ok(page.includes('setError(exception.message'));
  assert.ok(pageContent.includes("page === 'Notifications'"));
  assert.ok(pageContent.includes('<NotificationsPage'));
  assert.ok(access.includes("'Notifications'"));
  assert.ok(adminSidebar.includes("{ name: 'Notifications', icon: Bell }"));
  for (const wrapper of [
    '../src/components/portals/PortalNotifications.jsx',
    '../src/components/portals/StockKeeperNotifications.jsx'
  ]) {
    assert.match(read(wrapper), /NotificationsPage/);
  }
  const countProps = app.match(/counts=\{sidebarCounts\}/g) || [];
  assert.ok(countProps.length >= 3, 'admin, supervisor, requester and stock keeper must pass counts');
  assert.ok(app.includes('portal="stockkeeper"'));
  assert.ok(app.includes('portal="supervisor"'));
});

test('notification polling remains a fallback for recipient-scoped real-time updates', () => {
  assert.ok(app.includes("api('/notifications?limit=50')"));
  assert.ok(app.includes('notificationSequenceRef.current'));
  assert.match(app, /setInterval\(\(\) => \{[\s\S]*?void refreshSidebarCounts\(\);[\s\S]*?void refreshNotifications\(\);[\s\S]*?\}, 20000\)/);
  assert.ok(app.includes("window.addEventListener('focus', onFocus)"));
  assert.ok(app.includes("document.addEventListener('visibilitychange', onVisibility)"));
  assert.ok(app.includes("import { io } from 'socket.io-client'"));
  assert.ok(app.includes("socket.on('notifications-updated', onNotificationsUpdated)"));
  assert.ok(app.includes("auth: { token }"));
  assert.ok(packageJson.includes('"socket.io-client"'));
  assert.match(viteConfig, /['"]\/socket\.io['"]:\s*\{ target: apiTarget, changeOrigin: true, ws: true \}/);
});

test('meeting notifications provide separate view and join actions in both notification surfaces', () => {
  for (const [name, source] of [['dropdown', center], ['page', page]]) {
    assert.ok(source.includes("notification.category === 'meeting'") || source.includes("notice.category === 'meeting'"), `${name} does not recognize meeting invitations`);
    assert.ok(source.includes('View Invitation'), `${name} has no invitation-details action`);
    assert.ok(source.includes('Join Meeting'), `${name} has no join action`);
  }
  assert.ok(app.includes("meetingAction === 'join'"));
  assert.ok(app.includes("query.join = '1'"));
});

test('success toasts follow a confirmed response and failures never report success', () => {
  assert.ok(app.includes('const result = await request(path, body, method);'));
  assert.ok(app.includes("notify({ type: 'success', title: 'Success'"));
  assert.ok(app.includes('await loadData();'));
  assert.ok(provider.includes('if (!error?.reported)'));
  assert.ok(provider.includes("title: options.errorTitle || 'Operation failed'"));
  assert.ok(provider.includes('throw error;'));
  assert.ok(page.includes('catch (exception)'));
  assert.ok(page.includes('setError(exception.message'));
});

test('notification actions render busy state and refresh authoritative counts', () => {
  assert.ok(app.includes('const [notificationBusy, setNotificationBusy] = useState(false)'));
  assert.ok(app.includes('setNotificationBusy(true)'));
  assert.ok(app.includes('setNotificationBusy(false)'));
  assert.ok(center.includes('disabled={busy}'));
  assert.ok(page.includes('Saving…'));
  for (const action of [
    'markNotificationRead: async',
    'markAllNotificationsRead: async',
    'deleteNotification: async',
    'deleteAllNotifications: async'
  ]) {
    assert.ok(app.includes(action), `missing ${action}`);
  }
  assert.ok(app.includes('await refreshSidebarCounts();'));
  assert.ok(page.includes('await portalApi.reload?.()'));
});
