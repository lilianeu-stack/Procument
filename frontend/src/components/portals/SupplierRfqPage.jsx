import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, RefreshCw, Send } from 'lucide-react';
import BrandLogo from '../ui/BrandLogo.jsx';
import PublicPrintToolbar from '../ui/PublicPrintToolbar.jsx';
import { currency, dateTimeLabel } from '../../utils/format.js';
import {
  calendarDaysUntilDateTimeInput, toDateTimeInputValue, toUtcDateTimeInputValue
} from '../../utils/dates.js';
import { api } from '../../services/api.js';

const blankForm = { notes: '', prices: {}, company: '', deliveryDate: '', supplierName: '' };

// Earliest delivery the picker allows: now, in the configured display zone.
function nowInputValue() {
  return toDateTimeInputValue(new Date());
}

function deliveryDurationLabel(days) {
  if (days === null || days === undefined || days === '') return 'Not specified';
  const count = Number(days);
  return Number.isFinite(count) ? `${count} ${count === 1 ? 'day' : 'days'}` : 'Not specified';
}

export default function SupplierRfqPage({ token, shared = false }) {
  const [rfq, setRfq] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(blankForm);
  const [supplierToken, setSupplierToken] = useState('');

  const load = useCallback(async (activeSupplierToken = '') => {
    if (!token) { setError('This quotation link is missing its access token.'); setLoading(false); return; }
    setLoading(true); setError('');
    try {
      const response = shared && !activeSupplierToken
        ? await api(`/supplier/rfq/shared/${encodeURIComponent(token)}`)
        : await api(`/supplier/rfq/${encodeURIComponent(shared ? activeSupplierToken : token)}`);
      setRfq(response.rfq);
      const quotation = response.rfq.quotation;
      const prices = {};
      for (const item of response.rfq.items || []) {
        const saved = (quotation?.items || []).find((entry) => entry.requisitionItemId === item.requisitionItemId);
        prices[item.requisitionItemId] = saved ? String(saved.unitPrice) : '';
      }
      setForm({
        notes: quotation?.notes || '',
        prices,
        company: quotation?.company || response.rfq.supplier?.company || '',
        deliveryDate: quotation?.deliveryDate ? toDateTimeInputValue(quotation.deliveryDate) : '',
        supplierName: response.rfq.supplier?.name || ''
      });
    } catch (exception) {
      setError(exception.message || 'This response link could not be opened.');
    } finally { setLoading(false); }
  }, [shared, token]);

  useEffect(() => { load(); }, [load]);

  function setPrice(itemId, value) {
    setForm((current) => ({ ...current, prices: { ...current.prices, [itemId]: value } }));
  }

  async function submit(event) {
    event.preventDefault();
    if (!(rfq?.items || []).length) {
      setError('There are no requested items to price.');
      return;
    }
    const items = rfq.items.map((item) => ({
      requisitionItemId: item.requisitionItemId,
      unitPrice: Number(form.prices[item.requisitionItemId])
    }));
    if (items.some((item) => !Number.isFinite(item.unitPrice) || item.unitPrice <= 0)) {
      setError('Enter a unit price for every requested item.');
      return;
    }
    setBusy(true); setError(''); setNotice('');
    try {
      let activeToken = shared ? supplierToken : token;
      if (shared && !activeToken) {
        const selected = await api(`/supplier/rfq/shared/${encodeURIComponent(token)}/select-supplier`, {
          method: 'POST',
          body: JSON.stringify({ supplierName: form.supplierName.trim(), company: form.company.trim() })
        });
        activeToken = selected.supplierToken;
        setSupplierToken(activeToken);
        if (selected.alreadySubmitted) {
          await load(activeToken);
          return;
        }
      }
      const result = await api(`/supplier/rfq/${encodeURIComponent(activeToken)}/quotation`, {
        method: 'POST',
        body: JSON.stringify({
          notes: form.notes.trim(),
          company: form.company.trim(),
          deliveryDate: toUtcDateTimeInputValue(form.deliveryDate),
          items
        })
      });
      setNotice(result.message || 'Response submitted.');
      await load(activeToken);
    } catch (exception) {
      setError(exception.message || 'The response could not be submitted.');
    } finally { setBusy(false); }
  }

  const responseTotal = (rfq?.items || []).reduce((sum, item) => {
    const price = Number(form.prices[item.requisitionItemId]) || 0;
    return sum + (Number(item.quantity) || 0) * price;
  }, 0);
  const deliveryDuration = calendarDaysUntilDateTimeInput(form.deliveryDate);
  const responded = Boolean(rfq?.quotation);
  // Only suppliers opening a shared link who are not yet in the system enter
  // their supplier and company names. Suppliers already in the system already
  // have those details recorded, so they see them as text instead of inputs.
  const needsSupplierIdentity = shared && !supplierToken;

  return <div className="min-h-screen bg-canvas">
    <header className="no-print border-b bg-white">
      <div className="flex w-full max-w-none items-center justify-between px-4 py-4">
        <BrandLogo />
        <span className="rounded-full bg-emerald-50 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-black">Supplier quotation portal</span>
      </div>
    </header>

    <main className="w-full max-w-none space-y-5 px-4 py-8">
      {loading && <div className="rounded-xl border bg-white p-8 text-center text-sm text-black">Opening your request form…</div>}
      {!loading && error && <section role="alert" className="rounded-xl border border-red-200 bg-white p-6 text-black shadow-sm">
        <h1 className="text-lg font-extrabold">Unable to open RFQ</h1>
        <p className="mt-2 text-sm">{error}</p>
        <p className="mt-2 text-xs">If this invitation should be active, contact Procurement and request a replacement link.</p>
      </section>}
      {!loading && notice && <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-black"><CheckCircle2 size={16} />{notice}</div>}
      {!loading && responded && <div role="status" className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-black shadow-sm">
        <CheckCircle2 size={20} className="mt-0.5 shrink-0" />
        <div>
          <h2 className="font-extrabold">Already submitted{rfq?.quotation?.submittedAt ? ` · ${dateTimeLabel(rfq.quotation.submittedAt)}` : ''}</h2>
          <p className="mt-1 text-xs leading-5">This quotation has already been submitted and is read-only. You cannot enter another supplier name, company name, price, or comment. Only one response is accepted for each RFQ.</p>
        </div>
      </div>}

      {!loading && rfq && <form onSubmit={submit} className="space-y-5">
        <PublicPrintToolbar
          title="View RFQ & Submit Quotation"
          reference={`${rfq.supplierDisplayReference || 'Request'} · RFQ ${rfq.reference}`}
          label="Print quotation form"
          note="Print the signed-link RFQ and your submitted prices for your records."
          hidePrintHeader
        />
        <section className="rounded-xl border bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-start gap-4">
            <div className="rounded-lg bg-slate-50 px-4 py-3 text-left text-xs">
              {!responded && needsSupplierIdentity ? <>
                <label className="block min-w-64 text-xs font-bold">
                  Supplier name
                  <input required maxLength={180} value={form.supplierName}
                    onChange={(event) => setForm({ ...form, supplierName: event.target.value })}
                    className="field mt-1" placeholder="Enter your supplier name" />
                </label>
                <label className="block min-w-64 text-xs font-bold">
                  Company name
                  <input maxLength={180} value={form.company}
                    onChange={(event) => setForm({ ...form, company: event.target.value })}
                    className="field mt-1" placeholder="Enter your company name" />
                </label>
              </> : <>
                <div className="text-sm font-bold text-black">
                  Supplier name: {rfq.supplier?.name || form.supplierName || '—'}
                </div>
                <div className="mt-2 text-xs text-black">
                  Company name: {rfq.supplier?.company || form.company || '—'}
                </div>
              </>}
              <div className="mt-3 font-bold text-black">RFQ date</div>
              <div className="mt-1 text-black">{dateTimeLabel(rfq.createdAt)}</div>
              <div className="mt-2 font-bold text-black">Submission deadline</div>
              <div className="mt-1 text-base font-extrabold text-black">{dateTimeLabel(rfq.dueDate)}</div>
              <div className="mt-2 text-black">Purchasing organization contact</div>
              <div className="mt-1 font-bold text-black">{rfq.senderName || 'Procurement Office'}</div>
            </div>
          </div>


          {rfq.message && <div className="mt-5 rounded-xl border-2 border-emerald-300 bg-emerald-50 p-5 shadow-sm">
            <strong className="block text-sm font-extrabold uppercase tracking-wide text-black">Message from Procurement</strong>
            <p className="mt-2 whitespace-pre-wrap text-base font-bold leading-relaxed text-black">{rfq.message}</p>
          </div>}
          {(rfq.senderName || rfq.senderSignature) && <div className="mt-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <strong className="block text-xs font-extrabold uppercase tracking-wide text-black">Procurement contact</strong>
            <p className="mt-2 text-sm font-bold text-black">{rfq.senderName || 'Hope Haven Procurement'}</p>
            {rfq.senderSignature && <img src={rfq.senderSignature} alt="Procurement signature" className="mt-3 max-h-20 max-w-full object-contain" />}
          </div>}
          {(rfq.instructions || rfq.terms) && <div className="mt-5 grid gap-3 md:grid-cols-2">
            {rfq.instructions && <div className="rounded-lg border border-slate-200 bg-white p-4">
              <h2 className="text-xs font-extrabold uppercase tracking-wide">Quotation instructions</h2>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-black">{rfq.instructions}</p>
            </div>}
            {rfq.terms && <div className="rounded-lg border border-slate-200 bg-white p-4">
              <h2 className="text-xs font-extrabold uppercase tracking-wide">Quotation terms and conditions</h2>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-black">{rfq.terms}</p>
            </div>}
          </div>}
        </section>

        <section className="rounded-xl border bg-white shadow-sm">
          <div className="flex items-center gap-2 border-b px-6 py-4">
            <FileText size={16} className="text-black" />
            <h2 className="text-sm font-extrabold">Requested items · enter your prices</h2>
          </div>
          {rfq.items.length ? <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-xs">
            <thead className="bg-slate-50 text-[10px] uppercase text-black"><tr>{['Item', 'Qty', 'Unit', 'Your unit price (RWF)', 'Your total'].map((cell) => <th key={cell} className="px-4 py-3">{cell}</th>)}</tr></thead>
            <tbody className="divide-y">{rfq.items.map((item) => {
              const price = Number(form.prices[item.requisitionItemId]) || 0;
              return <tr key={item.requisitionItemId}>
                <td className="px-4 py-3 font-bold">
                  {item.itemName}
                  {item.description && <span className="mt-1 block whitespace-pre-wrap font-normal text-black">{item.description}</span>}
                </td>
                <td className="px-4 py-3">{item.quantity}</td>
                <td className="px-4 py-3">{item.unit}</td>
                <td className="px-4 py-3">{responded ? <strong>{currency(price)}</strong> : <input required type="number" min="0.01" step="0.01" value={form.prices[item.requisitionItemId] || ''} onChange={(event) => setPrice(item.requisitionItemId, event.target.value)} className="field w-32" placeholder="0.00" />}</td>
                <td className="px-4 py-3 font-bold">{currency((Number(item.quantity) || 0) * price)}</td>
              </tr>;
            })}</tbody>
          </table></div> : <p className="p-6 text-sm text-black">No item lines were supplied with this form.</p>}
          {rfq.items.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-200 bg-emerald-50 px-6 py-4">
            <span className="text-xs font-extrabold uppercase tracking-wide text-black">Your response total</span>
            <strong className="text-base font-bold text-black">{currency(responseTotal)}</strong>
          </div>}
        </section>

        <section className="rounded-xl border bg-white p-6 shadow-sm">
          {responded ? <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
              <span className="flex items-center gap-2 text-sm font-bold text-black"><CheckCircle2 size={17} />Response submitted{rfq.quotation.submittedAt ? ` ${dateTimeLabel(rfq.quotation.submittedAt)}` : ''}</span>
              <span className="text-xs font-bold text-black">Only one response is accepted for each form.</span>
            </div>
            <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50 p-4">
              <strong className="text-xs font-extrabold uppercase tracking-wide text-black">Your quotation terms</strong>
              {rfq.quotation.company && <p className="mt-2 text-xs text-black">Company: {rfq.quotation.company}</p>}
              <p className="mt-2 text-xs text-black">Delivery date and time: {rfq.quotation.deliveryDate ? dateTimeLabel(rfq.quotation.deliveryDate) : deliveryDurationLabel(rfq.quotation.deliveryDays)}</p>
              <p className="mt-2 text-xs text-black">Delivery duration: {deliveryDurationLabel(rfq.quotation.deliveryDays ?? deliveryDuration)}</p>
              {rfq.quotation.notes && <>
                <strong className="mt-3 block text-xs font-extrabold uppercase tracking-wide text-black">Supplier remarks</strong>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-6 text-black">{rfq.quotation.notes}</p>
              </>}
            </div>
          </> : <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-bold">Delivery date and time
                <input required type="datetime-local" min={nowInputValue()} value={form.deliveryDate}
                  onChange={(event) => setForm({ ...form, deliveryDate: event.target.value })}
                  className="field mt-1" />
              </label>
            </div>
            <p role="status" className="mt-2 text-xs text-black">
              {deliveryDuration === null
                ? 'Choose a delivery date and time to calculate the duration.'
                : <>Delivery duration: <strong>{deliveryDuration} {deliveryDuration === 1 ? 'day' : 'days'}</strong></>}
            </p>
            <label className="mt-4 block text-xs font-bold">Supplier remarks<textarea rows="3" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className="field mt-1 h-auto py-2" placeholder="Add any comment that should reach Procurement…" /></label>
            <p className="mt-3 text-xs text-black">Your response, item prices, and comments are visible to Procurement only. Other invited suppliers cannot see them.</p>
            <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
              <button disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-xs font-bold text-black hover:bg-brand/90 disabled:opacity-50">
                {busy ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
                {busy ? 'Submitting…' : 'Submit Quotation'}
              </button>
            </div>
          </>}
        </section>
      </form>}
    </main>
  </div>;
}
