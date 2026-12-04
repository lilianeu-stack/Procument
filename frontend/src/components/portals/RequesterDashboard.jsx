import {
  Bell, CheckCircle2, ClipboardList, Clock3, FilePlus2, Inbox, MessageSquare, XCircle
} from 'lucide-react';
import { APPROVED_STATUS_FILTER, REJECTED_STATUS_FILTER, statusLabel } from '../../utils/status.js';
import { dateLabel } from '../../utils/format.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { secondaryButtonClass } from './PortalUi.jsx';

const REQUESTS_PAGE = 'My Procurement Requests';
const HISTORY_PAGE = 'My Request History';
const CREATE_PAGE = 'Create Purchase Request';

function WorkspaceCard({ label, value, note, icon: Icon, onClick, testId }) {
  return <button
    type="button"
    data-testid={testId}
    onClick={onClick}
    aria-label={`${label}: ${value}. ${note}`}
    className="group flex min-h-[158px] w-full flex-col justify-between rounded-2xl border border-brand bg-white p-5 text-left shadow-[0_1px_2px_rgba(0,0,0,.03)] transition duration-200 hover:border-accent-border hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus"
  >
    <div className="flex items-start justify-between gap-3">
      <span className="pt-0.5 text-[11px] font-extrabold uppercase leading-4 tracking-[.08em] text-black">{label}</span>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-brand bg-white text-black transition group-hover:border-accent-border group-hover:text-black">
        <Icon size={16} strokeWidth={1.8} />
      </span>
    </div>
    <div className="mt-6">
      <span data-testid={`${testId}-value`} className="display-font block text-[30px] font-extrabold leading-none tracking-[-0.03em]">{value}</span>
      <span className="mt-2 block text-[11px] leading-4 text-black">{note}</span>
    </div>
  </button>;
}

export default function RequesterDashboard({
  user, summary, initialRequests, notifications = [], onNavigate, onOpenNotification
}) {
  const stats = summary?.stats || {};
  const statValue = (key) => stats[key] ?? '—';
  const requester = user || summary?.user || {};
  const department = summary?.department?.name || requester.department || 'No Department assigned';
  const requests = initialRequests?.requisitions || [];
  const quickLinks = [
    { page: 'Requester Dashboard', label: 'Requester Dashboard', icon: ClipboardList },
    { page: REQUESTS_PAGE, label: REQUESTS_PAGE, icon: Inbox },
    { page: CREATE_PAGE, label: CREATE_PAGE, icon: FilePlus2 },
    { page: HISTORY_PAGE, label: HISTORY_PAGE, icon: Clock3 }
  ];

  const cards = [
    {
      label: 'My requests', value: statValue('total'), note: 'All requests you created.',
      icon: ClipboardList, page: REQUESTS_PAGE, testId: 'stat-my-requests'
    },
    {
      label: 'Pending Supervisor review', value: statValue('pending'), note: 'With your Supervisor.',
      icon: Clock3, page: REQUESTS_PAGE,
      query: { status: 'Pending Supervisor Review' }, testId: 'stat-pending-approval'
    },
    {
      label: 'HOD approved', value: statValue('approved'), note: 'Sent to Procurement or Finance.',
      icon: CheckCircle2, page: REQUESTS_PAGE,
      query: { status: APPROVED_STATUS_FILTER }, testId: 'stat-approved'
    },
    {
      label: 'Rejected by HOD', value: statValue('rejected'), note: 'A final HOD decision was recorded.',
      icon: XCircle, page: REQUESTS_PAGE,
      query: { status: REJECTED_STATUS_FILTER }, testId: 'stat-rejected'
    },
    {
      label: 'Awaiting review', value: statValue('underReview'), note: 'Under Procurement Review.',
      icon: Inbox, page: REQUESTS_PAGE,
      query: { status: 'Under Procurement Review' }, testId: 'stat-awaiting-review'
    },
  ];

  return <div data-testid="requester-dashboard" className="space-y-6">
    <header className="rounded-2xl border border-brand bg-white p-5 sm:p-6">
      <p className="text-[10px] font-extrabold uppercase tracking-[.12em] text-black">Requester workspace</p>
      <h2 data-testid="welcome-title" className="display-font mt-2 text-2xl font-extrabold">
        Welcome, {requester.name || 'Requester'}
      </h2>
      <p className="mt-2 text-xs text-black">
        {department} <span aria-hidden="true">·</span> {requester.roleLabel || 'Requester'}
      </p>
    </header>

    <nav aria-label="Requester quick access" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {quickLinks.map(({ page, label, icon: Icon }) => <button key={page} type="button"
        onClick={() => onNavigate(page)} className={secondaryButtonClass('justify-start')}>
        <Icon size={15} aria-hidden="true" />{label}
      </button>)}
    </nav>

    <section aria-label="My purchase request statistics" data-testid="workspace-grid"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => <WorkspaceCard
        key={card.label}
        {...card}
        onClick={() => onNavigate(card.page, card.query)}
      />)}
    </section>

    <section className="rounded-2xl border border-brand bg-white">
      <div className="flex items-center justify-between border-b border-subtle px-5 py-4">
        <h3 className="text-sm font-bold">My recent requests</h3>
        <button type="button" onClick={() => onNavigate(REQUESTS_PAGE)}
          className={secondaryButtonClass('min-h-8 px-3 py-1.5')}>View all</button>
      </div>
      {requests.length ? <div className="divide-y divide-subtle">
        {requests.slice(0, 5).map((request) => <button key={request.id} type="button"
          onClick={() => onNavigate(REQUESTS_PAGE, { request: request.id })}
          className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left hover:bg-accent-tint">
          <span className="min-w-0">
            <span className="block truncate text-xs font-bold">{request.title || requisitionDisplayReference(request)}</span>
            <span className="mt-1 block text-[10px] text-black">
              {requisitionDisplayReference(request)} · {request.submittedAt || request.createdAt
                ? dateLabel(request.submittedAt || request.createdAt) : 'Not submitted'}
            </span>
          </span>
          <span className="rounded-full border border-brand px-2.5 py-1 text-[10px] font-semibold">
            {statusLabel(request.status)}
          </span>
        </button>)}
      </div> : <p className="px-5 py-6 text-xs text-black">You have not created any requests yet.</p>}
    </section>

    <section className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-2xl border border-brand bg-white p-5">
        <div className="flex items-center gap-2">
          <MessageSquare size={16} aria-hidden="true" />
          <h3 className="text-sm font-bold">Messages</h3>
        </div>
        <p className="mt-2 text-xs text-black">
          {Number(stats.unreadMessages) || 0} unread message(s) from your authorized contacts.
        </p>
        <button type="button" onClick={() => onNavigate('Messages')}
          className={secondaryButtonClass('mt-3 min-h-8 px-3 py-1.5')}>Open messages</button>
      </div>
      <div className="rounded-2xl border border-brand bg-white p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell size={16} aria-hidden="true" />
            <h3 className="text-sm font-bold">Recent notifications</h3>
          </div>
          <button type="button" onClick={() => onNavigate('Notifications')}
            className={secondaryButtonClass('min-h-8 px-3 py-1.5')}>View all</button>
        </div>
        {notifications.length ? <ul className="mt-3 space-y-2">
          {notifications.slice(0, 3).map((notice) => <li key={notice.id}>
            <button type="button" onClick={() => onOpenNotification?.(notice)}
              className="w-full rounded-lg border border-brand px-3 py-2 text-left hover:bg-accent-tint">
              <span className="block text-xs font-semibold">{notice.title}</span>
              <span className="mt-1 block text-[10px] text-black">{notice.body}</span>
            </button>
          </li>)}
        </ul> : <p className="mt-3 text-xs text-black">No recent notifications.</p>}
      </div>
    </section>
  </div>;
}
