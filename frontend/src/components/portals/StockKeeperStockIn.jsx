import ViewButton from '../ui/ViewButton.jsx';
import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, FileText, PackagePlus, Plus, RefreshCw, Search, Trash2, Truck } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, LoadingState, PortalBadge, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { statusTone } from '../../utils/status.js';
import ReportToolbar from '../ui/ReportToolbar.jsx';
import RecordDocument, { buildRecordDocument } from '../documents/RecordDocument.jsx';
import {
  DocumentFooter, DocumentHeader, DocumentInfo, DocumentSection, DocumentSheet, DocumentTitle
} from '../documents/DocumentTemplate.jsx';

const transactionKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const number = (value) => Number(value) || 0;
const receiptMethodLabel = (method) => method === 'manual'
  ? 'Manual'
  : method === 'supplier_grn' ? 'Supplier GRN' : 'Procurement';
const stockInReport = {
  exportKey: 'stockkeeperStockIn',
  title: 'Stock In history',
  fields: [{ key: 'movement', label: 'Transaction date' }],
  defaultField: 'movement'
};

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
        subStockName: line.subStockName || '',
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
        itemId: line.itemId ? Number(line.itemId) : null,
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
                <td className="px-3 py-3"><PortalBadge tone={statusTone(delivery.status)}>{delivery.status}</PortalBadge></td>
                <td className="px-3 py-3"><div className="flex flex-wrap gap-1.5">
                  <ViewButton onClick={() => openDetail(delivery.id)} />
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
      {!detailLoading && <DocumentSheet label={`Expected delivery ${selected.reference}`}>
        <DocumentHeader meta={[selected.reference, selected.status, selected.expectedDate ? dateLabel(selected.expectedDate) : '']} />
        <DocumentTitle subtitle={selected.supplier}>EXPECTED DELIVERY</DocumentTitle>

        <DocumentInfo>
          <div className="official-field"><span className="official-label">Supplier</span><span className="official-value">{selected.supplier || '—'}</span></div>
          <div className="official-field"><span className="official-label">Supplier contact</span><span className="official-value">{selected.supplierContactName || selected.supplierContact || '—'}</span></div>
          <div className="official-field"><span className="official-label">Supplier email / phone</span><span className="official-value">{selected.supplierEmail || '—'}{selected.supplierPhone ? ` · ${selected.supplierPhone}` : ''}</span></div>
          <div className="official-field"><span className="official-label">Expected date</span><span className="official-value">{dateLabel(selected.expectedDate) || 'To be confirmed'}</span></div>
          <div className="official-field"><span className="official-label">Procurement officer</span><span className="official-value">{selected.procurementOfficer || '—'}</span></div>
          <div className="official-field"><span className="official-label">Delivery location / store</span><span className="official-value">{selected.deliveryLocation || 'Not recorded'}</span></div>
          <div className="official-field official-field-wide"><span className="official-label">Supplier address</span><span className="official-value">{selected.supplierAddress || '—'}</span></div>
        </DocumentInfo>

        <DocumentSection title="Delivery information">
          <p>{selected.deliveryInformation || '—'}</p>
          {selected.procurementRemarks && <p className="mt-2"><strong>Procurement remarks:</strong> {selected.procurementRemarks}</p>}
        </DocumentSection>

        <DocumentSection title="Ordered items">
          <TableScroll minWidth={760}>
            <table className="official-table">
              <thead>
                <tr>{['Item', 'Code', 'Expected', 'Received', 'Damaged', 'Outstanding', 'Unit'].map((name) => <th key={name}>{name}</th>)}</tr>
              </thead>
              <tbody>
                {(selected.items || []).map((line) => <tr key={line.purchaseOrderItemId}>
                  <td className="font-bold">{line.itemName}</td>
                  <td>{line.itemCode || '—'}</td>
                  <td>{number(line.expectedQuantity)}</td>
                  <td>{number(line.receivedQuantity)}</td>
                  <td>{number(line.damagedQuantity)}</td>
                  <td>{number(line.outstandingQuantity)}</td>
                  <td>{line.unit}</td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>
        </DocumentSection>

        <DocumentSection title="Attached documents">
          {(selected.documents || []).length
            ? <ul>{selected.documents.map((document) => <li key={document.id}>{document.fileName}</li>)}</ul>
            : <p>No documents attached to the originating requisition.</p>}
        </DocumentSection>

        <DocumentFooter reference={selected.reference} note="Expected delivery" />

        <div className="no-print mt-4 flex flex-wrap justify-end gap-2">
          {number(selected.items.reduce((sum, line) => sum + number(line.outstandingQuantity), 0)) > 0 && <>
            <button type="button" className={primaryButtonClass()} onClick={() => openReceipt(selected, true)}><CheckCircle2 size={14} />Receive All Items</button>
            <button type="button" className={secondaryButtonClass()} onClick={() => openReceipt(selected, false)}><PackagePlus size={14} />Receive Individual Items</button>
          </>}
        </div>
      </DocumentSheet>}
    </Modal>}

    {manualReceipt && <Modal title="Manual Stock In" size="xl" onClose={() => setManualReceipt(null)}>
      <form onSubmit={submitManualReceipt} className="space-y-4 text-xs text-black">
        <DocumentSheet label={`Manual stock in ${manualReceipt.date}`}>
          <DocumentHeader meta={['Manual Stock In', dateLabel(manualReceipt.date)]} />
          <DocumentTitle subtitle={manualReceipt.source}>MANUAL STOCK IN</DocumentTitle>

          <DocumentInfo>
            <label className="official-field">
              <span className="official-label">Supplier / source</span>
              <input required maxLength={180} value={manualReceipt.source} onChange={(event) => setManualReceipt({ ...manualReceipt, source: event.target.value })}
                className="field" placeholder="Supplier or source" />
            </label>
            <label className="official-field">
              <span className="official-label">Receipt date</span>
              <input required type="date" value={manualReceipt.date} onChange={(event) => setManualReceipt({ ...manualReceipt, date: event.target.value })}
                className="field" />
            </label>
            <label className="official-field official-field-wide">
              <span className="official-label">Receipt remarks</span>
              <textarea maxLength={2000} value={manualReceipt.comments} onChange={(event) => setManualReceipt({ ...manualReceipt, comments: event.target.value })}
                className="field min-h-16" placeholder="Optional notes for this receipt" />
            </label>
          </DocumentInfo>

          <DocumentSection title="Items received">
            <TableScroll minWidth={760}>
              <table className="official-table">
                <thead>
                  <tr>{['Item', 'Available stock', 'Quantity received', 'Storage location', 'Line remarks', ''].map((name) => <th key={name}>{name}</th>)}</tr>
                </thead>
                <tbody>
                  {manualReceipt.lines.map((line, index) => {
                    const item = inventoryItems.find((candidate) => String(candidate.id) === String(line.itemId));
                    const selectedIds = manualReceipt.lines.filter((_, rowIndex) => rowIndex !== index).map((entry) => String(entry.itemId));
                    return <tr key={line.rowId}>
                      <td>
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
                      <td>{number(item?.balance)}</td>
                      <td><input required type="number" min="1" step="1" value={line.quantity}
                        onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                          rowIndex === index ? { ...entry, quantity: event.target.value } : entry) })}
                        className="field h-9 w-28" /></td>
                      <td><input maxLength={150} value={line.storageLocation || item?.storageLocation || ''}
                        onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                          rowIndex === index ? { ...entry, storageLocation: event.target.value } : entry) })}
                        className="field min-w-36" placeholder="Store / bin" /></td>
                      <td><input maxLength={1000} value={line.description}
                        onChange={(event) => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.map((entry, rowIndex) =>
                          rowIndex === index ? { ...entry, description: event.target.value } : entry) })}
                        className="field min-w-40" placeholder="Optional item note" /></td>
                      <td><button type="button" aria-label="Remove item" disabled={manualReceipt.lines.length === 1}
                        onClick={() => setManualReceipt({ ...manualReceipt, lines: manualReceipt.lines.filter((_, rowIndex) => rowIndex !== index) })}
                        className="no-print rounded border border-subtle p-2 disabled:opacity-40"><Trash2 size={13} /></button></td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </TableScroll>
          </DocumentSection>

          <DocumentFooter reference={manualReceipt.source || 'Manual receipt'} note="Stock in entry" />
        </DocumentSheet>
        <div className="no-print flex flex-wrap justify-between gap-2">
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
            <option value="supplier_grn">Supplier GRN</option>
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-1">
          <button type="button" onClick={() => loadHistory(historyFilters)} className={secondaryButtonClass()}>Apply filters</button>
          <ReportToolbar report={stockInReport} showDateFilter={false} reference="Stock In history" params={{
            ...historyFilters,
            receiptMethod: historyFilters.receiptMethod ? receiptMethodLabel(historyFilters.receiptMethod) : '',
            transactionType: 'Receipt'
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
                  <td className="px-3 py-3"><PortalBadge tone={entry.receiptMethod === 'manual' ? 'blue' : 'amber'}>{receiptMethodLabel(entry.receiptMethod)}</PortalBadge></td>
                  <td className="px-3 py-3">{entry.source}</td>
                  <td className="px-3 py-3">{dateTimeLabel(entry.receivedAt)}</td>
                  <td className="px-3 py-3">{itemCount} item line(s)</td>
                  <td className="px-3 py-3">{entry.receivedBy || '—'}</td>
                  <td className="px-3 py-3"><ViewButton onClick={() => openHistoryDetail(entry.receiptReference)}>View details</ViewButton></td>
                </tr>;
              })}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    {historyDetail && (() => {
      const receipt = historyDetail.receipt || {};
      const document = buildRecordDocument({
        type: 'stockIn',
        record: {
          reference: receipt.receiptReference,
          date: receipt.receivedAt,
          department: receipt.receivingDepartment,
          status: receipt.receiptMethod === 'manual' ? 'Manual receipt' : receiptMethodLabel(receipt.receiptMethod),
          receivedBy: receipt.receivedBy,
          items: historyDetail.items || []
        },
        extra: {
          subtitle: receipt.source,
          fields: [
            { label: 'Source', value: receipt.source },
            { label: 'Receiving location', value: receipt.deliveryLocation },
            { label: 'Recorded by', value: receipt.receivedBy },
            { label: 'Method', value: receipt.receiptMethod === 'manual' ? 'Manual Stock In' : receiptMethodLabel(receipt.receiptMethod) },
            { label: 'Remarks', value: receipt.remarks, wide: true }
          ],
          columns: [
            { key: 'number', label: '#', weight: 0.5, align: 'center', render: (_row, index) => index + 1 },
            {
              key: 'itemName', label: 'Item', weight: 2.2,
              render: (line) => <>
                <span className="official-strong">{line.itemName}</span>
                {line.itemDescription && <span className="official-subtext">{line.itemDescription}</span>}
              </>
            },
            { key: 'category', label: 'Category', weight: 1, render: (line) => line.category || '—' },
            { key: 'quantity', label: 'Quantity', weight: 0.7, align: 'center', render: (line) => number(line.quantity) },
            { key: 'unit', label: 'Unit', weight: 0.6, render: (line) => line.unit || 'unit' },
            { key: 'department', label: 'Department', weight: 1, render: (line) => line.department || '—' },
            { key: 'storageLocation', label: 'Storage location', weight: 1, render: (line) => line.storageLocation || '—' }
          ],
          notes: receipt.remarks,
          notesLabel: 'Receipt remarks',
          signatures: [
            { label: 'Received by', name: receipt.receivedBy, date: dateLabel(receipt.receivedAt) }
          ]
        }
      });
      return <Modal title={`Stock In receipt · ${receipt.receiptReference || ''}`} size="xl" onClose={() => setHistoryDetail(null)}>
        <RecordDocument document={document} />
      </Modal>;
    })()}

    {receipt && <Modal title={`${receipt.all ? 'Receive all' : 'Receive individual items'} · ${receipt.reference}`} size="xl" onClose={() => setReceipt(null)}>
      <form onSubmit={submitReceipt} className="space-y-4 text-xs text-black">
        <DocumentSheet label={`Goods receipt ${receipt.reference}`}>
          <DocumentHeader meta={[receipt.reference, receipt.supplier, dateLabel(receipt.date)]} />
          <DocumentTitle subtitle={receipt.supplier}>GOODS RECEIPT</DocumentTitle>

          <DocumentInfo>
            <label className="official-field">
              <span className="official-label">Receiving date</span>
              <input type="date" required value={receipt.date} onChange={(event) => setReceipt({ ...receipt, date: event.target.value })} className="field" />
            </label>
            <label className="official-field">
              <span className="official-label">Receipt comments</span>
              <input value={receipt.comments} onChange={(event) => setReceipt({ ...receipt, comments: event.target.value })} className="field" placeholder="Optional delivery note" />
            </label>
          </DocumentInfo>

          <DocumentSection title="Items received">
            <TableScroll minWidth={1000}>
              <table className="official-table">
                <thead>
                  <tr>{['Item', 'Sub-Stock item', 'Outstanding', 'Accepted', 'Damaged/rejected', 'Delivered', 'Condition', 'Storage location'].map((name) => <th key={name}>{name}</th>)}</tr>
                </thead>
                <tbody>
                  {receipt.lines.map((line, index) => <tr key={`${line.itemId}-${index}`}>
                    <td className="font-bold">{line.itemName}<span className="block text-[10px] font-normal">{line.sku}</span></td>
                    <td>{line.itemId
                      ? <span>{line.subStockName || 'Assigned Sub-Stock'}</span>
                      : <select required value={line.itemId || ''} onChange={(event) => {
                        const selectedItem = inventoryItems.find((item) => String(item.id) === event.target.value);
                        setReceipt({
                          ...receipt,
                          lines: receipt.lines.map((item, itemIndex) => itemIndex === index
                            ? { ...line, itemId: selectedItem?.id || '', sku: selectedItem?.sku || '—', subStockName: selectedItem?.subStockName || '' }
                            : item)
                        });
                      }} className="field min-w-48">
                        <option value="">Select assigned inventory item</option>
                        {inventoryItems.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku} · {item.subStockName}</option>)}
                      </select>}
                    </td>
                    <td>{line.outstanding} {line.unit}</td>
                    <td><input type="number" min="0" max={line.outstanding} required disabled={receipt.all}
                      value={line.acceptedQuantity} onChange={(event) => setReceipt({
                        ...receipt,
                        lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, acceptedQuantity: event.target.value } : item)
                      })} className="field h-9 w-24" /></td>
                    <td><input type="number" min="0" max={line.outstanding} required disabled={receipt.all}
                      value={line.rejectedQuantity} onChange={(event) => setReceipt({
                        ...receipt,
                        lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, rejectedQuantity: event.target.value } : item)
                      })} className="field h-9 w-24" /></td>
                    <td className="font-bold">{number(line.acceptedQuantity) + number(line.rejectedQuantity)}</td>
                    <td><select disabled={receipt.all} value={line.condition}
                      onChange={(event) => setReceipt({
                        ...receipt,
                        lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, condition: event.target.value } : item)
                      })} className="field h-9 w-36">
                      <option value="">Select condition</option>
                      <option value="Good">Good</option>
                      <option value="Damaged/rejected">Damaged/rejected</option>
                      <option value="Partial">Partial</option>
                    </select></td>
                    <td><input disabled={receipt.all} value={line.storageLocation}
                      onChange={(event) => setReceipt({
                        ...receipt,
                        lines: receipt.lines.map((item, itemIndex) => itemIndex === index ? { ...line, storageLocation: event.target.value } : item)
                      })} className="field h-9 w-40" /></td>
                  </tr>)}
                </tbody>
              </table>
            </TableScroll>
          </DocumentSection>

          <DocumentSection title="Acknowledgement">
            <p className="flex items-center gap-2"><CalendarDays size={14} />Acknowledgement does not change stock. Only accepted quantities in this confirmed physical receipt increase stock; damaged/rejected quantities are recorded separately.</p>
          </DocumentSection>

          <DocumentFooter reference={receipt.reference} note="Goods receipt" />
        </DocumentSheet>
        <div className="no-print flex flex-wrap justify-end gap-2">
          <button type="button" className={secondaryButtonClass()} onClick={() => setReceipt(null)}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}><Truck size={14} />{busy ? 'Saving receipt…' : 'Save goods receipt'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
