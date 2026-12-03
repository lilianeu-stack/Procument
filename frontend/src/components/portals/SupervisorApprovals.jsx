import { useCallback, useEffect, useState } from 'react';
import { Eye, RefreshCw } from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import ReportToolbar from '../ui/ReportToolbar.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import RequestDetail from './RequestDetail.jsx';
import {
  EmptyState, ErrorState, LoadingState, PageHeader, TableScroll, TextLink,
  secondaryButtonClass
} from './PortalUi.jsx';
import { currency, dateLabel, dateTimeLabel } from '../../utils/format.js';
import { roleLabel } from '../../utils/access.js';
import { SUPERVISOR_PENDING } from '../../utils/status.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';

const REPORT = {
  exportKey: 'portalRequisitions',
  title: 'Supervisor review history',
  defaultField: 'approved',
  fields: [
    { key: 'approved', label: 'Action date' },
    { key: 'submitted', label: 'Date submitted' },
    { key: 'created', label: 'Date created' },
    { key: 'forwarded', label: 'Date forwarded' },
    { key: 'required', label: 'Required by' }
  ]
};

export default function SupervisorApprovals({ portalApi, query = {}, navigate, initial = null, user = {} }) {
  const PAGE = 'Approvals';
  const [pending, setPending] = useState(initial?.requisitions || []);
  const [decided, setDecided] = useState([]);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [reportFilter, setReportFilter] = useState({
    preset: '', from: '', to: '', dateField: REPORT.defaultField, status: ''
  });
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const requestId = query.request;
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [pendingResponse, recentResponse] = await Promise.all([
        portalApi.getSupervisorRequests({ status: SUPERVISOR_PENDING, page: 1, limit: 100 }),
        portalApi.getSupervisorRequests({
          hasDecision: 1,
          status: reportFilter.status,
          from: reportFilter.from,
          to: reportFilter.to,
          dateField: reportFilter.dateField,
          page: 1,
          limit: 25
        })
      ]);
      setPending(pendingResponse.requisitions || []);
      setDecided((recentResponse.requisitions || []).filter((request) => request.supervisorDecision).slice(0, 10));
    } catch (exception) {
      setError(exception.message || 'Supervisor queue could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi, reportFilter.status, reportFilter.from, reportFilter.to, reportFilter.dateField]);

  useEffect(() => { load(); }, [load]);

  const loadDetail = useCallback(async () => {
    if (!requestId) { setDetail(null); return; }
    setDetailLoading(true); setDetailError('');
    try {
      const response = await portalApi.getSupervisorRequest(requestId);
      setDetail(response.requisition);
    } catch (exception) {
      setDetailError(exception.message || 'Request details could not be loaded.');
    } finally {
      setDetailLoading(false);
    }
  }, [portalApi, requestId]);

  useEffect(() => { loadDetail(); }, [loadDetail]);

  function updateReportFilter(next) {
    setReportFilter((current) => ({ ...current, ...next }));
  }

  function closeRequest() {
    const next = { ...query }; delete next.request; delete next.issuance; navigate(PAGE, next);
  }

  const reportUser = user?.name
    ? { name: user.name, roleLabel: roleLabel(user.role), department: user.department }
    : null;

  return <>
    <ReportToolbar
      report={REPORT}
      dateFilter={reportFilter}
      onDateFilterChange={updateReportFilter}
      params={{ hasDecision: 1, status: reportFilter.status }}
      user={reportUser}
      department={user.department || ''}
      scope="supervisor review actions"
    />
    <PageHeader
      eyebrow="Supervisor routing queue"
      title="Requests awaiting review"
      description="Check available stock, then route requests to the Stock Keeper or Head of Department. Supervisors cannot approve or reject requests."
      actions={<div className="flex flex-wrap items-center gap-2">
        <select
          value={reportFilter.status}
          onChange={(event) => updateReportFilter({ status: event.target.value })}
          className="field h-9 w-auto bg-white"
          aria-label="Review action status"
        >
          <option value="">All review actions</option>
          <option value="Information Required">Information Required</option>
        </select>
        <button type="button" onClick={load} className={secondaryButtonClass()}><RefreshCw size={13} />Refresh</button>
      </div>}
    />

    <ErrorState message={error} onRetry={load} />

    <PageCard title="Requests awaiting routing" description={pending.length ? `${pending.length} request${pending.length === 1 ? '' : 's'} in your queue` : 'Queue is clear'}>
      {loading && !initial ? <LoadingState label="Loading Supervisor queue…" /> : !pending.length ?
        <EmptyState title="No requests awaiting review" description="New submissions from your Department will appear here." /> :
        <TableScroll minWidth={1000}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Reference', 'Requester', 'Title', 'Submitted', 'Estimated cost', 'Priority', 'Status', 'Actions'].map((heading) =>
                <th key={heading} className="whitespace-nowrap px-4 py-3 font-bold">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {pending.map((request) => <tr key={request.id} className="hover:bg-white">
                <td className="whitespace-nowrap px-4 py-3 font-bold text-black">
                  <TextLink onClick={() => navigate(PAGE, { ...query, request: request.id })}>{requisitionDisplayReference(request)}</TextLink>
                </td>
                <td className="whitespace-nowrap px-4 py-3">{request.requester}</td>
                <td className="min-w-[170px] px-4 py-3">{request.title}</td>
                <td className="whitespace-nowrap px-4 py-3">{dateLabel(request.submittedAt || request.createdAt)}</td>
                <td className="whitespace-nowrap px-4 py-3 font-bold">{currency(request.total)}</td>
                <td className="whitespace-nowrap px-4 py-3">{request.priority || 'Medium'}</td>
                <td className="whitespace-nowrap px-4 py-3"><StatusBadge value={request.status} /></td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => navigate(PAGE, { ...query, request: request.id })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-[10px] font-bold text-black hover:border-brand">
                      <Eye size={13} />Review and route
                    </button>
                  </div>
                </td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
    </PageCard>

    <div className="mt-5"><PageCard title="Recently actioned" description="Your recent clarification requests and routing history.">
      {decided.length ? <TableScroll minWidth={780}>
        <table className="w-full text-left text-xs">
          <thead className="bg-white text-[10px] uppercase text-black">
            <tr>{['Reference', 'Requester', 'Supervisor action', 'Note', 'Action recorded at', 'Status', ''].map((heading) =>
              <th key={heading} className="whitespace-nowrap px-4 py-3 font-bold">{heading}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {decided.map((request) => <tr key={request.id}>
              <td className="whitespace-nowrap px-4 py-3 font-bold text-black">
                <TextLink onClick={() => navigate(PAGE, { ...query, request: request.id })}>{requisitionDisplayReference(request)}</TextLink>
              </td>
              <td className="whitespace-nowrap px-4 py-3">{request.requester}</td>
              <td className="whitespace-nowrap px-4 py-3 font-bold">{request.supervisorDecision}</td>
              <td className="max-w-[220px] truncate px-4 py-3 text-black">{request.supervisorNotes || '—'}</td>
              <td className="whitespace-nowrap px-4 py-3">{dateTimeLabel(request.supervisorDecisionAt)}</td>
              <td className="whitespace-nowrap px-4 py-3"><StatusBadge value={request.status} /></td>
              <td className="whitespace-nowrap px-4 py-3">
                <div className="flex items-center gap-3">
                  <TextLink onClick={() => navigate(PAGE, { ...query, request: request.id })}>View</TextLink>
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </TableScroll> : <EmptyState title="No recent actions" description="Your recent clarification activity will appear here." />}
    </PageCard></div>

    {requestId && detailLoading && <div className="fixed inset-0 z-50 grid place-items-center bg-black/20"><LoadingState label="Opening request…" /></div>}
    {requestId && detailError && !detail && <div className="fixed inset-0 z-50 grid place-items-center bg-black/20 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-5 ">
        <ErrorState message={detailError} onRetry={loadDetail} />
        <button type="button" onClick={closeRequest} className="mt-2 w-full rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black">Close</button>
      </div>
    </div>}
    {detail && <RequestDetail
      requisition={detail}
      portal="supervisor"
      issuanceReference={query.issuance || ''}
      portalApi={portalApi}
      onClose={closeRequest}
      onMessage={(userId, request) => navigate('Department Messages', { userId, request })}
      onChanged={async () => { await loadDetail(); await load(); await portalApi.reload(); }}
    />}

  </>;
}
