import { useEffect, useRef, useState } from 'react';
import { Plus, Pencil, Trash2, MessageSquare, CheckCircle2, XCircle } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import { limitPhoneInput, phoneInputProps } from '../utils/phone.js';
import { dateTimeLabel } from '../utils/format.js';

function CommitteeMemberForm({ member, onClose, onSubmit }) {
  const [form, setForm] = useState({
    firstName: member?.firstName || '',
    lastName: member?.lastName || '',
    email: member?.email || '',
    phone: member?.phone || ''
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onSubmit(form);
      onClose();
    } catch (exception) {
      setError(exception.message || 'The committee member could not be saved.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Modal
    title={member ? `Edit committee member - ${member.firstName} ${member.lastName}` : 'Add committee member'}
    onClose={() => !busy && onClose()}
    dismissible={!busy}
  >
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-bold">
          First name
          <input required maxLength={100} value={form.firstName}
            onChange={(event) => setForm({ ...form, firstName: event.target.value })} className="field" />
        </label>
        <label className="block text-xs font-bold">
          Last name
          <input required maxLength={100} value={form.lastName}
            onChange={(event) => setForm({ ...form, lastName: event.target.value })} className="field" />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-bold">
          Email
          <input required type="email" maxLength={190} value={form.email}
            onChange={(event) => setForm({ ...form, email: event.target.value })} className="field" />
        </label>
        <label className="block text-xs font-bold">
          Phone number
          <input required {...phoneInputProps} value={form.phone}
            onChange={(event) => setForm({ ...form, phone: limitPhoneInput(event.target.value) })} className="field" />
        </label>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <button type="button" disabled={busy} onClick={onClose}
          className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold disabled:opacity-60">Cancel</button>
        <button type="submit" disabled={busy}
          className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
          {busy ? 'Saving...' : member ? 'Save changes' : 'Add member'}
        </button>
      </div>
    </form>
  </Modal>;
}

function ReviewCard({ review, onSubmit }) {
  const [decision, setDecision] = useState(review?.submittedDecision?.decision === 'Rejected' ? 'Deny' : review?.submittedDecision?.decision === 'Accepted' ? 'Accept' : '');
  const [reason, setReason] = useState(review?.submittedDecision?.reason || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const recommendation = review?.recommendation;
  const submitted = review?.decisionSubmitted;

  async function submit() {
    if (busy) return;
    if (!decision) { setError('Select Accept or Deny.'); return; }
    if (!reason.trim()) { setError('Please give a reason.'); return; }
    setBusy(true); setError(''); setSaved('');
    try {
      const result = await onSubmit(review.id, { decision, reason: reason.trim() });
      setSaved(result?.message || 'Decision saved.');
    } catch (e) {
      setError(e.message || 'Could not save your decision.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-[10px] font-bold uppercase text-black/70">RFQ {review.reference} · {review.requisitionDisplayReference || '—'}</p>
        <h3 className="mt-1 text-sm font-extrabold">{review.title || 'Supplier recommendation review'}</h3>
        <p className="mt-1 text-xs text-black">Requested by {review.department || 'Department'} · Issued {dateTimeLabel(review.issuedAt || review.sentAt)}</p>
      </div>
      <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${submitted ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
        {submitted ? 'Decision submitted' : 'Awaiting your decision'}
      </span>
    </div>

    <div className="mt-4 rounded-lg border border-brand/30 bg-brand/5 p-3">
      <p className="text-[10px] font-bold uppercase text-black/70">Recommended supplier (by Procurement)</p>
      <p className="mt-1 text-sm font-extrabold">{recommendation?.supplierName || 'No recommendation found'}</p>
      <p className="mt-1 text-xs text-black">{recommendation?.reason || ''}</p>
      {recommendation?.amount !== null && recommendation?.amount !== undefined && <p className="mt-1 text-xs font-semibold">Quoted amount: {Number(recommendation.amount).toLocaleString()}</p>}
    </div>

    {Array.isArray(review.responses) && review.responses.length > 0 && <div className="mt-4">
      <p className="text-[10px] font-bold uppercase text-black/70 mb-2">Supplier responses</p>
      <div className="space-y-2">
        {review.responses.map((r) => <div key={r.supplierId} className="rounded-lg border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold">{r.supplier}{r.company ? <span className="font-normal text-black/70"> · {r.company}</span> : null}</p>
            <p className="text-xs font-semibold">{r.amount !== null && r.amount !== undefined ? Number(r.amount).toLocaleString() : 'No amount'}</p>
          </div>
          {r.notes && <p className="mt-1 text-xs text-black">{r.notes}</p>}
        </div>)}
      </div>
    </div>}

    <div className="mt-4 border-t border-slate-100 pt-4">
      <p className="text-xs font-bold">Your decision</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <label className="inline-flex items-center gap-2 text-xs font-bold">
          <input type="radio" name={`decision-${review.id}`} checked={decision === 'Accept'} onChange={() => setDecision('Accept')} />
          <span className="inline-flex items-center gap-1"><CheckCircle2 size={14} />Accept</span>
        </label>
        <label className="inline-flex items-center gap-2 text-xs font-bold">
          <input type="radio" name={`decision-${review.id}`} checked={decision === 'Deny'} onChange={() => setDecision('Deny')} />
          <span className="inline-flex items-center gap-1"><XCircle size={14} />Deny</span>
        </label>
      </div>
      <label className="mt-3 block text-xs font-bold">
        Reason
        <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="field h-auto py-2" placeholder="Give a reason for your decision" />
      </label>
      <ErrorMessage>{error}</ErrorMessage>
      {saved && <p className="mt-2 text-xs font-semibold text-emerald-700">{saved}</p>}
      <div className="mt-3 flex justify-end">
        <button type="button" disabled={busy} onClick={submit} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
          {busy ? 'Saving...' : submitted ? 'Update decision' : 'Submit decision'}
        </button>
      </div>
    </div>
  </div>;
}

export default function ProcurementCommitteePage({
  members = [], search = '', onCreate, onUpdate, onDelete, onMessage, canManage = true, currentUserId = null, portalApi = null, user = null
}) {
  const [showForm, setShowForm] = useState(false);
  const [editingMember, setEditingMember] = useState(null);
  const [deletingMember, setDeletingMember] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleting = useRef(false);
  const [reviews, setReviews] = useState([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState('');

  const filteredMembers = members.filter((member) =>
    `${member.firstName} ${member.lastName} ${member.email} ${member.phone}`
      .toLowerCase().includes(search.trim().toLowerCase())
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!portalApi?.getMyCommitteeReviews) return;
      setReviewsLoading(true); setReviewsError('');
      try {
        const res = await portalApi.getMyCommitteeReviews();
        if (!cancelled) setReviews(res?.reviews || []);
      } catch (e) {
        if (!cancelled) setReviewsError(e.message || 'Could not load committee reviews.');
      } finally {
        if (!cancelled) setReviewsLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [portalApi, user?.email]);

  async function submitDecision(reviewId, payload) {
    const result = await portalApi.submitMyCommitteeDecision(reviewId, payload);
    const res = await portalApi.getMyCommitteeReviews();
    setReviews(res?.reviews || []);
    return result;
  }

  async function updateMember(form) {
    await onUpdate(editingMember.id, form);
    setEditingMember(null);
  }

  async function deleteMember() {
    if (!deletingMember || deleting.current) return;
    deleting.current = true;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await onDelete(deletingMember.id);
      setDeletingMember(null);
    } catch (exception) {
      setDeleteError(exception.message || 'The committee member could not be deleted.');
    } finally {
      deleting.current = false;
      setDeleteBusy(false);
    }
  }

  return <>
    {portalApi?.getMyCommitteeReviews && <PageCard
      title="Supplier Recommendation Reviews"
      description="Review the supplier recommended by Procurement and submit your Accept/Deny decision here (portal option)."
    >
      {reviewsLoading ? <p className="text-sm text-black">Loading reviews...</p>
        : reviewsError ? <ErrorMessage>{reviewsError}</ErrorMessage>
        : reviews.length ? <div className="space-y-4">{reviews.map((review) => <ReviewCard key={review.id} review={review} onSubmit={submitDecision} />)}</div>
        : <EmptyState>No recommendation reviews assigned to your account yet.</EmptyState>}
    </PageCard>}

    <PageCard
      title="Procurement Committee"
      description={canManage
        ? `${members.length} committee contact${members.length === 1 ? '' : 's'}`
        : `${members.length} committee member${members.length === 1 ? '' : 's'} · Chat with committee members only.`}
      action={canManage ? <button type="button" onClick={() => setShowForm(true)}
        className="flex items-center gap-2 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black">
        <Plus size={14} />Add member
      </button> : null}
    >
      {filteredMembers.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase text-black">
            <tr>{['First name', 'Last name', 'Email', 'Phone number', 'Actions'].map((heading) =>
              <th key={heading} className="px-5 py-3">{heading}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {filteredMembers.map((member) => {
              const userId = Number(member.userId);
              const canMessage = Boolean(onMessage) && Number.isInteger(userId) && userId > 0 && userId !== Number(currentUserId);
              const isSelf = Number.isInteger(userId) && userId > 0 && userId === Number(currentUserId);
              return <tr key={member.id}>
                <td className="px-5 py-4 font-bold">{member.firstName}</td>
                <td className="px-5 py-4">{member.lastName}</td>
                <td className="px-5 py-4">{member.email}</td>
                <td className="px-5 py-4">{member.phone}</td>
                <td className="px-5 py-4">
                  <div className="flex flex-wrap gap-2">
                    {canMessage && <button type="button" onClick={() => onMessage(userId)}
                      aria-label={`Message ${member.firstName} ${member.lastName}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-brand px-2.5 py-1.5 font-bold text-black hover:bg-slate-50">
                      <MessageSquare size={13} />Message
                    </button>}
                    {isSelf && <span className="inline-flex items-center rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-black">You</span>}
                    {!canManage && !canMessage && !isSelf && <span className="text-[11px] text-black">No chat account</span>}
                    {canManage && <button type="button" onClick={() => setEditingMember(member)}
                      aria-label={`Edit ${member.firstName} ${member.lastName}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-bold hover:bg-slate-50">
                      <Pencil size={13} />Edit
                    </button>}
                    {canManage && <button type="button" onClick={() => { setDeletingMember(member); setDeleteError(''); }}
                      aria-label={`Delete ${member.firstName} ${member.lastName}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 font-bold text-black hover:bg-red-50">
                      <Trash2 size={13} />Delete
                    </button>}
                  </div>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div> : <EmptyState>{members.length ? 'No committee members match your search.' : 'No committee members have been added.'}</EmptyState>}
    </PageCard>
    {showForm && <CommitteeMemberForm onClose={() => setShowForm(false)} onSubmit={onCreate} />}
    {editingMember && <CommitteeMemberForm key={editingMember.id} member={editingMember}
      onClose={() => setEditingMember(null)} onSubmit={updateMember} />}
    {deletingMember && <Modal
      title={`Delete committee member - ${deletingMember.firstName} ${deletingMember.lastName}`}
      onClose={() => !deleteBusy && setDeletingMember(null)}
      dismissible={!deleteBusy}
    >
      <div className="space-y-4">
        <p className="text-sm text-black">
          Permanently delete <strong>{deletingMember.firstName} {deletingMember.lastName}</strong> from the committee contact directory?
        </p>
        <ErrorMessage>{deleteError}</ErrorMessage>
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" disabled={deleteBusy} onClick={() => setDeletingMember(null)}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold disabled:opacity-60">Cancel</button>
          <button type="button" disabled={deleteBusy} onClick={deleteMember}
            className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
            {deleteBusy ? 'Deleting...' : <><Trash2 size={14} />Delete member</>}
          </button>
        </div>
      </div>
    </Modal>}
  </>;
}
