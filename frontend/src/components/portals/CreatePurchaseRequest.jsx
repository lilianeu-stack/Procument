import { useEffect, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronUp, Info, Plus, Save, Send, Trash2
} from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import {
  EmptyState, ErrorState, KeyValue, LoadingState,
  TableScroll, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel } from '../../utils/format.js';
import { toDateInputValue } from '../../utils/dates.js';
import { REQUEST_TYPE_OPTIONS, normalizeRequestType, requestTypeLabel } from '../../utils/requestType.js';

const DESTINATION_OPTIONS = [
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
];
import { isDraft } from '../../utils/status.js';
import { canEditRequisition, isHodApproved } from '../../utils/requisitionEdit.js';

const UNITS = ['unit', 'box', 'kg', 'litre', 'hour', 'day', 'set', 'piece'];

const emptyItem = () => ({ itemName: '', description: '', quantity: '1', unit: 'unit', remarks: '' });
const itemFilled = (item) => Boolean(item.itemName.trim() || item.description.trim() || item.remarks.trim());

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
  // Items are optional for a Service request: the table stays folded away
  // until the requester chooses to add items.
  const [showItems, setShowItems] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [department, setDepartment] = useState(user.department || user.departmentName || '');
  const [editingId, setEditingId] = useState(null);
  const [editingStatus, setEditingStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [destinationLocked, setDestinationLocked] = useState(false);
  const [locked, setLocked] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [pendingNavigate, setPendingNavigate] = useState(null);
  const [loadingDraft, setLoadingDraft] = useState(Boolean(query.request));

  const draftId = Number(query.request);
  const hasDraftId = Number.isInteger(draftId) && draftId > 0;
  const backPage = query.back || 'My Procurement Requests';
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
        setDepartment(request.department || user.department || '');
        setDestination(request.requestedDestination || '');
        setRequestType(normalizeRequestType(request.requestType));
        setRevision(Number(request.revision) || 0);
        setEditingStatus(request.status || '');
        setDestinationLocked(Boolean(request.forwardedToHodAt));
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
        if (isHodApproved(request)) {
          setLocked(true);
          setError('The Head of Department has approved this request. Editing is permanently locked.');
          return;
        }
        if (!canEditRequisition(request, user)) {
          setLocked(true);
          setError('This request is no longer in an editable status, or it belongs to another requester.');
          return;
        }
        setEditingId(draftId);
      })
      .catch((exception) => {
        if (active) {
          setLocked(true);
          setError(exception.message || 'This request could not be opened for editing.');
        }
      })
      .finally(() => { if (active) setLoadingDraft(false); });
    return () => { active = false; };
    // user.department is only an initial fallback; reloading the draft on every
    // profile update would discard in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portalApi, hasDraftId, draftId]);

  const isService = requestType === 'SERVICE';
  const submittedEdit = Boolean(editingId && !isDraft(editingStatus));
  const hodPending = ['Forwarded to Head of Department', 'Pending HOD Review'].includes(editingStatus);
  const saveLabel = submittedEdit ? 'Save revision' : editingId ? 'Save changes' : 'Save draft';
  const itemsOptional = isService;
  const itemsVisible = !itemsOptional || showItems;
  // Blank rows are ignored on a Service request; a Goods request needs at
  // least one named item.
  const activeItems = itemsOptional ? (itemsVisible ? items.filter(itemFilled) : []) : items;

  useEffect(() => {
    // Switching to Service folds an untouched table away; switching back to
    // Goods always shows it.
    if (requestType === 'SERVICE') setShowItems(items.some(itemFilled));
    else setShowItems(true);
    // Only the type change should fold or unfold the table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestType]);

  function toggleItems() {
    setShowItems((current) => {
      if (current) return false;
      if (!items.length) setItems([emptyItem()]);
      return true;
    });
  }

  const locationMissing = !form.location.trim();
  const needsAdministrator = /no active supervisor|contact an administrator/i.test(error);
  const hasUnsavedChanges = Boolean(
    form.title || form.justification || form.location || form.requiredBy || destination || requestType ||
    items.some((item) => item.itemName || item.description || item.remarks || item.quantity !== '1' || item.unit !== 'unit')
  );

  function cancelRequest() {
    if (busy) return;
    if (hasUnsavedChanges && !window.confirm('Discard this unsaved request and go back?')) return;
    navigate(backPage);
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
    if (!activeItems.length && !itemsOptional) return 'Add at least one item.';
    for (const [index, item] of activeItems.entries()) {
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
      items: activeItems.filter((item) => item.itemName.trim()).map((item) => ({
        ...(item.id ? { id: Number(item.id) } : {}),
        itemName: item.itemName.trim(),
        description: item.description.trim(),
        quantity: Number(item.quantity),
        unit: item.unit || 'unit',
        remarks: item.remarks.trim()
      })),
      expectedRevision: revision,
      action
    };
  }

  async function save(action) {
    setError('');
    setFeedback(null);
    if (action === 'submit') {
      const problem = validate();
      if (problem) { setError(problem); setStep(1); return; }
    } else if (!itemsOptional && !items.some((item) => item.itemName.trim())) {
      setError('Add at least one item before saving a draft.');
      setStep(1);
      return;
    }
    setBusy(action);
    try {
      const payload = payloadFor(action);
      let result;
      if (submittedEdit) {
        // Submitted requests are corrected in place. Status, reference and HOD
        // assignment stay untouched; only a new revision is recorded.
        result = await portalApi.updateRequesterRequest(editingId, { ...payload, action: 'draft' });
        if (result?.revision) setRevision(Number(result.revision));
        setFeedback({
          type: 'success',
          message: hodPending
            ? `Changes saved as revision ${result?.revision || revision + 1}. The Head of Department has been notified to review the latest version.`
            : `Changes saved as revision ${result?.revision || revision + 1}. The reference and current status are unchanged.`
        });
      } else if (editingId) {
        // Draft edits use PATCH so the reference, status and history are kept.
        result = await portalApi.updateRequesterRequest(editingId, { ...payload, action: 'draft' });
        if (result?.revision) setRevision(Number(result.revision));
        if (action === 'submit') {
          result = await portalApi.submitRequesterRequest(editingId, { destination: destination || undefined });
        }
        setFeedback({
          type: 'success',
          message: action === 'submit' ? 'Request submitted successfully.' : 'Draft updated successfully.'
        });
      } else {
        result = await portalApi.createRequesterRequest(payload);
        setFeedback({
          type: 'success',
          message: action === 'submit' ? 'Request submitted successfully.' : 'Draft saved successfully.'
        });
      }
      setPendingNavigate({ page: backPage, query: { request: result.id || editingId } });
    } catch (exception) {
      const message = exception.message || 'The request could not be saved.';
      setError(message);
      setFeedback({ type: 'error', message });
    } finally {
      setBusy('');
    }
  }

  const feedbackNode = feedback ? <div className="no-print fixed inset-0 z-[120] grid place-items-center bg-black/40 p-4">
    <div role={feedback.type === 'error' ? 'alert' : 'status'} className="w-full max-w-md rounded-xl border border-brand bg-white p-6 text-center shadow-xl">
      <div className={`mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full ${feedback.type === 'error' ? 'bg-white text-black' : 'bg-brand text-black'}`}>
        {feedback.type === 'error' ? <AlertTriangle size={22} /> : <Check size={22} />}
      </div>
      <p className="text-sm font-bold text-black">{feedback.type === 'error' ? 'The request could not be saved' : 'Request saved'}</p>
      <p className="mt-2 text-xs leading-5 text-black">{feedback.message}</p>
      <button type="button" onClick={() => {
        const target = feedback.type === 'error' ? null : pendingNavigate;
        setFeedback(null);
        setPendingNavigate(null);
        if (target) navigate(target.page, target.query);
      }} className={`mt-4 ${primaryButtonClass()}`}>
        {feedback.type === 'error' ? 'Back to editing' : 'Done'}
      </button>
    </div>
  </div> : null;

  if (loadingDraft) return <>
    {!inModal && <button type="button" onClick={() => navigate(backPage)} className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to {backPage}
    </button>}
    <LoadingState label="Opening request…" />
  </>;

  if (locked) return <>
    {!inModal && <button type="button" onClick={() => navigate(backPage)} className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to {backPage}
    </button>}
    <PageCard title="Editing locked">
      <div className="space-y-4 p-5 text-xs leading-5 text-black">
        <div className="flex items-start gap-3 rounded-lg border border-brand bg-white p-4">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-black" />
          <div>
            <p className="font-bold text-black">This request can no longer be edited</p>
            <p className="mt-1">{error || 'The request is not in an editable status.'}</p>
          </div>
        </div>
        <p>Once the Head of Department approves a request, it is permanently locked. Its reference and approval history stay unchanged. Contact your Head of Department if a change is needed.</p>
        <button type="button" onClick={() => navigate(backPage)} className={primaryButtonClass()}>
          Back to {backPage}
        </button>
      </div>
    </PageCard>
  </>;

  return <>
    {!inModal && <button type="button" onClick={cancelRequest} className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to {backPage}
    </button>}

    {feedbackNode}

    {submittedEdit && <div className="mb-4 rounded-lg border border-brand bg-white p-3 text-[11px] leading-5 text-black">
      <Info size={14} className="mb-1 text-black" />
      You are correcting a submitted request (revision {revision}). Saving records revision {revision + 1} and keeps the reference and status unchanged.
      {hodPending && ' The Head of Department will be notified to review the latest version.'}
    </div>}

    {needsAdministrator && <div className="mb-4 rounded-xl border border-brand bg-white p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 shrink-0 text-black" size={18} />
        <div>
          <p className="text-sm font-bold text-black">Submission is blocked for your Department</p>
          <p className="mt-1 text-xs leading-5 text-black">{error}</p>
          <p className="mt-2 text-xs font-bold text-black">Next step: contact an Administrator to assign an active Department Supervisor, then try again.</p>
          <button type="button" onClick={() => navigate(backPage)} className="mt-3 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black">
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

          <label className="block text-xs font-bold">
            Request Type *
            <select required value={requestType} onChange={(event) => setRequestType(event.target.value)} className="field">
              <option value="">Select request type</option>
              {REQUEST_TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <span className="mt-1 block text-[10px] font-normal leading-4 text-black">
              {REQUEST_TYPE_OPTIONS.find((option) => option.value === requestType)?.description
                || 'Select Goods for physical items or Service for non-physical work. The Approver routes Goods to Procurement and Services to Finance.'}
            </span>
          </label>

          <label className="block text-xs font-bold">
            Send this request to *
            <select required value={destination} disabled={destinationLocked} onChange={(event) => setDestination(event.target.value)} className="field disabled:bg-white">
              <option value="">Select recipient</option>
              {DESTINATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.title}</option>)}
            </select>
            <span className="mt-1 block text-[10px] font-normal leading-4 text-black">
              {destinationLocked
                ? 'This request is already with the Head of Department, so the destination stays there while you correct it.'
                : DESTINATION_OPTIONS.find((option) => option.value === destination)?.description
                  || 'Choose one recipient. The request is delivered only to the portal you select. Service requests must be sent to the Head of Department.'}
            </span>
          </label>

          <div className="rounded-lg border border-brand bg-white p-3 text-[11px] leading-5 text-black sm:col-span-2">
            <Info size={14} className="mb-1 text-black" />
            Drafts stay with you until submitted. On submit, the request goes straight to the recipient you chose above — no extra routing step is required.
          </div>
        </div>
      </PageCard>

      <PageCard
        title={itemsOptional ? 'Requested Items Table (optional)' : 'Requested Items Table'}
        description={itemsOptional
          ? 'A Service request can be described above without items. Open the table only if you want to list items.'
          : 'Item numbers follow row order. Add or remove lines; suppliers will provide prices after Procurement sends an RFQ.'}
        action={<div className="flex flex-wrap gap-2">
          {itemsOptional && <button type="button" onClick={toggleItems} aria-expanded={itemsVisible} className={secondaryButtonClass()}>
            {itemsVisible ? <><ChevronUp size={14} />Hide items</> : <><ChevronDown size={14} />Add items</>}
          </button>}
          {itemsVisible && <button type="button" onClick={() => setItems((current) => [...current, emptyItem()])} className={secondaryButtonClass()}>
            <Plus size={14} />Add
          </button>}
        </div>}>
        {!itemsVisible ? <p className="px-5 py-4 text-xs text-black">No items will be listed on this Service request. Click <strong>Add items</strong> to add some.</p> :
        items.length === 0 ? <EmptyState title="No items added" description={itemsOptional ? 'Click Add to list an item, or hide the table.' : 'Add at least one item to continue.'} /> :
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
                    <input required={!itemsOptional} value={item.itemName} onChange={(event) => updateItem(index, 'itemName', event.target.value)}
                      placeholder={itemsOptional ? 'Item description' : 'Item description *'} className="field mt-0" />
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
                    <button type="button" disabled={!itemsOptional && items.length === 1} onClick={() => setItems((current) => current.filter((_, position) => position !== index))}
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
          <Save size={14} />{busy === 'draft' ? 'Saving…' : saveLabel}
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
        {activeItems.length === 0 ? <p className="px-5 pb-5 text-xs text-black">No items listed. This Service request is described by its title and justification.</p> :
        <TableScroll minWidth={640}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr>{['Item', 'Description', 'Quantity', 'Remarks'].map((heading) => <th key={heading} className="px-4 py-3 font-bold">{heading}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {activeItems.map((item, index) => <tr key={item.id || index}>
                <td className="px-4 py-3 font-bold">{item.itemName}</td>
                <td className="px-4 py-3 text-black">{item.description || '—'}</td>
                <td className="px-4 py-3">{item.quantity} {item.unit}</td>
                <td className="px-4 py-3 text-black">{item.remarks || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll>}
      </PageCard>
      {submittedEdit && <div className="rounded-lg border border-brand bg-white p-3 text-[11px] leading-5 text-black">
        <Info size={14} className="mb-1 text-black" />
        Saving this correction records revision {revision + 1}, notifies the Head of Department, and leaves the current status and reference unchanged. There is no second submission.
      </div>}
      <ErrorState message={error} />
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" onClick={() => { setStep(1); setError(''); }} className={secondaryButtonClass()}>
          <ArrowLeft size={14} />Edit request
        </button>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={cancelRequest} disabled={Boolean(busy)} className={secondaryButtonClass()}>
            Cancel
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => save('draft')} className={submittedEdit ? primaryButtonClass() : secondaryButtonClass()}>
            <Save size={14} />{busy === 'draft' ? 'Saving…' : saveLabel}
          </button>
          {!submittedEdit && <button type="button" disabled={Boolean(busy)} onClick={() => save('submit')} className={primaryButtonClass()}>
            <Send size={14} />{busy === 'submit' ? 'Submitting…' : 'Submit request'}
          </button>}
        </div>
      </div>
    </div>}

    {step === 1 && <p className="mt-4 flex items-center gap-2 text-[11px] text-black">
      <Check size={13} className="text-black" />{itemsOptional
        ? 'Items are optional for a Service request; full details are required to submit.'
        : 'You can save a draft with just one item; full details are required to submit.'}
    </p>}
  </>;
}
