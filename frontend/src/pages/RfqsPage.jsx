import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, Check, ChevronDown, Clock3, FileEdit, FileText,
  Plus, RefreshCw, Search, Send, X as XIcon
} from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage, FormActions } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import DownloadButton from '../components/ui/DownloadButton.jsx';
import PrintButton from '../components/ui/PrintButton.jsx';
import ReportToolbar from '../components/ui/ReportToolbar.jsx';
import ViewButton from '../components/ui/ViewButton.jsx';
import CommitteeReviewModal from './CommitteeReviewModal.jsx';
import SignatureUpload from '../components/ui/SignatureUpload.jsx';
import {
  DocumentField, DocumentFooter, DocumentHeader, DocumentInfo, DocumentSection,
  DocumentSheet, DocumentTitle
} from '../components/documents/DocumentTemplate.jsx';
import { currency, dateLabel, dateTimeLabel } from '../utils/format.js';
import { toDateTimeInputValue, toUtcDateTimeInputValue } from '../utils/dates.js';
import { reportForPage } from '../utils/reportFields.js';
import { canAccessPermission, roleLabel, rolesForUser } from '../utils/access.js';
import { requisitionDisplayReference } from '../utils/requisitionDisplay.js';
import { useSavedSignature } from '../utils/savedSignature.js';
import { dedupeCommitteeReviews } from '../utils/committeeReviews.js';

// Money in narrow table cells: the currency code sits above the number so the
// amount itself never has to wrap or overflow the column.
function stackedAmount(value) {
  const [code, ...rest] = currency(value).split(' ');
  return <>
    <span className="block text-[10px] font-normal leading-tight">{code}</span>
    <span className="whitespace-nowrap">{rest.join(' ') || code}</span>
  </>;
}

function newIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `rfq-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function SupplierMultiSelect({ suppliers, selectedIds, onChange }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    function closeOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', closeOutside);
    return () => document.removeEventListener('mousedown', closeOutside);
  }, []);

  const active = suppliers.filter((supplier) => supplier.status === 'Active');
  const term = query.trim().toLowerCase();
  const filtered = term
    ? active.filter((supplier) => `${supplier.name || ''} ${supplier.email || ''}`.toLowerCase().includes(term))
    : active;
  const selected = active.filter((supplier) => selectedIds.includes(supplier.id));

  function toggle(id) {
    onChange(selectedIds.includes(id) ? selectedIds.filter((value) => value !== id) : [...selectedIds, id]);
  }

  return <div ref={containerRef} className="relative">
    <label className="block text-xs font-bold">Suppliers</label>
    <button type="button" onClick={() => setOpen((value) => !value)} className="field mt-1 flex w-full items-center justify-between text-left text-xs font-normal">
      <span className={selected.length ? 'text-black' : 'text-black'}>
        {selected.length ? `${selected.length} supplier${selected.length === 1 ? '' : 's'} selected` : 'Search and select suppliers…'}
      </span>
      <ChevronDown size={14} />
    </button>
    {open && <div className="absolute z-30 mt-1 w-full rounded-lg border border-slate-200 bg-white shadow-lg">
      <div className="border-b border-slate-100 p-2">
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-2">
          <Search size={14} className="text-black" />
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search suppliers by name or email…" className="w-full py-2 text-xs outline-none" />
        </div>
      </div>
      <div className="max-h-44 overflow-auto py-1">
        {filtered.length ? filtered.map((supplier) => {
          const checked = selectedIds.includes(supplier.id);
          return <button type="button" key={supplier.id} onClick={() => toggle(supplier.id)} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-slate-50">
            <span className={`mt-0.5 grid h-4 w-4 place-items-center rounded border ${checked ? 'border-brand bg-brand text-black' : 'border-slate-300'}`}>
              {checked && <Check size={11} />}
            </span>
            <span>
              <span className="block text-xs font-bold text-black">{supplier.name}</span>
              <span className="block text-[11px] text-black">{supplier.email || 'No email on file'}</span>
            </span>
          </button>;
        }) : <p className="px-3 py-3 text-xs text-black">No suppliers found.</p>}
      </div>
    </div>}
    {selected.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
      {selected.map((supplier) => <span key={supplier.id} className="inline-flex items-center gap-1 rounded-full bg-brand-light px-2 py-1 text-[11px] font-bold text-black">
        {supplier.name}
        <button type="button" onClick={() => toggle(supplier.id)} aria-label={`Remove ${supplier.name}`} className="rounded-full p-0.5 hover:bg-brand/10"><XIcon size={11} /></button>
      </span>)}
    </div>}
  </div>;
}

export function RFQForm({ requisitions = [], suppliers = [], initialRequisitionId, department, onClose, onSubmit }) {
  const [form, setForm] = useState({
    requisitionId: initialRequisitionId ? String(initialRequisitionId) : '',
    startDate: '',
    dueDate: '',
    message: ''
  });
  const [supplierIds, setSupplierIds] = useState([]);
  // Saved on the account: uploaded once, shown again on every RFQ, replaceable.
  const [senderSignature, setSenderSignature] = useSavedSignature();
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    if (!form.startDate || !form.dueDate) {
      setError('Enter both the start date/time and the end date/time (deadline).');
      return;
    }
    if (new Date(form.dueDate).getTime() < new Date(form.startDate).getTime()) {
      setError('The end date/time (deadline) must be on or after the start date/time.');
      return;
    }
    if (!supplierIds.length) {
      setError('Select at least one supplier.');
      return;
    }
    if (!senderSignature) {
      setError('Upload a Procurement signature to include with the supplier quotation form.');
      return;
    }
    submitting.current = true;
    setBusy(true); setError('');
    try {
      await onSubmit({
        ...form,
        startDate: toUtcDateTimeInputValue(form.startDate),
        dueDate: toUtcDateTimeInputValue(form.dueDate),
        requisitionId: Number(initialRequisitionId || form.requisitionId),
        supplierIds,
        senderSignature,
        idempotencyKey
      });
    } catch (exception) { setError(exception.message); }
    finally { submitting.current = false; setBusy(false); }
  }

  const eligibleRequests = requisitions.filter((request) => ['Forwarded to Procurement', 'HOD Approved - Sent to Procurement', 'Under Procurement Review', 'In procurement'].includes(request.status));

  const selectedRequisitionId = Number(initialRequisitionId || form.requisitionId);
  const rfqDepartment = department
    || requisitions.find((request) => Number(request.id) === selectedRequisitionId)?.department
    || '';
  const nowDateTime = toDateTimeInputValue();

  return <Modal title="Create request for quotation" size="md" onClose={onClose}><form onSubmit={submit} className="space-y-3">
    {!initialRequisitionId && <label className="block text-xs font-bold">Request<select required value={form.requisitionId} onChange={(event) => setForm({ ...form, requisitionId: event.target.value })} className="field"><option value="">Select a request…</option>{eligibleRequests.map((request) => <option value={request.id} key={request.id}>{requisitionDisplayReference(request)} · {request.requester}</option>)}</select></label>}
    <fieldset>
      <legend className="mb-2 text-xs font-bold">Send date</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-bold text-black">Start date<input required type="datetime-local" step="60" value={form.startDate} min={nowDateTime} onChange={(event) => setForm({ ...form, startDate: event.target.value })} className="field" /></label>
        <label className="block text-xs font-bold text-black">End date (deadline)<input required type="datetime-local" step="60" value={form.dueDate} min={form.startDate || nowDateTime} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} className="field" /></label>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 sm:col-span-2">
          <span className="block text-[10px] font-extrabold uppercase tracking-[.12em] text-black">Department (Procurement only)</span>
          <strong className="mt-1 block text-xs font-bold">{rfqDepartment || '—'}</strong>
          <p className="mt-1 text-[10px] leading-4 text-black">Visible to Procurement in the system. Suppliers will not see the department on the RFQ form.</p>
        </div>
      </div>
    </fieldset>
    <SupplierMultiSelect suppliers={suppliers} selectedIds={supplierIds} onChange={setSupplierIds} />
    <label className="block text-xs font-bold">Message to suppliers<textarea rows="3" value={form.message} onChange={(event) => setForm({ ...form, message: event.target.value })} placeholder="Add a message that will be included in the email sent to the selected suppliers…" className="field h-auto py-2" /></label>
    <SignatureUpload label="Procurement signature" value={senderSignature} onChange={setSenderSignature} disabled={busy} />
    <p className="text-[11px] text-black">The signature is included in the supplier email and on the public supplier form.</p>
    {busy && <p role="status" className="rounded-lg bg-sky-50 px-3 py-2 text-xs font-bold text-black">Sending RFQ emails… Please keep this window open.</p>}
    <ErrorMessage>{error}</ErrorMessage><FormActions busy={busy} close={onClose} label="Send RFQ" busyLabel="Sending RFQ emails…" />
  </form></Modal>;
}

function statusClass(status) {
  if (status === 'Delivered' || status === 'Opened') return 'bg-emerald-50 text-black';
  if (status === 'Accepted by Email Provider') return 'bg-sky-50 text-black';
  if (status === 'Failed' || status === 'Bounced') return 'bg-red-50 text-black';
  if (status === 'Pending' || status === 'Sending') return 'bg-amber-50 text-black';
  return 'bg-slate-100 text-black';
}

export function emailResultNotice(result) {
  if (!result) return 'RFQ created.';
  const accepted = Number(result.accepted) || 0;
  const failed = Number(result.failed) || 0;
  if (Number(result.total) === 0 && accepted === 0 && failed === 0) {
    return 'RFQ created. No Supplier invitations were selected, so no email was sent.';
  }
  if (accepted > 0 && failed === 0) {
    return `RFQ created. RFQ email accepted by the email provider (${accepted}). Provider acceptance is not confirmed inbox delivery.`;
  }
  if (accepted > 0 && failed > 0) {
    return `RFQ created. Some emails were accepted (${accepted}), but ${failed} failed. Review the individual Supplier statuses below.`;
  }
  return `Unable to send RFQ emails. ${failed} recipient(s) failed. Review the individual Supplier statuses below and retry after correcting the problem.`;
}


function CommitteeReviewsPanel({ portalApi, user }) {
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [selectedReviewId, setSelectedReviewId] = useState(null);
  const [titleSearch, setTitleSearch] = useState('');
  const [reviewFilter, setReviewFilter] = useState('all');

  const load = useCallback(async () => {
    if (!portalApi?.getMyCommitteeReviews) return;
    setLoading(true); setError('');
    try {
      const res = await portalApi.getMyCommitteeReviews();
      setReviews(res?.reviews || []);
    } catch (e) {
      setError(e.message || 'Could not load committee reviews.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { load(); }, [load, user?.email]);

  function setDraft(id, patch) {
    setDrafts((cur) => ({ ...cur, [id]: { ...(cur[id] || {}), ...patch } }));
  }

  async function submit(review) {
    const draft = drafts[review.id] || {};
    const decision = draft.decision || (review?.submittedDecision?.decision === 'Rejected' ? 'Deny' : review?.submittedDecision?.decision === 'Accepted' ? 'Accept' : '');
    const reason = (draft.reason ?? review?.submittedDecision?.reason ?? '').trim();
    if (!decision) return setError('Select Accept or Deny.');
    if (!reason) return setError('Please give a reason for your decision.');
    setSavingId(review.id); setError('');
    try {
      const result = await portalApi.submitMyCommitteeDecision(review.id, { decision, reason });
      setReviews((current) => current.map((entry) => Number(entry.id) === Number(review.id)
        ? { ...entry, ...(result?.review || {}), decisionSubmitted: true, responded: true }
        : entry));
      setSelectedReviewId(null);
    } catch (e) {
      setError(e.message || 'Could not save your decision.');
    } finally {
      setSavingId(null);
    }
  }

  if (!portalApi?.getMyCommitteeReviews) return null;
  const searchTerm = titleSearch.trim().toLowerCase();
  const assignedReviews = dedupeCommitteeReviews(reviews);
  const pendingReviews = assignedReviews.filter((review) => !review.decisionSubmitted);
  const submittedReviews = assignedReviews.filter((review) => review.decisionSubmitted);
  const decisionForReview = (review) => review.overallDecision?.decision
    || review.decisions?.[0]?.decision
    || review.submittedDecision?.decision
    || '';
  const acceptedReviews = assignedReviews.filter((review) =>
    review.decisionSubmitted && decisionForReview(review) === 'Accepted'
  );
  const matchesTitle = (review) => !searchTerm || (review.title || '').toLowerCase().includes(searchTerm);
  const filteredPendingReviews = pendingReviews.filter(matchesTitle);
  const filteredSubmittedReviews = submittedReviews.filter(matchesTitle);
  const filteredReviews = reviewFilter === 'accepted'
    ? acceptedReviews.filter(matchesTitle)
    : reviewFilter === 'all' ? assignedReviews.filter(matchesTitle)
      : reviewFilter === 'pending' ? filteredPendingReviews : filteredSubmittedReviews;
  const selectedReview = reviews.find((review) => Number(review.id) === Number(selectedReviewId));
  const reviewSummary = (review) => <span>
    <span className="block text-[10px] font-bold uppercase text-black">RFQ {review.reference} · {review.requisitionDisplayReference || '—'}</span>
    <span className="mt-1 block text-sm font-extrabold">{review.title || 'Supplier quotation review'}</span>
    <span className="mt-1 block text-xs text-black">Recommended supplier: <strong>{review.recommendation?.supplierName || '—'}</strong> · {review.department || 'Department not specified'}</span>
  </span>;

  return <>
    <PageCard title="Committee Quotations" description="View all RFQs sent to you, or filter your reviews by decision.">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <select value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value)}
          aria-label="Filter committee quotations" className="field max-w-xs bg-white">
          <option value="accepted">Accepted by me ({acceptedReviews.length})</option>
          <option value="all">All assigned RFQs ({assignedReviews.length})</option>
          <option value="pending">Pending ({pendingReviews.length})</option>
          <option value="submitted">Submitted ({submittedReviews.length})</option>
        </select>
        <label className="flex min-w-[220px] max-w-md flex-1 items-center gap-2 rounded-lg border border-slate-200 px-3">
          <Search size={14} aria-hidden="true" className="text-black" />
          <input type="search" value={titleSearch} onChange={(event) => setTitleSearch(event.target.value)}
            aria-label="Search committee reviews by title" placeholder="Search by title…"
            className="w-full py-2 text-xs outline-none" />
        </label>
      </div>
      {loading ? <p className="px-5 py-4 text-sm text-black">Loading reviews...</p>
        : error ? <div className="px-5 py-4"><ErrorMessage>{error}</ErrorMessage></div>
        : filteredReviews.length ? <div className="divide-y divide-slate-100">
          {filteredReviews.map((review) => review.decisionSubmitted
            ? <div key={review.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              {reviewSummary(review)}
              <div className="flex items-center gap-2">
                <span className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${decisionForReview(review) === 'Rejected'
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : 'border-emerald-200 bg-emerald-50 text-black'}`}>
                  {decisionForReview(review) === 'Accepted' ? 'Accepted by you' : decisionForReview(review) === 'Rejected' ? 'Denied by you' : 'Submitted'}
                </span>
                <ViewButton onClick={() => { setSelectedReviewId(review.id); setError(''); }} />
              </div>
            </div>
            : <div key={review.id}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              {reviewSummary(review)}
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-bold text-black">Pending</span>
                <ViewButton onClick={() => { setSelectedReviewId(review.id); setError(''); }} />
              </div>
            </div>)}
        </div> : <EmptyState>{reviewFilter === 'pending'
          ? pendingReviews.length ? 'No pending reviews match this title.' : 'No quotations are currently waiting for your decision.'
          : reviewFilter === 'submitted'
            ? submittedReviews.length ? 'No submitted reviews match this title.' : 'No decisions have been submitted yet.'
            : reviewFilter === 'accepted'
              ? acceptedReviews.length ? 'No accepted RFQs match this title.' : 'You have not accepted an RFQ yet.'
              : assignedReviews.length ? 'No RFQ reviews match this title.' : 'No RFQs have been sent to you yet.'}</EmptyState>}
    </PageCard>
    {selectedReview && (() => {
      const review = selectedReview;
      const draft = drafts[review.id] || {};
      const decision = draft.decision || '';
      const reason = draft.reason || '';
      const recommendation = review.recommendation || {};
      return <Modal title={`Quotation review · ${review.reference}`} size="xl"
        onClose={() => setSelectedReviewId(null)}>
        <div className="max-h-[75vh] space-y-5 overflow-y-auto pr-1">
          <section className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {[['Requisition', review.requisitionDisplayReference || '—'],
              ['Request title', review.title], ['Department', review.department],
              ['RFQ issued', dateTimeLabel(review.issuedAt)], ['Quotation deadline', dateTimeLabel(review.dueDate)],
              ['Procurement contact', review.recipientName]].map(([label, value]) => <div key={label}>
              <p className="text-[10px] font-bold uppercase text-black">{label}</p>
              <p className="mt-1 text-xs font-semibold">{value || '—'}</p>
            </div>)}
          </section>
          {review.message && <section className="rounded-xl border border-slate-200 p-4">
            <h3 className="text-xs font-extrabold">Message from Procurement</h3>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-black">{review.message}</p>
          </section>}
          <section className="rounded-xl border border-slate-200">
            <h3 className="border-b border-slate-200 px-4 py-3 text-xs font-extrabold">Requested items</h3>
            {review.requestedItems?.length ? <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase"><tr>
                  {['Item', 'Description', 'Quantity', 'Unit'].map((label) => <th key={label} className="px-3 py-2">{label}</th>)}
                </tr></thead>
                <tbody className="divide-y">{review.requestedItems.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                  <td className="px-3 py-2 font-bold">{item.itemName}</td>
                  <td className="px-3 py-2">{item.description || '—'}</td>
                  <td className="px-3 py-2">{item.quantity}</td>
                  <td className="px-3 py-2">{item.unit || 'unit'}</td>
                </tr>)}</tbody>
              </table>
            </div> : <p className="p-4 text-xs text-black">No requested-item details were included.</p>}
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-extrabold">Supplier quotations ({review.responses?.length || 0})</h3>
            {(review.responses || []).map((response) => <article key={response.supplierId}
              className="overflow-hidden rounded-xl border border-slate-200">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 p-4">
                <div>
                  <h4 className="text-sm font-extrabold">{response.supplier}{response.company ? ` · ${response.company}` : ''}</h4>
                  <p className="mt-1 text-xs text-black">{response.recipientEmail || 'No email on record'} · Submitted {dateTimeLabel(response.submittedAt)}</p>
                </div>
                <strong className="text-base">{currency(response.amount)}</strong>
              </div>
              <div className="grid gap-3 p-4 text-xs sm:grid-cols-2">
                <p><strong>Delivery:</strong> {response.deliveryDate ? dateTimeLabel(response.deliveryDate) : response.deliveryDays ? `${response.deliveryDays} days` : 'Not specified'}</p>
                <p><strong>Supplier notes:</strong> {response.notes || '—'}</p>
              </div>
              {response.items?.length ? <div className="overflow-x-auto border-t border-slate-200">
                <table className="w-full min-w-[700px] text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase"><tr>
                    {['Quoted item', 'Description', 'Quantity', 'Unit price', 'Line total', 'Supplier comment'].map((label) =>
                      <th key={label} className="px-3 py-2">{label}</th>)}
                  </tr></thead>
                  <tbody className="divide-y">{response.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                    <td className="px-3 py-2 font-bold">{item.itemName}</td>
                    <td className="px-3 py-2">{item.description || '—'}</td>
                    <td className="px-3 py-2">{item.quantity} {item.unit}</td>
                    <td className="px-3 py-2">{currency(item.unitPrice)}</td>
                    <td className="px-3 py-2 font-semibold">{currency(item.lineTotal)}</td>
                    <td className="px-3 py-2">{item.comment || '—'}</td>
                  </tr>)}</tbody>
                </table>
              </div> : <p className="border-t border-slate-200 p-4 text-xs text-black">No itemized prices were submitted.</p>}
            </article>)}
          </section>
          <section className="rounded-xl border border-brand/40 bg-brand/5 p-4">
            <h3 className="text-sm font-extrabold">Procurement recommendation</h3>
            <p className="mt-2 text-xs"><strong>Recommended supplier:</strong> {recommendation.supplierName || '—'}{recommendation.company ? ` · ${recommendation.company}` : ''}</p>
            {recommendation.amount !== null && recommendation.amount !== undefined &&
              <p className="mt-1 text-xs"><strong>Quoted amount:</strong> {currency(recommendation.amount)}</p>}
            {recommendation.reason && <p className="mt-2 whitespace-pre-wrap text-xs text-black">{recommendation.reason}</p>}
          </section>
          {review.decisionSubmitted ? <section className={`rounded-xl border p-4 ${decisionForReview(review) === 'Rejected'
            ? 'border-red-200 bg-red-50'
            : 'border-emerald-200 bg-emerald-50'}`}>
            <h3 className="text-sm font-extrabold">Your submitted decision</h3>
            <p className="mt-2 text-xs"><strong>Status:</strong> Submitted</p>
            <p className={`mt-1 text-xs font-bold ${decisionForReview(review) === 'Rejected'
              ? 'text-red-700'
              : decisionForReview(review) === 'Accepted' ? 'text-emerald-700' : 'text-black'}`}>
              <strong>Decision:</strong> {decisionForReview(review) === 'Accepted' ? 'Accept'
                : decisionForReview(review) === 'Rejected' ? 'Deny' : '—'}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-xs"><strong>Reason:</strong> {review.overallDecision?.reason || '—'}</p>
            {review.overallDecision?.responderName && <p className="mt-1 text-xs">
              <strong>Submitted by:</strong> {review.overallDecision.responderName}
            </p>}
          </section> : <section className="border-t border-slate-200 pt-4">
            <h3 className="text-xs font-extrabold">Your decision on the recommendation</h3>
            <div className="mt-3 flex flex-wrap gap-4 text-xs font-bold">
              <label className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 ${decision === 'Accept'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 bg-white text-black'}`}>
                <input type="radio" className="accent-emerald-600" name={`rfq-review-${review.id}`} checked={decision === 'Accept'} onChange={() => setDraft(review.id, { decision: 'Accept' })} />
                Accept
              </label>
              <label className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 ${decision === 'Deny'
                ? 'border-red-300 bg-red-50 text-red-700'
                : 'border-slate-200 bg-white text-black'}`}>
                <input type="radio" className="accent-red-600" name={`rfq-review-${review.id}`} checked={decision === 'Deny'} onChange={() => setDraft(review.id, { decision: 'Deny' })} />
                Deny
              </label>
            </div>
            <label className="mt-3 block text-xs font-bold">Reason
              <textarea rows={3} className="field h-auto py-2" value={reason}
                onChange={(event) => setDraft(review.id, { reason: event.target.value })}
                placeholder="Give a reason for your decision" />
            </label>
            {error && <div className="mt-3"><ErrorMessage>{error}</ErrorMessage></div>}
            <div className="mt-4 flex justify-end">
              <button type="button" disabled={savingId === review.id} onClick={() => submit(review)}
                className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
                {savingId === review.id ? 'Saving...' : 'Submit decision'}
              </button>
            </div>
          </section>}
        </div>
      </Modal>;
    })()}
  </>;
}
export default function RfqsPage({
  rfqs = [], requisitions = [], suppliers = [], quotations = [], user = {}, query = {},
  initialRequisitionId, autoOpenCreate = false,
  onCreate, onLoadQuotes, onAward, onLoadEmailDeliveries,
  onRetryFailedEmails, onResendRfqEmail, onSendToCommittee, onPreviewCommittee,
  onLoadCommitteeReviews, onResendCommitteeReview,
  dateFilter, onDateFilterChange, portalApi = null
}) {
  const sendingRfq = useRef(false);
  const notificationRfqHandled = useRef('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [committeeReviews, setCommitteeReviews] = useState([]);
  const [createOpen, setCreateOpen] = useState(autoOpenCreate || Boolean(query.requisition));
  const [activeRfq, setActiveRfq] = useState(null);
  const [detailRfq, setDetailRfq] = useState(null);
  const [responseFilter, setResponseFilter] = useState('all');
  const [responseDetails, setResponseDetails] = useState(null);
  const [responsesLoading, setResponsesLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [emailData, setEmailData] = useState(null);
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [committeeBusy, setCommitteeBusy] = useState(false);
  const [selectedRfqIds, setSelectedRfqIds] = useState([]);
  const reviewRfqIds = useMemo(() => selectedRfqIds.map(Number), [selectedRfqIds]);

  const [statusFilter, setStatusFilter] = useState(query.status || '');
  const assignedRoles = rolesForUser(user);
  const canAward = assignedRoles.some((role) => ['admin', 'committee'].includes(role))
    && canAccessPermission(user, 'review', 'Quotation');
  const canSendToCommittee = assignedRoles.some((role) => ['admin', 'procurement'].includes(role))
    && canAccessPermission(user, 'manage', 'RFQ');
  const canCreateRfq = canAccessPermission(user, 'manage', 'RFQ');
  const committeeOnly = assignedRoles.includes('committee') &&
    !assignedRoles.some((role) => ['admin', 'procurement'].includes(role));

  useEffect(() => {
    setStatusFilter(query.status || '');
  }, [query.status]);

  const loadEmailStatus = useCallback(async (rfqId) => {
    if (!onLoadEmailDeliveries || !rfqId) return;
    setEmailLoading(true);
    try { setEmailData(await onLoadEmailDeliveries(rfqId)); }
    catch (exception) { setError(exception.message || 'Email delivery status could not be loaded.'); }
    finally { setEmailLoading(false); }
  }, [onLoadEmailDeliveries]);

  const loadCommitteeReviews = useCallback(async (rfqId) => {
    if (!onLoadCommitteeReviews || !rfqId) { setCommitteeReviews([]); return; }
    try {
      const result = await onLoadCommitteeReviews(rfqId);
      setCommitteeReviews(result.reviews || []);
    } catch (exception) {
      setCommitteeReviews([]);
      setError(exception.message || 'Committee decisions could not be loaded.');
    }
  }, [onLoadCommitteeReviews]);

  async function resendCommitteeLink(review) {
    if (!onResendCommitteeReview || !detailRfq) return;
    if (!window.confirm(`Resend the decision link to ${review.recipientEmail}? The same private link will be used.`)) return;
    setCommitteeBusy(true); setError(''); setNotice('');
    try {
      const result = await onResendCommitteeReview(detailRfq.id, review.id);
      setNotice(result.message || `Decision link resent to ${review.recipientEmail}.`);
      await loadCommitteeReviews(detailRfq.id);
    } catch (exception) {
      setError(exception.message || 'The decision link could not be resent.');
    } finally {
      setCommitteeBusy(false);
    }
  }

  useEffect(() => {
    setCommitteeReviews([]);
    if (detailRfq?.id) loadCommitteeReviews(detailRfq.id);
  }, [detailRfq?.id, loadCommitteeReviews]);

  async function createRfq(form) {
    if (sendingRfq.current) throw new Error('This RFQ is already being sent. Please wait.');
    sendingRfq.current = true;
    try {
      const result = await onCreate(form);
      setNotice(result.duplicate
        ? 'This RFQ was already submitted. Existing email delivery statuses are shown below; no duplicate was created.'
        : emailResultNotice(result.emailDelivery));
      setCreateOpen(false);
      if (result.id) {
        const createdRfq = { id: result.id, reference: result.reference, status: 'Sent' };
        setDetailRfq(createdRfq);
        setResponseDetails(null);
        setResponsesLoading(true);
        try { setResponseDetails(await onLoadQuotes(result.id)); }
        catch (exception) { setError(exception.message || 'RFQ details could not be loaded.'); }
        finally { setResponsesLoading(false); }
        await loadEmailStatus(result.id);
      }
      return result;
    } finally { sendingRfq.current = false; }
  }

  async function viewQuotes(rfq) {
    setDetailRfq(rfq); setResponseDetails(null); setError(''); setNotice('');
    setResponsesLoading(true);
    try { setResponseDetails(await onLoadQuotes(rfq.id)); }
    catch (exception) { setError(exception.message); }
    finally { setResponsesLoading(false); }
  }

  // Notification links point here with ?rfq=<id>; open that RFQ's responses.
  useEffect(() => {
    if (!query.rfq || !rfqs.length || notificationRfqHandled.current === String(query.rfq)) return;
    const match = rfqs.find((rfq) => String(rfq.id) === String(query.rfq));
    if (!match) return;
    notificationRfqHandled.current = String(query.rfq);
    setDetailRfq(match); setResponseDetails(null); setError(''); setNotice('');
    if (onLoadQuotes) {
      setResponsesLoading(true);
      onLoadQuotes(match.id)
        .then(setResponseDetails)
        .catch((exception) => setError(exception.message))
        .finally(() => setResponsesLoading(false));
    }
  }, [query.rfq, rfqs, activeRfq?.id, onLoadQuotes]);

  async function viewEmailStatus(rfq) {
    setActiveRfq(rfq); setResponseDetails(null); setError(''); setNotice('');
    setResponsesLoading(true);
    onLoadQuotes(rfq.id)
      .then(setResponseDetails)
      .catch((exception) => setError(exception.message || 'RFQ details could not be loaded.'))
      .finally(() => setResponsesLoading(false));
    await loadEmailStatus(rfq.id);
  }

  async function retryFailed() {
    if (!activeRfq) return;
    setEmailBusy(true); setError('');
    try {
      const result = await onRetryFailedEmails(activeRfq.id);
      setNotice(emailResultNotice(result.result));
      setEmailData(result);
    } catch (exception) { setError(exception.message); }
    finally { setEmailBusy(false); }
  }

  async function resend(delivery) {
    if (!activeRfq) return;
    if (!window.confirm(`Resend the ${delivery.rfqReference} link to ${delivery.recipientEmail}? A new secure link will be issued and earlier links for this Supplier will be revoked after successful delivery.`)) return;
    setEmailBusy(true); setError('');
    try {
      const result = await onResendRfqEmail(activeRfq.id, delivery.id);
      setNotice(`Link resent to ${delivery.recipientEmail}. ${emailResultNotice(result.result)}`);
      setEmailData(result);
    } catch (exception) { setError(exception.message); }
    finally { setEmailBusy(false); }
  }

  async function award(quotationId) {
    try {
      const rfqId = (activeRfq || detailRfq).id;
      await onAward(rfqId, quotationId);
      setResponseDetails(await onLoadQuotes(rfqId));
      setError('');
    }
    catch (exception) { setError(exception.message); }
  }

  const summary = emailData?.summary;
  const deliveries = emailData?.deliveries || [];
  const respondedCount = rfqs.filter((rfq) => (rfq.responses || []).length > 0).length;
  const report = reportForPage('RFQs');
  const reportParams = {
    status: statusFilter,
    hasResponses: responseFilter === 'responded' ? 'yes' : responseFilter === 'awaiting' ? 'no' : ''
  };
  const reportUser = user?.name
    ? { name: user.name, roleLabel: roleLabel(user.role), department: user.department }
    : null;
  const visibleRfqs = rfqs.filter((rfq) => {
    const responded = (rfq.responses || []).length > 0;
    const matchesStatus = !statusFilter || rfq.status === statusFilter;
    const matchesResponses = responseFilter === 'all' || (responseFilter === 'responded' ? responded : !responded);
    return matchesStatus && matchesResponses;
  });
  const eligibleVisibleRfqs = visibleRfqs.filter((rfq) => (rfq.responses || []).length > 0);
  const allVisibleEligibleSelected = eligibleVisibleRfqs.length > 0 &&
    eligibleVisibleRfqs.every((rfq) => selectedRfqIds.includes(String(rfq.id)));
  const selectedRfq = selectedRfqIds.length === 1
    ? rfqs.find((rfq) => String(rfq.id) === selectedRfqIds[0])
    : null;
  const loadedResponseDetails = String(responseDetails?.rfq?.id) === String(detailRfq?.id) ? responseDetails : null;

  function toggleRfqSelection(rfqId) {
    const id = String(rfqId);
    setSelectedRfqIds((selected) => selected.includes(id)
      ? selected.filter((selectedId) => selectedId !== id)
      : [...selected, id]);
  }

  function toggleVisibleRfqSelection() {
    const visibleIds = eligibleVisibleRfqs.map((rfq) => String(rfq.id));
    setSelectedRfqIds((selected) => {
      if (allVisibleEligibleSelected) return selected.filter((id) => !visibleIds.includes(id));
      return [...new Set([...selected, ...visibleIds])];
    });
  }

  function openCommitteeReview() {
    if (!onPreviewCommittee || !selectedRfqIds.length) return;
    setError('');
    setNotice('');
    setReviewOpen(true);
  }

  function viewCommitteeResults() {
    if (!selectedRfq) return;
    viewQuotes(selectedRfq);
  }

  async function sendCommitteeReview(payload) {
    setCommitteeBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await onSendToCommittee(payload);
      setNotice(`Email provider accepted the review form for ${result.accepted} of ${result.total} selected committee member${result.total === 1 ? '' : 's'}; provider acceptance does not confirm inbox delivery.`);
      const failures = (result.deliveries || []).filter((delivery) => delivery.status !== 'Accepted by Email Provider');
      if (failures.length) {
        setError(`Could not send to ${failures.map((delivery) => `${delivery.email}: ${delivery.error || delivery.status}`).join('; ')}`);
      } else {
        setSelectedRfqIds([]);
      }
      if (detailRfq?.id && (payload.rfqIds || []).map(Number).includes(Number(detailRfq.id))) {
        await loadCommitteeReviews(detailRfq.id);
      }
      return result;
    } catch (exception) {
      setError(exception.message || 'The selected RFQs could not be sent to the Procurement Committee.');
      throw exception;
    } finally {
      setCommitteeBusy(false);
    }
  }

  return <>
    {!committeeOnly && notice && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-black">{notice}</div>}
    {!committeeOnly && error && <div className="mb-4"><ErrorMessage>{error}</ErrorMessage></div>}

    {committeeOnly && <div className="mb-6">
      <CommitteeReviewsPanel portalApi={portalApi} user={user} />
    </div>}

    {!committeeOnly && <>
    <ReportToolbar
      report={report}
      dateFilter={dateFilter}
      onDateFilterChange={onDateFilterChange}
      params={reportParams}
      user={reportUser}
      printLabel="Print RFQ register"
      scope="matching RFQs"
      dateFilterFromToOnly
      dateFilterContent={<>
        <label className="block min-w-0">
          <span className="block text-[10px] font-bold uppercase leading-4 tracking-[.08em] text-black">RFQ status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="field mt-0">
            <option value="">All statuses</option>
            {['Draft', 'Sent', 'Evaluating', 'Awarded', 'Completed', 'Closed'].map((status) =>
              <option key={status} value={status}>{status}</option>)}
          </select>
        </label>
        <label className="block min-w-0">
          <span className="block text-[10px] font-bold uppercase leading-4 tracking-[.08em] text-black">Filter by response</span>
          <select value={responseFilter} onChange={(event) => setResponseFilter(event.target.value)} className="field mt-0">
            <option value="all">All RFQs</option>
            <option value="responded">Supplier responded</option>
            <option value="awaiting">Awaiting response</option>
          </select>
        </label>
      </>}
    />

    <PageCard title="RFQs" description={`${visibleRfqs.length} of ${rfqs.length} RFQs · ${respondedCount} with supplier responses`}
        action={<div className="flex flex-wrap justify-end gap-2">
          {canCreateRfq && <button type="button" onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black">
            <Plus size={14} />Create RFQ
          </button>}
          {canSendToCommittee && <button type="button" onClick={openCommitteeReview}
            disabled={!selectedRfqIds.length || committeeBusy}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-xs font-bold text-black hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-50">
            <Send size={14} />{committeeBusy ? 'Sending…' : `Send to Committee${selectedRfqIds.length ? ` (${selectedRfqIds.length})` : ''}`}
          </button>}
          {canSendToCommittee && <ViewButton onClick={viewCommitteeResults}
            disabled={!selectedRfq || committeeBusy}
            title={!selectedRfq ? 'Select exactly one RFQ to view committee results' : 'View committee results for the selected RFQ'}
          >View Commit Results</ViewButton>}
        </div>}>
      {visibleRfqs.length ? <div className="overflow-x-auto"><table className="w-full min-w-[1160px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase text-black"><tr>
        {canSendToCommittee && <th className="px-3 py-3">
          <input type="checkbox" checked={allVisibleEligibleSelected} disabled={!eligibleVisibleRfqs.length || committeeBusy}
            onChange={toggleVisibleRfqSelection} aria-label="Select all RFQs with supplier responses shown" />
        </th>}
        {['RFQ', 'Requisition', 'Due date', 'Suppliers', 'Quotes', 'Supplier responses', 'Status', 'Email status', 'Actions'].map((cell) => <th key={cell} className="px-5 py-3">{cell}</th>)}
      </tr></thead><tbody className="divide-y">{visibleRfqs.map((rfq) => <tr key={rfq.id}>
        {canSendToCommittee && <td className="px-3 py-4">
          <input type="checkbox" checked={selectedRfqIds.includes(String(rfq.id))}
            disabled={!(rfq.responses || []).length || committeeBusy}
            onChange={() => toggleRfqSelection(rfq.id)}
            aria-label={`Select ${rfq.reference} for Procurement Committee`} />
        </td>}
        <td className="px-5 py-4 font-bold">
          <button type="button" onClick={() => viewQuotes(rfq)} className="text-black hover:underline">{rfq.reference}</button>
        </td>
        <td className="px-5 py-4">{rfq.requisitionDisplayReference || '—'}</td>
        <td className="px-5 py-4">{dateTimeLabel(rfq.dueDate)}</td>
        <td className="px-5 py-4">{rfq.invitedSuppliers}</td>
        <td className="px-5 py-4">{rfq.quotations}</td>
        <td className="max-w-[320px] px-5 py-4">
          {(rfq.responses || []).length ? <div className="space-y-1">
            {rfq.responses.slice(0, 3).map((response) => <div key={response.id} className="rounded bg-emerald-50 px-2 py-1">
              <div className="font-bold text-black">{response.supplier} · {currency(response.amount)}</div>
              {(response.notes || response.items?.some((item) => item.comment)) && <div className="truncate text-[10px] text-black" title={response.notes || response.items?.find((item) => item.comment)?.comment || ''}>
                {response.notes || response.items?.find((item) => item.comment)?.comment || ''}
              </div>}
            </div>)}
            {rfq.responses.length > 3 && <div className="text-[10px] text-black">+{rfq.responses.length - 3} more</div>}
          </div> : <span className="text-black">No replies yet</span>}
        </td>
        <td className="px-5 py-4">{rfq.status}{rfq.selectedSupplier && <div className="text-[10px] text-black">{rfq.selectedSupplier}</div>}</td>
        <td className="px-5 py-4"><button onClick={() => viewEmailStatus(rfq)} className="font-bold text-black">Email status</button></td>
        <td className="px-5 py-4"><ViewButton onClick={() => viewQuotes(rfq)}>
          {(rfq.responses || []).length ? `View responses (${rfq.responses.length})` : 'View RFQ details'}
        </ViewButton></td>
      </tr>)}</tbody></table></div> : <EmptyState>{rfqs.length ? 'No RFQs match this response filter.' : 'No RFQs have been created.'}</EmptyState>}
    </PageCard>

    {detailRfq && <Modal title={`RFQ details and supplier responses · ${detailRfq.reference}`} size="2xl" onClose={() => setDetailRfq(null)}>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
        <span className="text-[10px] font-bold uppercase tracking-wider text-black">{detailRfq.reference} · RFQ record</span>
        <div className="flex flex-wrap items-center gap-2">
          <PrintButton label="Print" />
          <DownloadButton type="rfq" id={detailRfq.id} format="pdf" label="Download PDF" />
          <DownloadButton type="rfq" id={detailRfq.id} format="xlsx" label="Download Excel" />
        </div>
      </div>
        {responsesLoading ? <div role="status" className="p-5 text-sm text-black">Loading RFQ and supplier response details…</div> :
          loadedResponseDetails ? <>
            <DocumentSheet label="Official request for quotation">
              <DocumentHeader meta={[
                loadedResponseDetails.rfq.requisitionDisplayReference || '—',
                loadedResponseDetails.rfq.status,
                dateTimeLabel(loadedResponseDetails.rfq.issuedAt)
              ]} />
              <DocumentTitle subtitle={loadedResponseDetails.rfq.title}>REQUEST FOR QUOTATION</DocumentTitle>

              <DocumentInfo>
                <DocumentField label="RFQ reference" value={loadedResponseDetails.rfq.reference} />
                <DocumentField label="Requisition" value={loadedResponseDetails.rfq.requisitionDisplayReference || '—'} />
                <DocumentField label="Request title" value={loadedResponseDetails.rfq.title} />
                <DocumentField label="Department" value={loadedResponseDetails.rfq.department || '—'} />
                <DocumentField label="Sent" value={dateTimeLabel(loadedResponseDetails.rfq.issuedAt)} />
                <DocumentField label="Response deadline" value={dateTimeLabel(loadedResponseDetails.rfq.dueDate)} />
                <DocumentField label="RFQ status" value={loadedResponseDetails.rfq.status} />
              </DocumentInfo>

              <DocumentSection title="Invitation sent to suppliers">
                {loadedResponseDetails.rfq.message && <div className="max-h-44 overflow-auto border border-subtle bg-white p-3 text-xs leading-5">
                  <div className="font-bold">Message from Procurement</div>
                  <p className="mt-1 whitespace-pre-wrap text-black">{loadedResponseDetails.rfq.message}</p>
                </div>}
                <h4 className="mt-4 text-xs font-bold">Items included in the invitation</h4>
                {loadedResponseDetails.rfq.requestedItems?.length ? <div className="mt-2 overflow-x-auto">
                  <table className="official-table">
                    <thead><tr>{['Item', 'Quantity'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                    <tbody>{loadedResponseDetails.rfq.requestedItems.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                      <td className="font-semibold">{item.itemName}</td>
                      <td>{item.quantity} {item.unit}</td>
                    </tr>)}</tbody>
                  </table>
                </div> : <p className="mt-2 text-xs text-black">No requested item details were found.</p>}
              </DocumentSection>

              <DocumentSection title={`Supplier responses (${loadedResponseDetails.quotations.length})`}>
                {loadedResponseDetails.quotations.length ? <div className="space-y-3">
                  {loadedResponseDetails.quotations.map((quote) => <div key={quote.id} className="border border-subtle bg-white p-3">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-2">
                      <h4 className="text-sm font-extrabold">Supplier response · {quote.supplier}</h4>
                      <span className="text-[10px] text-black">Submitted {dateTimeLabel(quote.submittedAt)}</span>
                    </div>
                    <DocumentInfo>
                      <DocumentField label="Supplier contact" value={quote.supplierContact || '—'} />
                      <DocumentField label="Supplier email" value={<span className="break-all">{quote.supplierEmail || 'No email on file'}</span>} />
                      <DocumentField label="Supplier phone" value={quote.supplierPhone || '—'} />
                      <DocumentField label="Amount" value={currency(quote.amount)} />
                      <DocumentField label="Delivery days" value={quote.deliveryDays ?? '—'} />
                      <DocumentField label="Delivery date" value={quote.deliveryDate ? dateTimeLabel(quote.deliveryDate) : '—'} />
                      <DocumentField label="Company" value={quote.company || '—'} />
                      <DocumentField label="Quality score" value={`${Number(quote.qualityScore) || 0}/5`} />
                      <DocumentField label="Rating score" value={`${Number(quote.ratingScore) || 0}/5`} />
                      <DocumentField label="Notes" value={quote.notes || 'N/A'} wide />
                      <DocumentField label="Submitted" value={dateTimeLabel(quote.submittedAt)} />
                      <DocumentField label="Status" value={quote.selected ? 'Selected supplier' : 'Submitted'} />
                    </DocumentInfo>
                    <DocumentSection title="Supplier itemized prices">
                      {quote.items.length ? <div className="overflow-x-auto">
                        <table className="official-table" style={{ minWidth: '860px' }}>
                          <colgroup>
                            {['14%', '22%', '9%', '17%', '20%', '18%'].map((width, index) => <col key={index} style={{ width }} />)}
                          </colgroup>
                          <thead><tr>{['Item', 'Description', 'Quantity', 'Unit price', 'Line total', 'Supplier comment'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                          <tbody>{quote.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                            <td className="font-semibold">{item.itemName}</td>
                            <td>{item.description || '—'}</td>
                            <td>{item.quantity} {item.unit}</td>
                            <td>{stackedAmount(item.unitPrice)}</td>
                            <td className="font-bold">{stackedAmount(item.lineTotal)}</td>
                            <td className="whitespace-pre-wrap">{item.comment || '—'}</td>
                          </tr>)}</tbody>
                        </table>
                      </div> : <p className="text-xs text-black">No itemized prices were submitted.</p>}
                    </DocumentSection>
                    <div className="no-print">
                      {canAward && <div className="mt-3 flex justify-end">
                        <button disabled={quote.selected || !['Sent', 'Evaluating'].includes(detailRfq.status)} onClick={() => award(quote.id)} className="no-print rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black disabled:opacity-40">
                          {quote.selected ? 'Selected supplier' : 'Select supplier'}
                        </button>
                      </div>}
                    </div>
                  </div>)}
                </div> : <EmptyState>No supplier responses have been received for this RFQ.</EmptyState>}
              </DocumentSection>

              {(committeeReviews.length > 0 || canSendToCommittee) && <DocumentSection title={`Committee decisions received (${committeeReviews.length})`}>
                {committeeReviews.length ? <div className="space-y-3">
                  {committeeReviews.map((review) => <div key={review.id} className="border border-subtle">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle bg-white px-3 py-2">
                      <h4 className="text-xs font-extrabold">{review.recipientName} · {review.recipientEmail}</h4>
                      <div className="flex items-center gap-2">
                        {canSendToCommittee && !review.submittedAt && <button
                          type="button"
                          disabled={committeeBusy}
                          onClick={() => resendCommitteeLink(review)}
                          className="no-print inline-flex items-center gap-1 rounded-lg border border-brand px-2 py-1 text-[10px] font-bold text-black disabled:opacity-50">
                          <RefreshCw size={12} />Resend link
                        </button>}
                        <span className="text-[10px] font-bold">
                          {review.submittedAt ? `Submitted ${dateTimeLabel(review.submittedAt)}` : 'Awaiting decision'}
                        </span>
                      </div>
                    </div>
                    <div className="px-3 py-3">
                      {review.decisions?.length
                        ? <ul className="space-y-2">
                          {review.decisions.map((decision) => <li key={`${review.id}-${decision.supplierId}`} className="border border-subtle bg-white p-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold">{decision.supplier}</span>
                              <span className={`text-[10px] font-bold ${decision.decision === 'Rejected'
                                ? 'text-red-700'
                                : decision.decision === 'Accepted' ? 'text-emerald-700' : 'text-black'}`}>
                                {decision.decision === 'Rejected' ? 'Deny' : decision.decision}
                              </span>
                            </div>
                            <p className="mt-1 text-black">Submitted by <strong className="text-black">{decision.responderName || review.recipientName}</strong>{decision.decidedAt ? ` · ${dateTimeLabel(decision.decidedAt)}` : ''}</p>
                            {decision.reason && <p className="mt-1 whitespace-pre-wrap text-black">Reason: {decision.reason}</p>}
                          </li>)}
                        </ul> : <p className="text-xs text-black">No decisions have been submitted from this link yet.</p>}
                    </div>
                  </div>)}
                </div> : <p className="text-xs text-black">No committee results are available for this RFQ yet.</p>}
              </DocumentSection>}

              <DocumentFooter reference={loadedResponseDetails.rfq.reference} note="Request for quotation" />
            </DocumentSheet>
          </> : <EmptyState>RFQ details could not be loaded.</EmptyState>}
    </Modal>}

    {activeRfq && <div className="mt-5"><PageCard title={`Email delivery · ${activeRfq.reference}`} description=" SMTP acceptance is shown as Accepted by Email Provider, never as Delivered"
      action={summary?.Failed > 0 && <button disabled={emailBusy} onClick={retryFailed} className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black disabled:opacity-50"><RefreshCw size={13} />Retry failed emails</button>}>
      {emailLoading && <div className="p-5 text-sm text-black">Loading delivery status…</div>}
      {!emailLoading && !emailData && <EmptyState>Select “Email status” on an RFQ to see individual delivery records.</EmptyState>}
      {!emailLoading && summary && <>
        <div className="grid gap-3 px-5 pb-4 sm:grid-cols-3 lg:grid-cols-6">
          {[['Suppliers', summary.suppliers], ['Accepted by provider', summary['Accepted by Email Provider']], ['Delivered', summary.Delivered], ['Opened', summary.Opened], ['Failed', summary.Failed], ['Pending', summary.Pending]].map(([label, value]) => <div key={label} className="rounded-lg border bg-slate-50 px-3 py-2"><div className="text-[10px] uppercase tracking-wide text-black">{label}</div><div className="mt-1 text-lg font-extrabold">{value || 0}</div></div>)}
        </div>
        {deliveries.length ? <div className="overflow-x-auto"><table className="w-full min-w-[1080px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase text-black"><tr>{['Supplier', 'Recipient', 'Status', 'Link status', 'Attempts', 'Sent', 'Provider message ID', 'Opened', 'Failure reason', ''].map((cell) => <th key={cell} className="px-4 py-3">{cell}</th>)}</tr></thead><tbody className="divide-y">{deliveries.map((delivery) => <tr key={delivery.id}>
          <td className="px-4 py-3 font-bold">{delivery.supplier}</td>
          <td className="px-4 py-3">{delivery.recipientEmail || <span className="text-black">No valid email</span>}</td>
          <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${statusClass(delivery.status)}`}>{delivery.status}</span></td>
          <td className="px-4 py-3 font-semibold">{delivery.linkStatus || 'Not issued'}{delivery.linkExpiresAt && <span className="mt-1 block text-[10px] text-black">Expires {dateTimeLabel(delivery.linkExpiresAt)}</span>}</td>
          <td className="px-4 py-3">{delivery.attempts}</td>
          <td className="px-4 py-3">{dateTimeLabel(delivery.sentAt)}</td>
          <td className="max-w-[180px] truncate px-4 py-3 font-mono text-[10px] text-black" title={delivery.providerMessageId || ''}>{delivery.providerMessageId || '—'}</td>
          <td className="px-4 py-3">{dateTimeLabel(delivery.openedAt)}</td>
          <td className="max-w-[220px] px-4 py-3 text-black">{delivery.errorDetails?.message || '—'}</td>
          <td className="px-4 py-3"><button disabled={emailBusy} onClick={() => resend(delivery)} className="inline-flex items-center gap-1 font-bold text-black disabled:opacity-50"><Send size={12} />Replace link</button></td>
        </tr>)}</tbody></table></div> : <EmptyState>No Supplier invitations were recorded for this RFQ.</EmptyState>}
      </>}
    </PageCard></div>}

    {reviewOpen && <CommitteeReviewModal
      rfqIds={reviewRfqIds}
      onClose={() => setReviewOpen(false)}
      onPreview={onPreviewCommittee}
      onSend={sendCommitteeReview}
    />}
    {createOpen && <RFQForm requisitions={requisitions} suppliers={suppliers} initialRequisitionId={initialRequisitionId || query.requisition} onClose={() => setCreateOpen(false)} onSubmit={createRfq} />}
    </>}
  </>;
}
