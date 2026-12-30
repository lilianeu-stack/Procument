import { useCallback, useEffect, useState } from 'react';
import { Boxes, PackagePlus, PackageSearch, X } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PageCard from '../ui/PageCard.jsx';
import ReportToolbar from '../ui/ReportToolbar.jsx';
import {
  EmptyState, ErrorState, FilterBar, FilterField, KeyValue, LoadingState,
  PortalBadge, SearchField, TableScroll, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { roleLabel } from '../../utils/access.js';

const REPORT = {
  exportKey: 'supervisorStock',
  title: 'Available Department Stock',
  fields: [{ key: 'updated', label: 'Last updated' }],
  defaultField: 'updated'
};
const transactionKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const TABS = [
  { label: 'In Stock', value: 'Available', tone: 'emerald' },
  { label: 'Low Stock', value: 'Low Stock', tone: 'amber' },
  { label: 'Out of Stock', value: 'Out of Stock', tone: 'red' }
];

function stockTone(status) {
  if (status === 'Available') return 'emerald';
  if (status === 'Low Stock') return 'amber';
  return 'red';
}

export default function SupervisorStock({ portalApi, initial = null, user = {} }) {
  const [tab, setTab] = useState('Available');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [dateFilter, setDateFilter] = useState({});
  const [result, setResult] = useState(initial
    ? { ...initial, items: (initial.items || []).filter((item) => item.stockStatus === 'Available') }
    : null);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [request, setRequest] = useState(null);
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getStock({ search, category, status: tab });
      setResult(response);
    } catch (exception) {
      setError(exception.message || 'Stock could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi, search, category, tab]);

  useEffect(() => {
    const timer = window.setTimeout(load, 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const loadDetail = useCallback(async (id) => {
    setDetailLoading(true); setDetailError(''); setDetail(null); setDetailId(id);
    try {
      const response = await portalApi.getStockItem(id);
      setDetail(response);
    } catch (exception) {
      setDetailError(exception.message || 'Stock item details could not be loaded.');
    } finally {
      setDetailLoading(false);
    }
  }, [portalApi]);

  const items = result?.items || [];
  const categories = result?.categories || [];
  const reportUser = user?.name
    ? { name: user.name, roleLabel: roleLabel(user.role), department: user.department }
    : null;

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-extrabold">Available Department Stock</h1>
        <p className="mt-1 text-xs text-black">Inventory from Sub-Stocks authorized for your assigned Department.</p>
      </div>
      <button type="button" onClick={() => portalApi.navigate?.('My Stock Requests')} className={secondaryButtonClass()}>
        My Stock Requests
      </button>
    </div>
    <ReportToolbar
      report={REPORT}
      dateFilter={dateFilter}
      onDateFilterChange={setDateFilter}
      params={{ search, category, status: tab }}
      user={reportUser}
      department={user.department || ''}
      scope="department stock items"
      dateFilterFromToOnly
      dateFilterContent={<>
        {TABS.map((item) => <button key={item.value} type="button" onClick={() => setTab(item.value)}
          className={`h-10 self-end rounded-lg px-3 text-[11px] font-bold transition ${tab === item.value ? 'border border-black bg-white text-black' : 'border border-brand bg-white text-black hover:border-black hover:text-black'}`}>
          {item.label}
        </button>)}
      </>}
    />
    <PageCard>
      <FilterBar>
        <SearchField value={search} onChange={setSearch} placeholder="SKU, name or category…" className="w-full sm:w-64" />
        <FilterField label="Category" className="w-full sm:w-48">
          <select value={category} onChange={(event) => setCategory(event.target.value)} className="field">
            <option value="">All categories</option>
            {categories.map((name) => <option key={name}>{name}</option>)}
          </select>
        </FilterField>
        {(search || category) && <button type="button" onClick={() => { setSearch(''); setCategory(''); }}
          className="mb-0.5 text-xs font-bold text-black hover:text-black">Clear filters</button>}
      </FilterBar>

      {result?.message && <p className="border-b border-subtle bg-white px-5 py-2 text-[11px] text-black">{result.message}</p>}
      <ErrorState message={error} onRetry={load} />
      {loading && !result ? <LoadingState label="Loading stock…" /> : !items.length ?
        <EmptyState
          title={result?.message?.includes('No Sub-Stock') ? 'No Sub-Stock configured' : 'No items in this view'}
          description={result?.message || 'Try another tab or clear the filters.'}
        /> :
        <TableScroll minWidth={900}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item code', 'Item', 'Category', 'Description', 'Unit', 'Available', 'Minimum', 'Status', 'Sub-Stock', 'Updated', 'Actions'].map((heading) =>
                <th key={heading} className="whitespace-nowrap px-4 py-3 font-bold">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {items.map((item) => <tr key={item.id} className="hover:bg-white">
                <td className="whitespace-nowrap px-4 py-3 font-bold">{item.sku}</td>
                <td className="whitespace-nowrap px-4 py-3 font-semibold">{item.name}</td>
                <td className="whitespace-nowrap px-4 py-3">{item.category || '—'}</td>
                <td className="px-4 py-3">{item.description || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3">{item.unit || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3 font-bold">{Math.max(0, Number(item.quantity || 0) - Number(item.reservedQuantity || 0))}</td>
                <td className="whitespace-nowrap px-4 py-3">{item.reorderLevel}</td>
                <td className="whitespace-nowrap px-4 py-3"><PortalBadge tone={stockTone(item.stockStatus)}>{item.stockStatus === 'Available' ? 'In Stock' : item.stockStatus}</PortalBadge></td>
                <td className="whitespace-nowrap px-4 py-3">{item.subStockName || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3">{dateLabel(item.updatedAt) || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3">
                  <div className="flex gap-2">
                    <button type="button" onClick={() => loadDetail(item.id)} className="text-xs font-bold text-black hover:underline">Details</button>
                    <button type="button" disabled={Number(item.quantity) <= Number(item.reservedQuantity || 0)}
                      onClick={() => {
                        setRequest({
                          itemId: item.id, itemName: item.name, sku: item.sku, unit: item.unit || 'unit',
                          availableQuantity: Math.max(0, Number(item.quantity || 0) - Number(item.reservedQuantity || 0)),
                          quantity: '1', purpose: '', destination: user.department || '',
                          comments: '', idempotencyKey: transactionKey()
                        });
                        setRequestError('');
                      }} className={primaryButtonClass()}>
                      <PackagePlus size={13} />Request from Stock
                    </button>
                  </div>
                </td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    {detailLoading && <div className="fixed inset-0 z-40 grid place-items-center bg-black/20"><LoadingState label="Loading item…" /></div>}
    {detailError && <div className="fixed inset-0 z-40 grid place-items-center bg-black/20 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-5 ">
        <ErrorState message={detailError} onRetry={() => detailId && loadDetail(detailId)} />
        <button type="button" onClick={() => setDetailError('')} className="mt-2 w-full rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black">Close</button>
      </div>
    </div>}

    {detail && <div className="fixed inset-0 z-50 flex justify-end bg-black/20" onMouseDown={(event) => event.target === event.currentTarget && setDetail(null)}>
      <aside className="flex h-full w-full max-w-xl flex-col overflow-y-auto bg-white ">
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-subtle bg-white px-5 py-4">
          <div>
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide text-black"><Boxes size={13} />Stock item</div>
            <h2 className="display-font mt-1 text-lg font-extrabold">{detail.item.name}</h2>
            <p className="mt-1 text-xs text-black">{detail.item.sku} · {detail.item.category || 'Uncategorised'}</p>
          </div>
          <button type="button" onClick={() => setDetail(null)} aria-label="Close details" className="rounded-lg p-2 text-black hover:bg-white"><X size={18} /></button>
        </header>
        <div className="space-y-5 p-5">
          <dl className="grid grid-cols-2 gap-4 rounded-xl border border-brand bg-white p-4">
            <KeyValue label="Status"><PortalBadge tone={stockTone(detail.item.stockStatus)}>{detail.item.stockStatus}</PortalBadge></KeyValue>
            <KeyValue label="Available quantity">{Math.max(0, Number(detail.item.quantity || 0) - Number(detail.item.reservedQuantity || 0))} {detail.item.unit}</KeyValue>
            <KeyValue label="Reorder level">{detail.item.reorderLevel}</KeyValue>
            <KeyValue label="Issued to date">{detail.item.issuedQuantity ?? 0}</KeyValue>
            <KeyValue label="Department">{detail.item.department || 'Shared / all departments'}</KeyValue>
            <KeyValue label="Sub-Stock">{detail.item.subStockName || '—'}</KeyValue>
            <KeyValue label="Updated">{dateLabel(detail.item.updatedAt)}</KeyValue>
          </dl>
          <div>
            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold"><PackageSearch size={15} />Stock movements</h3>
            {detail.movements?.length ? <TableScroll minWidth={520}>
              <table className="w-full text-left text-xs">
                <thead className="bg-white text-[10px] uppercase text-black">
                  <tr>{['Date', 'Type', 'Quantity', 'Source', 'Balance', 'Actor'].map((heading) => <th key={heading} className="whitespace-nowrap px-3 py-2 font-bold">{heading}</th>)}</tr>
                </thead>
                <tbody className="divide-y">
                  {detail.movements.map((movement) => <tr key={movement.id}>
                    <td className="whitespace-nowrap px-3 py-2">{dateTimeLabel(movement.createdAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-bold">{movement.movementType}</td>
                    <td className="whitespace-nowrap px-3 py-2">{movement.quantity}</td>
                    <td className="px-3 py-2">{movement.source || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2">{movement.balanceAfter}</td>
                    <td className="whitespace-nowrap px-3 py-2">{movement.actor || 'System'}</td>
                  </tr>)}
                </tbody>
              </table>
            </TableScroll> : <EmptyState title="No movements" description="No stock movements have been recorded for this item." />}
          </div>
        </div>
      </aside>
    </div>}

    {request && <Modal title={`Request from Stock · ${request.itemName}`} size="md" onClose={() => setRequest(null)}>
      <form className="space-y-3 text-xs text-black" onSubmit={async (event) => {
        event.preventDefault();
        setRequestBusy(true);
        setRequestError('');
        try {
          const result = await portalApi.createStockRequest({
            itemId: request.itemId,
            quantity: Number(request.quantity),
            purpose: request.purpose,
            destination: request.destination,
            comments: request.comments,
            idempotencyKey: request.idempotencyKey
          });
          setRequest(null);
          portalApi.navigate?.('My Stock Requests', { request: result.id });
        } catch (exception) {
          setRequestError(exception.message || 'The stock request could not be sent.');
        } finally {
          setRequestBusy(false);
        }
      }}>
        <p><strong>{request.sku}</strong> · {request.itemName} · {request.unit}</p>
        <p className="rounded-lg border border-brand bg-white p-3">Available quantity now: <strong>{request.availableQuantity} {request.unit}</strong></p>
        <label className="block font-bold">Requested quantity
          <input type="number" min="1" max={request.availableQuantity} required value={request.quantity}
            onChange={(event) => setRequest({ ...request, quantity: event.target.value })} className="field mt-1" />
        </label>
        <label className="block font-bold">Purpose / reason
          <textarea required rows="3" maxLength={2000} value={request.purpose}
            onChange={(event) => setRequest({ ...request, purpose: event.target.value })} className="field mt-1 h-auto py-2" />
        </label>
        <label className="block font-bold">Intended destination / department location
          <input required maxLength={255} value={request.destination}
            onChange={(event) => setRequest({ ...request, destination: event.target.value })} className="field mt-1" />
        </label>
        <label className="block font-bold">Additional remarks
          <textarea rows="2" maxLength={2000} value={request.comments}
            onChange={(event) => setRequest({ ...request, comments: event.target.value })} className="field mt-1 h-auto py-2" />
        </label>
        <ErrorState message={requestError} />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setRequest(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={requestBusy || !Number(request.availableQuantity)}
            className={primaryButtonClass()}>{requestBusy ? 'Sending…' : 'Send to Stock Keeper'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
