import { useEffect, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, Info, Plus, Save, Send, Trash2
} from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, KeyValue, LoadingState,
  TableScroll, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel } from '../../utils/format.js';
import { toDateInputValue } from '../../utils/dates.js';
import { REQUEST_TYPE_OPTIONS, normalizeRequestType, requestTypeLabel } from '../../utils/requestType.js';
import { isDraft } from '../../utils/status.js';

const UNITS = ['unit', 'box', 'kg', 'litre', 'hour', 'day', 'set', 'piece'];

const emptyItem = () => ({ itemName: '', description: '', quantity: '1', unit: 'unit', remarks: '' });

export default function CreatePurchaseRequest({ portalApi, navigate, query = {}, user = {}, inModal = false }) {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    title: query.title || '',
    justification: '',
    location: '',
    requiredBy: ''
  });
  const [items, setItems] = useState([emptyItem()]);
  const [destination, setDestination] = useState('');
  const [requestType, setRequestType] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [department, setDepartment] = useState(user.department || user.departmentName || '');
  const [editingId, setEditingId] = useState(null);
  const [loadingDraft, setLoadingDraft] = useState(Boolean(query.request));

  const draftId = Number(query.request);
  const hasDraftId = Number.isInteger(draftId) && draftId > 0;
  const today = toDateInputValue();

  useEffect(() => {
    let active = true;
    if (!hasDraftId) {
      setLoadingDraft(false);
      if (department) return () => { active = false; };
      // Department is normally present on the session user; this is a fallback
      // for older sessions so the read-only field is never left blank.
      portalApi.getRequesterRequests({ page: 1, limit: 1 })
        .then((result) => {
          const first = (result.requisitions || result.requests || [])[0];
          if (active && first?.department) setDepartment(first.department);
        })
        .catch(() => {});
      return () => { active = false; };
    }

    setLoadingDraft(true);
    portalApi.getRequesterRequest(draftId)
      .then((response) => {
        const request = response.requisition || response;
        if (!active) return;
        if (!isDraft(request?.status)) {
          setError('Only draft requests can be edited. Submitted requests are read-only.');
          return;
        }
        setEditingId(draftId);
        setDepartment(request.department || user.department || '');
        setDestination(request.requestedDestination || '');
        setRequestType(normalizeRequestType(request.requestType));
        const requestedDate = request.requiredBy ? toDateInputValue(request.requiredBy) : '';
        setForm({
          title: request.title || '',
          justification: request.justification || '',
          location: request.location || '',
          requiredBy: requestedDate >= today ? requestedDate : ''
        });
        setItems((request.items || []).length
          ? request.items.map((item) => ({
              id: item.id,
              itemName: item.itemName || '',
              description: item.description || '',
              quantity: String(item.quantity ?? 1),
              unit: item.unit || 'unit',
              remarks: item.remarks || ''
            }))
          : [emptyItem()]);
      })
      .catch((exception) => {
        if (active) setError(exception.message || 'This draft could not be opened.');
      })
      .finally(() => { if (active) setLoadingDraft(false); });
    return () => { active = false; };
    // user.department is only an initial fallback; reloading the draft on every
    // profile update would discard in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portalApi, hasDraftId, draftId]);

  const locationMissing = !form.location.trim();
  const needsAdministrator = /no active supervisor|contact an administrator/i.test(error);
  const hasUnsavedChanges = Boolean(
    form.title || form.justification || form.location || form.requiredBy || destination || requestType ||
    items.some((item) => item.itemName || item.description || item.remarks || item.quantity !== '1' || item.unit !== 'unit')
  );

  function cancelRequest() {
    if (busy) return;
    if (hasUnsavedChanges && !window.confirm('Discard this unsaved request and return to My Procurement Requests?')) return;
    navigate('My Procurement Requests');
  }

  function updateItem(index, key, value) {
    setItems((current) => current.map((item, position) => position === index ? { ...item, [key]: value } : item));
  }

  function validate() {
    if (!form.title.trim()) return 'A request title is required.';
    if (!form.justification.trim()) return 'A justification is required.';
    if (!form.location.trim()) return 'A location where the items are needed is required.';
    if (!requestType) return 'Select Goods or Service as the request type.';
    if (requestType === 'SERVICE' && destination === 'Stock Keeper') {
      return 'Service requests must be sent to the Head of Department for approval.';
    }
    if (!destination) return 'Choose where to send this request: Stock Keeper or Head of Department.';
    if (form.requiredBy && form.requiredBy < today) return 'Requested date cannot be in the past.';
    if (!items.length) return 'Add at least one item.';
    for (const [index, item] of items.entries()) {
      if (!item.itemName.trim()) return `Item ${index + 1} needs a name.`;
      if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1) return `Item ${index + 1} needs a whole quantity of at least 1.`;
    }
    return '';
  }

  function goToReview() {
    const problem = validate();
    if (problem) { setError(problem); return; }
    setError('');
    setStep(2);
  }

  function payloadFor(action) {
    return {
      title: form.title.trim(),
      justification: form.justification.trim(),
      location: form.location.trim(),
      destination: destination || undefined,
      requestType: requestType || undefined,
      requiredBy: form.requiredBy || undefined,
      items: items.filter((item) => item.itemName.trim()).map((item) => ({
        ...(item.id ? { id: Number(item.id) } : {}),
        itemName: item.itemName.trim(),
        description: item.description.trim(),
        quantity: Number(item.quantity),
        unit: item.unit || 'unit',
        remarks: item.remarks.trim()
      })),
      action
    };
  }

  async function save(action) {
    setError('');
    if (action === 'submit') {
      const problem = validate();
      if (problem) { setError(problem); setStep(1); return; }
    } else if (!items.some((item) => item.itemName.trim())) {
      setError('Add at least one item before saving a draft.');
      setStep(1);
      return;
    }
    setBusy(action);
    try {
      const payload = payloadFor(action);
      let result;
      if (editingId) {
        // Draft edits use PATCH so the reference, status and history are kept.
        result = await portalApi.updateRequesterRequest(editingId, { ...payload, action: 'draft' });
        if (action === 'submit') result = await portalApi.submitRequesterRequest(editingId, { destination: destination || undefined });
      } else {
        result = await portalApi.createRequesterRequest(payload);
      }
      navigate('My Procurement Requests', { request: result.id || editingId });
    } catch (exception) {
      setError(exception.message || 'The request could not be saved.');
    } finally {
      setBusy('');
    }
  }

  if (loadingDraft) return <>
    {!inModal && <button type="button" onClick={() => navigate('My Procurement Requests')} className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to My Procurement Requests
    </button>}
    <LoadingState label="Opening draft request…" />
  </>;

  return <>
    {!inModal && <button type="button" onClick={cancelRequest} className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to My Procurement Requests
    </button>}

    {needsAdministrator && <div className="mb-4 rounded-xl border border-brand bg-white p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 shrink-0 text-black" size={18} />
        <div>
          <p className="text-sm font-bold text-black">Submission is blocked for your Department</p>
          <p className="mt-1 text-xs leading-5 text-black">{error}</p>
          <p className="mt-2 text-xs font-bold text-black">Next step: contact an Administrator to assign an active Department Supervisor, then try again.</p>
          <button type="button" onClick={() => navigate('My Procurement Requests')} className="mt-3 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black">
            View my requests
          </button>
        </div>
      </div>
    </div>}
    {!needsAdministrator && <ErrorState message={error && step === 2 ? '' : error} />}

    {step === 1 ? <div className="space-y-5">
      <PageCard title="Request Information" description="Requesting department, location and purpose — fields marked * are required before submitting.">
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <label className="block text-xs font-bold sm:col-span-2">
            Requesting Department
            <input readOnly value={department} placeholder="Detected from your profile" className="field mt-1.5 bg-white text-black" />
            <span className="mt-1 block text-[10px] font-normal text-black">Automatically detected from your account. Contact an Administrator if it is incorrect.</span>
          </label>
          <label className="block text-xs font-bold sm:col-span-2">
            Title *
            <input required value={form.title} maxLength={180} onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder="e.g. Office laptops for procurement team" className="field" />
          </label>
          <label className="block text-xs font-bold sm:col-span-2">
            Purposes the goods are requested for *
            <textarea required rows="4" value={form.justification} onChange={(event) => setForm({ ...form, justification: event.target.value })}
              placeholder="Explain why these items are needed and how they will be used." className="field h-auto py-2" />
          </label>
          <label className="block text-xs font-bold sm:col-span-2">
            Location where the items are needed *
            <input required value={form.location} maxLength={255} onChange={(event) => setForm({ ...form, location: event.target.value })}
              placeholder="e.g. Main store, Kigali" className="field" />
            {locationMissing && <span className="mt-1 block text-[10px] font-normal text-black">Required when submitting.</span>}
          </label>
          <label className="block text-xs font-bold">
            Requested date
            <input type="date" min={today} value={form.requiredBy} onChange={(event) => {
              const value = event.target.value;
              if (value && value < today) return;
              setForm({ ...form, requiredBy: value });
            }} className="field" />
          </label>

          <fieldset className="sm:col-span-2">
            <legend className="text-xs font-bold">Request Type *</legend>
            <p className="mt-1 text-[10px] font-normal leading-4 text-black">
              Select Goods for physical items or Service for non-physical work. The Approver routes Goods to
              Procurement and Services to Finance.
            </p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {REQUEST_TYPE_OPTIONS.map((option) => <label key={option.value}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${requestType === option.value
                  ? 'border-brand bg-accent-tint ring-2 ring-brand' : 'border-gray-300 bg-white hover:border-brand'}`}>
                <input type="radio" name="requestType" value={option.value} required
                  checked={requestType === option.value}
                  onChange={() => setRequestType(option.value)}
                  className="mt-1 h-4 w-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-black">{option.label}</span>
                  <span className="mt-1 block text-[10px] font-normal leading-4 text-black">{option.description}</span>
                </span>
              </label>)}
            </div>
          </fieldset>

          <fieldset className="sm:col-span-2">
            <legend className="text-xs font-bold">Send this request to *</legend>
            <p className="mt-1 text-[10px] font-normal leading-4 text-black">
              Choose one recipient. The request is delivered only to the portal you select.
              Service requests must be sent to the Head of Department.
            </p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {[
                {
                  value: 'Stock Keeper',
                  title: 'Send to Stock Keeper',
                  description: 'The Stock Keeper verifies availability and accepts or rejects the request. It is not forwarded to the Head of Department.'
                },
                {
                  value: 'Head of Department',
                  title: 'Send to Head of Department',
                  description: 'The Head of Department reviews and approves or rejects the request. It is not sent to the Stock Keeper.'
                }
              ].map((option) => <label key={option.value}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${destination === option.value
                  ? 'border-brand bg-accent-tint ring-2 ring-brand' : 'border-gray-300 bg-white hover:border-brand'}`}>
                <input type="radio" name="destination" value={option.value} required
                  checked={destination === option.value}
                  onChange={() => setDestination(option.value)}
                  className="mt-1 h-4 w-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-black">{option.title}</span>
                  <span className="mt-1 block text-[10px] font-normal leading-4 text-black">{option.description}</span>
                </span>
              </label>)}
            </div>
          </fieldset>

          <div className="rounded-lg border border-brand bg-white p-3 text-[11px] leading-5 text-black sm:col-span-2">
            <Info size={14} className="mb-1 text-black" />
            Drafts stay with you until submitted. On submit, the request goes straight to the recipient you chose above — no extra routing step is required.
          </div>
        </div>
      </PageCard>

      <PageCard
        title="Requested Items Table"
        description="Item numbers follow row order. Add or remove lines; suppliers will provide prices after Procurement sends an RFQ."
        action={<button type="button" onClick={() => setItems((current) => [...current, emptyItem()])} className={secondaryButtonClass()}>
          <Plus size={14} />Add
        </button>}>
        {items.length === 0 ? <EmptyState title="No items added" description="Add at least one item to continue." /> :
          <TableScroll minWidth={960}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>
                  {['Item #', 'Item Description', 'Quantity', 'Unit of Measures', 'Remarks', ''].map((heading) =>
                    <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((item, index) => <tr key={item.id || index} className="align-top">
                  <td className="px-3 py-4 font-bold text-black">{index + 1}</td>
                  <td className="min-w-[240px] px-3 py-3">
                    <input required value={item.itemName} onChange={(event) => updateItem(index, 'itemName', event.target.value)}
                      placeholder="Item description *" className="field mt-0" />
                    <input value={item.description} onChange={(event) => updateItem(index, 'description', event.target.value)}
                      placeholder="Specification / detail" className="field mt-1.5" />
                  </td>
                  <td className="px-3 py-3">
                    <input required type="number" min="1" step="1" value={item.quantity}
                      onChange={(event) => updateItem(index, 'quantity', event.target.value)} className="field mt-0 w-20" />
                  </td>
                  <td className="px-3 py-3">
                    <select value={item.unit} onChange={(event) => updateItem(index, 'unit', event.target.value)} className="field mt-0 w-28">
                      {[...new Set([item.unit, ...UNITS])].filter(Boolean).map((unit) => <option key={unit}>{unit}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-3">
                    <input value={item.remarks} maxLength={500} onChange={(event) => updateItem(index, 'remarks', event.target.value)}
                      placeholder="Remarks" className="field mt-0" />
                  </td>
                  <td className="px-3 py-3">
                    <button type="button" disabled={items.length === 1} onClick={() => setItems((current) => current.filter((_, position) => position !== index))}
                      aria-label={`Remove item ${index + 1}`} className="inline-flex items-center gap-1 rounded-lg p-2 text-black hover:bg-white hover:text-black disabled:opacity-30">
                      <Trash2 size={15} /><span className="text-[10px] font-bold">Remove</span>
                    </button>
                  </td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>}
      </PageCard>

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={cancelRequest} disabled={Boolean(busy)} className={secondaryButtonClass()}>
          Cancel
        </button>
        <button type="button" onClick={() => save('draft')} disabled={Boolean(busy)} className={secondaryButtonClass()}>
          <Save size={14} />{busy === 'draft' ? 'Saving…' : editingId ? 'Save changes' : 'Save draft'}
        </button>
        <button type="button" onClick={goToReview} className={primaryButtonClass()}>
          Review request <ArrowRight size={14} />
        </button>
      </div>
    </div> : <div className="space-y-5">
      <PageCard title="Review your request" description="Check the details below before saving or submitting.">
        <dl className="grid gap-5 p-5 sm:grid-cols-2">
          <KeyValue label="Requesting department">{department || '—'}</KeyValue>
          <KeyValue label="Request Type">{requestTypeLabel(requestType)}</KeyValue>
          <KeyValue label="Title">{form.title}</KeyValue>
          <KeyValue label="Location">{form.location}</KeyValue>
          <KeyValue label="Send this request to">{destination || '—'}</KeyValue>
          <KeyValue label="Requested date">{dateLabel(form.requiredBy)}</KeyValue>
          <KeyValue label="Justification" className="sm:col-span-2">{form.justification}</KeyValue>
        </dl>
        <TableScroll minWidth={640}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Description', 'Quantity', 'Remarks'].map((heading) => <th key={heading} className="px-4 py-3 font-bold">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {items.map((item, index) => <tr key={item.id || index}>
                <td className="px-4 py-3 font-bold">{item.itemName}</td>
                <td className="px-4 py-3 text-black">{item.description || '—'}</td>
                <td className="px-4 py-3">{item.quantity} {item.unit}</td>
                <td className="px-4 py-3 text-black">{item.remarks || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>
      </PageCard>
      <ErrorState message={error} />
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" onClick={() => { setStep(1); setError(''); }} className={secondaryButtonClass()}>
          <ArrowLeft size={14} />Edit request
        </button>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={cancelRequest} disabled={Boolean(busy)} className={secondaryButtonClass()}>
            Cancel
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => save('draft')} className={secondaryButtonClass()}>
            <Save size={14} />{busy === 'draft' ? 'Saving…' : editingId ? 'Save changes' : 'Save draft'}
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => save('submit')} className={primaryButtonClass()}>
            <Send size={14} />{busy === 'submit' ? 'Submitting…' : 'Submit request'}
          </button>
        </div>
      </div>
    </div>}

    {step === 1 && <p className="mt-4 flex items-center gap-2 text-[11px] text-black">
      <Check size={13} className="text-black" />You can save a draft with just one item; full details are required to submit.
    </p>}
  </>;
}
