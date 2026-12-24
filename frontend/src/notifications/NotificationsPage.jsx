import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, AlertTriangle, Bell, Check, CheckCheck, Info, PackageMinus, Trash2
} from 'lucide-react';
import PageCard from '../components/ui/PageCard.jsx';
import Breadcrumbs from '../components/ui/Breadcrumbs.jsx';
import { EmptyState, ErrorState, PortalBadge, primaryButtonClass } from '../components/portals/PortalUi.jsx';
import { dateTimeLabel } from '../utils/format.js';
import { parseRoute } from '../utils/routes.js';
import { normalizeType } from './NotificationProvider.jsx';
import StockIssuanceNotification from './StockIssuanceNotification.jsx';

// The full page filters by read state only; the header dropdown keeps the
// per-type filters.
const FILTERS = [
  ['all', 'All notifications'],
  ['unread', 'Unread'],
  ['read', 'Read']
];

const TYPE_META = {
  error: { label: 'Error', icon: AlertCircle, background: '#FEF2F2', border: 'rgba(185, 28, 28, 0.24)' },
  warning: { label: 'Warning', icon: AlertTriangle, background: '#FFFBEB', border: 'rgba(180, 83, 9, 0.24)' },
  success: { label: 'Success', icon: Check, background: '#F0FDF4', border: 'rgba(21, 128, 61, 0.24)' },
  information: { label: 'Information', icon: Info, background: '#EFF6FF', border: 'rgba(29, 78, 216, 0.22)' },
  stock_issuance: { label: 'STOCK ISSUANCE', icon: PackageMinus, background: '#FFFFFF', border: 'rgba(75, 85, 99, 0.35)' }
};

function noticeType(notice) {
  return normalizeType(notice?.type || notice?.notificationType || notice?.category);
}

function destinationLabel(link) {
  return parseRoute(link || '').page || 'workspace';
}

export default function NotificationsPage({
  notifications = [], counts = {}, portalApi, onOpenNotification, navigate, portal = 'admin', id
}) {
  const [items, setItems] = useState(notifications);
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [busyAll, setBusyAll] = useState(false);

  useEffect(() => { setItems(Array.isArray(notifications) ? notifications : []); }, [notifications]);

  const backendCounts = counts?.notificationCounts || {};
  const unread = Number(counts?.notificationUnread ?? items.filter((item) => !item.isRead).length) || 0;
  const totalCount = Number(backendCounts.total) || items.length;
  const readCount = Math.max(0, (Number(backendCounts.total) || items.length) - unread);
  const filterCount = (value) => value === 'read' ? readCount : Number(
    value === 'all' ? backendCounts.total : value === 'unread' ? unread : backendCounts[value]
  ) || 0;
  const visible = useMemo(() => {
    if (filter === 'unread') return items.filter((item) => !item.isRead);
    if (filter === 'read') return items.filter((item) => item.isRead);
    return items;
  }, [filter, items]);
  const dashboardPage = portal === 'supervisor' ? 'Supervisor Dashboard'
    : portal === 'stockkeeper' ? 'Dashboard'
      : portal === 'requester' ? 'Requester Dashboard' : 'Overview';

  async function refresh() {
    setItems(await portalApi.getNotifications());
    if (portalApi.reload) await portalApi.reload();
  }

  async function markRead(notification) {
    setBusyId(notification.id); setError('');
    try {
      await portalApi.markNotificationRead(notification.id);
      setItems((current) => current.map((item) => item.id === notification.id ? { ...item, isRead: true } : item));
      await portalApi.reload?.();
    } catch (exception) {
      setError(exception.message || 'Could not mark the notification as read.');
    } finally {
      setBusyId(null);
    }
  }

  async function markAllRead() {
    if (!unread && !items.some((item) => !item.isRead)) return;
    setBusyAll(true); setError('');
    try {
      await portalApi.markAllNotificationsRead();
      setItems((current) => current.map((item) => ({ ...item, isRead: true })));
      await portalApi.reload?.();
    } catch (exception) {
      setError(exception.message || 'Some notifications could not be updated.');
    } finally {
      setBusyAll(false);
    }
  }

  async function remove(notification) {
    setBusyId(notification.id); setError('');
    try {
      await portalApi.deleteNotification(notification.id);
      setItems((current) => current.filter((item) => item.id !== notification.id));
      await portalApi.reload?.();
    } catch (exception) {
      setError(exception.message || 'Could not dismiss the notification.');
    } finally {
      setBusyId(null);
    }
  }

  async function removeAll() {
    if (!totalCount) return;
    setBusyAll(true); setError('');
    try {
      await portalApi.deleteAllNotifications();
      setItems([]);
      await portalApi.reload?.();
    } catch (exception) {
      setError(exception.message || 'Could not delete all notifications.');
    } finally {
      setBusyAll(false);
    }
  }

  return <div className="space-y-5">
    <Breadcrumbs items={[
      { label: 'Dashboard', onClick: () => navigate(dashboardPage) },
      { label: 'Notifications' }
    ]} />
    <ErrorState message={error} onRetry={refresh} />
    <PageCard title="All notifications" description={unread ? `${unread} unread across this workspace` : 'You are all caught up.'}
      action={<div className="flex flex-wrap items-center gap-2">
        <PortalBadge tone={unread ? 'amber' : 'emerald'}><Bell size={11} />{unread} unread</PortalBadge>
        {unread > 0 && <button type="button" disabled={busyAll} onClick={markAllRead} className={primaryButtonClass()}>
          <CheckCheck size={14} />Mark all as read
        </button>}
        {totalCount > 0 && <button type="button" disabled={busyAll || busyId !== null} onClick={removeAll}
          className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50">
          <Trash2 size={14} />Delete all
        </button>}
      </div>}>
      <div id={id} className="flex flex-wrap items-center gap-3 border-b border-subtle bg-white px-5 py-3">
        <label className="flex items-center gap-2 text-xs font-bold text-black">
          Show
          <select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Notification filter"
            className="field w-auto min-w-[180px] bg-white">
            {FILTERS.map(([value, label]) => <option key={value} value={value}>
              {label}{filterCount(value) ? ` (${filterCount(value)})` : ''}
            </option>)}
          </select>
        </label>
      </div>

      {visible.length ? <div className="divide-y divide-subtle">
        {visible.map((notification) => {
          const type = noticeType(notification);
          if (type === 'stock_issuance') {
            return <div key={notification.id} className="p-3">
              <StockIssuanceNotification notification={notification}
                canOpen={Boolean(parseRoute(notification.link || notification.actionUrl || '').portal)}
                onView={onOpenNotification}
                actions={<div className="flex items-center gap-2">
                  {!notification.isRead && <button type="button" disabled={busyId === notification.id} onClick={() => markRead(notification)}
                    className="inline-flex items-center gap-1 rounded-lg border border-brand bg-white px-3 py-1.5 text-[11px] font-bold text-black disabled:cursor-not-allowed">
                    <Check size={12} />{busyId === notification.id ? 'Saving…' : 'Mark read'}
                  </button>}
                  <button type="button" disabled={busyId === notification.id} onClick={() => remove(notification)} aria-label={`Dismiss ${notification.title}`}
                    className="rounded-lg border border-brand bg-white p-1.5 text-black disabled:cursor-not-allowed">
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>} />
            </div>;
          }
          const meta = TYPE_META[type];
          const Icon = meta.icon;
          const canOpen = Boolean(parseRoute(notification.link || notification.actionUrl || '').portal);
          const hasMeetingInvitation = notification.category === 'meeting' && /[?&]invite=/.test(notification.link || '');
          return <article key={notification.id} className={`flex flex-wrap items-start gap-3 px-5 py-4 ${notification.isRead ? 'bg-white' : 'bg-accent-row'}`}>
            <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg border"
              style={{ backgroundColor: meta.background, borderColor: meta.border }}>
              <Icon size={14} aria-hidden="true" />
            </span>
            <button type="button" disabled={!canOpen} onClick={() => onOpenNotification?.(notification)} className="min-w-0 flex-1 text-left disabled:cursor-default">
              <div className="flex flex-wrap items-center gap-2">
                {!notification.isRead && <span className="rounded bg-white px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-black">New</span>}
                <span className="text-xs font-bold text-black">{notification.title}</span>
                <PortalBadge tone="slate">{meta.label}</PortalBadge>
                {notification.module && <span className="text-[10px] text-black">· {notification.module}</span>}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-black">{notification.body}</p>
              {notification.recommendedAction && <p className="mt-1 text-[10px] text-black">{notification.recommendedAction}</p>}
              <p className="mt-1.5 text-[10px] text-black">
                {dateTimeLabel(notification.createdAt)}
                {canOpen && <><span> · </span><span className="font-bold text-black">Open {destinationLabel(notification.link || notification.actionUrl)}</span></>}
              </p>
            </button>
            <div className="flex shrink-0 items-center gap-2">
              {hasMeetingInvitation && <>
                <button type="button" disabled={busyId === notification.id} onClick={() => onOpenNotification?.(notification, 'view')}
                  className="rounded-lg border border-brand bg-white px-3 py-1.5 text-[11px] font-bold text-black hover:bg-accent-tint disabled:cursor-not-allowed">
                  View Invitation
                </button>
                <button type="button" disabled={busyId === notification.id} onClick={() => onOpenNotification?.(notification, 'join')}
                  className="rounded-lg border border-brand bg-brand px-3 py-1.5 text-[11px] font-bold text-black hover:bg-accent-tint disabled:cursor-not-allowed">
                  Join Meeting
                </button>
              </>}
              {!notification.isRead && <button type="button" disabled={busyId === notification.id} onClick={() => markRead(notification)}
                className="inline-flex items-center gap-1 rounded-lg border border-brand bg-white px-3 py-1.5 text-[11px] font-bold text-black disabled:cursor-not-allowed">
                <Check size={12} />{busyId === notification.id ? 'Saving…' : 'Mark read'}
              </button>}
              <button type="button" disabled={busyId === notification.id} onClick={() => remove(notification)} aria-label={`Dismiss ${notification.title}`}
                className="rounded-lg border border-brand bg-white p-1.5 text-black disabled:cursor-not-allowed">
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </div>
          </article>;
        })}
      </div> : <EmptyState title="No notifications" description={filter === 'all' ? 'Notices will appear here when something needs your attention.' : `No notifications match ${filter}.`} />}
    </PageCard>

  </div>;
}
