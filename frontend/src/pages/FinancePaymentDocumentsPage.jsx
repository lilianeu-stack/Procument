import { useEffect, useState } from 'react';
import { Eye, FileText, RefreshCw } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import StatusBadge from '../components/ui/StatusBadge.jsx';
import { api } from '../services/api.js';
import { currency, dateLabel } from '../utils/format.js';
import SendToFinancePage from './SendToFinancePage.jsx';

const refreshButtonClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';
const viewButtonClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg bg-reference px-3 py-1.5 text-[10px] font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1';

export default function FinancePaymentDocumentsPage() {
  const [packages, setPackages] = useState([]);
  const [selectedPackage, setSelectedPackage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api('/goods-receipts/finance-packages')
      .then((data) => {
        if (!Array.isArray(data.packages)) throw new Error('Finance documents were returned in an invalid format.');
        if (active) setPackages(data.packages);
      })
      .catch((exception) => {
        if (active) setError(exception.message || 'Could not load supplier payment documents.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [refreshKey]);

  if (selectedPackage) {
    return <SendToFinancePage
      order={{
        id: selectedPackage.purchaseOrderId,
        reference: selectedPackage.purchaseOrderReference,
        supplierName: selectedPackage.supplierName
      }}
      onNavigateToParent={() => setSelectedPackage(null)}
      onDecisionComplete={(result) => setPackages((current) => current.map((item) =>
        Number(item.purchaseOrderId) === Number(result.purchaseOrderId)
          ? { ...item, status: result.status }
          : item))}
      parentLabel="Documents for payment"
      readOnly
    />;
  }

  return <PageCard
    title="Suppliers sent to Finance"
    description="Purchase orders and supporting documents submitted by Procurement for payment."
    action={<button type="button" disabled={loading} onClick={() => setRefreshKey((key) => key + 1)}
      className={refreshButtonClass}>
      <RefreshCw size={13} aria-hidden="true" />Refresh
    </button>}
  >
    <ErrorMessage>{error}</ErrorMessage>
    {loading && <p role="status" className="py-6 text-center text-xs font-semibold text-black">Loading supplier payment documents...</p>}
    {!loading && !error && !packages.length && <EmptyState>
      <div className="flex min-h-[180px] flex-col items-center justify-center px-6 py-8">
        <FileText size={24} aria-hidden="true" className="text-black/60" />
        <h3 className="mt-3 text-sm font-bold text-black">No supplier documents sent yet</h3>
        <p className="mt-1 max-w-sm text-center text-xs leading-5 text-black/70">
          Purchase orders sent to Finance by Procurement will appear here.
        </p>
      </div>
    </EmptyState>}
    {!loading && packages.length > 0 && <div className="overflow-x-auto">
      <table className="w-full min-w-[880px] border-collapse text-left text-xs">
        <thead className="border-b border-subtle bg-hover text-[10px] uppercase tracking-wide">
          <tr>{['Supplier', 'Purchase order', 'Department', 'Amount', 'Documents', 'Sent to Finance', 'Status', 'Action']
            .map((heading) => <th key={heading} scope="col" className="px-3 py-3 font-extrabold">{heading}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-subtle">
          {packages.map((item) => {
            const openDocuments = () => setSelectedPackage(item);
            const documentCount = Number(item.documentCount) || 0;
            return <tr key={item.paymentRequestId} className="align-top transition-colors hover:bg-hover">
              <td className="px-3 py-3 font-bold">
                <button type="button" onClick={openDocuments} className="text-left underline decoration-brand underline-offset-2">
                  {item.supplierName || 'Supplier not recorded'}
                </button>
              </td>
              <td className="px-3 py-3 font-bold">{item.purchaseOrderReference}</td>
              <td className="px-3 py-3">{item.department || '—'}</td>
              <td className="px-3 py-3">{currency(item.amount)}</td>
              <td className="px-3 py-3">{documentCount} {documentCount === 1 ? 'file' : 'files'}</td>
              <td className="px-3 py-3">{dateLabel(item.sentAt)}</td>
              <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              <td className="px-3 py-3">
                <button type="button" onClick={openDocuments} className={viewButtonClass}
                  aria-label={`View payment documents for ${item.supplierName || item.purchaseOrderReference}`}>
                  <Eye size={12} aria-hidden="true" />View documents
                </button>
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>}
  </PageCard>;
}
