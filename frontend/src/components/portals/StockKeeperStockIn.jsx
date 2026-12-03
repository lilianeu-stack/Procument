import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, Eye, FileText, PackagePlus, Plus, RefreshCw, Search, Trash2, Truck } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, LoadingState, PortalBadge, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import DownloadButton from '../ui/DownloadButton.jsx';

const transactionKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const number = (value) => Number(value) || 0;

export default function StockKeeperStockIn({ portalApi, query = {}, initial = null }) {
  const [deliveries, setDeliveries] = useState(initial || []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [inventoryItems, setInventoryItems] = useState([]);
  const [manualReceipt, setManualReceipt] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyFilters, setHistoryFilters] = useState({
    search: '', category: '', location: '', receiptMethod: '', from: '', to: ''
  });
  const [historyDetail, setHistoryDetail] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [response, itemsResponse] = await Promise.all([
        portalApi.getExpectedDeliveries(),
        portalApi.getStockItems()
      ]);
      setDeliveries(response.deliveries || []);
      setInventoryItems(itemsResponse.items || []);
    } catch (exception) {
      setError(exception.message || 'Stock In information could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  const loadHistory = useCallback(async (filters = {
    search: '', category: '', location: '', receiptMethod: '', from: '', to: ''
  }) => {
    setHistoryLoading(true);
    try {
      const response = await portalApi.getStockInHistory(filters);
      setHistory(response.receipts || []);
    } catch (exception) {
      setError(exception.message || 'Stock-in history could not be loaded.');
    } finally {
      setHistoryLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const openDetail = useCallback(async (id) => {
    setDetailLoading(true);
    setError('');
    try {
      setSelected(await portalApi.getExpectedDelivery(id));
    } catch (exception) {
      setError(exception.message || 'The expected delivery could not be loaded.');
    } finally {
      setDetailLoading(false);
    }
  }, [portalApi]);

  useEffect(() => {
    const id = Number(query.purchaseOrder);
    if (id) void openDetail(id);
  }, [query.purchaseOrder, openDetail]);

  function openReceipt(delivery, all) {
    setNotice('');
    setReceipt({
      purchaseOrderId: delivery.id,
      reference: delivery.reference,
      supplier: delivery.supplier,
      all,
      date: new Date().toISOString().slice(0, 10),
      comments: '',
      key: transactionKey(),
      lines: (delivery.items || []).filter((line) => number(line.outstandingQuantity) > 0).map((line) => ({
        purchaseOrderItemId: line.purchaseOrderItemId,
        itemId: line.itemId,
        itemName: line.itemName,
        sku: line.itemCode || '—',
        unit: line.unit,
        outstanding: number(line.outstandingQuantity),
        acceptedQuantity: String(all ? number(line.outstandingQuantity) : Math.min(number(line.outstandingQuantity), number(line.outstandingQuantity))),
        rejectedQuantity: '0',
        condition: all ? 'Good' : '',
        comments: '',
        departmentId: line.departmentId || '',
        storageLocation: line.storageLocation || ''
      }))
    });
  }

  async function submitReceipt(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const lines = receipt.lines.map((line) => ({
        purchaseOrderItemId: line.purchaseOrderItemId,
        itemId: line.itemId,
        deliveredQuantity: number(line.acceptedQuantity) + number(line.rejectedQuantity),
        acceptedQuantity: number(line.acceptedQuantity),
        rejectedQuantity: number(line.rejectedQuantity),
        condition: line.condition || (number(line.rejectedQuantity) ? 'Damaged/rejected' : 'Good'),
        comments: line.comments,
        departmentId: line.departmentId || null,
        storageLocation: line.storageLocation || null
      }));
      const payload = {
        idempotencyKey: receipt.key,
        date: receipt.date,
        comments: receipt.comments,
        lines
      };
      const result = receipt.all
        ? await portalApi.receiveAll(receipt.purchaseOrderId, payload)
        : await portalApi.receiveItems(receipt.purchaseOrderId, payload);
      setNotice(`${result.reference || 'Goods receipt'} saved. ${result.acceptedTotal || 0} accepted, ${result.rejectedTotal || 0} damaged/rejected.`);
      setReceipt(null);
      setSelected(null);
      await load();
      await loadHistory();
    } catch (exception) {
      setError(exception.message || 'The delivery could not be received.');
    } finally {
      setBusy(false);
    }
  }

  function openManualReceipt() {
    setManualReceipt({
      source: '',
      date: new Date().toISOString().slice(0, 10),
      comments: '',
      key: transactionKey(),
      lines: [{ rowId: transactionKey(), itemId: '', quantity: '', description: '' }]
    });
  }

  async function submitManualReceipt(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await portalApi.stockInBatch({
        idempotencyKey: manualReceipt.key,
        date: manualReceipt.date,
        source: manualReceipt.source,
        comments: manualReceipt.comments,
        lines: manualReceipt.lines.map((line) => ({
          itemId: Number(line.itemId),
          quantity: Number(line.quantity),
          description: line.description,
          storageLocation: line.storageLocation
        }))
      });
      setNotice(result.message || `Manual receipt ${result.reference} saved.`);
      setManualReceipt(null);
      await Promise.all([load(), loadHistory()]);
    } catch (exception) {
      setError(exception.message || 'Manual stock-in could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function openHistoryDetail(reference) {
    setHistoryDetail(null);
    try {
      setHistoryDetail(await portalApi.getStockInHistoryDetail(reference));
    } catch (exception) {
      setError(exception.message || 'Receipt details could not be loaded.');
    }
  }

  const uniqueHistory = [...new Map(history.map((entry) => [entry.receiptReference, entry])).values()];

  return <>
    <div className="mb-4 flex flex-wrap justify-end gap-2">
      <button type="button" onClick={openManualReceipt} className={primaryButtonClass()}><Plus size={13} />Manual Stock In</button>
      <button type="button" onClick={() => { void Promise.all([load(), loadHistory()]); }} className={secondaryButtonClass()}><RefreshCw size={13} />Refresh</button>
    </div>
    {notice && <p role="status" className="no-print mb-4 rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
    <ErrorState message={error} onRetry={load} />
    <PageCard title="Procurement deliveries" description="Purchase order items acknowledged by the assigned Stock Keeper and awaiting physical receipt">
      {loading && !initial ? <LoadingState label="Loading expected deliveries…" /> : !deliveries.length ?
        <EmptyState title="No acknowledged deliveries" description="Procurement sends delivery details to the assigned Stock Keeper. Acknowledging a delivery does not add stock; record stock only after it arrives." /> :
        <TableScroll minWidth={1040}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Purchase order', 'Supplier', 'Expected date', 'Officer', 'Items', 'Status', 'Actions'].map((name) =>
                <th key={name} className="whitespace-nowrap px-3 py-3">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {deliveries.map((delivery) => <tr key={delivery.id}>
                <td className="px-3 py-3 font-bold">{delivery.reference}</td>
                <td className="px-3 py-3">{delivery.supplier}</td>
                <td className="px-3 py-3">{dateLabel(delivery.expectedDate) || 'To be confirmed'}</td>
                <td className="px-3 py-3">{delivery.procurementOfficer || '—'}</td>
                <td className="px-3 py-3">{(delivery.items || []).map((line) => `${line.itemName}: ${number(line.outstandingQuantity)} ${line.unit} outstanding`).join(' · ') || '—'}</td>
                <td className="px-3 py-3"><PortalBadge tone={delivery.status === 'Approved' ? 'blue' : 'amber'}>{delivery.status}</PortalBadge></td>
                <td className="px-3 py-3"><div className="flex flex-wrap gap-1.5">
                  <button type="button" className={secondaryButtonClass()} onClick={() => openDetail(delivery.id)}><FileText size={13} />View</button>
                  <button type="button" className={primaryButtonClass()} onClick={() => openReceipt(delivery, true)}><CheckCircle2 size={13} />Receive All Items</button>
                  <button type="button" className={secondaryButtonClass()} onClick={() => openReceipt(delivery, false)}><PackagePlus size={13} />Receive Individual</button>
                </div></td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    {selected && <Modal title={`Expected delivery · ${selected.reference}`} size="xl" onClose={() => setSelected(null)}>
      {detailLoading && <LoadingState label="Loading delivery…" />}
      {!detailLoading && <div className="space-y-4 text-xs text-black">
        <div className="grid gap-2 sm:grid-cols-3">
          <p><strong>Supplier:</strong> {selected.supplier}</p>
          <p><strong>Supplier contact:</strong> {selected.supplierContactName || selected.supplierContact || '—'}</p>
          <p><strong>Supplier email / phone:</strong> {selected.supplierEmail || '—'}{selected.supplierPhone ? ` · ${selected.supplierPhone}` : ''}</p>
          <p><strong>Expected:</strong> {dateLabel(selected.expectedDate) || 'To be confirmed'}</p>
          <p><strong>Procurement officer:</strong> {selected.procurementOfficer || '—'}</p>
        </div>
        <p><strong>Supplier address:</strong> {selected.supplierAddress || '—'}</p>
        <p className="rounded-lg border border-subtle bg-white p-3"><strong>Delivery information:</strong> {selected.deliveryInformation}</p>
        <p><strong>Delivery location/store:</strong> {selected.deliveryLocation || 'Not recorded'}</p>
        {selected.procurementRemarks && <p><strong>Procurement remarks:</strong> {selected.procurementRemarks}</p>}
        <TableScroll minWidth={760}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Code', 'Expected', 'Received', 'Damaged', 'Outstanding', 'Unit'].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {selected.items.map((line) => <tr key={line.purchaseOrderItemId}>
                <td className="px-2 py-2 font-bold">{line.itemName}</td>
                <td className="px-2 py-2">{line.itemCode || '—'}</td>
                <td className="px-2 py-2">{number(line.expectedQuantity)}</td>
                <td className="px-2 py-2">{number(line.receivedQuantity)}</td>
                <td className="px-2 py-2">{number(line.damagedQuantity)}</td>
                <td className="px-2 py-2">{number(line.outstandingQuantity)}</td>
                <td className="px-2 py-2">{line.unit}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
        <div className="rounded-lg border border-subtle bg-white p-3">
          <p className="flex items-center gap-2 font-bold"><FileText size={14} />Attached documents</p>
          {(selected.documents || []).length
            ? selected.documents.map((document) => <p key={document.id} className="mt-1">{document.fileName}</p>)
            : <p className="mt-1">No documents attached to the originating requisition.</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {number(selected.items.reduce((sum, line) => sum + number(line.outstandingQuantity), 0)) > 0 && <>
            <button type="button" className={primaryButtonClass()} onClick={() => openReceipt(selected, true)}><CheckCircle2 size={14} />Receive All Items</button>
            <button type="button" className={secondaryButtonClass()} onClick={() => openReceipt(selected, false)}><PackagePlus size={14} />Receive Individual Items</button>
          </>}
        </div>
      </div>}
    </Modal>}

    {manualReceipt && <Modal title="Manual Stock In" size="xl" onClose={() => setManualReceipt(null)}>
      <form onSubmit={submitManualReceipt} className="space-y-4 text-xs text-black">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">Supplier / source
            <input required maxLength={180} value={manualReceipt.source} onChange={(event) => setManualReceipt({ ...manualReceipt, source: event.target.value })}
              className="field mt-1" placeholder="Supplier or source" />
          </label>
          <label className="block font-bold">Receipt date
            <input required type="date" value={manualReceipt.date} onChange={(event) => setManualReceipt({ ...manualReceipt, date: event.target.value })}
              className="field mt-1" />
          </label>
          <label className="block font-bold sm:col-span-2">Receipt remarks
            <textarea maxLength={2000} value={manualReceipt.comments} onChange={(event) => setManualReceipt({ ...manualReceipt, comments: event.target.value })}
              className="field mt-1 min-h-16" placeholder="Optional notes for this receipt" />
          </label>
        </div>
        <TableScroll minWidth={760}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Available stock', 'Quantity received', 'Storage location', 'Line remarks', ''].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {manualReceipt.lines.map((line, index) => {
                const item = inventoryItems.find((candidate) => String(candidate.id) === String(line.itemId));
                const selectedIds = manualReceipt.lines.filter((_, rowIndex) => rowIndex !== index).map((entry) => String(entry.itemId));
                return <tr key={line.rowId}>
                  <td className="px-2 py-2">
                    <select required value={line.itemId} onChange={(event) => {
                      const chosen = inventoryItems.find((candidate) => String(candidate.id) === event.target.value);
                      setManualReceipt({
                        ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) => rowIndex === index
                          ? { ...entry, itemId: event.target.value, storageLocation: chosen?.storageLocation || '' } : entry)
                      });
                    }} className="field min-w-48">
                      <option value="">Select item</option>
                      {inventoryItems.filter((candidate) => !selectedIds.includes(String(candidate.id))).map((candidate) =>
                        <option key={candidate.id} value={candidate.id}>{candidate.name} ({candidate.sku})</option>)}
                    </select>
                    {item && <span className="mt-1 block">{item.unit || 'unit'} · {item.category || 'Uncategorized'}</span>}
                  </td>
                  <td className="px-2 py-2">{number(item?.balance)}</td>
                  <td className="px-2 py-2"><input required type="number" min="1" step="1" value={line.quantity}
                    onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                      rowIndex === index ? { ...entry, quantity: event.target.value } : entry) })}
                    className="field h-9 w-28" /></td>
                  <td className="px-2 py-2"><input maxLength={150} value={line.storageLocation || item?.storageLocation || ''}
                    onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                      rowIndex === index ? { ...entry, storageLocation: event.target.value } : entry) })}
                    className="field min-w-36" placeholder="Store / bin" /></td>
                  <td className="px-2 py-2"><input maxLength={1000} value={line.description}
                    onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                      rowIndex === index ? { ...entry, description: event.target.value } : entry) })}
                    className="field min-w-40" placeholder="Optional item note" /></td>
                  <td className="px-2 py-2"><button type="button" aria-label="Remove item" disabled={manualReceipt.lines.length === 1}
                    onClick={() => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.filter((_, rowIndex) => rowIndex !== index) })}
                    className="rounded border border-subtle p-2 disabled:opacity-40"><Trash2 size={13} /></button></td>
                </tr>;
              })}
            </tbody>
          </table>
        </TableScroll>
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" onClick={() => setManualReceipt({ ...manualReceipt, lines: [
            ...manualReceipt.lines, { rowId: transactionKey(), itemId: '', quantity: '', description: '' }
          ] })} disabled={manualReceipt.lines.length >= 100} className={secondaryButtonClass()}><Plus size={13} />Add item</button>
          <div className="flex gap-2">
            <button type="button" onClick={() => setManualReceipt(null)} className={secondaryButtonClass()}>Cancel</button>
            <button type="submit" disabled={busy} className={primaryButtonClass()}><Truck size={13} />{busy ? 'Recording…' : 'Record Stock In'}</button>
          </div>
        </div>
      </form>
    </Modal>}

    <PageCard title="Stock In history" description="Manual receipts and physical receipts from Procurement deliveries">
      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="relative block"><span className="sr-only">Search stock-in history</span>
          <Search size={14} className="absolute left-3 top-3 text-black" />
          <input value={historyFilters.search} onChange={(event) => setHistoryFilters({ ...historyFilters, search: event.target.value })}
            className="field pl-9" placeholder="Search reference, source or item" />
        </label>
        <label className="text-[10px] font-bold">From
          <input type="date" value={historyFilters.from} onChange={(event) => setHistoryFilters({ ...historyFilters, from: event.target.value })}
            className="field mt-1" />
        </label>
        <label className="text-[10px] font-bold">To
          <input type="date" value={historyFilters.to} onChange={(event) => setHistoryFilters({ ...historyFilters, to: event.target.value })}
            className="field mt-1" />
        </label>
        <label className="text-[10px] font-bold">Category
          <input value={historyFilters.category} onChange={(event) => setHistoryFilters({ ...historyFilters, category: event.target.value })}
            className="field mt-1" placeholder="Filter category" />
        </label>
        <label className="text-[10px] font-bold">Storage location
          <input value={historyFilters.location} onChange={(event) => setHistoryFilters({ ...historyFilters, location: event.target.value })}
            className="field mt-1" placeholder="Filter location" />
        </label>
        <label className="text-[10px] font-bold">Receipt method
          <select value={historyFilters.receiptMethod} onChange={(event) => setHistoryFilters({ ...historyFilters, receiptMethod: event.target.value })}
            className="field mt-1">
            <option value="">All methods</option>
            <option value="manual">Manual</option>
            <option value="procurement">Procurement</option>
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-1">
          <button type="button" onClick={() => loadHistory(historyFilters)} className={secondaryButtonClass()}>Apply filters</button>
          <DownloadButton exportKey="stockkeeperStockIn" format="xlsx" label="Excel" params={{
            ...historyFilters,
            receiptMethod: historyFilters.receiptMethod ? historyFilters.receiptMethod[0].toUpperCase() + historyFilters.receiptMethod.slice(1) : ''
          }} />
          <DownloadButton exportKey="stockkeeperStockIn" format="csv" label="CSV" params={{
            ...historyFilters,
            receiptMethod: historyFilters.receiptMethod ? historyFilters.receiptMethod[0].toUpperCase() + historyFilters.receiptMethod.slice(1) : ''
          }} />
        </div>
      </div>
      {historyLoading ? <LoadingState label="Loading stock-in history…" /> : !uniqueHistory.length ?
        <EmptyState title="No stock-in history" description="Recorded receipts will appear here." /> :
        <TableScroll minWidth={980}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Receipt reference', 'Method', 'Source', 'Received', 'Items', 'Recorded by', 'Actions'].map((name) =>
                <th key={name} className="px-3 py-3">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {uniqueHistory.map((entry) => {
                const itemCount = history.filter((line) => line.receiptReference === entry.receiptReference).length;
                return <tr key={entry.receiptReference}>
                  <td className="px-3 py-3 font-bold">{entry.receiptReference}</td>
                  <td className="px-3 py-3"><PortalBadge tone={entry.receiptMethod === 'manual' ? 'blue' : 'amber'}>{entry.receiptMethod === 'manual' ? 'Manual' : 'Procurement'}</PortalBadge></td>
                  <td className="px-3 py-3">{entry.source}</td>
                  <td className="px-3 py-3">{dateTimeLabel(entry.receivedAt)}</td>
                  <td className="px-3 py-3">{itemCount} item line(s)</td>
                  <td className="px-3 py-3">{entry.receivedBy || '—'}</td>
                  <td className="px-3 py-3"><button type="button" onClick={() => openHistoryDetail(entry.receiptReference)}
                    className={secondaryButtonClass()}><Eye size={13} />Details</button></td>
                </tr>;
              })}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    {historyDetail && <Modal title={`Stock In receipt · ${historyDetail.receipt?.receiptReference}`} size="xl" onClose={() => setHistoryDetail(null)}>
      <div className="space-y-3 text-xs text-black">
        <p><strong>Source:</strong> {historyDetail.receipt?.source} · <strong>Received:</strong> {dateTimeLabel(historyDetail.receipt?.receivedAt)}</p>
        <p><strong>Receiving department:</strong> {historyDetail.receipt?.receivingDepartment || '—'} · <strong>Receiving location:</strong> {historyDetail.receipt?.deliveryLocation || '—'} · <strong>Recorded by:</strong> {historyDetail.receipt?.receivedBy || '—'}</p>
        {historyDetail.receipt?.remarks && <p><strong>Remarks:</strong> {historyDetail.receipt.remarks}</p>}
        <TableScroll minWidth={700}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Category', 'Quantity', 'Unit', 'Department', 'Storage location', 'Remarks'].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {(historyDetail.items || []).map((line) => <tr key={`${line.itemId}-${line.quantity}`}>
                <td className="px-2 py-2 font-bold">{line.itemName}</td>
                <td className="px-2 py-2">{line.category || '—'}</td>
                <td className="px-2 py-2">{number(line.quantity)}</td>
                <td className="px-2 py-2">{line.unit || 'unit'}</td>
                <td className="px-2 py-2">{line.department}</td>
                <td className="px-2 py-2">{line.storageLocation || '—'}</td>
                <td className="px-2 py-2">{line.itemDescription || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </Modal>}

    {receipt && <Modal title={`${receipt.all ? 'Receive all' : 'Receive individual items'} · ${receipt.reference}`} size="xl" onClose={() => setReceipt(null)}>
      <form onSubmit={submitReceipt} className="space-y-4 text-xs text-black">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">Receiving date
            <input type="date" required value={receipt.date} onChange={(event) => setReceipt({ ...receipt, date: event.target.value })} className="field" />
          </label>
          <label className="block font-bold">Receipt comments
            <input value={receipt.comments} onChange={(event) => setReceipt({ ...receipt, comments: event.target.value })} className="field" placeholder="Optional delivery note" />
          </label>
        </div>
        <TableScroll minWidth={1000}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Outstanding', 'Accepted', 'Damaged/rejected', 'Delivered', 'Condition', 'Storage location'].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {receipt.lines.map((line, index) => <tr key={`${line.itemId}-${index}`}>
                <td className="px-2 py-2 font-bold">{line.itemName}<span className="block text-[10px] font-normal">{line.sku}</span></td>
                <td className="px-2 py-2">{line.outstanding} {line.unit}</td>
                <td className="px-2 py-2"><input type="number" min="0" max={line.outstanding} required disabled={receipt.all}
                  value={line.acceptedQuantity} onChange={(event) => setReceipt({
                    ...receipt,
                    lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, acceptedQuantity: event.target.value } : item)
                  })} className="field h-9 w-24" /></td>
                <td className="px-2 py-2"><input type="number" min="0" max={line.outstanding} required disabled={receipt.all}
                  value={line.rejectedQuantity} onChange={(event) => setReceipt({
                    ...receipt,
                    lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, rejectedQuantity: event.target.value } : item)
                  })} className="field h-9 w-24" /></td>
                <td className="px-2 py-2 font-bold">{number(line.acceptedQuantity) + number(line.rejectedQuantity)}</td>
                <td className="px-2 py-2"><select disabled={receipt.all} value={line.condition}
                  onChange={(event) => setReceipt({
                    ...receipt,
                    lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, condition: event.target.value } : item)
                  })} className="field h-9 w-36">
                  <option value="">Select condition</option>
                  <option value="Good">Good</option>
                  <option value="Damaged/rejected">Damaged/rejected</option>
                  <option value="Partial">Partial</option>
                </select></td>
                <td className="px-2 py-2"><input disabled={receipt.all} value={line.storageLocation}
                  onChange={(event) => setReceipt({
                    ...receipt,
                    lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, storageLocation: event.target.value } : item)
                  })} className="field h-9 w-40" /></td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
        <p className="flex items-center gap-2 rounded-lg border border-brand bg-white p-3"><CalendarDays size={14} />Acknowledgement does not change stock. Only accepted quantities in this confirmed physical receipt increase stock; damaged/rejected quantities are recorded separately.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondaryButtonClass()} onClick={() => setReceipt(null)}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}><Truck size={14} />{busy ? 'Saving receipt…' : 'Save goods receipt'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
