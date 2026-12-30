import { useCallback, useEffect, useState } from 'react';
import ViewButton from '../ui/ViewButton.jsx';
import Modal from '../ui/Modal.jsx';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, LoadingState, PortalBadge, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateTimeLabel } from '../../utils/format.js';
import { statusTone } from '../../utils/status.js';

export default function SupervisorStockRequests({ portalApi, initial = null, query = {}, navigate }) {
  const [requests, setRequests] = useState(initial || []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState(null);
  const [clarification, setClarification] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await portalApi.getSupervisorStockRequests();
      setRequests(response.requests || []);
    } catch (exception) {
      setError(exception.message || 'Stock requests could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => {
    if (!initial) load();
  }, [initial, load]);

  useEffect(() => {
    const requestId = Number(query.request);
    if (requestId && requests.length) {
      setDetail(requests.find((request) => Number(request.id) === requestId) || null);
    }
  }, [query.request, requests]);

  async function submitClarification(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await portalApi.respondToStockClarification(clarification.id, {
        response: clarification.response
      });
      setNotice(result.message || 'Clarification response sent.');
      setClarification(null);
      await load();
    } catch (exception) {
      setError(exception.message || 'The clarification response could not be sent.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-extrabold">My Stock Requests</h1>
        <p className="mt-1 text-xs text-black">Track Stock Keeper decisions and confirmed physical issues.</p>
      </div>
      <button type="button" onClick={() => navigate?.('Stock Overview')} className={secondaryButtonClass()}>
        Back to Available Department Stock
      </button>
    </div>
    {notice && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-black">{notice}</p>}
    <ErrorState message={error} onRetry={load} />
    <PageCard title="My Stock Requests" description={`${requests.length} request${requests.length === 1 ? '' : 's'}`}>
      {loading ? <LoadingState label="Loading stock requests…" /> : !requests.length ?
        <EmptyState title="No stock requests" description="Requests sent to an assigned Stock Keeper will appear here." /> :
        <TableScroll minWidth={1050}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Reference', 'Item', 'Requested', 'Accepted', 'Issued', 'Destination', 'Submitted', 'Stock Keeper', 'Status', 'Actions'].map((heading) =>
                <th key={heading} className="whitespace-nowrap px-3 py-3">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {requests.map((request) => <tr key={request.id} className="hover:bg-white">
                <td className="px-3 py-3 font-bold">{request.reference}</td>
                <td className="px-3 py-3">{request.lines.map((line) => <span key={line.storeRequestItemId} className="block">
                  {line.itemName} · {line.sku || '—'} · {line.subStockName || 'Sub-Stock'}
                </span>)}</td>
                <td className="px-3 py-3">{request.requestedQuantity}</td>
                <td className="px-3 py-3">{request.acceptedQuantity}</td>
                <td className="px-3 py-3">{request.issuedQuantity}</td>
                <td className="px-3 py-3">{request.destination}</td>
                <td className="px-3 py-3">{dateTimeLabel(request.submittedAt) || '—'}</td>
                <td className="px-3 py-3">{request.stockkeeperName || 'Awaiting review'}</td>
                <td className="px-3 py-3"><PortalBadge tone={statusTone(request.status)}>{request.status}</PortalBadge></td>
                <td className="px-3 py-3">
                  <div className="flex flex-wrap gap-1">
                    <ViewButton onClick={() => setDetail(request)} />
                    {request.status === 'Returned for Clarification' && <button type="button" className={primaryButtonClass()}
                      onClick={() => setClarification({ id: request.id, reference: request.reference, response: '' })}>
                      Respond
                    </button>}
                  </div>
                </td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    {detail && <Modal title={`Stock request history · ${detail.reference}`} size="xl" onClose={() => setDetail(null)}>
      <div className="space-y-4 text-xs text-black">
        <div className="grid gap-3 sm:grid-cols-2">
          <p><strong>Status:</strong> <PortalBadge tone={statusTone(detail.status)}>{detail.status}</PortalBadge></p>
          <p><strong>Submitted:</strong> {dateTimeLabel(detail.submittedAt) || '—'}</p>
          <p><strong>Destination:</strong> {detail.destination}</p>
          <p><strong>Stock Keeper:</strong> {detail.stockkeeperName || 'Awaiting review'}</p>
          <p><strong>Purpose:</strong> {detail.purpose}</p>
          <p><strong>Remarks:</strong> {detail.requestComments || '—'}</p>
        </div>
        {detail.stockkeeperComments && <p className="rounded-lg border border-subtle bg-white p-3"><strong>Stock Keeper comments:</strong> {detail.stockkeeperComments}</p>}
        {detail.rejectionReason && <p className="rounded-lg border border-red-200 bg-red-50 p-3"><strong>Rejection reason:</strong> {detail.rejectionReason}</p>}
        {detail.requesterResponse && <p className="rounded-lg border border-subtle bg-white p-3"><strong>Your clarification response:</strong> {detail.requesterResponse}</p>}
        <TableScroll minWidth={620}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Sub-Stock', 'Requested', 'Accepted', 'Issued', 'Current balance'].map((heading) =>
                <th key={heading} className="px-3 py-2">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {detail.lines.map((line) => <tr key={line.storeRequestItemId}>
                <td className="px-3 py-2 font-bold">{line.itemName} ({line.sku || '—'})</td>
                <td className="px-3 py-2">{line.subStockName || '—'}</td>
                <td className="px-3 py-2">{line.requestedQuantity} {line.unit}</td>
                <td className="px-3 py-2">{line.acceptedQuantity} {line.unit}</td>
                <td className="px-3 py-2">{line.issuedQuantity} {line.unit}</td>
                <td className="px-3 py-2">{line.availableBalance} {line.unit}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
        <div>
          <h3 className="mb-2 font-bold">History</h3>
          {detail.history?.length ? <ol className="space-y-2">
            {detail.history.map((entry) => <li key={entry.id} className="rounded-lg border border-subtle bg-white p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{entry.action.replaceAll('_', ' ')}</strong>
                <span>{dateTimeLabel(entry.createdAt)} · {entry.actor || 'System'}</span>
              </div>
              {entry.details?.comments && <p className="mt-1">Comment: {entry.details.comments}</p>}
              {entry.details?.reason && <p className="mt-1">Reason: {entry.details.reason}</p>}
              {entry.details?.response && <p className="mt-1">Response: {entry.details.response}</p>}
              {entry.details?.referenceNo && <p className="mt-1">Stock Out: {entry.details.referenceNo}</p>}
            </li>)}
          </ol> : <p>No request history yet.</p>}
        </div>
      </div>
    </Modal>}

    {clarification && <Modal title={`Respond to clarification · ${clarification.reference}`} size="md" onClose={() => setClarification(null)}>
      <form onSubmit={submitClarification} className="space-y-3 text-xs text-black">
        <label className="block font-bold">Response to Stock Keeper
          <textarea required rows="4" maxLength={2000} value={clarification.response}
            onChange={(event) => setClarification({ ...clarification, response: event.target.value })} className="field mt-1 h-auto py-2" />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setClarification(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}>{busy ? 'Sending…' : 'Send response'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
