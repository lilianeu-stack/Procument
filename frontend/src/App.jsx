import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import LoginPage from './pages/LoginPage.jsx';
import PageContent from './pages/PageContent.jsx';
import AdminLayout from './components/portals/AdminLayout.jsx';
import SupervisorLayout from './components/portals/SupervisorLayout.jsx';
import StockKeeperLayout from './components/portals/StockKeeperLayout.jsx';
import FinanceLayout from './components/portals/FinanceLayout.jsx';
import HODLayout from './components/portals/HODLayout.jsx';
import PettyCashLayout from './components/portals/PettyCashLayout.jsx';
import AccessDenied from './components/portals/AccessDenied.jsx';
import RoleBasedDashboard from './components/portals/RoleBasedDashboard.jsx';
import CombinedDashboard from './components/portals/CombinedDashboard.jsx';
import PortalPlaceholder from './components/portals/PortalPlaceholder.jsx';
import RequesterRequests from './components/portals/RequesterRequests.jsx';
import CreatePurchaseRequestModal from './components/portals/CreatePurchaseRequestModal.jsx';
import PortalMessages from './components/portals/PortalMessages.jsx';
import PortalNotifications from './components/portals/PortalNotifications.jsx';
import PortalProfile from './components/portals/PortalProfile.jsx';
import PaymentWorkspace from './components/portals/PaymentWorkspace.jsx';
import FinancePaymentDocumentsPage from './pages/FinancePaymentDocumentsPage.jsx';
import DocumentArchivePage from './components/portals/DocumentArchivePage.jsx';
import SupervisorOverview from './components/portals/SupervisorOverview.jsx';
import SupervisorRequesters from './components/portals/SupervisorRequesters.jsx';
import SupervisorRequests from './components/portals/SupervisorRequests.jsx';
import SupervisorApprovals from './components/portals/SupervisorApprovals.jsx';
import SupervisorStock from './components/portals/SupervisorStock.jsx';
import SupervisorStockRequests from './components/portals/SupervisorStockRequests.jsx';
import SupervisorGoodsReceipts from './components/portals/SupervisorGoodsReceipts.jsx';
import StockKeeperDashboard from './components/portals/StockKeeperDashboard.jsx';
import StockManagementPage from './components/portals/StockManagementPage.jsx';
import StockKeeperNotifications from './components/portals/StockKeeperNotifications.jsx';
import StockKeeperBinCards from './components/portals/StockKeeperBinCards.jsx';
import StockKeeperDisplayBeforeDelivery from './components/portals/StockKeeperDisplayBeforeDelivery.jsx';
import ReceivedRequests from './components/portals/ReceivedRequests.jsx';
import ProcurementDocumentView from './components/portals/ProcurementDocumentView.jsx';
import SupplierRfqPage from './components/portals/SupplierRfqPage.jsx';
import RequestResponsePage from './components/portals/RequestResponsePage.jsx';
import CommitteeReviewPage from './components/portals/CommitteeReviewPage.jsx';
import SupplierPricingPage from './components/portals/SupplierPricingPage.jsx';
import PurchaseOrderApprovalPage from './components/portals/PurchaseOrderApprovalPage.jsx';
import EmergencyPaymentApprovalPage from './components/portals/EmergencyPaymentApprovalPage.jsx';
import PettyCashPaymentConfirmationPage from './components/portals/PettyCashPaymentConfirmationPage.jsx';
import InternalMeetings from './components/portals/InternalMeetings.jsx';
import ErrorBoundary from './components/ui/ErrorBoundary.jsx';
import { initialsFor } from './components/ui/UserAvatar.jsx';
import { useNotifications } from './notifications/NotificationProvider.jsx';
import { api, apiBlob, setApiAuthExpiredHandler } from './services/api.js';
import {
  fetchSidebarCounts, markAllNotificationsRead as requestMarkAllNotificationsRead,
  markModuleNotificationsRead, shouldMarkModuleOnOpen
} from './services/sidebarCounts.js';
import {
  ACCESS_CONTROL_PAGE, DOCUMENT_ARCHIVE_PAGE, canAccessPage, canAccessPermission, canonicalPage, defaultPageForPortal,
  defaultPageForUser, portalForPage, portalForRole, portalsForUser, recoveryTargetForUser,
  resolvePageForUser, roleLabelForUser,
  PAYMENT_DOCUMENTS_PAGE, PORTALS, PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PROCESSING_PAGE, PROFILE_PAGE, rolesForUser,
  PURCHASE_ORDERS_PAGE, RECEIVED_REQUESTS_PAGE, INTERNAL_MEETINGS_PAGE, STOCK_MANAGEMENT_PAGE
} from './utils/access.js';
import { buildRoute, parseRoute, readRouteFromLocation } from './utils/routes.js';
import { dateQueryForFilter } from './utils/reportFields.js';

const StockKeeperRequesters = lazy(() => import('./components/portals/StockKeeperRequesters.jsx'));
const PurchaseOrderApprovalsPage = lazy(() => import('./components/portals/PurchaseOrderApprovalsPage.jsx'));

const StockKeeperSupervisorRequests = lazy(() => import('./components/portals/StockKeeperSupervisorRequests.jsx'));
const StockKeeperStockOverview = lazy(() => import('./components/portals/StockKeeperStockOverview.jsx'));
const StockKeeperStockIn = lazy(() => import('./components/portals/StockKeeperStockIn.jsx'));
const StockKeeperPendingGrns = lazy(() => import('./components/portals/StockKeeperPendingGrns.jsx'));
const StockKeeperStockOut = lazy(() => import('./components/portals/StockKeeperStockOut.jsx'));
const StockKeeperInventoryReports = lazy(() => import('./components/portals/StockKeeperInventoryReports.jsx'));

const initialData = {
  dashboard: null,
  requisitions: [],
  receivedRequests: [],
  items: [],
  suppliers: [],
  movements: [],
  rfqs: [],
  quotations: [],
  purchaseOrders: [],
  goodsReceipts: [], grnSuppliers: [], pendingProcurementSignatures: [],
  invoices: [],
  storeRequests: [],
  users: [],
  departments: [],
  committeeMembers: [],
  notifications: [],
  portalSummary: null,
  portalExtras: null
};

function request(path, body, method = 'POST') {
  return api(path, { method, body: JSON.stringify(body) });
}

function readRoute() {
  return readRouteFromLocation(window.location);
}

function pageLabelForPath(path) {
  const value = String(path || '');
  if (value.startsWith('/messages')) return 'Messages';
  if (value.startsWith('/rfqs')) return 'RFQs';
  if (value.startsWith('/purchase-order')) return 'Purchase orders';
  if (value.startsWith('/portal/requester')) return 'My Procurement Requests';
  if (value.startsWith('/portal/supervisor')) return 'Department Supervisor Portal';
  if (value.startsWith('/portal/stockkeeper')) return 'Stock Keeper Portal';
  if (value.startsWith('/inventory')) return 'Inventory';
  if (value.startsWith('/goods-receipts')) return 'Goods receipts';
  if (value.startsWith('/suppliers')) return 'Suppliers';
  if (value.startsWith('/admin')) return 'Administration';
  return 'Workspace';
}

function toQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const result = search.toString();
  return result ? `?${result}` : '';
}

// Portal pages need more than the summary; load the data each page starts with.
async function loadPortalExtras(portal, page, user = null) {
  // Every authenticated portal uses the same role-scoped messaging endpoint.
  if (page === 'Messages' || page === 'Department Messages') {
    return { conversations: await api('/messages/conversations') };
  }
  if (portal === 'finance') {
    if (page === 'Payment Requests' || page === 'Reports') return { paymentRequests: (await api('/payments/finance/requests')).requests || [] };
    return null;
  }
  if (portal === 'hod') {
    if (page === 'Stock Overview') return { stock: await api('/portal/supervisor/stock') };
    if (page === 'My Stock Requests') return { stockRequests: (await api('/portal/supervisor/stock/requests')).requests || [] };
    if (page === 'Requests from Supervisors') return { hodRequests: (await api('/portal/hod/requisitions')).requisitions || [] };
    if (page === 'Payment Requests') return { paymentRequests: (await api('/payments/hod/requests')).requests || [] };
    if (page === 'PO Approvals') return { poApprovals: (await api('/purchase-order-approvals/mine/list')).approvals || [] };
    return null;
  }
  if (portal === 'petty-cash') {
    if (page === 'Instructions') {
      const instructions = await api('/payments/petty-cash/instructions');
      return {
        instructions: instructions.instructions || []
      };
    }
    if (page === 'Emergency Requests') {
      return { emergencyRequests: (await api('/payments/petty-cash/emergency-requests')).requests || [] };
    }
    if (page === 'Payment Records') return { payments: (await api('/payments/petty-cash/payments')).payments || [] };
    if (page === 'Ledger') return await api('/payments/petty-cash/ledger');
    if (page === 'Reports') {
      const [payments, instructions] = await Promise.all([
        api('/payments/petty-cash/payments'), api('/payments/petty-cash/instructions')
      ]);
      return { payments: payments.payments || [], instructions: instructions.instructions || [] };
    }
    if (page === 'All Documents') return { paymentDocuments: (await api('/payments/petty-cash/documents')).documents || [] };
    return null;
  }
  if (portal === 'stockkeeper') {
    if (page === 'Requests from Supervisors') {
      return { routedRequests: (await api('/portal/stockkeeper/routed-requests')).requests || [] };
    }
    if (page === 'Stock Out') {
      return { issueRequests: (await api('/portal/stockkeeper/issue-requests')).requests || [] };
    }
    if (page === 'Stock In') {
      return { expectedDeliveries: (await api('/portal/stockkeeper/expected-deliveries')).deliveries || [] };
    }
    if (page === 'Pending GRNs') {
      return { pendingGrns: (await api('/portal/stockkeeper/pending-grns')).receipts || [] };
    }
    if (page === 'Bin Card') {
      const items = await api('/portal/stockkeeper/items');
      return { stockItems: items.items || [] };
    }
    return null;
  }
  if (portal === 'supervisor') {
    if (page === 'Supervisor Dashboard' || page === 'Department Overview') {
      // Department stock is scoped by the backend to the Supervisor's assigned
      // Sub-Departments and only requires the existing Inventory read grant.
      const canSeeStock = canAccessPermission(user, 'read', 'Inventory');
      const [supervisorRequests, stock, users] = await Promise.all([
        api(`/portal/supervisor/requisitions${toQuery({ page: 1, limit: 10 })}`),
        canSeeStock ? api('/portal/supervisor/stock') : Promise.resolve(null),
        api('/portal/supervisor/department-users')
      ]);
      return { supervisorRequests, stock, requesters: users };
    }
    if (page === 'My Department' || page === 'Department Users') {
      return { requesters: await api('/portal/supervisor/department-users') };
    }
    if (page === 'Procurement Requests') {
      const [supervisorRequests, users] = await Promise.all([
        api(`/portal/supervisor/requisitions${toQuery({ page: 1, limit: 10 })}`),
        api('/portal/supervisor/department-users')
      ]);
      return { supervisorRequests, requesters: users };
    }
    if (page === 'Approvals') {
      const [approvalRequests, users] = await Promise.all([
        api(`/portal/supervisor/requisitions${toQuery({ page: 1, limit: 10, status: 'Pending Supervisor Review' })}`),
        api('/portal/supervisor/department-users')
      ]);
      return { approvalRequests, requesters: users };
    }
    if (page === 'My Procurement Requests' || page === 'Create Purchase Request') {
      return { requesterRequests: await api(`/portal/requester/requisitions${toQuery({ page: 1, limit: 10 })}`) };
    }
    if (page === 'Stock Overview') {
      if (!canAccessPermission(user, 'read', 'Inventory')) return { stock: null };
      return { stock: await api('/portal/supervisor/stock') };
    }
    if (page === 'My Stock Requests') {
      if (!canAccessPermission(user, 'read', 'Inventory')) return { stockRequests: [] };
      return { stockRequests: (await api('/portal/supervisor/stock/requests')).requests || [] };
    }
  }
  return null;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [route, setRoute] = useState(readRoute);
  const [data, setData] = useState(initialData);
  const [search, setSearch] = useState('');
  const [headerRequestReference, setHeaderRequestReference] = useState({ requestId: '', reference: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [dateFilters, setDateFilters] = useState({});
  const [sidebarCounts, setSidebarCounts] = useState({});
  const [notificationBusy, setNotificationBusy] = useState(false);
  const { notify } = useNotifications();
  // Count requests are sequenced so a slow response from an older page cannot
  // overwrite a newer count after a module has been marked read.
  const countSequenceRef = useRef(0);
  const countUserRef = useRef(null);
  const notificationSequenceRef = useRef(0);
  const loadSequenceRef = useRef(0);
  const markedPageRef = useRef(null);

  const primaryPortal = user ? portalForRole(user.role) : null;
  const activePortal = route.portal || primaryPortal;
  const portal = activePortal;
  const requestedPage = canonicalPage(route.page)
    || (user ? defaultPageForUser(user) : activePortal ? defaultPageForPortal(activePortal) : null);
  const activePage = user ? resolvePageForUser(user, requestedPage) : requestedPage;
  const routePortalAllowed = route.page
    ? portalForPage(user, route.page, route.portal) === route.portal
    : portalsForUser(user).includes(route.portal);
  const routeUnauthorized = Boolean(user && route.portal) && (
    !routePortalAllowed || Boolean(route.page && !canAccessPage(user, route.page))
  );

  function go(nextPortal, nextPage, nextQuery = null) {
    const targetPage = canonicalPage(nextPage);
    const destinationPortal = user
      ? portalForPage(user, targetPage, nextPortal) || nextPortal
      : nextPortal;
    const nextHash = buildRoute(destinationPortal, targetPage, nextQuery);
    if (window.location.hash !== nextHash) window.location.hash = nextHash;
    setRoute({ portal: destinationPortal, page: targetPage, query: nextQuery || {} });
    setSearch('');
    setMobileNav(false);
  }

  const onRequestReferenceChange = useCallback((requestId, reference) => {
    const normalizedId = String(requestId || '');
    const normalizedReference = String(reference || '');
    setHeaderRequestReference((current) =>
      current.requestId === normalizedId && current.reference === normalizedReference
        ? current
        : { requestId: normalizedId, reference: normalizedReference });
  }, []);

  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    const token = localStorage.getItem('pims-token');
    if (!token) {
      setAuthLoading(false);
      return () => { active = false; };
    }

    api('/auth/me')
      .then((result) => {
        if (!active) return;
        const nextUser = result.user;
        const defaultPage = defaultPageForUser(nextUser);
        const nextPortal = portalForPage(nextUser, defaultPage);
        setUser(nextUser);
        const current = readRoute();
        if (!nextPortal) return;
        const requestedPage = canonicalPage(current.page);
        const requestedPortal = requestedPage && canAccessPage(nextUser, requestedPage)
          ? portalForPage(nextUser, requestedPage)
          : null;
        go(
          requestedPortal || nextPortal,
          requestedPortal ? requestedPage : defaultPage,
          requestedPortal ? current.query : null
        );
      })
      .catch(() => localStorage.removeItem('pims-token'))
      .finally(() => { if (active) setAuthLoading(false); });
    return () => { active = false; };
  }, []);

  const activeFilter = activePortal === 'admin' ? dateFilters[activePage] : null;
  const setDateFilter = useCallback((next) => {
    setDateFilters((current) => ({ ...current, [activePage]: next }));
  }, [activePage]);

  const refreshSidebarCounts = useCallback(async () => {
    if (!user) return {};
    const scope = String(user.id);
    const sequence = ++countSequenceRef.current;
    countUserRef.current = scope;
    try {
      const counts = await fetchSidebarCounts();
      if (sequence !== countSequenceRef.current || countUserRef.current !== scope) return {};
      setSidebarCounts(counts);
      return counts;
    } catch {
      // Keep the last known counts when a transient refresh fails.
      return {};
    }
  }, [user]);

  // The notification dropdown is refreshed independently of page data so a new
  // notice appears without a page reload. The sequence prevents an older
  // response from replacing a newer read/dismiss state.
  const refreshNotifications = useCallback(async () => {
    if (!user || !canAccessPermission(user, 'read', 'Notification', 'own')) return [];
    const sequence = ++notificationSequenceRef.current;
    try {
      const result = await api('/notifications?limit=50');
      const notifications = result.notifications || [];
      if (sequence !== notificationSequenceRef.current) return [];
      setData((current) => ({ ...current, notifications }));
      return notifications;
    } catch {
      return [];
    }
  }, [user]);

  const downloadMessageAttachment = useCallback(async (id, fileName) => {
    const blob = await apiBlob(`/messages/attachments/${id}`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName || `attachment-${id}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, []);

  // Keep polling as a reconnect/offline fallback; Socket.IO refreshes these
  // counts immediately when the server records a recipient notification.
  useEffect(() => {
    if (!user) {
      setSidebarCounts({});
      return undefined;
    }
    void refreshSidebarCounts();
    void refreshNotifications();
    const interval = window.setInterval(() => {
      void refreshSidebarCounts();
      void refreshNotifications();
    }, 20000);
    const onFocus = () => {
      void refreshSidebarCounts();
      void refreshNotifications();
    };
    const onVisibility = () => {
      if (!document.hidden) {
        void refreshSidebarCounts();
        void refreshNotifications();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, refreshSidebarCounts, refreshNotifications]);

  useEffect(() => {
    if (!user || !canAccessPermission(user, 'read', 'Notification', 'own')) return undefined;
    const token = localStorage.getItem('pims-token');
    if (!token) return undefined;
    const socketUrl = (import.meta.env?.VITE_SOCKET_URL || '').replace(/\/$/, '') || window.location.origin;
    const socket = io(socketUrl, {
      auth: { token },
      transports: ['websocket', 'polling']
    });
    const onNotificationsUpdated = () => {
      void refreshSidebarCounts();
      void refreshNotifications();
    };
    socket.on('notifications-updated', onNotificationsUpdated);
    return () => socket.disconnect();
  }, [user, refreshSidebarCounts, refreshNotifications]);

  const loadData = useCallback(async () => {
    if (!user || !portal || !canAccessPage(user, activePage)) return;
    const loadToken = ++loadSequenceRef.current;
    setLoading(true);
    setError('');
    const filterQuery = toQuery(dateQueryForFilter(activeFilter));
    const filtered = (path) => {
      if (!filterQuery) return path;
      return path.includes('?') ? `${path}&${filterQuery.slice(1)}` : `${path}${filterQuery}`;
    };
    try {
      const assignedRoles = rolesForUser(user);
      if (assignedRoles.length > 1 && activePage === 'Dashboard') {
        const tasks = [];
        const add = (key, promise) => tasks.push([key, promise]);
        const hasRole = (role) => assignedRoles.includes(role);
        if (canAccessPage(user, 'Overview')) add('administrator', api('/dashboard'));
        if (canAccessPage(user, RECEIVED_REQUESTS_PAGE)) {
          add('receivedRequests', api('/procurement/received-requests/stats'));
        }
        if ((hasRole('admin') || hasRole('procurement'))
          && canAccessPermission(user, 'manage', 'RFQ')) {
          add('rfqs', api('/rfqs/stats'));
        }
        if (canAccessPage(user, 'My Procurement Requests')) {
          add('requester', api('/portal/requester/summary'));
        }
        if (hasRole('supervisor') && canAccessPage(user, 'Supervisor Dashboard')) {
          add('supervisor', api('/portal/supervisor/summary'));
        }
        if (hasRole('storekeeper') && canAccessPage(user, 'Stock Overview')) {
          add('stockkeeper', api('/portal/stockkeeper/summary'));
        }
        if (hasRole('finance') && canAccessPage(user, 'Payment Requests')) {
          add('finance', api('/payments/finance/summary'));
        }
        if (hasRole('approver') && canAccessPermission(user, 'review', 'Requisition')) {
          add('approver', api('/portal/hod/summary'));
        }
        if (hasRole('petty_cash') && canAccessPage(user, 'Instructions')) {
          add('pettyCash', api('/payments/petty-cash/summary'));
        }
        const results = await Promise.all(tasks.map(async ([key, promise]) => [key, await promise]));
        const values = Object.fromEntries(results);
        const combinedDashboard = {
          ...values,
          administrator: values.administrator ? {
            core: values.administrator,
            receivedRequests: values.receivedRequests?.stats || {},
            rfqs: values.rfqs?.stats || {}
          } : {
            receivedRequests: values.receivedRequests?.stats || {},
            rfqs: values.rfqs?.stats || {}
          }
        };
        setData((current) => ({
          ...initialData,
          notifications: current.notifications,
          combinedDashboard
        }));
      } else if (portal === 'admin') {
        const may = (page) => canAccessPage(user, page);
        const empty = {
          requisitions: [], receivedRequests: [], inventory: { items: [] }, suppliers: { suppliers: [] },
          rfqs: { rfqs: [] }, purchaseOrders: { purchaseOrders: [] }, goodsReceipts: { goodsReceipts: [] },
          grnSuppliers: { sentSuppliers: [] }, pendingProcurementSignatures: { goodsReceipts: [] },
          invoices: { invoices: [] }, storeRequests: { storeRequests: [] },
          notifications: { notifications: [] }, committee: { members: [] }
        };
        const needsRequisitions = may('Requisitions') || may('Approvals')
          || may(PROCUREMENT_PROCESSING_PAGE) || (activePage === 'RFQs' && may(RECEIVED_REQUESTS_PAGE));
        const needsRelatedRfqData = ['RFQs', PURCHASE_ORDERS_PAGE, PROCUREMENT_PROCESSING_PAGE].includes(activePage);
        const needsInventory = ['Stock movements', 'Store requests', 'Goods receipts', PURCHASE_ORDERS_PAGE]
          .includes(activePage);
        const [
          dashboard, requisitions, receivedRequests, inventory, suppliers, rfqs, purchaseOrders,
          goodsReceipts, grnSuppliers, pendingProcurementSignatures, invoices, storeRequests, notifications, committee,
          receivedRequestStats, rfqStats
        ] = await Promise.all([
          activePage === 'Overview' && may('Overview') ? api('/dashboard') : Promise.resolve(null),
          needsRequisitions ? api(filtered('/requisitions')) : Promise.resolve(empty.requisitions),
          may(RECEIVED_REQUESTS_PAGE)
            ? api(filtered('/procurement/received-requests?page=1&limit=10'))
            : Promise.resolve({ requisitions: empty.receivedRequests }),
          // The item list is only requested when the API will allow it:
          // Inventory readers, plus purchase-order and goods-receipt managers
          // whose pages use it to receive stock.
          needsInventory && (canAccessPermission(user, 'read', 'Inventory')
            || canAccessPermission(user, 'manage', 'PurchaseOrder')
            || canAccessPermission(user, 'manage', 'GoodsReceipt'))
            ? api('/inventory') : Promise.resolve(empty.inventory),
          // Supplier records back the RFQ and purchase-order forms. A Committee
          // member only reviews quotations: the supplier register is not part
          // of that portal, so requesting it would fail the whole page load.
          (may('Suppliers') || (needsRelatedRfqData && may('RFQs') && canAccessPermission(user, 'read', 'Supplier')))
            ? api(filtered('/suppliers')) : Promise.resolve(empty.suppliers),
          needsRelatedRfqData && may('RFQs') ? api(filtered('/rfqs')) : Promise.resolve(empty.rfqs),
          may(PURCHASE_ORDERS_PAGE) ? api(filtered('/purchase-orders')) : Promise.resolve(empty.purchaseOrders),
          may('Goods receipts') ? api(filtered('/goods-receipts')) : Promise.resolve(empty.goodsReceipts),
          may('Goods receipts')
            ? api('/goods-receipts/sent-suppliers')
            : Promise.resolve(empty.grnSuppliers),
          may('Goods receipts') && ['admin', 'procurement'].includes(user.role)
            ? api('/goods-receipts/pending-procurement-signatures')
            : Promise.resolve(empty.pendingProcurementSignatures),
          Promise.resolve(empty.invoices),
          may('Store requests') ? api(filtered('/store-requests')) : Promise.resolve(empty.storeRequests),
          may('Notifications') ? api('/notifications') : Promise.resolve(empty.notifications),
          may(PROCUREMENT_COMMITTEE_PAGE)
            ? api('/procurement-committee')
            : Promise.resolve(empty.committee),
          activePage === 'Overview' && may(RECEIVED_REQUESTS_PAGE)
            ? api('/procurement/received-requests/stats')
            : Promise.resolve(null),
          activePage === 'Overview' && may('RFQs')
            ? api('/rfqs/stats')
            : Promise.resolve(null)
        ]);
        const adminOnly = may('Users');
        const [users, departments] = adminOnly
          ? await Promise.all([api(filtered('/admin/users')), api('/admin/departments')])
          : [{ users: [] }, { departments: [] }];
        const conversations = activePage === 'Messages' && may('Messages')
          ? await api('/messages/conversations')
          : null;
        let movements = [];
        if (activePage === 'Stock movements' && may('Stock movements')) {
          const movementPath = route.query?.reference
            ? `/inventory/movements?reference=${encodeURIComponent(route.query.reference)}`
            : '/inventory/movements';
          movements = (await api(filtered(movementPath))).movements;
        }
        // Preserve locally loaded quotations across data refreshes. The admin
        // bootstrap does not include them; replacing the whole object used to
        // leave RfqsPage with quotations === undefined after creating an RFQ.
        setData((current) => ({
          ...current,
          dashboard: dashboard
            ? {
                ...dashboard,
                receivedRequests: receivedRequestStats?.stats || null,
                rfqs: rfqStats?.stats || null
              }
            : current.dashboard,
          requisitions: requisitions.requisitions || [],
          receivedRequests: receivedRequests.requisitions || [],
          items: inventory.items || [],
          suppliers: suppliers.suppliers || [], rfqs: rfqs.rfqs || [],
          purchaseOrders: purchaseOrders.purchaseOrders || [],
          goodsReceipts: goodsReceipts.goodsReceipts || [],
          grnSuppliers: grnSuppliers.sentSuppliers || [],
          pendingProcurementSignatures: pendingProcurementSignatures.goodsReceipts || [],
          invoices: invoices.invoices || [],
          storeRequests: storeRequests.storeRequests || [], notifications: notifications.notifications || [],
          committeeMembers: committee.members || [],
          users: users.users || [], departments: departments.departments || [],
          quotations: current.quotations || [],
          movements, portalSummary: null,
          portalExtras: conversations ? { conversations } : null
        }));
      } else {
        const summaryPath = portal === 'finance' ? '/payments/finance/summary'
          : portal === 'petty-cash' ? '/payments/petty-cash/summary'
            : `/portal/${portal}/summary`;
        const [summary, notifications, portalExtras] = await Promise.all([
          api(summaryPath),
          canAccessPermission(user, 'read', 'Notification', 'own')
            ? api('/notifications')
            : Promise.resolve({ notifications: [] }),
          loadPortalExtras(portal, activePage, user).catch(() => null)
        ]);
        setData({ ...initialData, portalSummary: summary, notifications: notifications.notifications, portalExtras });
      }

      // Only a successful page/data load can clear a module's unread badge.
      // A reload caused by an unrelated mutation does not clear a badge that
      // arrived while the user was already on this page.
      const markedPage = `${user.id}:${activePage}`;
      if (loadToken === loadSequenceRef.current
        && markedPageRef.current !== markedPage
        && shouldMarkModuleOnOpen(activePage)
        && canAccessPage(user, activePage)) {
        markedPageRef.current = markedPage;
        try {
          await markModuleNotificationsRead(activePage);
        } catch {
          if (markedPageRef.current === markedPage) markedPageRef.current = null;
        }
      }
      if (loadToken === loadSequenceRef.current) await refreshSidebarCounts();
    } catch (exception) {
      setError(exception.message);
      if (!localStorage.getItem('pims-token')) setUser(null);
    } finally {
      setLoading(false);
    }
  }, [activePage, activeFilter, portal, user, route.query, refreshSidebarCounts]);

  useEffect(() => {
    if (user && portal) loadData();
  }, [user, portal, loadData]);

  useEffect(() => {
    if (user?.role !== 'admin') return;
    api('/admin/settings')
      .then((result) => {
        const settings = result.settings || {};
        localStorage.setItem('pims-currency', 'RWF');
        localStorage.setItem('pims-currency-precision', String(settings.decimal_precision ?? 2));
        localStorage.setItem('pims-tax-rate', String(settings.tax_rate ?? 0));
        localStorage.setItem('pims-date-format', settings.date_format || 'DD/MM/YYYY');
        localStorage.setItem('pims-time-format', settings.time_format || '24');
        localStorage.setItem('pims-timezone', settings.timezone || 'Africa/Kigali');
        document.title = `${settings.system_name || 'Procurement Management System'} | ${settings.organization_name || 'Hope Haven'}`;
      })
      .catch(() => {});
  }, [user]);

  async function login(email, password) {
    const result = await request('/auth/login', { email, password });
    const defaultPage = defaultPageForUser(result.user);
    const current = readRoute();
    const requestedPage = canonicalPage(current.page);
    const requestedPortal = requestedPage && canAccessPage(result.user, requestedPage)
      ? portalForPage(result.user, requestedPage)
      : null;
    const nextPortal = requestedPortal || portalForPage(result.user, defaultPage);
    const nextPage = requestedPortal ? requestedPage : defaultPage;
    if (!nextPortal) {
      throw new Error('Your role does not have an assigned portal. Contact an administrator.');
    }
    localStorage.setItem('pims-token', result.token);
    setData(initialData);
    setUser(result.user);
    go(nextPortal, nextPage, requestedPortal ? current.query : null);
  }

  const logout = useCallback(() => {
    localStorage.removeItem('pims-token');
    countSequenceRef.current += 1;
    countUserRef.current = null;
    loadSequenceRef.current += 1;
    markedPageRef.current = null;
    setUser(null);
    setData(initialData);
    setSidebarCounts({});
    setRoute({ portal: null, page: null, query: {} });
    setNotificationsOpen(false);
    setMobileNav(false);
    if (window.location.hash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }, []);

  useEffect(() => {
    setApiAuthExpiredHandler(() => {
      logout();
      notify({
        type: 'warning',
        title: 'Session expired',
        message: 'Your session has expired. Sign in again to continue.',
        module: 'Authentication',
        dedupeKey: 'authentication:session-expired'
      });
    });
    return () => setApiAuthExpiredHandler(null);
  }, [logout, notify]);

  // Profile changes are applied to the authenticated user in memory so every
  // sidebar/header avatar and account menu updates without a new login.
  const applyProfileUpdate = useCallback((updated) => {
    setUser((current) => {
      const merged = { ...(current || {}), ...updated };
      return {
        ...merged,
        initials: initialsFor(merged.name) || 'HH',
        roleLabel: roleLabelForUser(merged)
      };
    });
  }, []);

  const mutate = useCallback(async (path, body, method = 'POST') => {
    const result = await request(path, body, method);
    const userPath = path.match(/^\/admin\/users\/(\d+)(?:\/status)?$/);
    if (path.startsWith('/admin/rbac/') || (userPath && Number(userPath[1]) === Number(user?.id))) {
      const identity = await api('/auth/me');
      setUser(identity.user);
      if (result?.message) {
        notify({ type: 'success', title: 'Success', message: result.message, module: pageLabelForPath(path) });
      }
      return result;
    }
    if (result?.message) {
      notify({ type: 'success', title: 'Success', message: result.message, module: pageLabelForPath(path) });
    }
    await loadData();
    return result;
  }, [loadData, notify, user?.id]);

  // Callbacks used by Requester / Supervisor pages. Every mutation reloads the
  // portal data so summaries, lists and unread counts stay in sync.
  const portalApi = useMemo(() => {
    const post = async (path, body) => {
      const result = await api(path, { method: 'POST', body: JSON.stringify(body || {}) });
      if (result?.message) {
        notify({ type: 'success', title: 'Success', message: result.message, module: pageLabelForPath(path) });
      }
      await loadData();
      return result;
    };
    const patch = async (path, body) => {
      const result = await api(path, { method: 'PATCH', body: JSON.stringify(body || {}) });
      if (result?.message) {
        notify({ type: 'success', title: 'Success', message: result.message, module: pageLabelForPath(path) });
      }
      await loadData();
      return result;
    };
    return {
      reload: async () => {
        await loadData();
        await refreshSidebarCounts();
        await refreshNotifications();
      },
      navigate: (page, query) => go(portal, page, query),
      getRequesterRequests: (params = {}) => api(`/portal/requester/requisitions${toQuery(params)}`),
      getRequesterRequest: (id) => api(`/portal/requester/requisitions/${id}`),
      createRequesterRequest: (payload) => post('/portal/requester/requisitions', payload),
      updateRequesterRequest: (id, payload) => patch(`/portal/requester/requisitions/${id}`, payload),
      submitRequesterRequest: (id, payload = {}) => post(`/portal/requester/requisitions/${id}/submit`, payload),
      resubmitRequesterRequest: (id, payload = {}) => post(`/portal/requester/requisitions/${id}/resubmit`, payload),
      getSupervisorRequests: (params = {}) => api(`/portal/supervisor/requisitions${toQuery(params)}`),
      getSupervisorRequest: (id) => api(`/portal/supervisor/requisitions/${id}`),
      getSupervisorGoodsReceipts: () => api('/portal/supervisor/goods-receipts'),
      signSupervisorGoodsReceipt: (id, signature) =>
        post(`/portal/supervisor/goods-receipts/${id}/signature`, { signature }),
      getPendingProcurementSignatures: () => api('/goods-receipts/pending-procurement-signatures'),
      getReceiptsAwaitingReviewerForward: () => api('/goods-receipts/pending-reviewer-forward'),
      decideRequest: (id, payload) => post(`/portal/supervisor/requisitions/${id}/decision`, payload),
      getHodRequests: (params = {}) => api(`/portal/hod/requisitions${toQuery(params)}`),
      getHodRequest: (id) => api(`/portal/hod/requisitions/${id}`),
      decideHodRequest: (id, payload) => post(`/portal/hod/requisitions/${id}/decision`, payload),
      getMyPoApprovals: () => api('/purchase-order-approvals/mine/list'),
      getMyPoApproval: (id) => api(`/purchase-order-approvals/mine/${id}`),
      decideMyPoApproval: (id, payload) => post(`/purchase-order-approvals/mine/${id}/decision`, payload),
      getHodPaymentRequests: (params = {}) => api(`/payments/hod/requests${toQuery(params)}`),
      getHodPaymentRequest: (id) => api(`/payments/hod/requests/${id}`),
      getFinancePaymentRequests: (params = {}) => api(`/payments/finance/requests${toQuery(params)}`),
      getFinancePaymentRequest: (id) => api(`/payments/finance/requests/${id}`),
      getFinanceEmergencyPayments: () => api('/payments/finance/emergency-payments'),
      decideFinancePaymentRequest: (id, payload) => post(`/payments/finance/requests/${id}/decision`, payload),
      setPaymentMethod: (id, payload) => post(`/payments/finance/requests/${id}/payment-method`, payload),
      completeBankTransfer: (id) => post(`/payments/finance/requests/${id}/complete`, {}),
      getPettyCashUsers: () => api('/payments/finance/petty-cash-users'),
      forwardPaymentToPettyCash: (id, assignedUserId) =>
        post(`/payments/finance/requests/${id}/forward`, { assignedUserId }),
      getFinanceDocuments: () => api('/payments/finance/documents'),
      getPettyCashInstructions: (params = {}) => api(`/payments/petty-cash/instructions${toQuery(params)}`),
      createEmergencyPaymentRequest: (payload) => post('/payments/petty-cash/emergency-requests', payload),
      getPettyCashInstruction: (id) => api(`/payments/petty-cash/instructions/${id}`),
      actOnPettyCashInstruction: (id, payload) => post(`/payments/petty-cash/instructions/${id}/action`, payload),
      recordPettyCashPayment: (id, payload) => post(`/payments/petty-cash/instructions/${id}/payments`, payload),
      getPettyCashPayments: () => api('/payments/petty-cash/payments'),
      getPettyCashLedger: () => api('/payments/petty-cash/ledger'),
      getPettyCashDocuments: () => api('/payments/petty-cash/documents'),
      downloadPaymentDocument: (id) => apiBlob(`/payments/documents/${id}`),
      downloadFinanceSourceDocument: (requestId, attachmentId) =>
        apiBlob(`/payments/finance/requests/${requestId}/source-documents/${attachmentId}`),
      downloadHodSourceDocument: (requestId, attachmentId) =>
        apiBlob(`/payments/hod/requests/${requestId}/source-documents/${attachmentId}`),
      downloadPettyCashSourceDocument: (instructionId, attachmentId) =>
        apiBlob(`/payments/petty-cash/instructions/${instructionId}/source-documents/${attachmentId}`),
      downloadRequisitionAttachment: (requisitionId, attachmentId) =>
        apiBlob(`/portal/requisitions/${requisitionId}/attachments/${attachmentId}`),
      routeRequest: (id, payload) => post(`/portal/supervisor/requisitions/${id}/route`, payload),
      getRequesters: async () => api('/portal/supervisor/department-users'),
      respondToStockVerification: (id, verificationId, payload) =>
        post(`/portal/supervisor/requisitions/${id}/stock-verification/${verificationId}/respond`, payload),
      forwardStockShortfall: (id, payload) =>
        post(`/portal/supervisor/requisitions/${id}/forward-shortfall`, payload),
      getDepartmentUsers: async () => api('/portal/supervisor/department-users'),
      getDepartments: async () => api('/procurement/departments'),
      getReceivedRequests: (params = {}) => api(`/procurement/received-requests${toQuery(params)}`),
      getReceivedRequestStats: () => api('/procurement/received-requests/stats'),
      getReceivedRequest: (id) => api(`/procurement/received-requests/${id}`),
      reviewReceivedRequest: (id) => post(`/procurement/received-requests/${id}/review`),
      sendReceivedRequestToFinance: (id, payload) => post(`/procurement/received-requests/${id}/send-to-finance`, payload),
      sendEmail: (payload) => api('/email/send', { method: 'POST', body: JSON.stringify(payload) }),
      sendRequisitionEmail: (id, payload) => api(`/email/requisitions/${id}/send`, { method: 'POST', body: JSON.stringify(payload) }),
      getRequisitionForms: (id) => api(`/email/requisitions/${id}/forms`),
      resendRequisitionForm: (id, threadId) => mutate(`/email/requisitions/${id}/forms/${threadId}/resend`, {}),
      syncEmailInbox: () => api('/email/inbox/sync', { method: 'POST', body: '{}' }),
      getStock: (params = {}) => api(`/portal/supervisor/stock${toQuery(params)}`),
      getStockItem: (id) => api(`/portal/supervisor/stock/${id}`),
      createStockRequest: (payload) => post('/portal/supervisor/stock/requests', payload),
      getSupervisorStockRequests: () => api('/portal/supervisor/stock/requests'),
      respondToStockClarification: (id, payload) => post(`/portal/supervisor/stock/requests/${id}/clarification`, payload),
      getStockManagementOptions: () => api('/stock-management/options'),
      getStockManagementOverview: (params = {}) => api(`/stock-management/overview${toQuery(params)}`),
      getStockManagementUnassignedItems: () => api('/stock-management/unassigned-items'),
      getSubStockItems: (id) => api(`/stock-management/sub-stocks/${id}/items`),
      getSubStockMovements: (id) => api(`/stock-management/sub-stocks/${id}/movements`),
      getSubStockIssueRequests: (id) => api(`/stock-management/sub-stocks/${id}/issue-requests`),
      createSubStock: (payload) => post('/stock-management/sub-stocks', payload),
      assignLegacyStockItem: (subStockId, itemId) =>
        post(`/stock-management/sub-stocks/${subStockId}/items/${itemId}/assign`, {}),
      updateSubStock: (id, payload) => patch(`/stock-management/sub-stocks/${id}`, payload),
      addSubStockItem: (id, payload) => post(`/stock-management/sub-stocks/${id}/items`, payload),
      stockInSubStock: (id, payload) => post(`/stock-management/sub-stocks/${id}/stock-in`, payload),
      stockOutSubStock: (id, payload) => post(`/stock-management/sub-stocks/${id}/stock-out`, payload),
      transferSubStock: (payload) => post('/stock-management/transfers', payload),
      getConversations: (params = {}) => api(`/messages/conversations${toQuery(params)}`),
      getThread: async ({ userId, announcementId, ...params } = {}) => {
        const result = await api(`/messages/thread${toQuery({
          ...(userId ? { userId } : {}),
          ...(announcementId ? { announcementId } : {}),
          ...params
        })}`);
        await refreshSidebarCounts();
        return result;
      },
      sendMessage: (payload) => post('/messages', payload),
      markMessageRead: async (id) => {
        const result = await api(`/messages/${id}/read`, { method: 'PATCH' });
        await refreshSidebarCounts();
        return result;
      },
      deleteMessage: async (id) => {
        const result = await api(`/messages/${id}`, { method: 'DELETE' });
        await refreshSidebarCounts();
        return result;
      },
      refreshMessageCounts: refreshSidebarCounts,
      getMyCommitteeReviews: () => api('/committee-reviews/mine'),
      submitMyCommitteeDecision: (id, payload) => post(`/committee-reviews/${id}/decision`, payload),
      getMessageAttachmentSpreadsheetPreview: (id) => api(`/messages/attachments/${id}/preview`),
      getMessageAttachmentBlob: (id) => apiBlob(`/messages/attachments/${id}`),
      downloadMessageAttachment,
      getNotifications: async (params = {}) => (await api(`/notifications${toQuery(params)}`)).notifications,
      markNotificationRead: async (id) => {
        const result = await api(`/notifications/${id}/read`, { method: 'PATCH' });
        await refreshSidebarCounts();
        return result;
      },
      markAllNotificationsRead: async () => {
        const updated = await requestMarkAllNotificationsRead();
        await refreshSidebarCounts();
        return { updated };
      },
      deleteNotification: async (id) => {
        const result = await api(`/notifications/${id}`, { method: 'DELETE' });
        await refreshSidebarCounts();
        return result;
      },
      deleteAllNotifications: async () => {
        const result = await api('/notifications', { method: 'DELETE' });
        await refreshSidebarCounts();
        return result;
      },
      getStockItems: (params = {}) => api(`/portal/stockkeeper/items${toQuery(params)}`),
      getBinCard: (id) => api(`/portal/stockkeeper/items/${id}`),
      getStockOverview: (params = {}) => api(`/portal/stockkeeper/stock-overview${toQuery(params)}`),
      updateStockLocation: (id, payload) => patch(`/portal/stockkeeper/items/${id}/location`, payload),
      getIssueRequests: () => api('/portal/stockkeeper/issue-requests'),
      getPurchaseOrderDeliveries: (params = {}) => api(`/portal/stockkeeper/deliveries${toQuery(params)}`),
      acceptPurchaseOrderDelivery: async (id, payload) => {
        const result = await post(`/portal/stockkeeper/deliveries/${id}/accept`, payload);
        await refreshSidebarCounts();
        return result;
      },
      rejectPurchaseOrderDelivery: async (id, payload) => {
        const result = await post(`/portal/stockkeeper/deliveries/${id}/reject`, payload);
        await refreshSidebarCounts();
        return result;
      },
      getRoutedRequests: () => api('/portal/stockkeeper/routed-requests'),
      getRoutedRequest: (id) => api(`/portal/stockkeeper/routed-requests/${id}`),
      reportStockShortage: (id, payload) => post(`/portal/stockkeeper/routed-requests/${id}/return-shortage`, payload),
      submitStockVerification: (id, payload) => post(`/portal/stockkeeper/routed-requests/${id}/verification`, payload),
      decideStockRequest: (id, payload) => post(`/portal/stockkeeper/requests/${id}/decision`, payload),
      issueStock: (payload) => post('/portal/stockkeeper/transactions/stock-out', payload),
      issueRequest: (id, payload) => post(`/portal/stockkeeper/requests/${id}/issue`, payload),
      getStockKeeperRequesters: (params = {}) => api(`/portal/stockkeeper/requesters${toQuery(params)}`),
      getRequesterDetails: (id) => api(`/portal/stockkeeper/requesters/${id}`),
      getRequesterHistory: (id, params = {}) => api(`/portal/stockkeeper/requesters/${id}/history${toQuery(params)}`),
      getExpectedDeliveries: () => api('/portal/stockkeeper/expected-deliveries'),
      getPendingGrns: () => api('/portal/stockkeeper/pending-grns'),
      decidePendingGrn: (id, payload) => post(`/portal/stockkeeper/pending-grns/${id}/decision`, payload),
      getExpectedDelivery: (id) => api(`/portal/stockkeeper/expected-deliveries/${id}`),
      receiveAll: (id, payload) => post(`/portal/stockkeeper/expected-deliveries/${id}/receive-all`, payload),
      receiveItems: (id, payload) => post(`/portal/stockkeeper/expected-deliveries/${id}/receive-items`, payload),
      getStockInHistory: (params = {}) => api(`/portal/stockkeeper/stock-in-history${toQuery(params)}`),
      getStockInHistoryDetail: (reference) => api(`/portal/stockkeeper/stock-in-history/${encodeURIComponent(reference)}`),
      getInventoryReport: (params = {}) => api(`/portal/stockkeeper/inventory-report${toQuery(params)}`),
      stockIn: (payload) => post('/portal/stockkeeper/transactions/stock-in', payload),
      stockInBatch: (payload) => post('/portal/stockkeeper/transactions/stock-in/batch', payload),
      stockOut: (payload) => post('/portal/stockkeeper/transactions/stock-out', payload),
      stockAdjustment: (payload) => post('/portal/stockkeeper/transactions/adjustment', payload)
    };
  }, [downloadMessageAttachment, loadData, notify, portal, refreshNotifications, refreshSidebarCounts]);

  const patchNotificationState = useCallback((updater) => {
    setData((current) => ({
      ...current,
      notifications: updater(Array.isArray(current.notifications) ? current.notifications : [])
    }));
  }, []);

  const markNotificationRead = useCallback(async (id) => {
    setNotificationBusy(true);
    try {
      await portalApi.markNotificationRead(id);
      patchNotificationState((items) => items.map((item) => item.id === id ? { ...item, isRead: true } : item));
    } finally {
      setNotificationBusy(false);
    }
  }, [patchNotificationState, portalApi]);

  const markAllNotificationsRead = useCallback(async () => {
    setNotificationBusy(true);
    try {
      await portalApi.markAllNotificationsRead();
      patchNotificationState((items) => items.map((item) => ({ ...item, isRead: true })));
    } finally {
      setNotificationBusy(false);
    }
  }, [patchNotificationState, portalApi]);

  const deleteNotification = useCallback(async (id) => {
    setNotificationBusy(true);
    try {
      await portalApi.deleteNotification(id);
      patchNotificationState((items) => items.filter((item) => item.id !== id));
    } finally {
      setNotificationBusy(false);
    }
  }, [patchNotificationState, portalApi]);

  const viewAllNotifications = useCallback(() => {
    go(activePortal, 'Notifications');
    setNotificationsOpen(false);
  }, [activePortal]);

  async function loadQuotations(rfqId) {
    const result = await api(`/rfqs/${rfqId}/quotations`);
    setData((current) => ({ ...current, quotations: result.quotations }));
    return result;
  }

  async function openNotification(notification, meetingAction = 'view') {
    try {
      const link = notification.link || '';
      // A message notification is not the message itself. Navigation to the
      // conversation must leave it unread until that message is actually opened.
      const isMessageNotice = notification.category === 'message' || link.includes('message=');
      if (!isMessageNotice) {
        await api(`/notifications/${notification.id}/read`, { method: 'PATCH' });
        setData((current) => ({
          ...current,
          notifications: current.notifications.map((item) => item.id === notification.id ? { ...item, isRead: true } : item)
        }));
      }
      await refreshSidebarCounts();
      setNotificationsOpen(false);

      const parsed = parseRoute(link);
      if (notification.category === 'meeting' && parsed.query.meeting
        && canAccessPage(user, INTERNAL_MEETINGS_PAGE)) {
        const query = { ...parsed.query };
        if (meetingAction === 'join') query.join = '1';
        else delete query.join;
        go(portal, INTERNAL_MEETINGS_PAGE, query);
        void loadData();
        return;
      }
      // A Petty Cash recipient confirmation link is a signed public form, not a
      // staff page. It must open directly so the recipient can decide even
      // without a staff session.
      if (/petty-cash-payment-confirmation(\/|\?)/i.test(link)) {
        window.location.assign(link);
        return;
      }
      // A purchase-order approval request links to its signed approval page,
      // which lives outside the staff portals: open it directly.
      if (parsed.portal === PORTALS.PURCHASE_ORDER_APPROVAL && parsed.query.token) {
        window.location.assign(link);
        return;
      }
      if (parsed.portal === PORTALS.EMERGENCY_PAYMENT_APPROVAL && parsed.query.token) {
        window.location.assign(link);
        return;
      }
      if (canonicalPage(parsed.page) === RECEIVED_REQUESTS_PAGE && canAccessPage(user, RECEIVED_REQUESTS_PAGE)) {

        go('admin', RECEIVED_REQUESTS_PAGE, { view: parsed.query.request });
        void loadData();
        return;
      }
      const routedDestination = canonicalPage(parsed.page) || defaultPageForUser(user);
      if (parsed.portal && parsed.portal !== 'admin' && canAccessPage(user, routedDestination)) {
        go(parsed.portal, routedDestination, parsed.query);
        void loadData();
        return;
      }
      if (portal !== 'admin') {
        go(portal, 'Notifications');
        void loadData();
        return;
      }
      // Purchase-order notifications open the original request's workflow,
      // because POs are no longer a standalone Administrator page.
      const purchaseOrderId = Number(link.match(/\/purchase-orders\/(\d+)/)?.[1]);
      if (Number.isInteger(purchaseOrderId) && purchaseOrderId > 0) {
        const order = (data.purchaseOrders || []).find((row) => Number(row.id) === purchaseOrderId);
        if (order?.requisitionId && canAccessPage(user, PROCUREMENT_PROCESSING_PAGE)) {
          go('admin', PROCUREMENT_PROCESSING_PAGE, { request: order.requisitionId, tab: 'purchase-orders' });
          void loadData();
          return;
        }
      }
      const parsedDestination = parsed.page ? canonicalPage(parsed.page) : null;
      const destination = parsedDestination && canAccessPage(user, parsedDestination) ? parsedDestination
        : link.includes('rfq') ? 'RFQs'
          : link.includes('purchase') ? RECEIVED_REQUESTS_PAGE
            : link.includes('store') ? 'Store requests'

                : link.includes('inventory') ? 'Stock movements' : RECEIVED_REQUESTS_PAGE;
      const safeDestination = canAccessPage(user, destination) ? destination
        : canAccessPage(user, RECEIVED_REQUESTS_PAGE) ? RECEIVED_REQUESTS_PAGE : defaultPageForUser(user);
      go('admin', safeDestination, parsed.query);
    } catch (exception) {
      setError(exception.message);
    }
  }

  const initials = useMemo(() => user?.name?.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase() || 'HH', [user]);
  const displayUser = user ? {
    ...user,
    initials,
    roleLabel: roleLabelForUser(user)
  } : null;

  // Public Supplier links and requisition response links must not be blocked by
  // the staff session checks below. Shared RFQ links open the quotation form
  // directly; the supplier name is captured with the submitted response.
  if (activePortal === PORTALS.SUPPLIER) {
    return <ErrorBoundary key="supplier-rfq">
      <SupplierRfqPage token={route.query?.token || ''} shared={route.page === 'RFQShared'} />
    </ErrorBoundary>;
  }
  if (activePortal === PORTALS.RESPONSE) {
    return <ErrorBoundary key="request-response"><RequestResponsePage token={route.query?.token || ''} /></ErrorBoundary>;
  }
  if (activePortal === PORTALS.COMMITTEE_REVIEW) {
    return <ErrorBoundary key="committee-review"><CommitteeReviewPage token={route.query?.token || ''} /></ErrorBoundary>;
  }

  // Supplier pricing links are public. The signed token authorizes exactly one
  // purchase order pricing response, so no staff session or portal page check
  // may stand in front of this page.
  if (activePortal === PORTALS.SUPPLIER_PRICING) {
    return <ErrorBoundary key="supplier-pricing"><SupplierPricingPage token={route.query?.token || ''} /></ErrorBoundary>;
  }

  // The Purchase Order approval link is also reachable without dashboard
  // navigation. The backend still requires the intended signed-in recipient
  // before the document is revealed or a decision is accepted.
  if (activePortal === PORTALS.PURCHASE_ORDER_APPROVAL) {
    return <ErrorBoundary key="purchase-order-approval"><PurchaseOrderApprovalPage token={route.query?.token || ''} /></ErrorBoundary>;
  }
  if (activePortal === PORTALS.EMERGENCY_PAYMENT_APPROVAL) {
    return <ErrorBoundary key="emergency-payment-approval"><EmergencyPaymentApprovalPage token={route.query?.token || ''} /></ErrorBoundary>;
  }
  if (activePortal === PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION) {
    return <ErrorBoundary key="petty-cash-payment-confirmation">
      <PettyCashPaymentConfirmationPage token={route.query?.token || ''} />
    </ErrorBoundary>;
  }

  if (authLoading) return <main className="grid min-h-screen place-items-center bg-canvas">
    <div role="status" className="flex flex-col items-center gap-4">
      <span className="text-sm text-black">Loading your workspace…</span>
    </div>
  </main>;
  if (!user) return <LoginPage onLogin={login} />;

  if (!portal || routeUnauthorized) {
    // Role changes take effect from the database on refresh. If the current
    // portal is no longer assigned, send the user to a portal their current
    // roles still own instead of repeating the denied route.
    const recovery = recoveryTargetForUser(user, portal);
    return <AccessDenied
      invalidRole={!recovery.portal}
      attemptedPortal={route.portal}
      attemptedPage={route.page}
      correctPortal={recovery.portal}
      correctPage={recovery.page}
      onContinue={() => go(recovery.portal, recovery.page)}
      onLogout={logout}
    />;
  }

  const actions = {
    onNavigate: (nextPage, nextQuery) => go('admin', nextPage, nextQuery),
    onProfileUpdated: applyProfileUpdate,
    onRefresh: loadData,
    onCreateRequisition: (form) => mutate('/requisitions', form),
    onRequisitionDecision: (id, decision) => mutate(`/requisitions/${id}/decision`, { decision }, 'PATCH'),
    onAddItem: (form) => mutate('/inventory/items', form),
    onCreateSupplierGRN: (form) => mutate('/goods-receipts/from-supplier', form),
    onSignProcurementGRN: (id, signature) =>
      mutate(`/goods-receipts/${id}/procurement-signature`, { signature }, 'PATCH'),
    onSendGrnToStockkeeper: (id) => mutate(`/goods-receipts/${id}/send-to-stockkeeper`, {}),
    onSupplierDecision: (purchaseOrderId, decision, reason) =>
      mutate('/goods-receipts/supplier-decision', { purchaseOrderId, decision, reason }),
    onCreateSupplier: (form) => mutate('/suppliers', form),
    onUpdateSupplier: (id, form) => mutate(`/suppliers/${id}`, form, 'PATCH'),
    onDeleteSupplier: (id) => mutate(`/suppliers/${id}`, {}, 'DELETE'),
    onCreateCommitteeMember: (form) => mutate('/procurement-committee', form),
    onUpdateCommitteeMember: (id, form) => mutate(`/procurement-committee/${id}`, form, 'PATCH'),
    onDeleteCommitteeMember: (id) => mutate(`/procurement-committee/${id}`, {}, 'DELETE'),
    onCreateRFQ: (form) => mutate('/rfqs', form),
    createRfqSharedLink: (rfqId) => mutate(`/rfqs/${rfqId}/shared-link`, {}),
    onSendRfqToCommittee: (payload) => mutate('/rfqs/send-to-committee', payload),
    onPreviewCommittee: (rfqIds) => api(`/rfqs/committee-preview?rfqIds=${rfqIds.map(encodeURIComponent).join(',')}`),
    onLoadCommitteeReviews: (rfqId) => api(`/rfqs/${rfqId}/committee-reviews`),
    onLoadCommitteeRecommendations: () => api('/committee-recommendations'),
    onResendCommitteeReview: (rfqId, reviewId) => mutate(`/rfqs/${rfqId}/committee-reviews/${reviewId}/resend`, {}),
    onLoadEmailDeliveries: (rfqId) => api(`/rfqs/${rfqId}/email-deliveries`),
    onRetryFailedEmails: (rfqId) => mutate(`/rfqs/${rfqId}/emails/retry-failed`, {}),
    onResendRfqEmail: (rfqId, deliveryId) => mutate(`/rfqs/${rfqId}/email-deliveries/${deliveryId}/resend`, {}),
    getEmailStatus: () => api('/email/google/status'),
    getEmailConnectUrl: () => api('/email/google/connect'),
    disconnectGoogleEmail: () => mutate('/email/google/disconnect', {}),
    getInboxMessages: () => api('/email/inbox/messages'),
    getInboxMessage: (id) => api(`/email/inbox/messages/${encodeURIComponent(id)}`),
    markEmailRead: async (id) => {
      const result = await api(`/email/inbox/messages/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
      await refreshSidebarCounts();
      return result;
    },
    syncInbox: () => mutate('/email/inbox/sync', {}),
    sendEmail: (message) => mutate('/email/send', message),
    listRfqs: (params = {}) => api(`/rfqs${toQuery(params)}`),
    getRfqStats: () => api('/rfqs/stats'),
    getRfqDetail: (rfqId) => api(`/rfqs/${rfqId}`),
    onUpdateRFQ: (rfqId, form) => mutate(`/rfqs/${rfqId}`, form, 'PATCH'),
    onDeleteRFQ: (rfqId) => mutate(`/rfqs/${rfqId}`, {}, 'DELETE'),
    onSendRFQ: (rfqId) => mutate(`/rfqs/${rfqId}/send`, {}),
    onCloseRFQ: (rfqId) => mutate(`/rfqs/${rfqId}/close`, {}),
    onLoadQuotes: loadQuotations,
    onAward: (id, quotationId) => mutate(`/rfqs/${id}/award`, { quotationId }),
    onCreatePO: (form) => mutate('/purchase-orders', form),
    getPurchaseOrder: (id) => api(`/purchase-orders/${id}`),
    updatePurchaseOrder: (id, form) => mutate(`/purchase-orders/${id}`, form, 'PATCH'),
    savePurchaseOrderSignatures: (id, form) => mutate(`/purchase-orders/${id}/signatures`, form, 'PATCH'),
    getPurchaseOrderApprovers: () => api('/purchase-orders/approvers'),
    sendPurchaseOrderForApproval: (id, form) => mutate(`/purchase-orders/${id}/send-for-approval`, form),
    revokePurchaseOrderApproval: (id, approvalId) => mutate(`/purchase-orders/${id}/approvals/${approvalId}/revoke`, {}, 'PATCH'),
    sendPurchaseOrderToSuppliers: (id, form) => mutate(`/purchase-orders/${id}/send-to-suppliers`, form),
    sendPurchaseOrderToSupplier: (id, form = {}) => mutate(`/purchase-orders/${id}/send-to-supplier`, form),
    getPurchaseOrderStockKeepers: (id) => api(`/purchase-orders/${id}/stock-keepers`),
    getPurchaseOrderSupplierResponses: (id) => api(`/purchase-orders/${id}/supplier-responses`),
    getSupplierQuoteComparison: (requestId) => api(`/purchase-order-pricing/requests/${requestId}/comparison`),
    revokeSupplierPricingResponse: (id) => mutate(`/purchase-order-pricing/responses/${id}/revoke`, {}, 'PATCH'),
    retrySupplierPricingEmails: (requestId) => mutate(`/purchase-order-pricing/requests/${requestId}/deliveries/retry-failed`, {}),
    awardSupplierPricingResponse: (requestId, form) => mutate(`/purchase-order-pricing/requests/${requestId}/award`, form),
    updateRequesterRequest: (id, form) => mutate(`/portal/requester/requisitions/${id}`, form, 'PATCH'),
    onPODecision: (id, decision) => mutate(`/purchase-orders/${id}/decision`, { decision }, 'PATCH'),
    onReceivePO: (form) => mutate('/goods-receipts', form),
    onCreateStoreRequest: (form) => mutate('/store-requests', form),
    onStoreDecision: (id, decision) => mutate(`/store-requests/${id}/decision`, { decision }, 'PATCH'),
    onIssueStoreRequest: (id) => mutate(`/store-requests/${id}/issue`, {}, 'PATCH'),
    onCreateUser: (form) => mutate('/admin/users', form),
    onImportCommitteeMembers: (form) => mutate('/admin/users/import-committee-members', form),
    onToggleUser: (id, active) => mutate(`/admin/users/${id}/status`, { active }, 'PATCH'),
    onCreateDepartment: async (form) => {
      const result = await mutate('/admin/departments', form);
      await loadData();
      return result;
    },
    onDepartmentUsers: (id) => api(`/admin/departments/${id}/users`),
    onUpdateDepartment: async (id, form) => {
      const result = await mutate(`/admin/departments/${id}`, form, 'PATCH');
      await loadData();
      return result;
    },
    onDeleteDepartment: (id) => request(`/admin/departments/${id}`, {}, 'DELETE').then((result) => loadData().then(() => result)),
    onUpdateUser: (id, form) => mutate(`/admin/users/${id}`, form, 'PATCH'),
    onDeleteUser: (id) => mutate(`/admin/users/${id}`, {}, 'DELETE'),
    onResetPassword: (id, password) => request(`/admin/users/${id}/reset-password`, password ? { password } : {}),
    onBulkValidate: (users) => request('/admin/users/bulk/validate', { users }),
    onBulkImport: (users) => mutate('/admin/users/bulk', { users }),
    onUserActivity: (id) => api(`/admin/users/${id}/activity`),
    onGetRbacRoles: () => api('/admin/rbac/roles'),
    onGetAssignableRoles: () => api('/admin/users/assignable-roles'),
    onGetUserPermissions: () => api('/admin/rbac/users/permissions'),
    onGetRbacPermissions: () => api('/admin/rbac/permissions'),
    onCreateRbacRole: (form) => mutate('/admin/rbac/roles', form),
    onUpdateRbacRole: async (slug, form) => {
      const result = await mutate(`/admin/rbac/roles/${encodeURIComponent(slug)}`, form, 'PUT');
      if (form.permissionSlugs && rolesForUser(user).includes(slug)) {
        const identity = await api('/auth/me');
        setUser(identity.user);
      }
      return result;
    },
    onDeleteRbacRole: (slug) => mutate(`/admin/rbac/roles/${encodeURIComponent(slug)}`, {}, 'DELETE'),
    onUpdateUserRoles: async (id, roleSlugs) => {
      const result = await mutate(`/admin/rbac/users/${id}/roles`, { roleSlugs }, 'PUT');
      if (Number(id) === Number(user?.id)) {
        const identity = await api('/auth/me');
        setUser(identity.user);
      }
      return result;
    },
    onUpdateUserPermissions: async (id, permissionSlugs) => {
      const result = await mutate(`/admin/rbac/users/${id}/permissions`, { permissionSlugs }, 'PUT');
      if (Number(id) === Number(user?.id)) {
        const identity = await api('/auth/me');
        setUser(identity.user);
        setData((current) => ({
          ...current,
          users: current.users.map((person) => Number(person.id) === Number(id)
            ? { ...person, permissionSlugs: result.permissionSlugs }
            : person)
        }));
      } else {
        await loadData();
      }
      return result;
    },
    onUpdateRolePermissions: async (slug, permissionSlugs) => {
      const result = await mutate(`/admin/rbac/roles/${encodeURIComponent(slug)}/permissions`, { permissionSlugs }, 'PUT');
      if (rolesForUser(user).includes(slug)) {
        const identity = await api('/auth/me');
        setUser(identity.user);
      }
      return result;
    },
    onCreateRbacPermission: (form) => mutate('/admin/rbac/permissions', form),
    onUpdateRbacPermission: (id, form) => mutate(`/admin/rbac/permissions/${id}`, form, 'PATCH'),
    onDeleteRbacPermission: (id) => mutate(`/admin/rbac/permissions/${id}`, {}, 'DELETE'),
    getSettings: () => api('/admin/settings'),
    saveSettings: (settings) => request('/admin/settings', { settings }, 'PUT'),
    resetSettings: (keys) => request('/admin/settings/reset', { keys }, 'POST'),
    getAuditLogs: () => api('/admin/audit-logs'),
    getAuditorAuditLogs: () => api('/auditor/audit-logs')
  };

  const dashboardPage = portal === 'supervisor' ? 'Supervisor Dashboard'
    : portal === 'finance' ? 'Finance Dashboard'
      : portal === 'hod' ? 'HOD Dashboard'
        : portal === 'petty-cash' ? 'Petty Cash Dashboard' : 'Dashboard';
  const isProcessingPage = activePage === PROCUREMENT_PROCESSING_PAGE;
  const isReceivedRequestsPage = activePage === RECEIVED_REQUESTS_PAGE;
  const headerRequestId = isReceivedRequestsPage
    ? route.query?.view || route.query?.request || ''
    : isProcessingPage ? route.query?.request || route.query?.view || '' : '';
  const headerReference = headerRequestReference.requestId === String(headerRequestId)
    ? headerRequestReference.reference : '';
  const headerBreadcrumbs = isProcessingPage || isReceivedRequestsPage
    ? [
      { label: 'Dashboard', onClick: () => go('admin', 'Overview') },
      {
        label: 'Request received',
        ...(isProcessingPage || (isReceivedRequestsPage && headerRequestId)
          ? { onClick: () => go('admin', RECEIVED_REQUESTS_PAGE) } : {})
      },
      ...(headerRequestId ? [{
        label: headerReference || 'Request details',
        ...(isProcessingPage ? {
          onClick: () => go('admin', RECEIVED_REQUESTS_PAGE, { view: headerRequestId })
        } : {})
      }] : []),
      ...(isProcessingPage ? [{ label: 'Continue processing' }] : [])
    ]
    : null;
  const shellProps = {
    user: displayUser,
    portal: activePortal,
    page: activePage,
    headerBreadcrumbs,
    hidePageHeading: (portal === 'supervisor' && (
      activePage === 'My Department'
      || activePage === 'Procurement Requests'
      || activePage === 'Stock Overview'
      || activePage === 'My Procurement Requests'
      || activePage === 'Create Purchase Request'
    )),
    counts: sidebarCounts,
    notifications: data.notifications,
    refreshing: loading,
    mobileNav,
    notificationsOpen,
    onNavigate: (nextPage, nextQuery, nextPortal) => go(nextPortal || activePortal, nextPage, nextQuery),
    onNotification: openNotification,
    onToggleNotifications: (next) => setNotificationsOpen(typeof next === 'boolean' ? next : !notificationsOpen),
    onMarkNotificationRead: markNotificationRead,
    onMarkAllNotificationsRead: markAllNotificationsRead,
    onDeleteNotification: deleteNotification,
    onViewAllNotifications: viewAllNotifications,
    notificationBusy,
    onOpenMenu: () => setMobileNav(true),
    onCloseMenu: () => setMobileNav(false),
    onLogout: logout,
    onRefresh: loadData
  };

  const alert = error && activePage !== 'Overview' && <div role="alert" className="mb-5 flex items-center justify-between rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">
    <span>{error}</span><button onClick={loadData} className="font-bold underline">Retry</button>
  </div>;
  const showGenericPageSearch = activePage !== 'Overview'
    && activePage !== 'Dashboard'
    && activePage !== RECEIVED_REQUESTS_PAGE
    && activePage !== 'RFQs'
    && activePage !== 'Purchase orders'
    && activePage !== 'Goods receipts'
    && activePage !== 'Messages'
    && activePage !== INTERNAL_MEETINGS_PAGE
    && activePage !== 'Stock movements'
    && activePage !== 'Stock Overview'
    && !(activePage === 'Stock overview' && rolesForUser(user).includes('procurement'))
    && activePage !== 'Store requests'
    && activePage !== 'Users'
    && activePage !== ACCESS_CONTROL_PAGE
    && activePage !== DOCUMENT_ARCHIVE_PAGE
    && activePage !== PROFILE_PAGE;

  if (portal === 'admin') {
    return <AdminLayout {...shellProps}>
      {showGenericPageSearch && <div className="mb-4 flex items-center justify-between gap-3">
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activePage === 'Suppliers' ? 'Search suppliers…' : activePage === 'Stock Overview' ? 'Search inventory…' : 'Search this page…'} className="field max-w-xs bg-white" />
        {loading && <span className="text-xs text-black">Refreshing…</span>}
      </div>}
      {activePage === 'RFQs' && loading && <div className="mb-4 text-xs text-black">Refreshing…</div>}
      {alert}
      <ErrorBoundary key={`${activePortal}-${activePage}`} onRetry={loadData} onLogout={logout}>
        {activePage === STOCK_MANAGEMENT_PAGE
          ? <StockManagementPage portalApi={portalApi} />
          : activePage === 'Stock overview' && rolesForUser(user).includes('procurement')
            ? <StockManagementPage portalApi={portalApi} readOnly query={route.query || {}} />
          : <PageContent
          page={activePage}
          data={{ ...data, user, search, error }}
          query={route.query || {}}
          actions={actions}
          portalApi={portalApi}
          getPurchaseOrder={actions.getPurchaseOrder}
          updatePurchaseOrder={actions.updatePurchaseOrder}
          loading={loading}
          counts={sidebarCounts}
          onOpenNotification={openNotification}
          onRequestReferenceChange={onRequestReferenceChange}
          navigate={(nextPage, nextQuery) => go('admin', nextPage, nextQuery)}
          dateFilter={activeFilter}
          onDateFilterChange={setDateFilter}
          />}
      </ErrorBoundary>
    </AdminLayout>;
  }

  const PortalShell = portal === 'supervisor' ? SupervisorLayout
    : portal === 'finance' ? FinanceLayout
      : portal === 'hod' ? HODLayout
        : portal === 'petty-cash' ? PettyCashLayout : StockKeeperLayout;
  const extras = data.portalExtras || {};
  const navigatePage = (page, query) => go(portal, page, query);
  let portalContent;

  if (activePage === STOCK_MANAGEMENT_PAGE) {
    portalContent = <StockManagementPage portalApi={portalApi} />;
  } else if (activePage === 'Dashboard' && rolesForUser(user).length > 1) {
    portalContent = <CombinedDashboard
      dashboard={data.combinedDashboard}
      user={user}
      onNavigate={navigatePage}
      loading={loading}
    />;
  } else if (activePage === dashboardPage) {
    if (['finance', 'hod', 'petty-cash'].includes(portal)) {
      portalContent = <PaymentWorkspace
        portal={portal}
        page={activePage}
        summary={data.portalSummary}
        extras={extras}
        portalApi={portalApi}
        query={route.query || {}}
        user={displayUser}
        navigate={navigatePage}
      />;
    } else if (portal === 'stockkeeper') {
      portalContent = <StockKeeperDashboard summary={data.portalSummary} notifications={data.notifications} onNavigate={navigatePage} />;
    } else {
      portalContent = <RoleBasedDashboard
        portal={portal}
        user={displayUser}
        summary={data.portalSummary}
        notifications={data.notifications}
        onNavigate={navigatePage}
        onOpenNotification={openNotification}
        portalApi={portalApi}
      />;
    }
  } else if (activePage === INTERNAL_MEETINGS_PAGE) {
    portalContent = <InternalMeetings user={displayUser} query={route.query || {}} />;
  } else if (activePage === DOCUMENT_ARCHIVE_PAGE) {
    portalContent = <DocumentArchivePage portal={portal} query={route.query || {}} user={displayUser} />;
  } else if (['finance', 'hod', 'petty-cash'].includes(portal)) {
    if (activePage === 'Messages') {
      portalContent = <PortalMessages
        portal={portal}
        portalApi={portalApi}
        query={route.query || {}}
        userId={user?.id}
        navigate={navigatePage}
        initial={extras.conversations}
      />;
    } else if (activePage === 'Notifications') {
      portalContent = <PortalNotifications
        portal={portal}
        notifications={data.notifications}
        counts={sidebarCounts}
        portalApi={portalApi}
        onOpenNotification={openNotification}
        navigate={navigatePage}
      />;
    } else if (activePage === PROFILE_PAGE) {
      portalContent = <PortalProfile user={displayUser} summary={data.portalSummary} portal={portal} onUpdated={applyProfileUpdate} />;
    } else if (portal === 'finance' && activePage === PAYMENT_DOCUMENTS_PAGE) {
      portalContent = <FinancePaymentDocumentsPage />;
    } else if (portal === 'hod' && activePage === 'Stock Overview') {
      portalContent = <SupervisorStock portalApi={portalApi} initial={extras.stock} user={displayUser} />;
    } else if (portal === 'hod' && activePage === 'My Stock Requests') {
      portalContent = <SupervisorStockRequests portalApi={portalApi} initial={extras.stockRequests} query={route.query || {}} navigate={navigatePage} />;
    } else if (portal === 'hod' && activePage === 'PO Approvals') {
      portalContent = <Suspense fallback={<div role="status" className="p-8 text-sm text-black">Loading purchase order approvals…</div>}>
        <PurchaseOrderApprovalsPage portalApi={portalApi} initial={extras.poApprovals} query={route.query || {}} user={displayUser} />
      </Suspense>;
    } else {
      portalContent = <PaymentWorkspace
        portal={portal}
        page={activePage}
        summary={data.portalSummary}
        extras={extras}
        portalApi={portalApi}
        query={route.query || {}}
        user={displayUser}
        navigate={navigatePage}
      />;
    }
  } else if (portal === 'stockkeeper') {
    const stockLoader = (label) => <div role="status" className="p-8 text-sm text-black">Loading {label}…</div>;
    if (activePage === 'Requests from Supervisors') {
      portalContent = <Suspense fallback={stockLoader('Supervisor requests')}>
        <StockKeeperSupervisorRequests
          portalApi={portalApi}
          query={route.query || {}}
          initial={extras.routedRequests}
          user={displayUser}
        />
      </Suspense>;
    } else if (activePage === 'Stock Overview') {
      portalContent = <Suspense fallback={stockLoader('stock overview')}>
        <StockKeeperStockOverview portalApi={portalApi} />
      </Suspense>;
    } else if (activePage === 'Stock In') {
      portalContent = <Suspense fallback={stockLoader('expected deliveries')}>
        <StockKeeperStockIn portalApi={portalApi} query={route.query || {}} initial={extras.expectedDeliveries} />
      </Suspense>;
    } else if (activePage === 'Pending GRNs') {
      portalContent = <Suspense fallback={stockLoader('pending Good Received Notes')}>
        <StockKeeperPendingGrns
          portalApi={portalApi}
          initial={extras.pendingGrns}
          query={route.query || {}}
        />
      </Suspense>;
    } else if (activePage === 'Stock Out') {
      portalContent = <Suspense fallback={stockLoader('accepted requests')}>
        <StockKeeperStockOut portalApi={portalApi} initial={extras.issueRequests} />
      </Suspense>;
    } else if (activePage === 'Inventory Reports') {
      portalContent = <Suspense fallback={stockLoader('inventory reports')}>
        <StockKeeperInventoryReports portalApi={portalApi} user={displayUser} department={displayUser?.departmentName || displayUser?.department || ''} />
      </Suspense>;
    } else if (activePage === 'Messages') {
      portalContent = <PortalMessages
        portal="stockkeeper"
        portalApi={portalApi}
        query={route.query || {}}
        userId={user?.id}
        navigate={navigatePage}
        initial={extras.conversations}
      />;
    } else if (activePage === 'Notifications') {
      portalContent = <StockKeeperNotifications
        notifications={data.notifications}
        counts={sidebarCounts}
        portalApi={portalApi}
        onOpenNotification={openNotification}
        navigate={navigatePage}
      />;
    } else if (activePage === 'Display before delivery') {
      portalContent = <StockKeeperDisplayBeforeDelivery portalApi={portalApi} />;
    } else if (activePage === 'Bin Card') {
      portalContent = <StockKeeperBinCards
        portalApi={portalApi}
        initialItems={extras.stockItems}
        query={route.query || {}}
        navigate={navigatePage}
        user={displayUser}
      />;
    } else if (activePage === 'Profile') {
      portalContent = <PortalProfile user={displayUser} summary={data.portalSummary} portal={portal} onUpdated={applyProfileUpdate} />;
    } else {
      portalContent = <PortalPlaceholder portal={portal} page={activePage} user={displayUser}
        summary={data.portalSummary} notifications={data.notifications} onNavigate={navigatePage} />;
    }
  } else if (portal === 'supervisor') {
    if (activePage === 'Department Overview' || activePage === 'My Department') {
      portalContent = <SupervisorOverview
        key={activePage}
        mode={activePage === 'My Department' ? 'department' : 'overview'}
        summary={data.portalSummary}
        portalApi={portalApi}
        navigate={navigatePage}
        user={displayUser}
      />;
    } else if (activePage === 'Department Users') {
      portalContent = <SupervisorRequesters portalApi={portalApi} navigate={navigatePage} user={displayUser} />;
    } else if (activePage === 'Procurement Requests') {
      portalContent = <SupervisorRequests portalApi={portalApi} query={route.query || {}} navigate={navigatePage} initial={extras.supervisorRequests} user={displayUser} />;
    } else if (activePage === 'Approvals') {
      portalContent = <SupervisorApprovals portalApi={portalApi} query={route.query || {}} navigate={navigatePage} initial={extras.approvalRequests} user={displayUser} />;
    } else if (activePage === 'My Procurement Requests') {
      portalContent = <RequesterRequests
        key={activePage}
        portalApi={portalApi}
        query={route.query || {}}
        navigate={navigatePage}
        initial={extras.requesterRequests}
        user={displayUser}
        summary={data.portalSummary}
      />;
    } else if (activePage === 'Create Purchase Request') {
      portalContent = <CreatePurchaseRequestModal portalApi={portalApi} query={route.query || {}} navigate={navigatePage} user={displayUser} />;
    } else if (activePage === 'Stock Overview') {
      portalContent = <SupervisorStock portalApi={portalApi} initial={extras.stock} user={displayUser} />;
    } else if (activePage === 'My Stock Requests') {
      portalContent = <SupervisorStockRequests portalApi={portalApi} initial={extras.stockRequests} query={route.query || {}} navigate={navigatePage} />;
    } else if (activePage === 'Good Received Notes') {
      portalContent = <SupervisorGoodsReceipts portalApi={portalApi} />;
    } else if (activePage === 'Department Messages') {
      portalContent = <PortalMessages
        portal="supervisor"
        portalApi={portalApi}
        query={route.query || {}}
        userId={user?.id}
        navigate={navigatePage}
        initial={extras.conversations}
      />;
    } else if (activePage === 'Notifications') {
      portalContent = <PortalNotifications
        portal="supervisor"
        notifications={data.notifications}
        counts={sidebarCounts}
        portalApi={portalApi}
        onOpenNotification={openNotification}
        navigate={navigatePage}
      />;
    } else if (activePage === PROFILE_PAGE) {
      portalContent = <PortalProfile user={displayUser} summary={data.portalSummary} portal={portal} onUpdated={applyProfileUpdate} />;
    } else {
      portalContent = <PortalPlaceholder portal={portal} page={activePage} user={displayUser}
        summary={data.portalSummary} notifications={data.notifications} onNavigate={navigatePage} />;
    }
  }

  return <PortalShell {...shellProps} summary={data.portalSummary}>
    {alert}
    <ErrorBoundary key={`${activePortal}-${activePage}`} onRetry={loadData} onLogout={logout}>{portalContent}</ErrorBoundary>
  </PortalShell>;
}
