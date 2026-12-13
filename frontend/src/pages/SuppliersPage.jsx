import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import { limitPhoneInput, phoneInputProps } from '../utils/phone.js';
import { canAccessPermission } from '../utils/access.js';

function SupplierForm({ supplier, onClose, onSubmit }) {
  const hasStructuredAddress = Boolean(supplier?.city || supplier?.district || supplier?.sector || supplier?.cell);
  const [form, setForm] = useState({
    name: supplier?.name || '',
    company: supplier?.company || '',
    email: supplier?.email || '',
    phone: supplier?.phone || '',
    city: supplier?.city || '',
    district: supplier?.district || '',
    sector: supplier?.sector || '',
    cell: supplier?.cell || '',
    legacyAddress: supplier?.address && !hasStructuredAddress ? supplier.address : ''
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    const { legacyAddress, ...supplierFields } = form;
    try { await onSubmit({ ...supplierFields, address: legacyAddress }); onClose(); }
    catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }
  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }
  return <Modal title={supplier ? `Edit supplier · ${supplier.name}` : 'Add supplier'} onClose={onClose} dismissible={!busy}><form onSubmit={submit} className="space-y-4">
    <label className="block text-xs font-bold">Supplier name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="field" /></label>
    <label className="block text-xs font-bold">Company<input maxLength={180} value={form.company} onChange={(event) => updateField('company', event.target.value)} placeholder="Company the supplier works for" className="field" /></label>
    <div className="grid grid-cols-2 gap-3">
      <label className="block text-xs font-bold">Email<input type="email" value={form.email} onChange={(event) => updateField('email', event.target.value)} className="field" /></label>
      <label className="block text-xs font-bold">Phone<input {...phoneInputProps} value={form.phone} onChange={(event) => updateField('phone', limitPhoneInput(event.target.value))} className="field" /></label>
    </div>
    <div>
      <p className="text-xs font-bold">Address</p>
      <div className="mt-1.5 grid grid-cols-2 gap-3">
        {['city', 'district', 'sector', 'cell'].map((field) => <label key={field} className="block text-xs font-bold capitalize">
          {field}<input maxLength={60} value={form[field]} onChange={(event) => updateField(field, event.target.value)} className="field" />
        </label>)}
      </div>
    </div>
    <ErrorMessage>{error}</ErrorMessage>
    <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
      <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold disabled:opacity-60">Cancel</button>
      <button disabled={busy} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
        {busy ? 'Saving…' : supplier ? 'Save changes' : 'Add supplier'}
      </button>
    </div>
  </form></Modal>;
}

export default function SuppliersPage({ suppliers, user, search, onCreate, onUpdate, onDelete }) {
  const [showForm, setShowForm] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState(null);
  const [deletingSupplier, setDeletingSupplier] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [error, setError] = useState('');
  const canCreate = canAccessPermission(user, 'manage', 'Supplier');
  const activeSuppliers = suppliers.filter((supplier) => supplier.status === 'Active');
  const filtered = activeSuppliers.filter((supplier) => `${supplier.name} ${supplier.company || ''} ${supplier.contactName || ''} ${supplier.email || ''} ${supplier.phone || ''} ${supplier.address || ''}`.toLowerCase().includes(search.toLowerCase()));

  async function create(form) {
    try { await onCreate(form); setError(''); }
    catch (exception) { setError(exception.message); throw exception; }
  }

  async function update(form) {
    try { await onUpdate(editingSupplier.id, form); setError(''); setEditingSupplier(null); }
    catch (exception) { setError(exception.message); throw exception; }
  }

  async function deleteSupplier() {
    if (!deletingSupplier || deleteBusy) return;
    setDeleteBusy(true); setDeleteError('');
    try {
      await onDelete(deletingSupplier.id);
      setDeletingSupplier(null);
    } catch (exception) {
      setDeleteError(exception.message || 'The supplier could not be removed.');
    } finally { setDeleteBusy(false); }
  }

  return <>
    <PageCard title="Supplier directory" description={`${activeSuppliers.length} approved supplier partners`} action={canCreate && <button onClick={() => setShowForm(true)} className="flex items-center gap-2 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black"><Plus size={14} />Add supplier</button>}>
      {error && <div className="p-4"><ErrorMessage>{error}</ErrorMessage></div>}
      {filtered.length ? <div className="overflow-x-auto"><table className="w-full min-w-[980px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase text-black"><tr>{['Supplier', 'Company', 'Contact', 'Email', 'Phone', 'Address', ...(canCreate ? ['Actions'] : [])].map((cell) => <th key={cell} className="px-5 py-3">{cell}</th>)}</tr></thead><tbody className="divide-y">{filtered.map((supplier) => <tr key={supplier.id}><td className="px-5 py-4 font-bold">{supplier.name}</td><td className="px-5 py-4">{supplier.company || '—'}</td><td className="px-5 py-4">{supplier.contactName || '—'}</td>
<td className="px-5 py-4">{supplier.email || '—'}</td><td className="px-5 py-4">{supplier.phone || '—'}</td><td className="max-w-[240px] px-5 py-4">{supplier.address || [supplier.city, supplier.district, supplier.sector, supplier.cell].filter(Boolean).join(', ') || '—'}</td>{canCreate && <td className="px-5 py-4"><div className="flex gap-2">
        <button type="button" onClick={() => setEditingSupplier(supplier)} aria-label={`Edit ${supplier.name}`} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-bold text-black hover:bg-slate-50"><Pencil size={13} />Edit</button>
        <button type="button" onClick={() => { setDeletingSupplier(supplier); setDeleteError(''); }} aria-label={`Delete ${supplier.name}`} className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 font-bold text-black hover:bg-red-50"><Trash2 size={13} />Delete</button>
      </div></td>}</tr>)}</tbody></table></div> : <EmptyState>{activeSuppliers.length ? 'No suppliers match your search.' : 'No approved suppliers have been added.'}</EmptyState>}
    </PageCard>
    {showForm && <SupplierForm onClose={() => setShowForm(false)} onSubmit={create} />}
    {editingSupplier && <SupplierForm key={editingSupplier.id} supplier={editingSupplier} onClose={() => setEditingSupplier(null)} onSubmit={update} />}
    {deletingSupplier && <Modal title={`Remove supplier · ${deletingSupplier.name}`} onClose={() => !deleteBusy && setDeletingSupplier(null)} dismissible={!deleteBusy}>
      <div className="space-y-4">
        <p className="text-sm text-black">Remove <strong>{deletingSupplier.name}</strong> from the active supplier directory? RFQ and quotation history will be kept, and this supplier will no longer be available for new invitations.</p>
        <ErrorMessage>{deleteError}</ErrorMessage>
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" disabled={deleteBusy} onClick={() => setDeletingSupplier(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold disabled:opacity-60">Cancel</button>
          <button type="button" disabled={deleteBusy} onClick={deleteSupplier} className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-black disabled:opacity-60">{deleteBusy ? 'Removing…' : <><Trash2 size={14} />Remove supplier</>}</button>
        </div>
      </div>
    </Modal>}
  </>;
}
