import {
  AlertTriangle, Boxes, CheckCircle2, ClipboardCheck, ClipboardList, Clock3,
  FileText, PackageCheck, ShoppingCart, UsersRound, Wallet
} from 'lucide-react';
import { canAccessPage, PURCHASE_ORDERS_PAGE, RECEIVED_REQUESTS_PAGE } from '../../utils/access.js';

function Metric({ label, value, icon: Icon, onClick }) {
  const content = <>
    <div className="flex items-start justify-between gap-3">
      <span className="text-[11px] font-bold leading-4 text-black">{label}</span>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-brand bg-white text-black">
        <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
      </span>
    </div>
    <div className="display-font mt-5 text-[30px] font-extrabold leading-none tracking-tight text-black">
      {value === null || value === undefined ? '—' : Number(value).toLocaleString('en-US')}
    </div>
  </>;
  const className = 'flex min-h-[112px] w-full flex-col rounded-xl border border-brand bg-white p-4 text-left transition sm:min-h-[120px] sm:p-5';
  return <button type="button" onClick={onClick} className={`${className} hover:border-accent-border hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus`}>
    {content}
  </button>;
}

export default function CombinedDashboard({ dashboard, user, onNavigate, loading = false }) {
  // Data begins as null while the first summaries load, so normalize it here.
  // A default parameter only covers undefined, not null.
  const summaries = dashboard || {};
  const metrics = [];
  const add = (label, value, icon, page, query) => {
    if (value === undefined || value === null) return;
    // Only add metrics that can actually open a permitted page. Cards without a
    // destination are omitted so every visible card is a link.
    if (!page || !canAccessPage(user, page)) return;
    metrics.push({
      label, value, icon,
      onClick: () => onNavigate(page, query)
    });
  };
  const admin = summaries.administrator || {};
  const core = admin.core || {};
  const received = admin.receivedRequests || {};
  const rfqs = admin.rfqs || {};
  const requester = summaries.requester?.stats || {};
  const supervisor = summaries.supervisor?.stats || {};
  const stock = summaries.stockkeeper?.stats || {};
  const finance = summaries.finance?.stats || {};
  const approver = summaries.approver?.stats || {};
  const pettyCash = summaries.pettyCash?.stats || {};

  add('Purchase requests', core.requisitions?.total, ClipboardList, 'Requisitions');
  add('Requests awaiting procurement', received.new, Clock3, RECEIVED_REQUESTS_PAGE, { statusGroup: 'new' });
  add('Purchase orders awaiting approval', core.purchaseOrders?.pending, ShoppingCart, PURCHASE_ORDERS_PAGE, { status: 'Pending approval' });
  add('RFQs in progress', rfqs.evaluating, FileText, 'RFQs', { status: 'Evaluating' });

  add('My purchase requests', requester.total, ClipboardList, 'My Procurement Requests');
  add('My requests awaiting review', requester.pending, Clock3, 'My Procurement Requests', { status: 'Pending Supervisor Review' });
  add('My approved requests', requester.approved, CheckCircle2, 'My Procurement Requests', { status: 'approved' });

  add('Department users', supervisor.requesters, UsersRound, 'Department Users');
  add('Department requests awaiting review', supervisor.pending, ClipboardCheck, 'Approvals');
  add('Department requests submitted', supervisor.submitted, ClipboardList, 'Procurement Requests');

  add('Stock items', stock.totalStockItems ?? supervisor.stockItems, Boxes, 'Stock Overview');
  add('Low stock items', stock.lowStockItems ?? supervisor.lowStock, AlertTriangle, 'Stock Overview');
  add('Available stock units', stock.availableStockBalance, PackageCheck, 'Bin Card');

  add('Finance requests awaiting review', finance.pending, Clock3, 'Payment Requests');
  add('Finance payments completed', finance.completed, CheckCircle2, 'Reports');

  add('Department approvals pending', approver.pending, ClipboardCheck, 'Requests from Supervisors');
  add('Department requests approved', approver.approved, CheckCircle2, 'Requests from Supervisors');

  add('Petty cash awaiting acceptance', pettyCash.pendingAcceptance, Wallet, 'Instructions');
  add('Petty cash ready to pay', pettyCash.readyToPay, Wallet, 'Instructions');
  add('Petty cash completed', pettyCash.completed, CheckCircle2, 'Payment Records');

  if (loading && !Object.keys(summaries).length) {
    return <div role="status" aria-label="Loading dashboard summaries" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {Array.from({ length: 6 }, (_value, index) => <div key={index} className="min-h-[120px] animate-pulse rounded-xl border border-brand bg-white p-5">
        <div className="h-3 w-2/3 rounded bg-hover" />
        <div className="mt-7 h-7 w-1/3 rounded bg-hover" />
      </div>)}
    </div>;
  }

  return <section aria-label="Combined dashboard" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
    {metrics.map((metric) => <Metric key={metric.label} {...metric} />)}
    {!metrics.length && <p className="col-span-full rounded-xl border border-brand bg-white p-5 text-sm text-black">
      No dashboard summaries are available for the permissions assigned to this account.
    </p>}
  </section>;
}
