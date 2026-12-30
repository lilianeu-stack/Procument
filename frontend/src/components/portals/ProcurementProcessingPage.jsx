import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import {
  ErrorState, KeyValue, LoadingState, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { RFQForm, emailResultNotice } from '../../pages/RfqsPage.jsx';
import { dateTimeLabel } from '../../utils/format.js';
import { RECEIVED_REQUESTS_PAGE } from '../../utils/access.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';

export default function ProcurementProcessingPage({
  data, query = {}, actions, portalApi, navigate, onReferenceChange
}) {
  const requestId = Number(query.request || query.view);
  const validRequestId = Number.isInteger(requestId) && requestId > 0;
  const [request, setRequest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [responseLink, setResponseLink] = useState('');
  const [sentRfqReference, setSentRfqReference] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const existingRfq = (data.rfqs || [])
    .filter((rfq) => Number(rfq.requisitionId) === requestId && ['Sent', 'Evaluating'].includes(rfq.status))
    .sort((first, second) => Number(second.id) - Number(first.id))[0] || null;

  const load = useCallback(async () => {
    setRequest(null);
    if (!validRequestId) {
      setError('Open procurement processing from a department request document.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await portalApi.getReceivedRequest(requestId);
      setRequest(response.requisition);
    } catch (exception) {
      setError(exception.message || 'The department request could not be opened.');
    } finally {
      setLoading(false);
    }
  }, [portalApi, requestId, validRequestId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (onReferenceChange) {
      onReferenceChange(validRequestId ? requestId : '', request ? requisitionDisplayReference(request) : '');
    }
  }, [onReferenceChange, request, requestId, validRequestId]);

  function backToDocument() {
    navigate(RECEIVED_REQUESTS_PAGE, validRequestId ? { view: requestId } : {});
  }

  async function createRfq(form) {
    const result = await actions.onCreateRFQ(form);
    setCreateOpen(false);
    setLinkError('');
    let link = result?.emailDelivery?.responseLink || '';
    if (!link && result?.emailDelivery?.publicLinkUnavailable) {
      setLinkError('The RFQ was created, but the public supplier link is unavailable. Retry failed invitations after the response tunnel reconnects.');
    } else if (!link && result?.id) {
      try {
        const shared = await actions.createRfqSharedLink(result.id);
        link = shared.responseLink || '';
      } catch (exception) {
        setLinkError(exception.message || 'The shared RFQ link could not be generated.');
      }
    }
    setResponseLink(link);
    setSentRfqReference(result?.reference || '');
    setCopied(false);
    setCopyError('');
    setNotice(result.duplicate
      ? 'This RFQ was already created. No duplicate was made.'
      : emailResultNotice(result.emailDelivery));
  }

  async function generateSharedLink(rfq) {
    setLinkBusy(true);
    setLinkError('');
    setCopyError('');
    try {
      const result = await actions.createRfqSharedLink(rfq.id);
      setResponseLink(result.responseLink || '');
      setSentRfqReference(rfq.reference || '');
      setCopied(false);
    } catch (exception) {
      setLinkError(exception.message || 'The shared RFQ link could not be generated.');
    } finally {
      setLinkBusy(false);
    }
  }

  return <div className="space-y-5">
    <div className="no-print flex flex-wrap items-center gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Procurement workflow</span>
        {!responseLink && existingRfq && <button type="button" onClick={() => generateSharedLink(existingRfq)}
          disabled={linkBusy} className={secondaryButtonClass()}>
          {linkBusy ? 'Generating link…' : 'Get shared RFQ link'}
        </button>}
      </div>
      {request && <button type="button" onClick={() => setCreateOpen(true)} className={`${primaryButtonClass()} ml-auto`}>
        <Plus size={14} />Create RFQ
      </button>}
    </div>

    {notice && <div className="no-print rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-black">{notice}</div>}
    {linkError && !responseLink && <p role="alert" className="no-print rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-black">{linkError}</p>}
    {responseLink && <section className="no-print rounded-lg border border-brand bg-white p-4">
      <div className="mb-3">
        <h2 className="text-[10px] font-extrabold uppercase tracking-widest text-black">
          Shared RFQ supplier submission link{sentRfqReference ? ` · ${sentRfqReference}` : ''}
        </h2>
        <p className="mt-1 text-xs text-black">Share this single link with all invited suppliers. Each supplier enters their name on the quotation form; the link does not verify identities.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly value={responseLink} className="field min-w-0 flex-1 text-[11px]"
          aria-label="Shared RFQ submission link" />
        <button type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(responseLink);
            setCopied(true);
            setCopyError('');
          } catch {
            setCopyError('Could not copy the link. Copy it manually from the field.');
          }
        }} className="rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black">
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
      {copyError && <p role="alert" className="mt-3 text-xs font-semibold text-black">{copyError}</p>}
    </section>}
    {loading && !request ? <LoadingState label="Opening procurement workflow…" /> : null}
    {!loading && (error || !request) ? <>
      <ErrorState message={error} onRetry={load} />
    </> : null}

    {request ? <PageCard title={`Processing ${requisitionDisplayReference(request)}`} description={request.title}>
      <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <KeyValue label="Department">{request.department || '—'}</KeyValue>
        <KeyValue label="Request status"><StatusBadge value={request.status} /></KeyValue>
        <KeyValue label="Forwarded to procurement">{dateTimeLabel(request.forwardedAt)}</KeyValue>
      </div>
      <div className="border-t border-slate-100 px-5 py-3">
        <h3 className="text-[11px] font-extrabold uppercase tracking-[.12em] text-black">
          Requested items ({(request.items || []).length})
        </h3>
        {(request.items || []).length ? <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="bg-slate-50 text-[10px] uppercase text-black">
              <tr>
                <th className="px-3 py-2.5">Item</th>
                <th className="px-3 py-2.5">Description</th>
                <th className="px-3 py-2.5">Quantity</th>
                <th className="px-3 py-2.5">Unit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {request.items.map((item) => <tr key={item.id}>
                <td className="px-3 py-3 font-bold">{item.itemName}</td>
                <td className="px-3 py-3 text-black">{item.description || '—'}</td>
                <td className="px-3 py-3 font-semibold">{item.quantity}</td>
                <td className="px-3 py-3">{item.unit || 'unit'}</td>
              </tr>)}
            </tbody>
          </table>
        </div> : <p className="mt-2 text-xs text-black">No items recorded.</p>}
      </div>
      <div className="border-t border-slate-100 px-5 py-3 text-[11px] leading-5 text-black">
        Approvals and supporting documents remain available in the original document.
      </div>
    </PageCard> : null}

    {createOpen && request && <RFQForm
      suppliers={data.suppliers || []}
      initialRequisitionId={requestId}
      department={request.department || ''}
      onClose={() => setCreateOpen(false)}
      onSubmit={createRfq}
    />}
  </div>;
}
