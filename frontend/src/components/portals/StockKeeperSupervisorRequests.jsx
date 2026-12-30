import ViewButton from '../ui/ViewButton.jsx';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft, CheckCircle2, ClipboardCheck, PackageCheck, RefreshCw, TriangleAlert, XCircle
} from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PageCard from '../ui/PageCard.jsx';
import StockKeeperRequesters from './StockKeeperRequesters.jsx';
import {
  AttachmentList, EmptyState, ErrorState, LoadingState, PortalBadge, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { downloadBinary } from '../../utils/attachments.js';
import { statusLabel, statusTone } from '../../utils/status.js';

const transactionKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// The register has one derived status per request. It is never written over the
// Supervisor's requisition status: the eight values come from the Stock Keeper
// decision, the physical issue history, and whether the request was opened.
function deriveGroupStatus(group) {
  const issued = group.lines.reduce((sum, line) => sum + Math.max(0, Number(line.issuedQuantity) || 0), 0);
  const remaining = group.lines.reduce((sum, line) => sum + Math.max(0, Number(line.remainingQuantity) || 0), 0);
  if (group.decision === 'Rejected') return 'Rejected by Stock Keeper';
  if (group.decision === 'Clarification') return 'Returned for Clarification';
  if (group.isDirect && group.decision === 'Accepted') {
    const requested = group.lines.reduce((sum, line) => sum + (Number(line.requestedQuantity) || 0), 0);
    const authorized = group.lines.reduce((sum, line) => sum + (Number(line.authorizedQuantity) || 0), 0);
    if (issued > 0) return remaining > 0 || authorized < requested ? 'Partially Fulfilled' : 'Completed';
    return authorized < requested ? 'Partially Accepted' : 'Accepted';
  }
  if (group.requisitionStatus === 'Returned to Supervisor') return 'Returned to Supervisor';
  if ((group.requestStatus === 'Issued' || remaining === 0) && issued > 0) return 'Fully Issued / Completed';
  if (issued > 0 && remaining > 0) return 'Partially Issued';
  if (group.verificationOutcome === 'Clarification Requested' && !group.verificationSupervisorResponse) {
    return 'Clarification Requested';
  }
  if (group.decision === 'Accepted') return 'Accepted by Stock Keeper';
  if (group.verificationOutcome === 'Not Available') return 'Not Available';
  if (group.decision === 'Pending') return 'Forwarded to Stock Keeper';
  return group.decision;
}

function groupRequests(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const id = Number(row.requestId);
    if (!groups.has(id)) {
      groups.set(id, {
        requestId: id,
        reference: row.requisitionDisplayReference || '—',
        storeReference: row.reference,
        requester: row.requester,
        department: row.department,
        submittedAt: row.submittedAt,
        forwardedAt: row.forwardedAt,
        routedAt: row.routedAt,
        supervisorName: row.supervisorName,
        supervisorComments: row.supervisorComments,
        requisitionStatus: row.requisitionStatus,
        requestStatus: row.requestStatus,
        isDirect: row.requisitionId == null,
        decision: row.stockkeeperDecision || 'Pending',
        verificationOutcome: row.verificationOutcome || '',
        verificationSupervisorResponse: row.verificationSupervisorResponse || '',
        isNew: Boolean(row.isNew),
        decisionAt: row.decisionAt,
        comments: row.stockkeeperComments,
        rejectionReason: row.rejectionReason,
        decidedBy: row.stockkeeperName,
        issuedAt: row.issuedAt,
        lines: []
      });
    }
    groups.get(id).lines.push(row);
  }
  const result = [...groups.values()];
  for (const group of result) group.status = deriveGroupStatus(group);
  return result.sort((a, b) => String(b.routedAt || '').localeCompare(String(a.routedAt || '')));
}

export default function StockKeeperSupervisorRequests({ portalApi, query = {}, initial = null, user = {} }) {
  const [tab, setTab] = useState('requests');
  const [requests, setRequests] = useState(initial || []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [decision, setDecision] = useState(null);
  const [issue, setIssue] = useState(null);
  const [shortage, setShortage] = useState(null);
  const [verification, setVerification] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await portalApi.getRoutedRequests();
      setRequests(response.requests || []);
    } catch (exception) {
      setError(exception.message || 'Supervisor requests could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { if (!initial || tab === 'requests') load(); }, [initial, load, tab]);

  const loadDetail = useCallback(async (id) => {
    setDetailLoading(true);
    try {
      const response = await portalApi.getRoutedRequest(id);
      setDetail(response);
      // Opening a new request moves it from New Request to Pending Stock Keeper
      // Review. The backend records the view time in the same database row.
      setRequests((current) => current.map((row) => Number(row.requestId) === Number(id)
        ? { ...row, isNew: false, status: row.stockkeeperDecision === 'Pending' ? 'Pending Stock Keeper Review' : row.status }
        : row));
    } catch (exception) {
      setError(exception.message || 'The complete request could not be loaded.');
    } finally {
      setDetailLoading(false);
    }
  }, [portalApi]);

  useEffect(() => {
    const requestedId = Number(query.request);
    if (!requestedId) return undefined;
    let active = true;
    (async () => {
      try {
        const response = await portalApi.getRoutedRequests();
        if (!active) return;
        const rows = response.requests || [];
        setRequests(rows);
        const match = rows.find((row) => Number(row.requestId) === requestedId)
          || rows.find((row) => Number(row.requisitionId) === requestedId);
        await loadDetail(match ? Number(match.requestId) : requestedId);
      } catch (exception) {
        if (active) await loadDetail(requestedId);
      }
    })();
    return () => { active = false; };
  }, [query.request, portalApi, loadDetail]);

  const groups = useMemo(() => groupRequests(requests), [requests]);

  function openDecision(group, next) {
    setNotice('');
    setDecision({
      requestId: group.requestId,
      reference: group.reference,
      decision: next,
      direct: group.isDirect,
      lines: group.isDirect ? group.lines.map((line) => ({
        storeRequestItemId: line.storeRequestItemId,
        itemName: line.itemName,
        unit: line.unit || 'unit',
        requested: Number(line.requestedQuantity) || 0,
        available: Number(line.availableForAuthorization ?? line.availableBalance) || 0,
        acceptedQuantity: String(Math.min(
          Number(line.requestedQuantity) || 0,
          Number(line.availableForAuthorization ?? line.availableBalance) || 0
        ))
      })) : [],
      comments: '',
      reason: ''
    });
  }

  function openIssue(group) {
    setNotice('');
    setIssue({
      requestId: group.requestId,
      reference: group.reference,
      date: new Date().toISOString().slice(0, 10),
      receivedBy: group.requester || '',
      comments: '',
      key: transactionKey(),
      lines: group.lines.map((line) => ({
        storeRequestItemId: line.storeRequestItemId,
        itemName: line.itemName,
        unit: line.unit || 'unit',
        outstanding: Number(line.remainingQuantity) || 0,
        available: Number(line.availableBalance) || 0,
        quantity: String(Math.min(Number(line.remainingQuantity) || 0, Number(line.availableBalance) || 0)),
        remarks: ''
      }))
    });
  }

  function openShortage(line, group) {
    const outstanding = Number(line.remainingQuantity) || 0;
    const available = Math.min(outstanding, Number(line.availableBalance) || 0);
    setShortage({
      requestId: Number(line.requestId || group.requestId),
      storeRequestItemId: line.storeRequestItemId,
      reference: group.reference,
      itemName: line.itemName,
      unit: line.unit,
      outstanding,
      availableQuantity: String(available),
      unavailableQuantity: String(outstanding - available),
      reason: ''
    });
  }

  function openVerification(group) {
    setNotice('');
    const lines = group.lines.map((line) => {
      const requested = Number(line.requestedQuantity) || 0;
      const available = Number(line.availableBalance) || 0;
      return {
        storeRequestItemId: line.storeRequestItemId,
        itemName: line.itemName,
        unit: line.unit || 'unit',
        requested,
        availableQuantity: String(available),
        suppliedQuantity: String(Math.min(requested, available)),
        stockLocation: '',
        comments: ''
      };
    });
    const anySupplied = lines.some((line) => Number(line.suppliedQuantity) > 0);
    const allFullySupplied = lines.every((line) => Number(line.suppliedQuantity) >= line.requested);
    setVerification({
      requestId: group.requestId,
      reference: group.reference,
      outcome: allFullySupplied ? 'Fully Available' : anySupplied ? 'Partially Available' : 'Not Available',
      comments: '',
      key: transactionKey(),
      lines
    });
  }

  async function submitDecision(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await portalApi.decideStockRequest(decision.requestId, {
        decision: decision.decision,
        comments: decision.comments,
        reason: decision.reason,
        lines: decision.direct && decision.decision === 'Accepted'
          ? decision.lines.map((line) => ({
            storeRequestItemId: line.storeRequestItemId,
            acceptedQuantity: Number(line.acceptedQuantity)
          }))
          : undefined
      });
      setNotice(result.message || `${decision.decision} request ${decision.reference}.`);
      setDecision(null);
      await load();
    } catch (exception) {
      setError(exception.message || 'The decision could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function submitIssue(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const selectedLines = issue.lines.filter((line) => Number(line.quantity) > 0);
      if (!selectedLines.length) {
        setError('Enter a quantity to issue for at least one item.');
        return;
      }
      const unissued = issue.lines.some((line) => Number(line.quantity) < line.outstanding);
      if (unissued && !issue.comments.trim()) {
        setError('Add a reason for any requested quantities that remain unissued.');
        return;
      }
      const result = await portalApi.issueRequest(issue.requestId, {
        idempotencyKey: issue.key,
        date: issue.date,
        receivedBy: issue.receivedBy,
        comments: issue.comments,
        lines: selectedLines.map((line) => ({
          storeRequestItemId: line.storeRequestItemId,
          quantity: Number(line.quantity),
          remarks: line.remarks
        }))
      });
      setNotice(`${result.referenceNo || 'Stock-out'} saved. ${result.total || 0} unit(s) issued. ${result.message || ''}`);
      setIssue(null);
      await load();
    } catch (exception) {
      setError(exception.message || 'The stock issue could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function submitShortage(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await portalApi.reportStockShortage(shortage.requestId, {
        storeRequestItemId: shortage.storeRequestItemId,
        availableQuantity: Number(shortage.availableQuantity),
        unavailableQuantity: Number(shortage.unavailableQuantity),
        reason: shortage.reason
      });
      setNotice(`Shortage for ${shortage.itemName} returned to the Supervisor.`);
      setShortage(null);
      await load();
    } catch (exception) {
      setError(exception.message || 'The shortage could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function submitVerification(event) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await portalApi.submitStockVerification(verification.requestId, {
        outcome: verification.outcome,
        comments: verification.comments,
        items: verification.lines.map((line) => ({
          storeRequestItemId: line.storeRequestItemId,
          availableQuantity: Number(line.availableQuantity),
          suppliedQuantity: Number(line.suppliedQuantity),
          unit: line.unit,
          stockLocation: line.stockLocation,
          comments: line.comments
        }))
      });
      setNotice(result.message || `Stock verification saved for ${verification.reference}.`);
      setVerification(null);
      await load();
    } catch (exception) {
      setError(exception.message || 'The stock verification could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="mb-4 flex flex-wrap justify-end gap-2">
      <button type="button" className={tab === 'requests' ? primaryButtonClass() : secondaryButtonClass()} onClick={() => setTab('requests')}>Requests</button>
      <button type="button" className={tab === 'requesters' ? primaryButtonClass() : secondaryButtonClass()} onClick={() => setTab('requesters')}>List of Requesters</button>
      <button type="button" onClick={load} className={secondaryButtonClass()}><RefreshCw size={13} />Refresh</button>
    </div>

    {notice && <p role="status" className="no-print mb-4 rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
    <ErrorState message={error} onRetry={load} />

    {tab === 'requesters' ? <StockKeeperRequesters portalApi={portalApi} user={user} /> : <>
      <PageCard title="Supervisor request register" description={`${groups.length} routed request${groups.length === 1 ? '' : 's'}`}>
        {loading ? <LoadingState label="Loading Supervisor requests…" /> : !groups.length ?
          <EmptyState title="No Supervisor requests" description="Requests routed by Department Supervisors will appear here. Requests sent only to Procurement are intentionally excluded." /> :
          <TableScroll minWidth={1600}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>
                  {['Request Reference', 'Requester', 'Department', 'Request Date', 'Date Forwarded', 'Items', 'Quantities', 'Available Stock', 'Supervisor', 'Comments', 'Status', 'Actions'].map((heading) =>
                    <th key={heading} className="whitespace-nowrap px-3 py-3">{heading}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y">
                {groups.map((group) => <tr key={group.requestId}>
                  <td className="px-3 py-3 font-bold">{group.reference}<span className="mt-1 block text-[10px] font-normal">{group.storeReference}</span></td>
                  <td className="px-3 py-3">{group.requester || '—'}</td>
                  <td className="px-3 py-3">{group.department || '—'}</td>
                  <td className="px-3 py-3">{dateLabel(group.submittedAt) || '—'}</td>
                  <td className="px-3 py-3">{dateTimeLabel(group.forwardedAt || group.routedAt) || '—'}
                    {!group.forwardedAt && group.routedAt && <span className="mt-1 block text-[10px]">Routed to Stock Keeper</span>}
                  </td>
                  <td className="px-3 py-3">
                    {group.lines.map((line) => <span key={line.storeRequestItemId} className="block">
                      {line.itemName || 'Requested item'}{line.sku ? ` (${line.sku})` : ''}
                    </span>)}
                  </td>
                  <td className="px-3 py-3">
                    {group.lines.map((line) => <span key={line.storeRequestItemId} className="block">
                      {line.requestedQuantity} requested · {line.authorizedQuantity} authorized · {line.issuedQuantity} issued
                    </span>)}
                  </td>
                  <td className="px-3 py-3">
                    {group.lines.map((line) => <span key={line.storeRequestItemId} className="block">
                      {line.availableBalance} {line.unit || 'unit'}
                    </span>)}
                  </td>
                  <td className="px-3 py-3">{group.supervisorName || '—'}</td>
                  <td className="px-3 py-3"><span className="block max-w-48">{group.supervisorComments || '—'}</span></td>
                  <td className="px-3 py-3">
                    <PortalBadge tone={statusTone(group.status)}>{statusLabel(group.status)}</PortalBadge>
                    <span className="mt-1 block text-[10px]">Stock Keeper decision: {group.decision}</span>
                    {group.verificationOutcome && <span className="mt-1 block text-[10px]">Verification: {group.verificationOutcome}</span>}
                    {group.decisionAt && <span className="mt-1 block text-[10px]">{dateTimeLabel(group.decisionAt)}</span>}
                    {group.rejectionReason && <span className="mt-1 block text-[10px]">Reason: {group.rejectionReason}</span>}
                    {group.comments && <span className="mt-1 block text-[10px]">Comments: {group.comments}</span>}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <ViewButton onClick={() => loadDetail(group.requestId)} />
                      {group.decision === 'Pending'
                        && (!group.verificationOutcome
                          || (group.verificationOutcome === 'Clarification Requested' && group.verificationSupervisorResponse))
                        && <button type="button" onClick={() => openVerification(group)} className={primaryButtonClass()}>
                          <ClipboardCheck size={13} />Verify Stock
                        </button>}
                      {group.decision === 'Pending' && <>{group.isDirect && <button type="button"
                        onClick={() => openDecision(group, 'Clarification')} className={secondaryButtonClass()}>
                        <TriangleAlert size={13} />Return for Clarification
                      </button>}
                        <button type="button" onClick={() => openDecision(group, 'Accepted')} className={primaryButtonClass()}><CheckCircle2 size={13} />Accept Request</button>
                        <button type="button" onClick={() => openDecision(group, 'Rejected')} className={secondaryButtonClass()}><XCircle size={13} />Reject</button>
                      </>}
                      {group.decision === 'Accepted' && group.lines.some((line) => Number(line.remainingQuantity) > 0) &&
                        <button type="button" onClick={() => openIssue(group)} className={primaryButtonClass()}>
                          <PackageCheck size={13} />Issue Items
                        </button>}
                      {group.decision === 'Accepted' && group.lines
                        .filter((line) => Number(line.remainingQuantity) > 0)
                        .map((line) => <button
                          key={`short-${line.storeRequestItemId}`} type="button" onClick={() => openShortage(line, group)} className={secondaryButtonClass()}>
                          <TriangleAlert size={13} />Shortage {line.itemName}
                        </button>)}
                    </div>
                  </td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>}
      </PageCard>
    </>}

    {detail && <Modal title={`Request history · ${detail.request?.requisitionDisplayReference || 'Request'}`} size="xl" onClose={() => setDetail(null)}>
      {detailLoading && <LoadingState label="Loading request history…" />}
      {!detailLoading && <div className="space-y-4 text-xs text-black">
        <div className="grid gap-2 sm:grid-cols-3">
          <p><strong>Reference:</strong> {detail.request?.reference}</p>
          <p><strong>Submitted:</strong> {dateTimeLabel(detail.request?.submittedAt) || '—'}</p>
          <p><strong>Forwarded:</strong> {dateTimeLabel(detail.request?.forwardedAt) || '—'}</p>
          <p><strong>Routed:</strong> {dateTimeLabel(detail.request?.routedAt) || '—'}</p>
          <p><strong>Requester:</strong> {detail.request?.requester || '—'}</p>
          <p><strong>Department:</strong> {detail.request?.department || '—'}</p>
          <p><strong>Supervisor:</strong> {detail.request?.supervisorName || '—'}</p>
          <p><strong>Destination:</strong> {detail.request?.destination || detail.request?.location || '—'}</p>
          <p><strong>Supervisor action:</strong> {detail.request?.supervisorDecision || 'Routing only'}</p>
          <p><strong>Action recorded at:</strong> {dateTimeLabel(detail.request?.supervisorDecisionAt) || '—'}</p>
          <p><strong>Status:</strong> {statusLabel(detail.request?.status || (detail.request?.isNew ? 'New Request' : 'Pending Stock Keeper Review'))}</p>
          <p><strong>Decision:</strong> {detail.request?.stockkeeperDecision || 'Pending'} by {detail.request?.stockkeeperName || '—'}</p>
          <p><strong>Required by:</strong> {dateLabel(detail.request?.requiredBy) || '—'}</p>
          <p><strong>Location:</strong> {detail.request?.location || '—'}</p>
          <p><strong>Budget code:</strong> {detail.request?.budgetCode || '—'}</p>
        </div>
        <p className="rounded-lg border border-subtle bg-white p-3"><strong>Purpose:</strong> {detail.request?.justification || detail.request?.purpose || '—'}</p>
        {detail.request?.requestComments && <p className="rounded-lg border border-subtle bg-white p-3"><strong>Supervisor remarks:</strong> {detail.request.requestComments}</p>}
        {(detail.request?.supervisorComments || detail.request?.supervisorNotes || detail.request?.stockkeeperComments || detail.request?.rejectionReason) && <div className="rounded-lg border border-subtle bg-white p-3">
          {detail.request?.supervisorComments && <p><strong>Supervisor comments:</strong> {detail.request.supervisorComments}</p>}
          {detail.request?.supervisorNotes && <p className="mt-1"><strong>Supervisor routing note:</strong> {detail.request.supervisorNotes}</p>}
          {detail.request?.stockkeeperComments && <p className="mt-1"><strong>Stock Keeper comments:</strong> {detail.request.stockkeeperComments}</p>}
          {detail.request?.rejectionReason && <p className="mt-1"><strong>Rejection reason:</strong> {detail.request.rejectionReason}</p>}
        </div>}
        {detail.request?.supervisorSignature && <div className="rounded-lg border border-subtle bg-white p-3">
          <h3 className="mb-2 font-bold">Historical Supervisor signature</h3>
          <img src={detail.request.supervisorSignature} alt={`Historical signature by ${detail.request.supervisorName || 'Supervisor'}`}
            className="max-h-24 max-w-56 object-contain" />
        </div>}
        <div className="rounded-lg border border-subtle bg-white p-3">
          <h3 className="mb-2 font-bold">Original request attachments</h3>
          <AttachmentList
            attachments={detail.attachments || []}
            downloadPath={(attachmentId, fileName) => downloadBinary(
              `/portal/stockkeeper/routed-requests/${detail.request.id}/attachments/${attachmentId}`,
              fileName
            )}
            onError={setError}
          />
        </div>
        <TableScroll minWidth={680}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Description', 'Remarks', 'Requested', 'Authorized', 'Issued', 'Available'].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {(detail.items || []).map((line) => <tr key={line.id}>
                <td className="px-2 py-2 font-bold">{line.itemName}</td>
                <td className="px-2 py-2">{line.description || '—'}</td>
                <td className="px-2 py-2">{line.remarks || '—'}</td>
                <td className="px-2 py-2">{line.requestedQuantity}</td>
                <td className="px-2 py-2">{line.authorizedQuantity ?? line.requestedQuantity}</td>
                <td className="px-2 py-2">{line.issuedQuantity}</td>
                <td className="px-2 py-2">{line.availableBalance}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
        {(detail.verifications || []).map((entry) => <div key={entry.id} className="rounded-lg border border-subtle bg-white p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-bold">Stock verification: {entry.outcome}{entry.round > 1 ? ` (round ${entry.round})` : ''}</p>
              <p className="mt-1">{entry.verifiedByName || 'Stock Keeper'} · {dateTimeLabel(entry.verifiedAt) || '-'}</p>
            </div>
            <PortalBadge tone={entry.outcome === 'Fully Available' ? 'emerald' : entry.outcome === 'Not Available' ? 'red' : 'orange'}>
              {entry.outcome}
            </PortalBadge>
          </div>
          {entry.comments && <p className="mt-2"><strong>Comments:</strong> {entry.comments}</p>}
          <div className="mt-2 space-y-1">
            {(entry.items || []).map((line) => <p key={line.id}>
              {line.itemName}: requested {line.requestedQuantity}, available {line.availableQuantity},
              supplied {line.suppliedQuantity}, unavailable {line.unavailableQuantity} {line.unit} - {line.status}
              {line.stockLocation ? ` - ${line.stockLocation}` : ''}
              {line.comments ? ` - ${line.comments}` : ''}
            </p>)}
          </div>
          {entry.supervisorResponse && <p className="mt-2 rounded-md border border-gray-200 px-3 py-2">
            <strong>Supervisor clarification:</strong> {entry.supervisorResponse}
          </p>}
        </div>)}
        {(detail.returns || []).map((entry) => <p key={entry.id} className="flex items-start gap-2 rounded-lg border border-subtle bg-white p-3">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          {entry.itemName}: {entry.unavailableQuantity} unavailable · {entry.reason} · {entry.status}
        </p>)}
        {(detail.history || []).length > 0 && <div>
          <h3 className="mb-2 font-bold">Stock request activity</h3>
          <ol className="space-y-2">
            {detail.history.map((entry) => <li key={entry.id} className="rounded-lg border border-subtle bg-white p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{entry.action.replace(/_/g, ' ')}</strong>
                <span>{dateTimeLabel(entry.createdAt)} · {entry.actor || 'System'}</span>
              </div>
              {entry.details?.comments && <p className="mt-1">Comment: {entry.details.comments}</p>}
              {entry.details?.reason && <p className="mt-1">Reason: {entry.details.reason}</p>}
              {entry.details?.response && <p className="mt-1">Response: {entry.details.response}</p>}
              {entry.details?.referenceNo && <p className="mt-1">Stock Out reference: {entry.details.referenceNo}</p>}
            </li>)}
          </ol>
        </div>}
      </div>}
    </Modal>}

    {decision && <Modal title={`${decision.decision} request · ${decision.reference}`} size="lg" onClose={() => setDecision(null)}>
      <form onSubmit={submitDecision} className="space-y-3 text-xs text-black">
        <p className="rounded-lg border border-brand bg-white p-3">
          {decision.decision === 'Accepted'
            ? decision.direct
              ? 'Confirm the quantity you can authorize from the current available stock. Acceptance does not deduct inventory; only confirmed physical issue does.'
              : 'Acceptance means you agree to process the request. It does not reserve stock or record an issue; stock changes only after the physical handover is confirmed.'
            : decision.decision === 'Clarification'
              ? 'Return this request to the Supervisor with the information you need. No stock is changed.'
              : 'Rejecting returns the request to the Supervisor. The original request and routing history remain unchanged.'}
        </p>
        {decision.direct && decision.decision === 'Accepted' && <TableScroll minWidth={520}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Requested', 'Available', 'Accepted quantity', 'Unit'].map((name) =>
                <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {decision.lines.map((line, index) => <tr key={line.storeRequestItemId}>
                <td className="px-2 py-2 font-bold">{line.itemName}</td>
                <td className="px-2 py-2">{line.requested}</td>
                <td className="px-2 py-2">{line.available}</td>
                <td className="px-2 py-2"><input type="number" min="0"
                  max={Math.min(line.requested, line.available)} required value={line.acceptedQuantity}
                  onChange={(event) => setDecision({
                    ...decision,
                    lines: decision.lines.map((current, lineIndex) => lineIndex === index
                      ? { ...line, acceptedQuantity: event.target.value } : current)
                  })} className="field h-9 w-24" /></td>
                <td className="px-2 py-2">{line.unit}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
        {decision.decision === 'Rejected' && <label className="block font-bold">Rejection reason
          <textarea rows="3" required value={decision.reason} onChange={(event) => setDecision({ ...decision, reason: event.target.value })}
            className="field h-auto py-2" />
        </label>}
        <label className="block font-bold">{decision.decision === 'Clarification' ? 'Clarification for Supervisor' : 'Comments for Supervisor and requester'}
          <textarea rows="3" required={decision.decision === 'Clarification'} value={decision.comments} onChange={(event) => setDecision({ ...decision, comments: event.target.value })}
            className="field h-auto py-2" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setDecision(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}>
            <ClipboardCheck size={14} />{busy ? 'Saving…' : decision.decision === 'Accepted' ? 'Confirm acceptance' : decision.decision === 'Clarification' ? 'Return for clarification' : 'Confirm rejection'}
          </button>
        </div>
      </form>
    </Modal>}

    {issue && <Modal title={`Issue Items · ${issue.reference}`} size="xl" onClose={() => setIssue(null)}>
      <form onSubmit={submitIssue} className="space-y-3 text-xs text-black">
        <p className="rounded-lg border border-subtle bg-white p-3">Request {issue.reference}. Confirm only the quantities physically handed over. Stock changes after confirmation.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">Issue date
            <input type="date" required value={issue.date} onChange={(event) => setIssue({ ...issue, date: event.target.value })} className="field" />
          </label>
          <label className="block font-bold">Received by
            <input required value={issue.receivedBy} onChange={(event) => setIssue({ ...issue, receivedBy: event.target.value })} className="field" />
          </label>
        </div>
        <TableScroll minWidth={900}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Requested / Outstanding', 'Available Stock', 'Quantity to Issue', 'Unit', 'Remarks'].map((name) => <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {issue.lines.map((line, index) => <tr key={line.storeRequestItemId}>
                <td className="px-2 py-2 font-bold">{line.itemName}</td>
                <td className="px-2 py-2">{line.outstanding}</td>
                <td className="px-2 py-2">{line.available}</td>
                <td className="px-2 py-2"><input type="number" min="0" max={Math.min(line.outstanding, line.available)}
                  required value={line.quantity} onChange={(event) => setIssue({
                    ...issue,
                    lines: issue.lines.map((item, itemIndex) => itemIndex === index ? { ...line, quantity: event.target.value } : item)
                  })} className="field h-9 w-24" /></td>
                <td className="px-2 py-2">{line.unit}</td>
                <td className="px-2 py-2"><input value={line.remarks} onChange={(event) => setIssue({
                  ...issue,
                  lines: issue.lines.map((item, itemIndex) => itemIndex === index ? { ...line, remarks: event.target.value } : item)
                })} className="field h-9 min-w-32" /></td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
        <label className="block font-bold">Reason for quantities not issued
          <textarea rows="2" value={issue.comments} onChange={(event) => setIssue({ ...issue, comments: event.target.value })} className="field h-auto py-2" />
        </label>
        <div className="rounded-lg border border-subtle bg-white p-3">
          <strong>Items to issue:</strong> {issue.lines.filter((line) => Number(line.quantity) > 0)
            .map((line) => `${line.itemName}: ${line.quantity} ${line.unit}`).join('; ') || 'None'}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setIssue(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}><PackageCheck size={14} />{busy ? 'Recording…' : 'Confirm Items Issued'}</button>
        </div>
      </form>
    </Modal>}

    {verification && <Modal title={`Verify stock ${verification.reference}`} size="xl" onClose={() => setVerification(null)}>
      <form onSubmit={submitVerification} className="space-y-3 text-xs text-black">
        <p className="rounded-lg border border-subtle bg-white p-3">
          Verify the physical shelf for every item. This records what is available but does not reduce inventory; stock changes only when items are physically issued.
        </p>
        <label className="block font-bold">Verification outcome
          <select required value={verification.outcome}
            onChange={(event) => setVerification({ ...verification, outcome: event.target.value })} className="field">
            {['Fully Available', 'Partially Available', 'Not Available', 'Clarification Requested'].map((option) =>
              <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <TableScroll minWidth={860}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Requested', 'Available', 'Supplied', 'Unavailable', 'Unit', 'Location', 'Item comments'].map((name) =>
                <th key={name} className="px-2 py-2">{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {verification.lines.map((line, index) => {
                const supplied = Number(line.suppliedQuantity) || 0;
                const unavailable = Math.max(0, line.requested - supplied);
                return <tr key={line.storeRequestItemId}>
                  <td className="px-2 py-2 font-bold">{line.itemName}</td>
                  <td className="px-2 py-2">{line.requested}</td>
                  <td className="px-2 py-2"><input type="number" min="0" required value={line.availableQuantity}
                    onChange={(event) => setVerification({
                      ...verification,
                      lines: verification.lines.map((item, itemIndex) => itemIndex === index ? { ...line, availableQuantity: event.target.value } : item)
                    })} className="field h-9 w-20" /></td>
                  <td className="px-2 py-2"><input type="number" min="0" max={line.requested} required value={line.suppliedQuantity}
                    onChange={(event) => setVerification({
                      ...verification,
                      lines: verification.lines.map((item, itemIndex) => itemIndex === index ? { ...line, suppliedQuantity: event.target.value } : item)
                    })} className="field h-9 w-20" /></td>
                  <td className="px-2 py-2">{unavailable}</td>
                  <td className="px-2 py-2">{line.unit}</td>
                  <td className="px-2 py-2"><input value={line.stockLocation}
                    onChange={(event) => setVerification({
                      ...verification,
                      lines: verification.lines.map((item, itemIndex) => itemIndex === index ? { ...line, stockLocation: event.target.value } : item)
                    })} className="field h-9 min-w-28" /></td>
                  <td className="px-2 py-2"><input value={line.comments}
                    onChange={(event) => setVerification({
                      ...verification,
                      lines: verification.lines.map((item, itemIndex) => itemIndex === index ? { ...line, comments: event.target.value } : item)
                    })} className="field h-9 min-w-32" /></td>
                </tr>;
              })}
            </tbody>
          </table>
        </TableScroll>
        <label className="block font-bold">Comments for the Supervisor
          <textarea rows="3" value={verification.comments}
            onChange={(event) => setVerification({ ...verification, comments: event.target.value })}
            className="field h-auto py-2" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setVerification(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}>
            <ClipboardCheck size={14} />{busy ? 'Saving...' : 'Submit stock verification'}
          </button>
        </div>
      </form>
    </Modal>}

    {shortage && <Modal title={`Report shortage · ${shortage.itemName}`} size="md" onClose={() => setShortage(null)}>
      <form onSubmit={submitShortage} className="space-y-3 text-xs text-black">
        <p>{shortage.outstanding} {shortage.unit} outstanding on {shortage.reference}. Unavailable units are returned to the Supervisor; no stock is reduced.</p>
        <label className="block font-bold">Physically available
          <input type="number" min="0" max={shortage.outstanding} required value={shortage.availableQuantity}
            onChange={(event) => {
              const available = Math.min(shortage.outstanding, Number(event.target.value) || 0);
              setShortage({ ...shortage, availableQuantity: String(available), unavailableQuantity: String(shortage.outstanding - available) });
            }} className="field" />
        </label>
        <label className="block font-bold">Unavailable
          <input type="number" min="1" required readOnly value={shortage.unavailableQuantity} className="field" />
        </label>
        <label className="block font-bold">Reason
          <textarea rows="3" required value={shortage.reason} onChange={(event) => setShortage({ ...shortage, reason: event.target.value })} className="field h-auto py-2" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setShortage(null)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButtonClass()}><ArrowRightLeft size={14} />{busy ? 'Saving…' : 'Return shortage'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
