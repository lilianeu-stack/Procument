import { useState } from 'react';
import { Eye, FileText } from 'lucide-react';
import PageCard, { EmptyState } from '../components/ui/PageCard.jsx';
import StatusBadge from '../components/ui/StatusBadge.jsx';
import SendToFinancePage from './SendToFinancePage.jsx';
import { dateLabel } from '../utils/format.js';
import { paymentDocumentStatus } from '../utils/status.js';

const actionClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1';

export default function ProcurementPaymentDocumentsPage({ orders = [] }) {
  const [selectedOrder, setSelectedOrder] = useState(null);

  if (selectedOrder) {
    return <SendToFinancePage
      order={selectedOrder}
      onNavigateToParent={() => setSelectedOrder(null)}
      parentLabel="Documents for payment"
    />;
  }

  return <PageCard
    title="Documents for payment"
    description="Review the required payment documents for a purchase order, upload supporting files, and send the completed package to Finance."
  >
    {orders.length ? <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-left text-xs">
        <thead className="bg-hover text-[10px] uppercase tracking-[.08em] text-black">
          <tr>{['Purchase order', 'Supplier', 'Requisition', 'Status', 'Order date', 'Actions'].map((heading) =>
            <th key={heading} scope="col" className="whitespace-nowrap px-3 py-3 font-extrabold">{heading}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-subtle">
          {orders.map((order) => <tr key={order.id} className="align-middle transition-colors hover:bg-hover">
            <td className="px-3 py-3 font-bold text-black">{order.reference}</td>
            <td className="px-3 py-3 text-black">{order.supplier || 'Supplier not recorded'}</td>
            <td className="px-3 py-3 text-black">{order.requisitionDisplayReference || order.requisition || '—'}</td>
            <td className="px-3 py-3"><StatusBadge value={paymentDocumentStatus(order.paymentStatus)} /></td>
            <td className="px-3 py-3 text-black">{order.createdAt ? dateLabel(order.createdAt) : '—'}</td>
            <td className="px-3 py-3">
              <button type="button" onClick={() => setSelectedOrder(order)} className={actionClass}>
                <Eye size={13} aria-hidden="true" />Manage documents
              </button>
            </td>
          </tr>)}
        </tbody>
      </table>
    </div> : <EmptyState>
      <div className="flex min-h-[220px] flex-col items-center justify-center px-6 py-10 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-2xl border border-brand bg-white text-black">
          <FileText size={22} strokeWidth={1.7} aria-hidden="true" />
        </span>
        <h2 className="mt-4 text-sm font-bold text-black">No purchase orders available</h2>
        <p className="mt-1 max-w-md text-xs leading-5 text-black">
          Purchase orders will appear here when they are available for payment-document preparation.
        </p>
      </div>
    </EmptyState>}
  </PageCard>;
}
