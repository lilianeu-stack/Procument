import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { api } from '../../services/api.js';
import { dateLabel, currency } from '../../utils/format.js';

export default function EmergencyPaymentApprovalPage({ token }) {
  const [approval, setApproval] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [decision, setDecision] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) {
      setError('This approval link is missing its access token.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await api(`/emergency-payment-approvals/${encodeURIComponent(token)}`);
      setApproval(result.approval);
    } catch (exception) {
      setError(exception.message || 'This approval link could not be opened.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function submitDecision() {
    if (!decision) return;
    if (!comment.trim()) {
      setError(decision === 'Rejected'
        ? 'A rejection reason is required.'
        : 'An approval reason is required.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api(`/emergency-payment-approvals/${encodeURIComponent(token)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment: comment.trim() })
      });
      setApproval(result.approval);
      setDecision('');
      setComment('');
      setNotice(result.message);
    } catch (exception) {
      setError(exception.message || 'The decision could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  const canDecide = approval?.status === 'Pending';
  return <div className="min-h-screen bg-canvas">
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-10">
      <header className="rounded-xl border border-brand bg-white p-5">
        <p className="text-[10px] font-extrabold uppercase tracking-widest text-black">Secure approval link</p>
        <h1 className="display-font mt-1 text-2xl font-extrabold text-black">Emergency payment approval</h1>
      </header>

      {loading && <div className="flex items-center justify-center gap-2 rounded-xl border bg-white p-10 text-sm text-black">
        <Loader2 size={16} className="animate-spin" />Opening emergency request…
      </div>}
      {!loading && error && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black">
        <AlertCircle size={17} className="mt-0.5" />{error}
      </div>}
      {!loading && notice && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black">
        <CheckCircle2 size={17} className="mt-0.5" />{notice}
      </div>}

      {!loading && approval && <>
        <section className="rounded-xl border border-brand bg-white p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div><div className="text-[10px] font-bold uppercase text-black">Reference</div><div className="mt-1 font-bold">{approval.reference}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Amount</div><div className="mt-1 font-bold">{currency(approval.amount, approval.currency)}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Requested date</div><div className="mt-1 font-bold">{dateLabel(approval.requestedDate)}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Payment method</div><div className="mt-1 font-bold">
              {approval.paymentMethod === 'MoMo'
                ? `${approval.momoIdentificationType === 'PHONE_NUMBER' ? 'Phone number' : 'MoMo code'}: ${approval.momoIdentificationValue}`
                : approval.paymentMethod || '—'}
            </div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Submitted by</div><div className="mt-1 font-bold">{approval.sender.name}</div></div>
          </div>
          <div className="mt-5"><div className="text-[10px] font-bold uppercase text-black">Title</div><div className="mt-1 font-bold">{approval.title}</div></div>
          <div className="mt-4"><div className="text-[10px] font-bold uppercase text-black">Description</div><p className="mt-1 whitespace-pre-wrap text-sm leading-6">{approval.description}</p></div>
          {approval.message && <div className="mt-4 rounded-lg border border-brand bg-white p-3 text-sm"><strong>Message:</strong> {approval.message}</div>}
        </section>

        {canDecide && <section className="rounded-xl border border-brand bg-white p-5">
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { setDecision('Approved'); setError(''); }}
              className="inline-flex items-center gap-2 rounded-lg border border-brand bg-brand px-4 py-2.5 text-xs font-bold"><CheckCircle2 size={14} />Approve</button>
            <button type="button" disabled={busy} onClick={() => { setDecision('Rejected'); setError(''); }}
              className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white px-4 py-2.5 text-xs font-bold"><XCircle size={14} />Reject</button>
          </div>
          {decision && <div className="mt-4">
            <label className="block text-xs font-bold">{decision === 'Approved' ? 'Reason for approval' : 'Reason for rejection'} (required)
              <textarea required rows={4} value={comment} onChange={(event) => setComment(event.target.value)} className="field mt-1 h-auto w-full py-2" />
            </label>
            <button type="button" disabled={busy || !comment.trim()} onClick={submitDecision}
              className="mt-3 rounded-lg bg-brand px-4 py-2.5 text-xs font-bold disabled:opacity-60">
              {busy ? 'Recording…' : `Confirm ${decision === 'Approved' ? 'approval' : 'rejection'}`}
            </button>
          </div>}
        </section>}

        {!canDecide && <section className="rounded-xl border border-brand bg-white p-5">
          <div className="text-xs font-bold">Decision: {approval.status}</div>
          <div className="mt-2 text-xs">Payment status: {approval.paymentStatus}</div>
          {approval.decisionComment && <p className="mt-2 text-sm">{approval.decisionComment}</p>}
        </section>}
      </>}
    </main>
  </div>;
}
