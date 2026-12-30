import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, HelpCircle, RefreshCw, Search, XCircle } from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, FilterBar, FilterField, LoadingState, PortalBadge, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel } from '../../utils/format.js';
import { statusTone } from '../../utils/status.js';

const transactionKey = () => globalThis.crypto?.randomUUID?.()
  || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function initialLineState() {
  return { selected: false, acceptedQuantity: '0', rejectedQuantity: '0' };
}

export default function StockKeeperPendingGrns({ portalApi, initial = null, query = {} }) {
  const [receipts, setReceipts] = useState(Array.isArray(initial) ? initial : []);
  const [loading, setLoading] = useState(!Array.isArray(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [comments, setComments] = useState('');
  const [lineStates, setLineStates] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await portalApi.getPendingGrns();
      setReceipts(response.receipts || []);
    } catch (exception) {
      setError(exception.message || 'Pending Good Received Notes could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { void load(); }, [load]);

  const visibleReceipts = useMemo(() => {
    const term = search.trim().toLowerCase();
    const requestedId = Number(query.grn) || 0;
    return [...receipts]
      .filter((receipt) => !term || [
        receipt.reference, receipt.purchaseOrder, receipt.suppliedBy, receipt.receivingDepartment,
        ...(receipt.lines || []).flatMap((line) => [line.itemName, line.subStockName, line.subDepartmentName])
      ].some((value) => String(value || '').toLowerCase().includes(term)))
      .sort((left, right) => Number(right.id === requestedId) - Number(left.id === requestedId));
  }, [query.grn, receipts, search]);

  function lineState(lineId) {
    return lineStates[lineId] || initialLineState();
  }

  function updateLine(lineId, patch) {
    setLineStates((current) => ({
      ...current,
      [lineId]: { ...initialLineState(), ...current[lineId], ...patch }
    }));
  }

  async function submit(receipt, action) {
    const lines = (receipt.lines || [])
      .filter((line) => lineState(line.lineId).selected)
      .map((line) => ({
        lineId: line.lineId,
        acceptedQuantity: action === 'accept' ? Number(lineState(line.lineId).acceptedQuantity) || 0 : 0,
        rejectedQuantity: action === 'accept' ? Number(lineState(line.lineId).rejectedQuantity) || 0 : 0
      }));
    if (!lines.length) {
      setError('Select at least one line from this GRN.');
      return;
    }
    if (action === 'accept' && lines.some((line) => line.acceptedQuantity + line.rejectedQuantity < 1)) {
      setError('Enter an accepted or rejected quantity for every selected line.');
      return;
    }
    if (action !== 'accept' && !comments.trim()) {
      setError(action === 'reject'
        ? 'Add a reason before rejecting selected GRN lines.'
        : 'Add the information needed before requesting clarification.');
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await portalApi.decidePendingGrn(receipt.id, {
        action,
        date,
        comments: comments.trim(),
        idempotencyKey: transactionKey(),
        lines
      });
      setNotice(result.message || `${receipt.reference} decision recorded.`);
      setComments('');
      setLineStates({});
      await load();
    } catch (exception) {
      setError(exception.message || 'The GRN decision could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    {notice && <p role="status" className="rounded-lg border border-brand bg-hover px-4 py-3 text-center text-xs font-semibold text-black">
      {notice}
    </p>}
    <ErrorState message={error} onRetry={load} />
    <PageCard
      title="Pending Good Received Notes"
      description="Only signed GRNs routed to your assigned Sub-Stocks appear here. Stock balances change only after a physical receipt is accepted."
      action={<button type="button" onClick={() => { void load(); }} className={secondaryButtonClass()}>
        <RefreshCw size={13} />Refresh
      </button>}
    >
      <FilterBar>
        <FilterField label="Search" className="w-full sm:w-72">
          <span className="relative block">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
            <input value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="GRN, item, supplier, or Sub-Stock" className="field pl-9" />
          </span>
        </FilterField>
        <FilterField label="Physical receipt date" className="w-full sm:w-48">
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="field" />
        </FilterField>
      </FilterBar>

      {loading && !receipts.length ? <LoadingState label="Loading pending GRNs…" />
        : !visibleReceipts.length
          ? <EmptyState title={receipts.length ? 'No matching GRNs' : 'No pending GRNs'}
            description={receipts.length
              ? 'Change the search term to find another assigned receipt.'
              : 'Procurement sends a GRN here after the Reviewer and Procurement signatures are complete.'} />
          : <div className="space-y-4 p-4">
            {visibleReceipts.map((receipt) => <article key={receipt.id} className="overflow-hidden rounded-xl border border-brand bg-white">
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-subtle bg-white px-4 py-4">
                <div>
                  <h2 className="text-sm font-extrabold text-black">{receipt.reference}</h2>
                  <p className="mt-1 text-xs text-black">
                    {receipt.purchaseOrder || 'Purchase order not recorded'}
                    {receipt.suppliedBy ? ` · ${receipt.suppliedBy}` : ''}
                  </p>
                  <p className="mt-1 text-[11px] text-black">
                    {receipt.receivingDepartment || 'Department not recorded'}
                    {receipt.grnDate ? ` · Supplier GRN dated ${dateLabel(receipt.grnDate)}` : ''}
                  </p>
                </div>
                <PortalBadge tone="amber">Awaiting physical receipt</PortalBadge>
              </header>

              <TableScroll minWidth={900}>
                <table className="w-full text-left text-xs">
                  <thead className="bg-white text-[10px] uppercase text-black">
                    <tr>{['Select', 'Item', 'Assigned Sub-Stock', 'GRN quantity', 'Accepted', 'Rejected / damaged', 'Remaining', 'Status'].map((label) =>
                      <th key={label} className="whitespace-nowrap px-3 py-3">{label}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {(receipt.lines || []).map((line) => {
                      const state = lineState(line.lineId);
                      return <tr key={line.lineId} className="align-top">
                        <td className="px-3 py-3">
                          <input type="checkbox" checked={state.selected}
                            onChange={(event) => updateLine(line.lineId, { selected: event.target.checked })}
                            aria-label={`Select ${line.itemName}`} />
                        </td>
                        <td className="px-3 py-3">
                          <p className="font-bold">{line.itemName}</p>
                          <p className="mt-1 text-[10px]">{line.itemCode || 'No item code'} · {line.unit}</p>
                        </td>
                        <td className="px-3 py-3">
                          <p className="font-semibold">{line.subStockName}</p>
                          <p className="mt-1 text-[10px]">{[line.departmentName, line.subDepartmentName].filter(Boolean).join(' · ')}</p>
                        </td>
                        <td className="px-3 py-3 tabular-nums">{line.reportedQuantity} {line.unit}</td>
                        <td className="px-3 py-3">
                          <input type="number" min="0" max={line.remainingQuantity} step="1"
                            value={state.acceptedQuantity}
                            onChange={(event) => updateLine(line.lineId, { acceptedQuantity: event.target.value })}
                            aria-label={`Accepted quantity for ${line.itemName}`} className="field w-24" />
                        </td>
                        <td className="px-3 py-3">
                          <input type="number" min="0" max={line.remainingQuantity} step="1"
                            value={state.rejectedQuantity}
                            onChange={(event) => updateLine(line.lineId, { rejectedQuantity: event.target.value })}
                            aria-label={`Rejected quantity for ${line.itemName}`} className="field w-24" />
                        </td>
                        <td className="px-3 py-3 tabular-nums">
                          {line.remainingQuantity} {line.unit}
                          {line.deliveredQuantity > 0 && <p className="mt-1 text-[10px]">Previously delivered: {line.deliveredQuantity}</p>}
                        </td>
                        <td className="px-3 py-3">
                          <PortalBadge tone={statusTone(line.status)}>{line.status}</PortalBadge>
                        </td>
                      </tr>;
                    })}
                  </tbody>
                </table>
              </TableScroll>

              <div className="grid gap-3 border-t border-subtle px-4 py-4 md:grid-cols-[1fr_auto] md:items-end">
                <label className="block">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-black">Comments / discrepancy details</span>
                  <textarea value={comments} onChange={(event) => setComments(event.target.value)}
                    maxLength={1000} rows={2} className="field mt-1 w-full resize-y"
                    placeholder="Optional for acceptance; required for rejection or clarification." />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => submit(receipt, 'accept')}
                    className={primaryButtonClass()}>
                    <CheckCircle2 size={13} />Accept physical quantities
                  </button>
                  <button type="button" disabled={busy} onClick={() => submit(receipt, 'reject')}
                    className={secondaryButtonClass()}>
                    <XCircle size={13} />Reject selected
                  </button>
                  <button type="button" disabled={busy} onClick={() => submit(receipt, 'clarification')}
                    className={secondaryButtonClass()}>
                    <HelpCircle size={13} />Request clarification
                  </button>
                </div>
              </div>
            </article>)}
          </div>}
    </PageCard>
  </div>;
}
