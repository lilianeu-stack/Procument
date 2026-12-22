import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { api } from '../../services/api.js';
import { currency, dateLabel } from '../../utils/format.js';

export default function PettyCashPaymentConfirmationPage({ token }) {
  const [confirmation, setConfirmation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [decision, setDecision] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) {
      setError('This confirmation link is missing its access token.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await api(`/petty-cash-payment-confirmations/${encodeURIComponent(token)}`);
      setConfirmation(result.confirmation);
    } catch (exception) {
      setError(exception.message || 'This confirmation form could not be opened.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function submitDecision() {
    if (!decision) return;
    if (!comment.trim()) {
      setError(decision === 'Rejected'
        ? 'A reason is required to dispute this payment.'
        : 'A comment is required to confirm this payment.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api(`/petty-cash-payment-confirmations/${encodeURIComponent(token)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment: comment.trim() })
      });
      setConfirmation(result.confirmation);
      setDecision('');
      setComment('');
      setNotice(result.message);
    } catch (exception) {
      setError(exception.message || 'The decision could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  const canDecide = confirmation?.status === 'Pending';
  const methodLabel = confirmation?.paymentMethod === 'MoMo'
    ? (confirmation.momoIdentificationType === 'PHONE_NUMBER'
      ? `MoMo phone number: ${confirmation.momoIdentificationValue || 'not supplied'}`
      : confirmation.momoIdentificationType === 'MOMO_CODE'
        ? `MoMo code: ${confirmation.momoIdentificationValue || 'not supplied'}`
        : 'MoMo')
    : confirmation?.paymentMethod === 'In hand'
      ? `In hand${confirmation.handoverDetails ? ` — ${confirmation.handoverDetails}` : ''}`
      : confirmation?.paymentMethod || '—';

  return <div className="min-h-screen bg-canvas">
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-10">
      <header className="rounded-xl border border-brand bg-white p-5">
        <p className="text-[10px] font-extrabold uppercase tracking-widest text-black">Secure confirmation link</p>
        <h1 className="display-font mt-1 text-2xl font-extrabold text-black">Confirm your payment</h1>
        <p className="mt-2 text-sm text-black">Review how the money was sent, then approve or dispute it with a comment.</p>
      </header>

      {loading && <div className="flex items-center justify-center gap-2 rounded-xl border bg-white p-10 text-sm text-black">
        <Loader2 size={16} className="animate-spin" />Opening confirmation form…
      </div>}
      {!loading && error && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black">
        <AlertCircle size={17} className="mt-0.5" />{error}
      </div>}
      {!loading && notice && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black">
        <CheckCircle2 size={17} className="mt-0.5" />{notice}
      </div>}

      {!loading && confirmation && <>
        <section className="rounded-xl border border-brand bg-white p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div><div className="text-[10px] font-bold uppercase text-black">Payment status</div>
              <div className="mt-1 text-sm font-bold">{confirmation.status === 'Pending' ? 'Pending — awaiting your confirmation' : confirmation.status}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Amount</div>
              <div className="mt-1 text-lg font-extrabold">{currency(confirmation.amount, confirmation.currency)}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Request</div>
              <div className="mt-1 font-bold">{confirmation.requestReference}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Payment reference</div>
              <div className="mt-1 font-bold">{confirmation.reference}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Payment date</div>
              <div className="mt-1 font-bold">{dateLabel(confirmation.paymentDate)}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Paid to</div>
              <div className="mt-1 font-bold">{confirmation.paidTo || confirmation.recipient.name}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Recorded by</div>
              <div className="mt-1 font-bold">{confirmation.sender.name}</div></div>
            <div><div className="text-[10px] font-bold uppercase text-black">Instruction</div>
              <div className="mt-1 font-bold">{confirmation.instructionReference || '—'}</div></div>
          </div>

          <div className="mt-5 rounded-lg border border-brand bg-white p-4">
            <div className="text-[10px] font-bold uppercase text-black">Payment method</div>
            <p className="mt-1 break-words text-sm font-semibold">{methodLabel}</p>
            {confirmation.paymentMethod === 'In hand' && confirmation.handoverDetails && <p className="mt-2 text-xs text-black">
              Handover details: {confirmation.handoverDetails}
            </p>}
            {confirmation.paymentMethod === 'MoMo' && confirmation.momoIdentificationType
              && <p className="mt-2 text-xs text-black">
                {confirmation.momoIdentificationType === 'PHONE_NUMBER'
                  ? 'This is the phone number that received the money.'
                  : 'This is the MoMo transaction code for the transfer.'}
              </p>}
          </div>

          {confirmation.title && <div className="mt-5"><div className="text-[10px] font-bold uppercase text-black">Title</div>
            <div className="mt-1 font-bold">{confirmation.title}</div></div>}
          {confirmation.description && <div className="mt-4"><div className="text-[10px] font-bold uppercase text-black">Purpose</div>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6">{confirmation.description}</p></div>}
          {confirmation.message && <div className="mt-4 rounded-lg border border-brand bg-white p-3 text-sm">
            <strong>Message from Petty Cash:</strong> {confirmation.message}
          </div>}
        </section>

        {canDecide && <section className="rounded-xl border border-brand bg-white p-5">
          <h2 className="text-sm font-extrabold">Record your decision</h2>
          <p className="mt-1 text-xs text-black">Your comment is saved in the system and sent to Petty Cash.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { setDecision('Approved'); setError(''); }}
              className="inline-flex items-center gap-2 rounded-lg border border-brand bg-brand px-4 py-2.5 text-xs font-bold">
              <CheckCircle2 size={14} />Approve payment
            </button>
            <button type="button" disabled={busy} onClick={() => { setDecision('Rejected'); setError(''); }}
              className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white px-4 py-2.5 text-xs font-bold">
              <XCircle size={14} />Dispute payment
            </button>
          </div>
          {decision && <div className="mt-4">
            <label className="block text-xs font-bold">
              {decision === 'Approved' ? 'Approval comment' : 'Reason for dispute'} (required)
              <textarea required rows={4} maxLength={2000} value={comment}
                onChange={(event) => setComment(event.target.value)} className="field mt-1 h-auto w-full py-2" />
            </label>
            <button type="button" disabled={busy || !comment.trim()} onClick={submitDecision}
              className="mt-3 rounded-lg bg-brand px-4 py-2.5 text-xs font-bold disabled:opacity-60">
              {busy ? 'Recording…' : `Confirm ${decision === 'Approved' ? 'approval' : 'dispute'}`}
            </button>
          </div>}
        </section>}

        {!canDecide && <section className="rounded-xl border border-brand bg-white p-5">
          <div className="text-xs font-bold">Decision: {confirmation.status}</div>
          {confirmation.decisionComment && <p className="mt-2 whitespace-pre-wrap text-sm">{confirmation.decisionComment}</p>}
          {confirmation.decidedAt && <p className="mt-2 text-xs text-black">Recorded {dateLabel(confirmation.decidedAt)}</p>}
        </section>}
      </>}
    </main>
  </div>;
}
