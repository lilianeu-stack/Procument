import ViewButton from '../components/ui/ViewButton.jsx';
import { useState } from 'react';
import { Building2, Check, Plus, Send, X } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import SupplierGRNForm from '../components/ui/SupplierGRNForm.jsx';
import SendToFinancePage from './SendToFinancePage.jsx';
import {
  DocumentField, DocumentFooter, DocumentHeader, DocumentInfo, DocumentSection,
  DocumentSheet, DocumentTitle
} from '../components/documents/DocumentTemplate.jsx';
import { dateLabel } from '../utils/format.js';

const createButtonClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const decisionButtonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50';
const rowActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-2.5 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';
const rowPrimaryActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-reference px-2.5 py-1.5 text-[10px] font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';

// One table row per sent purchase order, carrying its supplier's details.
function supplierRows(sentSuppliers) {
  return sentSuppliers.flatMap((supplier) => {
    const orders = supplier.purchaseOrders || [];
    if (!orders.length) return [{ supplier, order: null, key: `supplier-${supplier.supplierId || supplier.supplierName}` }];
    return orders.map((order) => ({ supplier, order, key: `order-${order.id}` }));
  });
}

function decisionLabel(order) {
  if (!order) return 'No purchase order';
  if (order.grnDecision === 'Allowed') return 'Allowed';
  if (order.grnDecision === 'Denied') return 'Rejected';
  return 'Decision needed';
}

function receivableLines(order) {
  // Only rejected deliveries are excluded. Pending and accepted lines can be
  // documented on an allowed supplier's GRN; stock is still added only when a
  // Storekeeper accepts the line.
  return (order?.lines || []).filter((line) =>
    line.deliveryStatus !== 'Rejected' && Number(line.outstandingQuantity) > 0);
}

export default function GoodsReceiptsPage({ user, onCreateSupplierGRN, onSupplierDecision, sentSuppliers = [] }) {
  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [grnOrder, setGrnOrder] = useState(null);
  const [decidingOrder, setDecidingOrder] = useState(null);
  const [error, setError] = useState('');
  const [financeOrder, setFinanceOrder] = useState(null);
  const canCreate = ['admin', 'storekeeper', 'procurement'].includes(user?.role);

  function openSupplierGRN(order) {
    setSelectedSupplier(null);
    setError('');
    setGrnOrder(order);
  }

  function openSendToFinance(order) {
    setSelectedSupplier(null);
    setError('');
    setFinanceOrder(order);
  }

  async function decide(order, decision) {
    setDecidingOrder(order.id);
    setError('');
    try {
      // A decision is terminal: the refreshed list removes denied orders and
      // marks allowed orders as ready for GRN creation.
      await onSupplierDecision(order.id, decision);
      setSelectedSupplier(null);
      setGrnOrder(null);
    } catch (exception) {
      setError(exception.message);
    } finally {
      setDecidingOrder(null);
    }
  }

  if (financeOrder) {
    return <SendToFinancePage order={financeOrder} onBack={() => setFinanceOrder(null)} />;
  }

  return <>
    <PageCard
      title="Sent suppliers"
      description={`${sentSuppliers.length} ${sentSuppliers.length === 1 ? 'supplier' : 'suppliers'} with purchase orders sent for delivery`}
      action={<span className="inline-flex items-center gap-1.5 rounded-full border border-brand bg-white px-3 py-1.5 text-[10px] font-bold text-black">
        <Building2 size={13} aria-hidden="true" />
        Awaiting goods receipt
      </span>}
    >
      {sentSuppliers.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-[1180px] table-fixed border-collapse text-left text-xs">
          <colgroup>
            <col style={{ width: '14%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '15%' }} />
          </colgroup>
          <thead className="bg-hover text-[10px] uppercase tracking-[.08em] text-black">
            <tr className="border-b border-subtle">
              {['Supplier', 'Contact person', 'Telephone', 'Email', 'Address', 'Purchase order', 'Decision', 'Actions']
                .map((cell) => <th key={cell} scope="col" className="whitespace-nowrap px-3 py-3.5 font-extrabold">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {supplierRows(sentSuppliers).map(({ supplier, order, key }) => <tr key={key} className="align-top transition-colors hover:bg-hover">
              <td className="break-words px-3 py-4 font-extrabold leading-5 text-black">{supplier.supplierName}</td>
              <td className="break-words px-3 py-4 text-black">{supplier.supplierContact || 'â€”'}</td>
              <td className="break-words px-3 py-4 tabular-nums text-black">{supplier.supplierPhone || 'â€”'}</td>
              <td className="break-all px-3 py-4 text-black">{supplier.supplierEmail || 'â€”'}</td>
              <td className="break-words px-3 py-4 text-black">{supplier.supplierAddress || 'â€”'}</td>
              <td className="px-3 py-4">
                {order ? <>
                  <div className="break-words font-bold leading-5 text-black">{order.reference}</div>
                  <div className="mt-1 break-words text-[10px] leading-4 text-black">
                    {order.deliveryDate ? `Delivery ${dateLabel(order.deliveryDate)}` : 'No delivery date'}
                  </div>
                </> : 'â€”'}
              </td>
              <td className="px-3 py-4">
                <span className="inline-flex items-center gap-1 rounded-full border border-brand bg-white px-2.5 py-1 text-[10px] font-bold text-black">
                  {order?.grnDecision === 'Allowed' && <Check size={11} aria-hidden="true" />}
                  {decisionLabel(order)}
                </span>
                {order?.decisionReason && <div className="mt-1 break-words text-[10px] leading-4 text-black">{order.decisionReason}</div>}
              </td>
              <td className="px-3 py-4">
                <div className="flex flex-col gap-1.5">
                  <ViewButton onClick={() => setSelectedSupplier(supplier)}
                    aria-label={`View goods receiving for ${supplier.supplierName}`} className="w-full" />
                  {canCreate && order && order.grnDecision !== 'Allowed' && <>
                    <button type="button" disabled={decidingOrder === order.id}
                      onClick={() => decide(order, 'Allowed')} className={rowPrimaryActionClass}>
                      <Check size={12} aria-hidden="true" />Allow
                    </button>
                    <button type="button" disabled={decidingOrder === order.id}
                      onClick={() => decide(order, 'Denied')} className={rowActionClass}>
                      <X size={12} aria-hidden="true" />Reject
                    </button>
                  </>}
                  {canCreate && order && order.grnDecision === 'Allowed' && <button type="button"
                    disabled={!receivableLines(order).length}
                    title={receivableLines(order).length ? 'Create a Good Received Note' : 'Every line has been received or rejected'}
                    onClick={() => openSupplierGRN(order)} className={rowPrimaryActionClass}>
                    <Plus size={12} aria-hidden="true" />Create GRN
                  </button>}
                  {canCreate && order && order.grnDecision === 'Allowed' && <button type="button"
                    onClick={() => openSendToFinance(order)} className={rowActionClass}>
                    <Send size={12} aria-hidden="true" />Send to Finance
                  </button>}
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div> : <EmptyState>
        <div className="flex min-h-[220px] flex-col items-center justify-center px-6 py-10">
          <span className="grid h-12 w-12 place-items-center rounded-2xl border border-brand bg-white text-black">
            <Building2 size={22} strokeWidth={1.7} aria-hidden="true" />
          </span>
          <h3 className="mt-4 text-sm font-bold text-black">No sent purchase orders yet</h3>
          <p className="mt-1 max-w-sm text-xs leading-5 text-black">
            Suppliers appear here as soon as their signed purchase order is sent.
          </p>
        </div>
      </EmptyState>}
    </PageCard>

    <ErrorMessage>{error}</ErrorMessage>

    {selectedSupplier && <Modal
      title="Goods receiving"
      size="lg"
      onClose={() => setSelectedSupplier(null)}
    >
      <ErrorMessage>{error}</ErrorMessage>

      <DocumentSheet label={`Goods receiving for ${selectedSupplier.supplierName}`}>
        <DocumentHeader meta={[selectedSupplier.supplierName, 'Goods receiving']} />
        <DocumentTitle>GOODS RECEIVING</DocumentTitle>

        <DocumentInfo>
          <DocumentField label="Supplier" value={selectedSupplier.supplierName} />
          <DocumentField label="Contact person" value={selectedSupplier.supplierContact || 'â€”'} />
          <DocumentField label="Telephone" value={selectedSupplier.supplierPhone || 'â€”'} />
          <DocumentField label="Email" value={selectedSupplier.supplierEmail || 'â€”'} />
          <DocumentField label="Address" value={selectedSupplier.supplierAddress || 'â€”'} wide />
        </DocumentInfo>

        {(selectedSupplier.purchaseOrders || []).map((order) => <DocumentSection key={order.id}
          title={`Purchase order ${order.reference}`}>
          <DocumentInfo>
            <DocumentField label="Receiving department" value={order.departmentName || 'Not recorded'} />
            <DocumentField label="Expected delivery" value={order.deliveryDate ? dateLabel(order.deliveryDate) : 'â€”'} />
            <DocumentField label="Decision" value={order.grnDecision || 'Decision needed'} />
            <DocumentField label="Decision reason" value={order.decisionReason || 'â€”'} />
          </DocumentInfo>

          {canCreate && <div className="no-print mb-3 flex flex-wrap items-center justify-end gap-2">
            {order.grnDecision !== 'Allowed' ? <>
              <button
                type="button"
                disabled={decidingOrder === order.id}
                onClick={() => decide(order, 'Allowed')}
                className={decisionButtonClass}
              >
                <Check size={14} aria-hidden="true" />Allow
              </button>
              <button
                type="button"
                disabled={decidingOrder === order.id}
                onClick={() => decide(order, 'Denied')}
                className={decisionButtonClass}
              >
                <X size={14} aria-hidden="true" />Reject
              </button>
            </> : <span className="inline-flex items-center gap-1.5 border border-brand bg-white px-3 py-1.5 text-[10px] font-bold text-black">
              <Check size={13} aria-hidden="true" />Allowed
            </span>}
            <button
              type="button"
              disabled={order.grnDecision !== 'Allowed' || !receivableLines(order).length}
              title={order.grnDecision === 'Allowed' ? 'Create a Good Received Note' : 'Allow this supplier before creating a GRN'}
              onClick={() => openSupplierGRN(order)}
              className={createButtonClass}
            >
              <Plus size={15} aria-hidden="true" />Create GRN
            </button>
            {order.grnDecision === 'Allowed' && <button
              type="button"
              onClick={() => openSendToFinance(order)}
              className={decisionButtonClass}
            >
              <Send size={14} aria-hidden="true" />Send to Finance
            </button>}
          </div>}

          <div className="overflow-x-auto">
            <table className="official-table">
              <thead>
                <tr>{['Item', 'Quantity', 'Unit', 'Delivery status', 'Outstanding'].map((heading) =>
                  <th key={heading}>{heading}</th>)}</tr>
              </thead>
              <tbody>
                {order.lines.map((line) => <tr key={line.purchaseOrderItemId}>
                  <td className="font-bold">{line.itemName}</td>
                  <td>{line.quantity}</td>
                  <td>{line.unit}</td>
                  <td>{line.deliveryStatus}</td>
                  <td>{line.deliveryStatus === 'Accepted' ? line.outstandingQuantity : 'â€”'}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </DocumentSection>)}

        <DocumentFooter reference={selectedSupplier.supplierName} note="Sent suppliers and goods receipt readiness" />
      </DocumentSheet>
    </Modal>}

    {grnOrder && <SupplierGRNForm
      supplier={sentSuppliers.find((entry) =>
        (entry.purchaseOrders || []).some((order) => order.id === grnOrder.id))}
      order={grnOrder}
      onClose={() => setGrnOrder(null)}
      onSubmit={onCreateSupplierGRN}
    />}

  </>;
}
