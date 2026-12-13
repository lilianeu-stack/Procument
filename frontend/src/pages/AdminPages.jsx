import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Ban, Building2, Check, CheckCircle2, ChevronDown, ChevronLeft, Download, Eye,
  FileSpreadsheet, KeyRound, LoaderCircle, MoreHorizontal, Pencil, Plus, RefreshCw,
  Search, Trash2, Upload, Users, X
} from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import StatusBadge from '../components/ui/StatusBadge.jsx';
import { dateLabel } from '../utils/format.js';
import { csvRowsToUsers, downloadCsv, parseCsv } from '../utils/csv.js';
import { departmentDependencyText, requiresDepartmentReassignment } from '../utils/deletePolicy.js';
import { limitPhoneInput, phoneInputProps } from '../utils/phone.js';
import { userCan } from '../utils/ability.js';
import { useNotifications } from '../notifications/NotificationProvider.jsx';

const ROLE_LABELS = {
  supervisor: 'Reviewer (Supervisor)',
  requestor: 'Requester',
  storekeeper: 'Stock Keeper',
  finance: 'Finance',
  approver: 'Approver',
  petty_cash: 'Petty Cash',
  procurement: 'Procurement',
  auditor: 'Auditors',
  committee: 'Committee Member',
  admin: 'Administrator'
};
// Ordered fallback so the picker is usable before the live role list arrives.
const FALLBACK_ROLE_OPTIONS = [
  'supervisor', 'approver', 'finance', 'petty_cash',
  'procurement', 'storekeeper', 'committee', 'auditor', 'admin'
].map((slug) => ({ slug, name: ROLE_LABELS[slug] }));
const ROLES = FALLBACK_ROLE_OPTIONS.map((role) => role.slug);
// Every non-administrator portal role must belong to a department, matching
// the backend's DEPARTMENT_ASSIGNED_ROLES rule.
const REQUIRED_DEPARTMENT_ROLES = ROLES.filter((role) => role !== 'admin');

function roleOptionLabel(option) {
  if (!option) return '';
  if (typeof option === 'string') return ROLE_LABELS[option] || option;
  return ROLE_LABELS[option.slug] || option.name || option.slug;
}

function roleNames(person) {
  const slugs = person?.roleSlugs?.length
    ? person.roleSlugs : (person?.role ? [person.role] : []);
  return slugs.map((slug) => ROLE_LABELS[slug] || slug).join(', ');
}

function useCloseOnOutside(ref, onClose) {
  useEffect(() => {
    function onPointerDown(event) {
      if (ref.current && !ref.current.contains(event.target)) onClose();
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [ref, onClose]);
}

function RolePicker({ options, selected, onToggle }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef(null);
  useCloseOnOutside(containerRef, () => setOpen(false));
  const search = query.trim().toLowerCase();
  const normalizedOptions = (options || []).map((option) => (
    typeof option === 'string' ? { slug: option, name: ROLE_LABELS[option] || option } : option
  ));
  const filtered = normalizedOptions.filter((role) =>
    `${roleOptionLabel(role)} ${role.slug || ''}`.toLowerCase().includes(search));
  const labelFor = (slug) => {
    const match = normalizedOptions.find((option) => option.slug === slug);
    return match ? roleOptionLabel(match) : (ROLE_LABELS[slug] || slug);
  };

  return <div ref={containerRef} className="mt-1.5">
    {selected.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1.5">
      {selected.map((role) => <span key={role} className="inline-flex items-center gap-1 rounded-md border border-brand bg-hover px-2 py-1 text-[11px] font-bold text-black">
        {labelFor(role)}
        {selected.length > 1 && <button type="button" aria-label={`Remove ${labelFor(role)}`} onClick={() => onToggle(role)} className="rounded p-0.5 hover:bg-white"><X size={11} /></button>}
      </span>)}
    </div>}
    <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="field flex items-center justify-between gap-2 text-left text-xs font-normal">
      <span className="truncate text-black">{selected.length ? `${selected.length} role${selected.length === 1 ? '' : 's'} selected` : 'Select roles…'}</span>
      <ChevronDown size={14} className="shrink-0" />
    </button>
    {open && <div className="mt-1 rounded-lg border border-brand bg-white">
      <div className="flex items-center gap-2 border-b border-subtle px-3 py-2">
        <Search size={14} className="shrink-0" />
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search roles…" className="w-full bg-transparent text-xs font-normal outline-none" />
        {query && <button type="button" aria-label="Clear role search" onClick={() => setQuery('')} className="rounded p-0.5 hover:bg-hover"><X size={12} /></button>}
      </div>
      <div role="listbox" aria-multiselectable="true" className="max-h-64 overflow-y-auto p-1">
        {filtered.length ? filtered.map((role) => {
          const active = selected.includes(role.slug);
          return <button type="button" role="option" aria-selected={active} key={role.slug} onClick={() => onToggle(role.slug)} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-normal hover:bg-hover">
            <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border border-brand ${active ? 'bg-brand text-black' : 'bg-white'}`}>{active && <Check size={11} />}</span>
            <span>{roleOptionLabel(role)}</span>
            {role.description && <span className="ml-auto hidden max-w-[55%] truncate text-[10px] text-black sm:block" title={role.description}>{role.description}</span>}
          </button>;
        }) : <p className="px-3 py-2 text-xs text-black">{normalizedOptions.length ? `No roles match “${query}”.` : 'No roles are available to assign.'}</p>}
      </div>
    </div>}
  </div>;
}

function DepartmentPicker({ departments, value, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef(null);
  useCloseOnOutside(containerRef, () => setOpen(false));
  const selected = departments.find((department) => String(department.id) === String(value));
  const search = query.trim().toLowerCase();
  const filtered = departments.filter((department) =>
    `${department.name} ${department.parentName || ''}`.toLowerCase().includes(search));
  const groups = filtered.reduce((result, department) => {
    const parent = department.parentName || 'Departments';
    (result[parent] ||= []).push(department);
    return result;
  }, {});

  return <div ref={containerRef} className="mt-1.5">
    <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)} className="field flex items-center justify-between gap-2 text-left text-xs font-normal">
      <span className={`truncate ${selected ? 'font-bold text-black' : 'text-black'}`}>{selected ? selected.name : 'Select a department…'}</span>
      <ChevronDown size={14} className="shrink-0" />
    </button>
    {open && <div className="mt-1 rounded-lg border border-brand bg-white">
      <div className="flex items-center gap-2 border-b border-subtle px-3 py-2">
        <Search size={14} className="shrink-0" />
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search departments…" className="w-full bg-transparent text-xs font-normal outline-none" />
        {query && <button type="button" aria-label="Clear department search" onClick={() => setQuery('')} className="rounded p-0.5 hover:bg-hover"><X size={12} /></button>}
      </div>
      <div role="listbox" className="max-h-52 overflow-y-auto p-1">
        {Object.keys(groups).length ? Object.entries(groups).map(([parent, children]) => <div key={parent}>
          <p className="px-2.5 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[.08em] text-black">{parent}</p>
          {children.map((department) => {
            const active = String(department.id) === String(value);
            return <button type="button" role="option" aria-selected={active} key={department.id} onClick={() => { onChange(String(department.id)); setOpen(false); setQuery(''); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-normal hover:bg-hover">
              <span className="flex-1">{department.name}</span>
              {active && <Check size={12} />}
            </button>;
          })}
        </div>) : <p className="px-3 py-2 text-xs text-black">No departments match “{query}”.</p>}
      </div>
    </div>}
  </div>;
}
const TEMPLATE_HEADERS = ['First Name', 'Last Name', 'Email', 'Role', 'Department', 'Phone Number'];
const USERS_PAGE_SIZE = 8;
const primaryActionClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-black bg-reference px-3.5 py-2 text-xs font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-2';
const secondaryActionClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3.5 py-2 text-xs font-semibold text-black transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2';
const iconActionClass = 'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-brand bg-white text-black transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50';

function Notice({ notice, onClose }) {
  if (!notice) return null;
  return <div role="status" className={`fixed right-4 top-4 z-[60] flex max-w-sm items-start gap-3 rounded-lg border px-4 py-3 text-xs  ${notice.type === 'error' ? 'border-brand bg-white text-black' : 'border-brand bg-white text-black'}`}>
    <span className="flex-1">{notice.message}</span>
    <button onClick={onClose} aria-label="Dismiss" className="rounded p-0.5 hover:bg-white"><X size={14} /></button>
  </div>;
}

function UserForm({ departments, roleOptions, rolesLoading, initial, defaultDepartmentId, onClose, onSubmit }) {
  const editing = Boolean(initial);
  const assignedRoleSlugs = initial
    ? (initial.roleSlugs?.length ? initial.roleSlugs : [initial.role].filter(Boolean))
    : ['supervisor'];
  const initialRoleSlugs = assignedRoleSlugs.filter((slug) => slug !== 'requestor');
  if (!initialRoleSlugs.length) initialRoleSlugs.push('supervisor');
  // Prefer the live roles returned by the API. Keep the fallback list so the
  // form still works while loading, and append any role already assigned to
  // the account so an edit never silently drops it from the picker.
  const baseRoleOptions = (roleOptions?.length ? roleOptions : FALLBACK_ROLE_OPTIONS)
    .map((option) => (typeof option === 'string' ? { slug: option, name: ROLE_LABELS[option] || option } : option))
    .filter((option) => option.slug !== 'requestor');
  const formRoleOptions = [
    ...baseRoleOptions,
    ...initialRoleSlugs
      .filter((slug) => !baseRoleOptions.some((option) => option.slug === slug))
      .map((slug) => ({ slug, name: ROLE_LABELS[slug] || slug }))
  ];
  const selectableDepartments = initial?.departmentId && !departments.some((department) => department.id === initial.departmentId)
    ? [...departments, { id: initial.departmentId, name: initial.department, parentName: 'Current assignment' }]
    : departments;
  const [form, setForm] = useState({
    name: initial?.name || '',
    email: initial?.email || '',
    phone: initial?.phone || '',
    password: '',
    roleSlugs: initialRoleSlugs,
    departmentId: initial?.departmentId
      ? String(initial.departmentId)
      : defaultDepartmentId ? String(defaultDepartmentId) : '',
    replaceSupervisor: false
  });

  function toggleRole(roleSlug) {
    setForm((current) => {
      const selected = current.roleSlugs.includes(roleSlug)
        ? current.roleSlugs.filter((slug) => slug !== roleSlug)
        : [...current.roleSlugs, roleSlug];
      if (!selected.length) return current;
      return { ...current, roleSlugs: selected };
    });
  }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    if (departmentRole && !form.departmentId) {
      setError('Choose a department or subdepartment for the selected role.');
      setBusy(false);
      return;
    }
    const payload = {
      name: form.name.trim(),
      email: form.email.trim().toLowerCase(),
      phone: form.phone.trim(),
      roleSlugs: form.roleSlugs,
      departmentId: form.departmentId ? Number(form.departmentId) : null,
      replaceSupervisor: form.roleSlugs.includes('supervisor') ? form.replaceSupervisor : false
    };
    if (!editing) payload.password = form.password;
    try {
      await onSubmit(payload, initial?.id);
      onClose();
    } catch (exception) {
      setError(exception.message);
    } finally { setBusy(false); }
  }

  const departmentRole = form.roleSlugs.find((role) => REQUIRED_DEPARTMENT_ROLES.includes(role));

  return <Modal title={editing ? `Edit account · ${initial.name}` : 'Add User'} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-bold">Full name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="field" /></label>
        <label className="block text-xs font-bold">Work email<input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="field" /></label>
      </div>
      <label className="block text-xs font-bold">Phone number <span className="font-normal text-black">(optional)</span><input {...phoneInputProps} value={form.phone} onChange={(event) => setForm({ ...form, phone: limitPhoneInput(event.target.value) })} className="field" /></label>
      <div className="block text-xs font-bold">Roles
        <RolePicker options={formRoleOptions} selected={form.roleSlugs} onToggle={toggleRole} />
        <p className="mt-1 text-[11px] font-normal text-black">
          {rolesLoading
            ? 'Loading the complete role list…'
            : `Search and select one or more of the ${formRoleOptions.length} available roles. Permissions from every assigned role are combined.`}
        </p>
      </div>
      <div className="block text-xs font-bold">Department / subdepartment{departmentRole && <span className="text-brand"> *</span>}
        <DepartmentPicker departments={selectableDepartments} value={form.departmentId} onChange={(departmentId) => setForm({ ...form, departmentId })} />
      </div>
      {departmentRole && <p className="-mt-2 text-[11px] text-black">
        {departmentRole === 'supervisor'
          ? 'Each department or subdepartment can have only one active Reviewer (Supervisor).'
          : departmentRole === 'storekeeper'
            ? 'The Stock Keeper must be assigned to the department or subdepartment they support.'
            : departmentRole === 'approver'
              ? 'The Approver must be assigned to the department or subdepartment they oversee.'
              : 'Choose the department or subdepartment where this account works.'}
      </p>}
      {form.roleSlugs.includes('supervisor') && <label className="flex items-start gap-2 rounded-lg border border-brand bg-white p-3 text-[11px] text-black">
        <input type="checkbox" checked={form.replaceSupervisor} onChange={(event) => setForm({ ...form, replaceSupervisor: event.target.checked })} className="mt-0.5" />
        <span><span className="font-bold">Replace existing Supervisor</span> — deactivate the current Supervisor in this subdepartment when saving.</span>
      </label>}
      {!editing && <label className="block text-xs font-bold">Temporary password (12+ characters)<input required minLength="12" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} className="field" /></label>}
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" onClick={onClose} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Cancel</button>
        <button disabled={busy} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">{busy ? 'Saving…' : editing ? 'Save changes' : 'Create account'}</button>
      </div>
    </form>
  </Modal>;
}

function DepartmentForm({ initial, parentId, parentName, onClose, onSubmit }) {
  const editing = Boolean(initial);
  const isSubdepartment = Boolean(parentId);
  const kind = isSubdepartment ? 'subdepartment' : 'department';
  const [form, setForm] = useState({ name: initial?.name || '', description: initial?.description || '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit({ name: form.name.trim(), description: form.description.trim(), parentId: parentId || null }, initial?.id);
      onClose();
    } catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }

  const title = editing
    ? `Edit ${kind} · ${initial.name}`
    : isSubdepartment ? `Add subdepartment in ${parentName}` : 'Add department';

  return <Modal title={title} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      {isSubdepartment && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-black">Inside <span className="font-bold text-black">{parentName}</span></p>}
      <label className="block text-xs font-bold capitalize">{kind} name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="field" /></label>
      <label className="block text-xs font-bold">Description <span className="font-normal text-black">(optional)</span><textarea rows="3" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className="field h-auto py-2" /></label>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold">Cancel</button>
        <button disabled={busy} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">{busy ? 'Saving…' : editing ? 'Save changes' : `Add ${kind}`}</button>
      </div>
    </form>
  </Modal>;
}

function ConfirmDialog({ title, message, confirmLabel = 'Confirm Delete', onClose, onConfirm, busy, error, disabled = false, children }) {
  return <Modal title={title} onClose={onClose} dismissible={!busy}>
    <div role="alertdialog" aria-modal="true" className="space-y-4">
      <p className="text-sm text-black">{message}</p>
      {children}
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-black">{error}</p>}
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <button type="button" disabled={busy} onClick={onClose} aria-label="Cancel deletion" className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold disabled:opacity-50">Cancel</button>
        <button type="button" disabled={busy || disabled} onClick={onConfirm} aria-label={confirmLabel} className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-black disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? <LoaderCircle size={14} className="animate-spin" /> : <Trash2 size={14} />}{busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </div>
  </Modal>;
}

function ResetPasswordDialog({ user, onClose, onSubmit }) {
  const [password, setPassword] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      setResult(await onSubmit(user.id, password || undefined));
    } catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }

  return <Modal title={`Reset password · ${user.name}`} onClose={onClose}>
    {result ? <div className="space-y-4">
      <p className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-xs text-black"><CheckCircle2 size={16} /> Password reset successfully. Hash and audit event were saved.</p>
      {result.temporaryPassword ? <>
        <p className="text-xs text-black">Copy this one-time temporary password and share it securely. It will not be shown again.</p>
        <div className="flex gap-2">
          <input readOnly value={result.temporaryPassword} className="field font-mono text-xs" />
          <button type="button" onClick={() => navigator.clipboard?.writeText(result.temporaryPassword)} className="rounded-lg border px-3 text-xs font-bold">Copy</button>
        </div>
      </> : <p className="text-xs text-black">The supplied password is now active.</p>}
      <div className="flex justify-end"><button onClick={onClose} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black">Done</button></div>
    </div> : <form onSubmit={submit} className="space-y-4">
      <p className="text-xs text-black">Leave blank to generate a secure temporary password, or enter one of at least 12 characters.</p>
      <label className="block text-xs font-bold">Temporary password <span className="font-normal text-black">(optional)</span><input type="password" minLength="12" value={password} onChange={(event) => setPassword(event.target.value)} className="field" /></label>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" onClick={onClose} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Cancel</button>
        <button disabled={busy} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">{busy ? 'Resetting…' : 'Reset password'}</button>
      </div>
    </form>}
  </Modal>;
}

function UserDetailsDialog({ data, onClose }) {
  const { account, activity } = data;
  return <Modal title={`Account details · ${account.name}`} onClose={onClose}>
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 text-xs">
        {[['Email', account.email], ['Role', roleNames(account)], ['Status', account.active ? 'Active' : 'Inactive'], ['Created', dateLabel(account.createdAt)]].map(([label, value]) => <div key={label} className="rounded-lg border border-brand bg-white p-3"><dt className="text-[10px] uppercase text-black">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>)}
      </dl>
      <div>
        <h3 className="mb-2 text-xs font-bold">Recent activity</h3>
        <div className="max-h-56 space-y-2 overflow-y-auto">
          {activity.length ? activity.map((item) => <div key={item.id} className="flex items-center justify-between rounded-lg border border-brand px-3 py-2 text-xs"><span className="capitalize">{item.action.replace(/_/g, ' ')}</span><span className="text-black">{dateLabel(item.createdAt)}</span></div>) : <EmptyState>No activity recorded.</EmptyState>}
        </div>
      </div>
      <div className="flex justify-end"><button onClick={onClose} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black">Close</button></div>
    </div>
  </Modal>;
}

function BulkImportDialog({ departments, defaultDepartment, onValidate, onImport, onClose }) {
  const inputRef = useRef(null);
  const [report, setReport] = useState(null);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function downloadTemplate() {
    downloadCsv('procurement-users-template.csv', [
      TEMPLATE_HEADERS,
      ['Jane', 'Doe', 'jane.doe@example.org', 'supervisor', defaultDepartment?.name || departments[0]?.name || 'Procurement', '+250 700 000 000']
    ]);
  }

  async function handleFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setSummary(null);
    setBusy(true);
    try {
      const rows = parseCsv(await file.text());
      if (rows.length < 2) throw new Error('The file contains no user rows.');
      const parsed = csvRowsToUsers(rows);
      const users = defaultDepartment?.name
        ? parsed.map((user) => ({ ...user, department: String(user.department || '').trim() || defaultDepartment.name }))
        : parsed;
      setReport(await onValidate(users));
    } catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }

  async function importValid() {
    setBusy(true);
    setError('');
    try {
      const result = await onImport(report.rows.map(({ name, email, role, department, phone }) => ({
        name, email, role, department, phone
      })));
      setSummary(result);
    } catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }

  function downloadErrors() {
    downloadCsv('procurement-users-import-errors.csv', [
      ['Row', 'Name', 'Email', 'Role', 'Department', 'Errors'],
      ...report.rows.filter((row) => !row.valid).map((row) => [row.row, row.name, row.email, row.role, row.department, row.errors.join('; ')])
    ]);
  }

  function downloadCredentials() {
    downloadCsv('procurement-users-credentials.csv', [
      ['Row', 'Name', 'Email', 'Temporary password'],
      ...summary.imported.map((row) => [row.row, row.name, row.email, row.temporaryPassword])
    ]);
  }

  return <Modal title="Add users by template" onClose={onClose}>
    <div className="space-y-4">
      {!summary && <>
        <div className="flex flex-wrap gap-2">
          <button onClick={downloadTemplate} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-bold"><Download size={14} />Download CSV template</button>
          <button onClick={() => inputRef.current?.click()} className="flex items-center gap-2 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black"><Upload size={14} />Choose completed file</button>
          <input ref={inputRef} type="file" accept=".csv,text/csv" onChange={handleFile} className="hidden" />
        </div>
        <p className="text-xs text-black">CSV opens in Excel. Required columns: First Name, Last Name, Email, Role, Department. Phone Number is optional. A secure temporary password is generated for every imported account.{defaultDepartment?.name ? ` Rows with a blank Department will be assigned to ${defaultDepartment.name}.` : ''}</p>
        <ErrorMessage>{error}</ErrorMessage>
        {busy && <p className="text-xs text-black">Validating file…</p>}
        {report && <div className="space-y-3">
          <div className="flex flex-wrap gap-3 text-xs font-bold">
            <span className="text-black">{report.validCount} valid</span>
            <span className="text-black">{report.invalidCount} invalid</span>
            {report.invalidCount > 0 && <button onClick={downloadErrors} className="flex items-center gap-1 text-black underline"><FileSpreadsheet size={13} />Download error report</button>}
          </div>
          <div className="max-h-64 overflow-auto rounded-lg border border-brand">
            <table className="w-full min-w-[560px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-black"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">User</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Department</th><th className="px-3 py-2">Result</th></tr></thead>
              <tbody className="divide-y">{report.rows.map((row) => <tr key={row.row}><td className="px-3 py-2">{row.row}</td><td className="px-3 py-2"><div className="font-bold">{row.name || '—'}</div><div className="text-black">{row.email}</div></td><td className="px-3 py-2">{row.role}</td><td className="px-3 py-2">{row.department}</td><td className="px-3 py-2">{row.valid ? <span className="text-black">Ready</span> : <span className="text-black">{row.errors.join(', ')}</span>}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2 border-t border-subtle pt-4">
            <button onClick={onClose} className="rounded-lg border px-4 py-2 text-xs font-bold">Cancel</button>
            <button disabled={!report.validCount || busy} onClick={importValid} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">{busy ? 'Importing…' : `Import ${report.validCount} user(s)`}</button>
          </div>
        </div>}
      </>}
      {summary && <div className="space-y-4">
        <div className="rounded-lg bg-white px-3 py-3 text-xs text-black"><strong>{summary.imported.length} user(s) imported.</strong> {summary.failed.length ? `${summary.failed.length} row(s) failed validation and were skipped.` : 'All rows were imported.'}</div>
        <div className="flex flex-wrap gap-2">
          {summary.imported.length > 0 && <button onClick={downloadCredentials} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-bold"><Download size={14} />Download temporary passwords</button>}
          {summary.failed.length > 0 && <button onClick={downloadErrors} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-bold"><FileSpreadsheet size={14} />Download error report</button>}
        </div>
        {summary.failed.length > 0 && <div className="max-h-40 overflow-auto rounded-lg border border-brand text-xs">{summary.failed.map((row) => <div key={row.row} className="border-b px-3 py-2 last:border-0">Row {row.row} · {row.email || '—'} · {row.errors.join(', ')}</div>)}</div>}
        <div className="flex justify-end"><button onClick={onClose} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black">Done</button></div>
      </div>}
    </div>
  </Modal>;
}

function humanizeRbacName(value) {
  return String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Roles are listed in workflow order so the page reads the same way the
// procurement process runs; custom roles follow alphabetically.
const ROLE_ORDER = ['admin', 'supervisor', 'approver', 'procurement', 'committee', 'storekeeper', 'finance', 'petty_cash', 'auditor'];
function roleSortIndex(slug) {
  const index = ROLE_ORDER.indexOf(slug);
  return index === -1 ? ROLE_ORDER.length : index;
}
function sortRoles(list) {
  return [...list].sort((first, second) =>
    roleSortIndex(first.slug) - roleSortIndex(second.slug) || String(first.name).localeCompare(String(second.name)));
}
function personRoleSlugs(person) {
  return (person?.roleSlugs?.length ? person.roleSlugs : [person?.role]).filter(Boolean);
}

function permissionLabel(permission) {
  const action = humanizeRbacName(permission.action);
  const subject = humanizeRbacName(permission.subject);
  const label = `${action.charAt(0).toUpperCase()}${action.slice(1)} ${subject}`;
  return permission.ownUserOnly ? `${label} (own records only)` : label;
}

function PermissionGroups({
  permissions, selectedSlugs, inheritedSlugs = [], onToggle, search = '', disabled = false
}) {
  const searchTerm = search.trim().toLowerCase();
  const groups = permissions.reduce((result, permission) => {
    const label = permissionLabel(permission);
    if (searchTerm && !`${permission.subject} ${label} ${permission.description || ''}`.toLowerCase().includes(searchTerm)) {
      return result;
    }
    if (!result[permission.subject]) result[permission.subject] = [];
    result[permission.subject].push(permission);
    return result;
  }, {});
  const subjects = Object.keys(groups).sort((first, second) => first.localeCompare(second));

  if (!subjects.length) {
    return <p className="py-6 text-center text-xs text-black">
      {permissions.length ? 'No subjects or permissions match your search.' : 'No permissions are available.'}
    </p>;
  }

  return <div className="overflow-hidden rounded-lg border border-brand">
    <div className="hidden grid-cols-[minmax(150px,1fr)_3fr] bg-hover px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-black sm:grid">
      <span>Subject</span><span>Permissions</span>
    </div>
    {subjects.map((subject) => <section key={subject}
      className="grid gap-3 border-t border-subtle px-3 py-3 first:border-t-0 sm:grid-cols-[minmax(150px,1fr)_3fr]">
      <h4 className="text-xs font-bold">{humanizeRbacName(subject)}</h4>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {groups[subject].map((permission) => {
          const inherited = inheritedSlugs.includes(permission.actionSlug);
          return <label key={permission.actionSlug}
            title={permission.description || undefined}
            className={`flex min-w-0 items-start gap-2 text-xs ${inherited ? 'text-black/70' : 'text-black'}`}>
            <input type="checkbox" checked={inherited || selectedSlugs.includes(permission.actionSlug)}
              disabled={disabled || inherited}
              onChange={() => onToggle(permission.actionSlug)} />
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span>{permissionLabel(permission)}</span>
              {inherited && <span className="rounded-full bg-hover px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black">
                Inherited
              </span>}
            </span>
          </label>;
        })}
      </div>
    </section>)}
  </div>;
}

export function AccessControlPage({
  users, user, onGetRoles, onGetPermissions, onUpdateUserRoles,
  onUpdateUserPermissions, onRefresh,
  onUpdateRolePermissions, onCreateRole, onUpdateRole, onDeleteRole,
  onCreatePermission, onUpdatePermission, onDeletePermission
}) {
  const { notify } = useNotifications();
  const canManageRoles = userCan(user, 'manage', 'Roles');
  const canManageUsers = userCan(user, 'manage', 'Users');
  const canManagePermissions = userCan(user, 'manage', 'Permissions');
  const [section, setSection] = useState('roles');
  const [roleView, setRoleView] = useState('list');
  const [roles, setRoles] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [selectedRoleSlug, setSelectedRoleSlug] = useState('');
  const [selectedUserId, setSelectedUserId] = useState(users[0] ? String(users[0].id) : '');
  const [userRoleSlugs, setUserRoleSlugs] = useState([]);
  const [directPermissionSlugs, setDirectPermissionSlugs] = useState([]);
  const [selectedPermissionSlugs, setSelectedPermissionSlugs] = useState([]);
  const [roleSearch, setRoleSearch] = useState('');
  const [permissionSearch, setPermissionSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [userPermissionSearch, setUserPermissionSearch] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editingPermissionId, setEditingPermissionId] = useState(null);
  const [permissionFormOpen, setPermissionFormOpen] = useState(false);
  const [roleForm, setRoleForm] = useState({ name: '', description: '', permissionSlugs: [] });
  const [editingRoleSlug, setEditingRoleSlug] = useState(null);
  const [rolePermissionModalOpen, setRolePermissionModalOpen] = useState(false);
  const [rolePermissionError, setRolePermissionError] = useState('');
  const [permissionForm, setPermissionForm] = useState({
    actionSlug: '', action: '', subject: '', description: '', ownUserOnly: false
  });
  const loaders = useRef({ onGetRoles, onGetPermissions, canManageRoles, canManagePermissions });
  loaders.current = { onGetRoles, onGetPermissions, canManageRoles, canManagePermissions };
  const loadedUserIdRef = useRef('');

  const [userRoleFilter, setUserRoleFilter] = useState('');
  const [roleUsersOpen, setRoleUsersOpen] = useState(false);
  const selectedUser = users.find((person) => String(person.id) === selectedUserId);
  const currentRole = roles.find((role) => role.slug === selectedRoleSlug);
  const visibleRoles = sortRoles(roles.filter((role) =>
    `${role.name} ${role.description || ''}`.toLowerCase().includes(roleSearch.trim().toLowerCase())
  ));
  // Users are grouped by their first role (in workflow order), then by name,
  // so every role's people sit together in the list.
  const usersWithRole = (slug) => users.filter((person) => personRoleSlugs(person).includes(slug));
  const visibleUsers = users.filter((person) => {
    const slugs = personRoleSlugs(person);
    if (userRoleFilter && !slugs.includes(userRoleFilter)) return false;
    const rolesLabel = slugs.map((slug) => roles.find((role) => role.slug === slug)?.name || slug).join(' ');
    return `${person.name} ${person.email} ${rolesLabel} ${person.department || ''}`
      .toLowerCase().includes(userSearch.trim().toLowerCase());
  }).sort((first, second) => {
    const firstIndex = Math.min(...personRoleSlugs(first).map(roleSortIndex), ROLE_ORDER.length + 1);
    const secondIndex = Math.min(...personRoleSlugs(second).map(roleSortIndex), ROLE_ORDER.length + 1);
    return firstIndex - secondIndex || String(first.name).localeCompare(String(second.name));
  });
  const inheritedPermissionSlugs = roles
    .filter((role) => userRoleSlugs.includes(role.slug))
    .flatMap((role) => role.permissionSlugs || []);
  const inheritedPermissionSet = new Set(inheritedPermissionSlugs);
  const removableDirectCount = directPermissionSlugs
    .filter((slug) => !inheritedPermissionSet.has(slug)).length;
  const selectedUserRoleNames = roles
    .filter((role) => userRoleSlugs.includes(role.slug))
    .map((role) => role.name);
  const sections = [
    { id: 'roles', label: 'Roles & Permissions', visible: canManageRoles },
    { id: 'users', label: 'User Assignments', visible: canManageUsers },
    { id: 'catalog', label: 'Permission Catalog', visible: canManagePermissions }
  ].filter((item) => item.visible);

  useEffect(() => {
    let active = true;
    Promise.all([
      loaders.current.canManageRoles
        ? loaders.current.onGetRoles() : Promise.resolve({ roles: [] }),
      loaders.current.canManagePermissions
        ? loaders.current.onGetPermissions() : Promise.resolve({ permissions: [] })
    ]).then(([roleResult, permissionResult]) => {
      if (!active) return;
      const loadedRoles = roleResult.roles || [];
      setRoles(loadedRoles);
      setPermissions(permissionResult.permissions || []);
      setSelectedRoleSlug(loadedRoles[0]?.slug || '');
    }).catch((exception) => {
      if (active) setError(exception.message || 'Unable to load role and permission data.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selectedUserId && users.length) setSelectedUserId(String(users[0].id));
  }, [selectedUserId, users]);

  useEffect(() => {
    if (loadedUserIdRef.current === selectedUserId) return;
    loadedUserIdRef.current = selectedUserId;
    const person = users.find((candidate) => String(candidate.id) === selectedUserId);
    setUserRoleSlugs(person?.roleSlugs?.length
      ? person.roleSlugs : person?.role ? [person.role] : []);
    setDirectPermissionSlugs(person?.permissionSlugs || []);
    setUserPermissionSearch('');
  }, [selectedUserId, users]);

  useEffect(() => {
    setSelectedPermissionSlugs(currentRole?.permissionSlugs || []);
  }, [currentRole]);

  function toggleValue(value, setter) {
    setter((current) => current.includes(value)
      ? current.filter((item) => item !== value) : [...current, value]);
  }

  async function refreshAccessData() {
    const [roleResult, permissionResult] = await Promise.all([
      loaders.current.canManageRoles
        ? loaders.current.onGetRoles() : Promise.resolve({ roles: [] }),
      loaders.current.canManagePermissions
        ? loaders.current.onGetPermissions() : Promise.resolve({ permissions: [] })
    ]);
    const loadedRoles = roleResult.roles || [];
    setRoles(loadedRoles);
    setPermissions(permissionResult.permissions || []);
    return loadedRoles;
  }

  async function saveUserRoles() {
    if (!selectedUser) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onUpdateUserRoles(selectedUser.id, userRoleSlugs);
      if (onRefresh) await onRefresh();
      setNotice(`Roles saved for ${selectedUser.name}.`);
    } catch (exception) {
      setError(exception.message || 'Unable to update user roles.');
    } finally { setBusy(false); }
  }

  async function saveUserPermissions() {
    if (!selectedUser) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onUpdateUserPermissions(selectedUser.id, directPermissionSlugs);
      if (onRefresh) await onRefresh();
      setNotice(`Permissions saved for ${selectedUser.name}.`);
    } catch (exception) {
      setError(exception.message || 'Unable to update user permissions.');
    } finally { setBusy(false); }
  }

  async function saveRolePermissions() {
    if (!currentRole) {
      notify({ type: 'warning', title: 'Action required', message: 'Select a role before saving permissions.', module: 'Access control' });
      return;
    }
    setBusy(true);
    setRolePermissionError('');
    try {
      await onUpdateRolePermissions(currentRole.slug, selectedPermissionSlugs);
      setRoles((current) => current.map((role) => role.slug === currentRole.slug
        ? { ...role, permissionSlugs: selectedPermissionSlugs } : role));
      setRolePermissionModalOpen(false);
    } catch (exception) {
      setRolePermissionError(exception.message || 'Unable to update role permissions.');
      const reason = exception?.message || 'Unable to update role permissions.';
      if (!exception?.reported) {
        notify({
          type: 'error',
          title: 'Operation failed',
          message: `Permissions could not be saved. Reason: ${reason}`,
          module: 'Access control'
        });
      }
    } finally { setBusy(false); }
  }

  function closeRolePermissionEditor() {
    if (busy) return;
    setSelectedPermissionSlugs(currentRole?.permissionSlugs || []);
    setRolePermissionError('');
    setRolePermissionModalOpen(false);
  }

  async function saveRole(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (editingRoleSlug) {
        await onUpdateRole(editingRoleSlug, {
          name: roleForm.name,
          description: roleForm.description,
          ...(canManagePermissions ? { permissionSlugs: roleForm.permissionSlugs } : {})
        });
        const updatedRoles = await refreshAccessData();
        setSelectedRoleSlug(editingRoleSlug);
        setEditingRoleSlug(null);
        setRoleForm({ name: '', description: '', permissionSlugs: [] });
        setPermissionSearch('');
        setRoleView(updatedRoles.some((role) => role.slug === editingRoleSlug) ? 'details' : 'list');
      } else {
        const created = await onCreateRole(roleForm);
        const updatedRoles = await refreshAccessData();
        const newRole = updatedRoles.find((role) => role.slug === created.slug);
        setSelectedRoleSlug(newRole?.slug || '');
        setRoleForm({ name: '', description: '', permissionSlugs: [] });
        setPermissionSearch('');
        setRoleView(newRole ? 'details' : 'list');
      }
    } catch (exception) {
      setError(exception.message || (editingRoleSlug ? 'Unable to update role.' : 'Unable to create role.'));
    } finally { setBusy(false); }
  }

  function startCreateRole() {
    setEditingRoleSlug(null);
    setError('');
    setRoleForm({ name: '', description: '', permissionSlugs: [] });
    setPermissionSearch('');
    setRoleView('create');
  }

  function startEditRole(role) {
    setEditingRoleSlug(role.slug);
    setError('');
    setRoleForm({
      name: role.name || '',
      description: role.description || '',
      permissionSlugs: role.permissionSlugs || []
    });
    setPermissionSearch('');
    setRoleView('edit');
  }

  async function removeRole(role) {
    if (!window.confirm(`Delete the ${role.name} role? This cannot be undone.`)) return;
    setBusy(true);
    setError('');
    try {
      await onDeleteRole(role.slug);
      const updatedRoles = await refreshAccessData();
      if (selectedRoleSlug === role.slug) setSelectedRoleSlug(updatedRoles[0]?.slug || '');
      if (editingRoleSlug === role.slug) {
        setEditingRoleSlug(null);
        setRoleForm({ name: '', description: '', permissionSlugs: [] });
      }
      setRoleView('list');
    } catch (exception) {
      setError(exception.message || 'Unable to delete role.');
    } finally { setBusy(false); }
  }

  function editPermission(permission) {
    setEditingPermissionId(permission.id);
    setError('');
    setPermissionForm({
      actionSlug: permission.actionSlug,
      action: permission.action,
      subject: permission.subject,
      description: permission.description || '',
      ownUserOnly: permission.ownUserOnly
    });
    setPermissionFormOpen(true);
  }

  function clearPermissionForm() {
    setEditingPermissionId(null);
    setPermissionFormOpen(false);
    setError('');
    setPermissionForm({ actionSlug: '', action: '', subject: '', description: '', ownUserOnly: false });
  }

  async function savePermission(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (editingPermissionId) await onUpdatePermission(editingPermissionId, permissionForm);
      else await onCreatePermission(permissionForm);
      await refreshAccessData();
      clearPermissionForm();
    } catch (exception) {
      const reason = exception?.message || 'Unable to save permission.';
      setError(reason);
      if (!exception?.reported) {
        notify({
          type: 'error',
          title: 'Operation failed',
          message: `Permission could not be saved. Reason: ${reason}`,
          module: 'Access control'
        });
      }
    } finally { setBusy(false); }
  }

  async function removePermission(permission) {
    if (!window.confirm(`Delete the ${permission.actionSlug} permission? Roles using it will lose this permission.`)) return;
    setBusy(true);
    setError('');
    try {
      await onDeletePermission(permission.id);
      await refreshAccessData();
      if (editingPermissionId === permission.id) clearPermissionForm();
    } catch (exception) {
      setError(exception.message || 'Unable to delete permission.');
    } finally { setBusy(false); }
  }

  const isRoleDetails = section === 'roles' && roleView === 'details' && currentRole;
  const isRoleForm = section === 'roles' && (roleView === 'create' || roleView === 'edit');
  const pageTitle = section === 'roles'
    ? roleView === 'create' ? 'Create Role'
      : roleView === 'edit' ? 'Edit Role'
        : isRoleDetails ? currentRole.name : 'Roles & Permissions'
    : section === 'users' ? 'User Assignments' : 'Permission Catalog';
  const pageDescription = section === 'roles'
    ? roleView === 'create' ? 'Name the role and assign the permissions it grants.'
      : roleView === 'edit' ? 'Update the role name, description, and permissions.'
        : isRoleDetails ? currentRole.description || 'Review and update the subjects and permissions granted by this role.'
          : 'Manage roles and the permissions assigned to each role.'
    : section === 'users' ? 'Assign roles to any user, then tick extra permissions to grant them directly.'
      : 'Create, update, and remove CASL action and subject permissions.';

  return <>
    <PageCard title={pageTitle} description={pageDescription} className="shadow-dashboard">
    <div className="space-y-5 p-5">
      {sections.length > 1 && <nav aria-label="Access control sections" className="flex flex-wrap gap-2 border-b border-subtle pb-3">
        {sections.map((item) => <button key={item.id} type="button"
          onClick={() => { setSection(item.id); setRoleView('list'); setEditingRoleSlug(null); setError(''); }}
          aria-current={section === item.id ? 'page' : undefined}
          className={`${section === item.id ? primaryActionClass : secondaryActionClass}`}>
          {item.label}
        </button>)}
      </nav>}
      {error && <ErrorMessage>{error}</ErrorMessage>}
      {notice && <p className="rounded-lg border border-brand bg-hover px-3 py-2 text-xs font-bold text-black">{notice}</p>}
      {loading ? <p className="py-8 text-center text-xs text-black">Loading roles and permissions…</p> : <>
        {section === 'roles' && roleView === 'list' && <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="relative block w-full max-w-md">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
              <input value={roleSearch} onChange={(event) => setRoleSearch(event.target.value)}
                className="field pl-9" placeholder="Search roles…" aria-label="Search roles" />
            </label>
            <button type="button" onClick={startCreateRole} className={primaryActionClass}><Plus size={15} />Create Role</button>
          </div>
          <div className="overflow-hidden rounded-lg border border-brand">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] bg-hover px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-black">
              <span>Role</span><span className="min-w-24">Permissions</span><span className="min-w-20">Users</span><span className="min-w-28 text-right">Actions</span>
            </div>
            {visibleRoles.map((role) => <div key={role.slug}
              className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 border-t border-subtle px-3 py-3 transition-colors hover:bg-hover">
              <button type="button"
                onClick={() => { setSelectedRoleSlug(role.slug); setRoleView('details'); setError(''); }}
                className="min-w-0 text-left">
                <strong className="block text-sm font-bold text-black">{role.name}</strong>
                <span className="mt-0.5 block text-xs text-black">{role.description || 'No description provided.'}</span>
              </button>
              <span className="min-w-24">
                <span className="inline-flex min-w-9 justify-center rounded-full bg-hover px-2.5 py-1 text-xs font-bold text-black">
                  {role.permissionSlugs?.length || 0}
                </span>
              </span>
              <span className="min-w-20 text-xs font-bold text-black" title={usersWithRole(role.slug).map((person) => person.name).join(', ') || undefined}>
                {usersWithRole(role.slug).length}
              </span>
              <span className="flex min-w-28 justify-end gap-2">
                <button type="button" aria-label={`Edit ${role.name}`} disabled={busy}
                  onClick={() => startEditRole(role)} className={iconActionClass}><Pencil size={15} /></button>
                <button type="button" aria-label={`Delete ${role.name}`} disabled={busy || role.slug === 'admin'}
                  title={role.slug === 'admin' ? 'The Administrator role cannot be deleted.' : undefined}
                  onClick={() => removeRole(role)} className={iconActionClass}><Trash2 size={15} /></button>
              </span>
            </div>)}
            {!visibleRoles.length && <EmptyState>{roles.length ? 'No roles match your search.' : 'No roles are available.'}</EmptyState>}
          </div>
        </div>}

        {isRoleForm && <form onSubmit={saveRole} className="space-y-5">
          <button type="button" onClick={() => {
            setRoleView('list');
            setEditingRoleSlug(null);
            setRoleForm({ name: '', description: '', permissionSlugs: [] });
            setError('');
          }} className={`${secondaryActionClass} mb-1`}><ChevronLeft size={15} />Back to roles</button>
          <label className="block space-y-1.5 text-xs font-bold">Role Name
            <input required maxLength={100} value={roleForm.name}
              onChange={(event) => setRoleForm({ ...roleForm, name: event.target.value })}
              className="field" placeholder="E.g. Staff, Coordinator" />
          </label>
          <label className="block space-y-1.5 text-xs font-bold">Description
            <textarea maxLength={255} rows="4" value={roleForm.description}
              onChange={(event) => setRoleForm({ ...roleForm, description: event.target.value })}
              className="field h-auto py-2" placeholder="Brief description of this role" />
          </label>
          {canManagePermissions && <section className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h3 className="text-sm font-bold">Assign Permissions</h3>
              <label className="relative block w-full max-w-md">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
                <input value={permissionSearch} onChange={(event) => setPermissionSearch(event.target.value)}
                  className="field pl-9" placeholder="Search subjects or permissions…" aria-label="Search subjects or permissions" />
              </label>
            </div>
            <PermissionGroups permissions={permissions} selectedSlugs={roleForm.permissionSlugs}
              search={permissionSearch}
              onToggle={(slug) => toggleValue(slug, (update) => setRoleForm((current) => ({
                ...current, permissionSlugs: update(current.permissionSlugs)
              })))} />
          </section>}
          {!canManagePermissions && <p className="text-xs text-black">You do not have permission to assign permissions to roles.</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
            <button type="button" onClick={() => {
              setRoleView('list');
              setEditingRoleSlug(null);
              setRoleForm({ name: '', description: '', permissionSlugs: [] });
            }} className={secondaryActionClass}>Cancel</button>
            <button type="submit" disabled={busy} className={primaryActionClass}>
              {editingRoleSlug ? 'Save Changes' : 'Create Role'}
            </button>
          </div>
        </form>}

        {section === 'roles' && isRoleDetails && <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => { setRoleView('list'); setError(''); }}
              className={secondaryActionClass}><ChevronLeft size={15} />Back to roles</button>
            <div className="flex gap-2">
              <button type="button" onClick={() => setRoleUsersOpen(true)}
                className={secondaryActionClass}><Users size={15} />Access users ({usersWithRole(currentRole.slug).length})</button>
              <button type="button" onClick={() => startEditRole(currentRole)} disabled={busy}
                className={secondaryActionClass}><Pencil size={15} />Edit Role</button>
              <button type="button" onClick={() => removeRole(currentRole)}
                disabled={busy || currentRole.slug === 'admin'}
                title={currentRole.slug === 'admin' ? 'The Administrator role cannot be deleted.' : undefined}
                className={secondaryActionClass}><Trash2 size={15} />Delete Role</button>
            </div>
          </div>
          <dl className="grid gap-3 rounded-lg border border-brand p-4 sm:grid-cols-2">
            <div><dt className="text-[10px] font-bold uppercase tracking-wide text-black">Role Name</dt>
              <dd className="mt-1 text-sm font-bold">{currentRole.name}</dd></div>
            <div><dt className="text-[10px] font-bold uppercase tracking-wide text-black">Description</dt>
              <dd className="mt-1 text-sm">{currentRole.description || 'No description provided.'}</dd></div>
          </dl>
          {roleUsersOpen && <Modal title={`Users with the ${currentRole.name} role`} onClose={() => setRoleUsersOpen(false)}>
            {usersWithRole(currentRole.slug).length
              ? <div className="overflow-hidden rounded-lg border border-brand">
                <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] bg-hover px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-black">
                  <span>User</span><span>Department</span><span>Status</span>
                </div>
                {usersWithRole(currentRole.slug).map((person) => <div key={person.id}
                  className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] items-center gap-3 border-t border-subtle px-3 py-2.5 text-xs">
                  <span className="min-w-0">
                    <strong className="block truncate text-sm text-black">{person.name}</strong>
                    <span className="block truncate text-black">{person.email}</span>
                  </span>
                  <span className="truncate text-black">{person.department || 'Unassigned'}</span>
                  <span className="text-black">{person.active ? 'Active' : 'Inactive'}</span>
                </div>)}
              </div>
              : <p className="py-6 text-center text-xs text-black">No user holds this role yet. Assign it under User Assignments.</p>}
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={() => setRoleUsersOpen(false)} className={secondaryActionClass}>Close</button>
            </div>
          </Modal>}
          <section className="space-y-3">

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">Subjects & Permissions</h3>
              <span className="text-xs text-black">{selectedPermissionSlugs.length} selected</span>
            </div>
            {canManagePermissions
              ? <>
                <PermissionGroups permissions={permissions} selectedSlugs={currentRole.permissionSlugs || []}
                  onToggle={() => {}} disabled />
                <button type="button" disabled={busy} onClick={() => {
                  setSelectedPermissionSlugs(currentRole.permissionSlugs || []);
                  setRolePermissionError('');
                  setRolePermissionModalOpen(true);
                }} className={primaryActionClass}>Edit Permissions</button>
              </>
              : <p className="text-xs text-black">You do not have permission to view or change role permissions.</p>}
          </section>
        </div>}

        {section === 'users' && <section className="grid gap-5 lg:grid-cols-[minmax(220px,320px)_minmax(0,1fr)]">
          <div className="space-y-3">
            <label className="relative block">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
              <input value={userSearch} onChange={(event) => setUserSearch(event.target.value)}
                className="field pl-9" placeholder="Search all users…" aria-label="Search all users" />
            </label>
            <select value={userRoleFilter} onChange={(event) => setUserRoleFilter(event.target.value)}
              className="field" aria-label="Filter users by role">
              <option value="">All roles</option>
              {sortRoles(roles).map((role) => <option key={role.slug} value={role.slug}>
                {role.name} ({usersWithRole(role.slug).length})
              </option>)}
            </select>
            <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-brand">
              {visibleUsers.map((person) => {
                const active = String(person.id) === selectedUserId;
                const personRoleSlugs = (person.roleSlugs?.length ? person.roleSlugs : [person.role])
                  .filter(Boolean);
                const roleNames = personRoleSlugs
                  .map((slug) => roles.find((role) => role.slug === slug)?.name || humanizeRbacName(slug))
                  .join(', ');
                const personInherited = new Set(personRoleSlugs.flatMap(
                  (slug) => roles.find((role) => role.slug === slug)?.permissionSlugs || []
                ));
                const directCount = (person.permissionSlugs || [])
                  .filter((slug) => !personInherited.has(slug)).length;
                return <button key={person.id} type="button"
                  onClick={() => { setSelectedUserId(String(person.id)); setError(''); setNotice(''); }}
                  aria-pressed={active}
                  className={`block w-full border-t border-subtle px-3 py-2.5 text-left text-xs first:border-t-0 ${active ? 'bg-hover' : 'hover:bg-hover'}`}>
                  <strong className="block truncate text-sm text-black">{person.name}</strong>
                  <span className="block truncate text-black">{person.email}</span>
                  <span className="mt-0.5 block truncate text-[11px] text-black">
                    {roleNames || 'No role'}{person.department ? ` · ${person.department}` : ''}{person.active ? '' : ' · Inactive'} · {directCount} direct
                  </span>
                </button>;
              })}
              {!visibleUsers.length && <p className="px-3 py-6 text-center text-xs text-black">
                {users.length ? 'No users match your search.' : 'No users are available.'}
              </p>}
            </div>
            <p className="text-[11px] text-black">{visibleUsers.length} of {users.length} users shown.</p>
          </div>

          <div className="space-y-5">
            {!selectedUser ? <EmptyState>Select a user to manage their roles and permissions.</EmptyState> : <>
              <div className="rounded-lg border border-brand p-4">
                <h3 className="text-sm font-bold">{selectedUser.name}</h3>
                <p className="text-xs text-black">{selectedUser.email}</p>
                <p className="mt-1 text-xs text-black">
                  Roles: {selectedUserRoleNames.length ? selectedUserRoleNames.join(', ') : 'No role assigned'}
                </p>
              </div>

              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold">Roles</h3>
                  <span className="text-xs text-black">{userRoleSlugs.length} selected</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {roles.map((role) => <label key={role.slug}
                    className="flex items-start gap-2 rounded-lg border border-brand p-3 text-xs">
                    <input type="checkbox" className="mt-0.5" checked={userRoleSlugs.includes(role.slug)}
                      onChange={() => toggleValue(role.slug, setUserRoleSlugs)} />
                    <span><strong className="block">{role.name}</strong>
                      <span className="text-black">{role.description || 'No description provided.'}</span></span>
                  </label>)}
                </div>
                <div className="flex justify-end border-t border-subtle pt-4">
                  <button type="button" disabled={busy || !selectedUser} onClick={saveUserRoles}
                    className={primaryActionClass}>Save User Roles</button>
                </div>
              </section>

              <section className="space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold">Direct Permissions</h3>
                    <p className="text-xs text-black">
                      Checked, locked items are inherited from the user’s roles. Tick any other permission to grant it directly to this user.
                    </p>
                  </div>
                  <span className="text-xs text-black">{inheritedPermissionSet.size} inherited · {removableDirectCount} direct</span>
                </div>
                <label className="relative block w-full max-w-md">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
                  <input value={userPermissionSearch} onChange={(event) => setUserPermissionSearch(event.target.value)}
                    className="field pl-9" placeholder="Search all permissions…" aria-label="Search all permissions" />
                </label>
                <PermissionGroups permissions={permissions} selectedSlugs={directPermissionSlugs}
                  inheritedSlugs={inheritedPermissionSlugs} search={userPermissionSearch}
                  onToggle={(slug) => toggleValue(slug, setDirectPermissionSlugs)} />
                <div className="flex justify-end border-t border-subtle pt-4">
                  <button type="button" disabled={busy || !selectedUser} onClick={saveUserPermissions}
                    className={primaryActionClass}>Save User Permissions</button>
                </div>
              </section>
            </>}
          </div>
        </section>}

        {section === 'catalog' && <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold">Edit or Remove Permissions</h3>
            <button type="button" onClick={() => {
              setEditingPermissionId(null);
              setPermissionForm({ actionSlug: '', action: '', subject: '', description: '', ownUserOnly: false });
              setError('');
              setPermissionFormOpen(true);
            }} className={primaryActionClass}><Plus size={15} />Add Permission</button>
          </div>
          <div className="space-y-4">
            {[...new Set(permissions.map((permission) => permission.subject))].sort((first, second) => first.localeCompare(second)).map((subject) => <section key={subject} className="space-y-2">
              <h4 className="text-[10px] font-bold uppercase tracking-wide text-black">{humanizeRbacName(subject)}</h4>
            {permissions.filter((permission) => permission.subject === subject).map((permission) => <div key={permission.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand p-3 text-xs">
              <span><strong>{permissionLabel(permission)}</strong>
                <span className="block text-black">{permission.description || permission.actionSlug}</span>
                <span className="mt-1 block text-[11px] text-black">
                  Granted to: {sortRoles(roles.filter((role) => (role.permissionSlugs || []).includes(permission.actionSlug))).map((role) => role.name).join(', ') || 'no role yet'}
                </span></span>
              <span className="flex gap-2">
                <button type="button" onClick={() => editPermission(permission)}
                  className={secondaryActionClass}>Edit</button>
                <button type="button" disabled={busy || ['manage_roles', 'manage_permissions'].includes(permission.actionSlug)}
                  onClick={() => removePermission(permission)}
                  className="rounded-lg border border-brand px-3 py-2 text-xs font-bold disabled:opacity-50">Delete</button>
              </span>
            </div>)}
            </section>)}
          </div>
        </section>}

      </>}
    </div>
    </PageCard>
    {section === 'roles' && isRoleDetails && rolePermissionModalOpen && <Modal
      title={`Edit permissions · ${currentRole.name}`}
      size="xl"
      dismissible={!busy}
      onClose={closeRolePermissionEditor}>
      <div className="space-y-4">
        <ErrorMessage>{rolePermissionError}</ErrorMessage>
        <PermissionGroups permissions={permissions}
          selectedSlugs={selectedPermissionSlugs}
          onToggle={(slug) => toggleValue(slug, setSelectedPermissionSlugs)} />
        <div className="flex justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={busy} onClick={closeRolePermissionEditor}
            className={secondaryActionClass}>Cancel</button>
          <button type="button" disabled={busy} onClick={saveRolePermissions}
            className={primaryActionClass}>{busy ? 'Saving…' : 'Save Permissions'}</button>
        </div>
      </div>
    </Modal>}
    {section === 'catalog' && permissionFormOpen && <Modal
      title={editingPermissionId ? 'Update Permission' : 'Add Permission'}
      onClose={() => { if (!busy) clearPermissionForm(); }}
      dismissible={!busy}>
      <form onSubmit={savePermission} className="space-y-4">
        <ErrorMessage>{error}</ErrorMessage>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs font-bold">Action Slug
            <input required pattern="[a-z][a-z0-9_]{1,99}"
              disabled={['manage_roles', 'manage_permissions'].includes(permissionForm.actionSlug)}
              value={permissionForm.actionSlug}
              onChange={(event) => setPermissionForm({ ...permissionForm, actionSlug: event.target.value })}
              className="field" />
          </label>
          <label className="block space-y-1 text-xs font-bold">CASL Action
            <input required value={permissionForm.action}
              onChange={(event) => setPermissionForm({ ...permissionForm, action: event.target.value })}
              className="field" />
          </label>
          <label className="block space-y-1 text-xs font-bold">Subject
            <input required value={permissionForm.subject}
              onChange={(event) => setPermissionForm({ ...permissionForm, subject: event.target.value })}
              className="field" />
          </label>
          <label className="block space-y-1 text-xs font-bold">Description
            <input value={permissionForm.description}
              onChange={(event) => setPermissionForm({ ...permissionForm, description: event.target.value })}
              className="field" />
          </label>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={permissionForm.ownUserOnly}
            onChange={(event) => setPermissionForm({ ...permissionForm, ownUserOnly: event.target.checked })} />
          Restrict to the signed-in user’s own record
        </label>
        <div className="flex justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={busy} onClick={clearPermissionForm}
            className={secondaryActionClass}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryActionClass}>
            {editingPermissionId ? 'Save Permission' : 'Add Permission'}
          </button>
        </div>
      </form>
    </Modal>}
  </>;
}

export function UsersPage({
  users, departments, onCreateUser, onToggleUser, onCreateDepartment, onDepartmentUsers,
  onUpdateDepartment, onDeleteDepartment, onUpdateUser, onDeleteUser,
  onResetPassword, onBulkValidate, onBulkImport, onUserActivity, onReportFilters,
  onGetAssignableRoles
}) {
  const { notify: pushFeedback } = useNotifications();
  const [roleOptions, setRoleOptions] = useState(FALLBACK_ROLE_OPTIONS);
  const [rolesLoading, setRolesLoading] = useState(Boolean(onGetAssignableRoles));
  const [dialog, setDialog] = useState('');
  const [selectedDepartment, setSelectedDepartment] = useState(null);
  const [selectedSubdepartment, setSelectedSubdepartment] = useState(null);
  const [creatingSubdepartmentIn, setCreatingSubdepartmentIn] = useState(null);
  const [selectedUser, setSelectedUser] = useState(null);
  const [selectedDepartmentForEdit, setSelectedDepartmentForEdit] = useState(null);
  const [selectedDepartmentForDelete, setSelectedDepartmentForDelete] = useState(null);
  const [requestedActive, setRequestedActive] = useState(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [reassignTo, setReassignTo] = useState('');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [details, setDetails] = useState(null);
  const [menuFor, setMenuFor] = useState(null);
  const [departmentUsers, setDepartmentUsers] = useState(null);
  const [departmentMeta, setDepartmentMeta] = useState(null);
  const [departmentLoading, setDepartmentLoading] = useState(false);
  const [departmentError, setDepartmentError] = useState('');
  const [pageIndex, setPageIndex] = useState(1);
  const requestSequence = useRef(0);
  const dialogSubmitting = useRef(false);

  useEffect(() => {
    if (!onReportFilters) return;
    const departmentId = typeof selectedDepartment === 'number' ? selectedDepartment
      : typeof selectedSubdepartment === 'number' ? selectedSubdepartment : '';
    onReportFilters({
      search,
      role: roleFilter,
      status: statusFilter === 'all' ? '' : statusFilter,
      departmentId
    });
  }, [onReportFilters, search, roleFilter, statusFilter, selectedDepartment, selectedSubdepartment]);

  useEffect(() => {
    if (!onGetAssignableRoles) return undefined;
    let cancelled = false;
    setRolesLoading(true);
    onGetAssignableRoles()
      .then((result) => {
        if (cancelled) return;
        const loaded = Array.isArray(result?.roles)
          ? result.roles.filter((role) => role && role.slug)
          : [];
        if (loaded.length) setRoleOptions(loaded);
      })
      .catch(() => {
        // Keep the fallback roles usable; the shared API feedback already
        // explains any authorization or connection problem.
      })
      .finally(() => { if (!cancelled) setRolesLoading(false); });
    return () => { cancelled = true; };
  }, [onGetAssignableRoles]);

  const topLevelDepartments = departments.filter((department) => department.parentId === null || department.parentId === undefined);
  const subdepartments = departments.filter((department) => department.parentId !== null && department.parentId !== undefined);
  const assignableDepartments = departments;
  const isAllUsersView = selectedDepartment === 'all';
  const isDepartmentView = typeof selectedDepartment === 'number';
  const isSubdepartmentView = typeof selectedSubdepartment === 'number';
  const currentSubdepartments = isDepartmentView
    ? subdepartments.filter((department) => department.parentId === selectedDepartment)
    : [];
  const parentOfSelected = departments.find((department) => department.id === selectedDepartment);
  const activeDepartment = isSubdepartmentView
    ? (departmentMeta || departments.find((department) => department.id === selectedSubdepartment))
    : isDepartmentView ? parentOfSelected : null;
  const isDirectDepartmentUserView = isSubdepartmentView && selectedSubdepartment === selectedDepartment;
  const isDirectLeafDepartmentUserView = isDirectDepartmentUserView
    && !subdepartments.some((department) => department.parentId === selectedDepartment);
  const sourceUsers = isAllUsersView ? users : (departmentUsers ?? []);
  const statusMatches = (person) => statusFilter === 'all'
    || (statusFilter === 'active' ? person.active : !person.active);
  const statusUsers = sourceUsers.filter(statusMatches);
  const visibleUsers = statusUsers
    .filter((person) => (!roleFilter || person.role === roleFilter))
    .filter((person) => `${person.name} ${person.email} ${person.role} ${(person.roleSlugs || []).join(' ')} ${person.department} ${person.phone || ''}`.toLowerCase().includes(search.toLowerCase()));
  const totalPages = Math.max(1, Math.ceil(visibleUsers.length / USERS_PAGE_SIZE));
  const safePage = Math.min(pageIndex, totalPages);
  const startIndex = (safePage - 1) * USERS_PAGE_SIZE;
  const pagedUsers = visibleUsers.slice(startIndex, startIndex + USERS_PAGE_SIZE);
  const activeAccountCount = users.filter((person) => person.active).length;
  const totalAccounts = isAllUsersView
    ? (statusFilter === 'all' ? users.length : statusUsers.length)
    : (departmentUsers ? statusUsers.length : (departmentMeta?.userCount ?? activeDepartment?.userCount ?? 0));

  function notify(message, type = 'success') {
    const text = String(message || '').trim();
    if (!text) return;
    pushFeedback({
      type: type === 'error' ? 'error' : type === 'warning' ? 'warning' : 'success',
      title: type === 'error' ? 'Operation failed' : type === 'warning' ? 'Action required' : 'Success',
      message: text,
      module: 'Administration'
    });
    setNotice(null);
  }
  function closeDialog(force = false) {
    if (dialogSubmitting.current && !force) return;
    setDialog('');
    setDialogError('');
    setSelectedUser(null);
    setCreatingSubdepartmentIn(null);
    setSelectedDepartmentForEdit(null);
    setSelectedDepartmentForDelete(null);
    setRequestedActive(null);
    setReassignTo('');
  }

  // Confirmation dialogs use their own single-flight guard so a double click
  // cannot issue two DELETE/PATCH requests before React re-renders.
  async function runConfirmed(action, successMessage, onSuccess) {
    if (dialogSubmitting.current) return;
    dialogSubmitting.current = true;
    setDialogBusy(true);
    setDialogError('');
    try {
      const result = await action();
      notify(successMessage);
      if (onSuccess) onSuccess(result);
      closeDialog(true);
    } catch (exception) {
      const message = exception?.message || 'The action could not be completed.';
      setDialogError(message);
      notify(message, 'error');
    } finally {
      dialogSubmitting.current = false;
      setDialogBusy(false);
    }
  }

  function updateDepartmentUser(userId, changes) {
    setDepartmentUsers((current) => current
      ? current.map((person) => person.id === userId ? { ...person, ...changes } : person)
      : current);
    if (typeof changes.active === 'boolean') {
      setDepartmentMeta((current) => current ? {
        ...current,
        activeUserCount: Math.max(0, Number(current.activeUserCount || 0) + (changes.active ? 1 : -1))
      } : current);
    }
  }

  function removeDepartmentUser(userId, wasActive) {
    setDepartmentUsers((current) => current ? current.filter((person) => person.id !== userId) : current);
    setDepartmentMeta((current) => current ? {
      ...current,
      userCount: Math.max(0, Number(current.userCount || 0) - 1),
      activeUserCount: Math.max(0, Number(current.activeUserCount || 0) - (wasActive ? 1 : 0))
    } : current);
  }

  function resetView() {
    requestSequence.current += 1;
    setSelectedDepartment(null);
    setSelectedSubdepartment(null);
    setDepartmentUsers(null);
    setDepartmentMeta(null);
    setDepartmentError('');
    setDepartmentLoading(false);
    setSearch('');
    setRoleFilter('');
    setStatusFilter('active');
    setPageIndex(1);
    setMenuFor(null);
  }

  // Opening a top-level department shows its subdepartments. No user fetch is
  // needed here because each subdepartment already carries its own user counts.
  function openDepartment(id) {
    requestSequence.current += 1;
    setSelectedDepartment(id);
    setSelectedSubdepartment(null);
    setDepartmentUsers(null);
    setDepartmentMeta(null);
    setDepartmentError('');
    setDepartmentLoading(false);
    setSearch('');
    setRoleFilter('');
    setStatusFilter('active');
    setPageIndex(1);
    setMenuFor(null);
    if (id !== 'all' && !subdepartments.some((department) => department.parentId === id)) {
      void openSubdepartment(id);
    }
  }

  async function openSubdepartment(id) {
    const sequence = ++requestSequence.current;
    setSelectedSubdepartment(id);
    setSearch('');
    setRoleFilter('');
    setStatusFilter('active');
    setPageIndex(1);
    setMenuFor(null);
    setDepartmentUsers(null);
    setDepartmentMeta(null);
    setDepartmentError('');
    setDepartmentLoading(true);
    try {
      const result = await onDepartmentUsers(id);
      if (sequence !== requestSequence.current) return;
      setDepartmentUsers(result.users);
      setDepartmentMeta(result.department);
    } catch (exception) {
      if (sequence !== requestSequence.current) return;
      setDepartmentError(exception.message || 'Unable to load users for this subdepartment.');
      setDepartmentUsers([]);
    } finally {
      if (sequence === requestSequence.current) setDepartmentLoading(false);
    }
  }

  function refreshCurrentDepartment() {
    if (typeof selectedSubdepartment === 'number') openSubdepartment(selectedSubdepartment);
  }

  async function run(action, successMessage) {
    setBusy(true);
    try {
      const result = await action();
      notify(successMessage);
      return result;
    } catch (exception) {
      notify(exception.message, 'error');
      throw exception;
    } finally { setBusy(false); }
  }

  async function viewDetails(person) {
    try {
      setDetails(await onUserActivity(person.id));
      setDialog('details');
    } catch (exception) { notify(exception.message, 'error'); }
  }

  return <>
    {null}

    {selectedDepartment === null ? <PageCard
      title="Users Management"
      description={`${topLevelDepartments.length} departments · ${subdepartments.length} subdepartments · ${activeAccountCount} active accounts`}
      className="shadow-dashboard"
      action={<div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setDialog('department')} className={secondaryActionClass}><Building2 size={14} />Add department</button>
        <button type="button" onClick={() => setDialog('user')} className={primaryActionClass}><Plus size={14} />Add user</button>
        <button type="button" onClick={() => setDialog('bulk')} className={secondaryActionClass}><FileSpreadsheet size={14} />Add users by template</button>
      </div>}
    >
      <div className="overflow-x-auto p-5">
        <table className="w-full min-w-[820px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-black">
            <tr>
              <th className="px-4 py-3">Department</th>
              <th className="px-4 py-3">Subdepartments</th>
              <th className="px-4 py-3">Active users</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            <tr
              key="all-users"
              role="button"
              tabIndex={0}
              onClick={() => openDepartment('all')}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDepartment('all'); } }}
              className="cursor-pointer transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-brand/30"
            >
              <td className="px-4 py-3 font-extrabold text-black">All Users</td>
              <td className="px-4 py-3 text-black">All subdepartments</td>
              <td className="px-4 py-3 font-bold">{activeAccountCount}</td>
              <td className="px-4 py-3 text-black">Accounts across every subdepartment</td>
              <td className="px-4 py-3 text-right"><button onClick={(event) => { event.stopPropagation(); openDepartment('all'); }} className="rounded-lg bg-brand px-3 py-1.5 font-bold text-black">Manage users</button></td>
            </tr>
            {topLevelDepartments.map((department) => {
              const children = subdepartments.filter((item) => item.parentId === department.id);
              const activeUsers = Number(department.activeUserCount || 0)
                + children.reduce((total, child) => total + Number(child.activeUserCount || 0), 0);
              return <tr
                key={department.id}
                role="button"
                tabIndex={0}
                onClick={() => openDepartment(department.id)}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDepartment(department.id); } }}
                className="cursor-pointer transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-brand/30"
              >
                <td className="px-4 py-3"><div className="flex items-center gap-2"><Building2 size={14} className="text-black" /><span className="font-extrabold">{department.name}</span></div></td>
                <td className="px-4 py-3 font-bold">{children.length}</td>
                <td className="px-4 py-3 font-bold">{activeUsers}</td>
                <td className="px-4 py-3 text-black">{department.description || 'No description provided.'}</td>
                <td className="px-4 py-3 text-right"><div className="flex justify-end gap-1">
                  <button onClick={(event) => { event.stopPropagation(); openDepartment(department.id); }} className="rounded-lg border border-brand bg-white px-3 py-1.5 font-bold text-black">{children.length ? 'View subdepartments' : 'Manage users'}</button>
                  <button disabled={busy || dialogBusy} onClick={(event) => { event.stopPropagation(); setSelectedDepartmentForDelete(department); setReassignTo(''); setDialog('delete-department'); }} aria-label={`Delete ${department.name}`} className="rounded-lg border px-2.5 py-1.5 font-bold text-black disabled:opacity-50"><Trash2 size={14} /></button>
                  <button onClick={(event) => { event.stopPropagation(); setSelectedDepartmentForEdit(department); setDialog('department'); }} aria-label={`Edit ${department.name}`} className="rounded-lg border px-2.5 py-1.5 font-bold"><Pencil size={14} /></button>
                </div></td>
              </tr>;
            })}
            {!topLevelDepartments.length && <tr><td colSpan={5} className="px-4 py-8 text-center text-black">No departments have been created yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </PageCard> : (isDepartmentView && !isSubdepartmentView && currentSubdepartments.length > 0) ? <PageCard
      title={`${parentOfSelected?.name || 'Department'} · Subdepartments`}
      description="Add users directly to this department or create subdepartments and manage users within them."
      action={<div className="flex flex-wrap gap-2">
        <button onClick={resetView} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold"><ChevronLeft size={14} />Back to Departments</button>
        <button onClick={() => setDialog('user')} className="flex items-center gap-1 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold"><Plus size={14} />Add user</button>
        <button onClick={() => { setCreatingSubdepartmentIn(parentOfSelected); setDialog('department'); }} className="flex items-center gap-1 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black"><Plus size={14} />Add subdepartment</button>
      </div>}
    >
      <div className="overflow-x-auto p-5">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-black">
            <tr>
              <th className="px-4 py-3">Subdepartment</th>
              <th className="px-4 py-3">Active users</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {currentSubdepartments.map((department) => <tr
              key={department.id}
              role="button"
              tabIndex={0}
              onClick={() => openSubdepartment(department.id)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSubdepartment(department.id); } }}
              className="cursor-pointer transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-brand/30"
            >
              <td className="px-4 py-3"><div className="flex items-center gap-2"><Users size={14} className="text-black" /><span className="font-extrabold">{department.name}</span></div></td>
              <td className="px-4 py-3 font-bold">{department.activeUserCount ?? department.userCount ?? 0}</td>
              <td className="px-4 py-3 text-black">{department.description || 'No description provided.'}</td>
              <td className="px-4 py-3 text-right"><div className="flex justify-end gap-1">
                <button onClick={(event) => { event.stopPropagation(); openSubdepartment(department.id); }} className="rounded-lg border border-brand bg-white px-3 py-1.5 font-bold text-black">Manage users</button>
                <button disabled={busy || dialogBusy} onClick={(event) => { event.stopPropagation(); setSelectedDepartmentForDelete(department); setReassignTo(''); setDialog('delete-department'); }} aria-label={`Delete ${department.name}`} className="rounded-lg border px-2.5 py-1.5 font-bold text-black disabled:opacity-50"><Trash2 size={14} /></button>
                <button onClick={(event) => { event.stopPropagation(); setSelectedDepartmentForEdit(department); setDialog('department'); }} aria-label={`Edit ${department.name}`} className="rounded-lg border px-2.5 py-1.5 font-bold"><Pencil size={14} /></button>
              </div></td>
            </tr>)}
            {Number(parentOfSelected?.userCount || 0) > 0 && <tr>
              <td className="px-4 py-3 font-semibold">Directly assigned users</td>
              <td className="px-4 py-3 font-bold">{parentOfSelected.activeUserCount || 0}</td>
              <td className="px-4 py-3 text-black">Existing accounts assigned before subdepartments were added.</td>
              <td className="px-4 py-3 text-right">
                <button onClick={() => openSubdepartment(parentOfSelected.id)} className="rounded-lg border border-brand bg-white px-3 py-1.5 font-bold text-black">Review assignments</button>
              </td>
            </tr>}
            {!currentSubdepartments.length && <tr><td colSpan={4} className="px-4 py-8 text-center text-black">No subdepartments yet. Add one to start adding users.</td></tr>}
          </tbody>
        </table>
      </div>
    </PageCard> : <section className="overflow-hidden rounded-xl border border-brand bg-white shadow-dashboard">
      <div className="flex flex-col gap-5 border-b border-subtle px-5 py-5 sm:flex-row sm:items-start sm:justify-between">
        <div>
          {isDirectDepartmentUserView ? <button onClick={isDirectLeafDepartmentUserView ? resetView : () => openDepartment(selectedDepartment)} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold"><ChevronLeft size={14} />{isDirectLeafDepartmentUserView ? 'Back to Departments' : `Back to ${parentOfSelected?.name || 'subdepartments'}`}</button>
            : isSubdepartmentView ? <button onClick={() => openDepartment(selectedDepartment)} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold"><ChevronLeft size={14} />Back to {parentOfSelected?.name || 'subdepartments'}</button>
            : <button onClick={resetView} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold"><ChevronLeft size={14} />Back to Departments</button>}
          <h2 className="mt-4 text-xl font-extrabold tracking-tight">{isAllUsersView ? 'All Users' : activeDepartment?.name || 'Subdepartment'}</h2>
          {!isAllUsersView && activeDepartment?.description && <p className="mt-1 max-w-2xl text-xs text-black">{activeDepartment.description}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-brand/10 px-3 py-1 font-bold text-black">{totalAccounts} total user(s)</span>
            <span className="text-black">{isAllUsersView ? 'Accounts from every department' : isDirectDepartmentUserView ? activeDepartment?.name : `${parentOfSelected?.name || 'Department'} → ${activeDepartment?.name || 'Subdepartment'}`}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setDialog('user')} className={primaryActionClass}><Plus size={14} />Add user</button>
          <button type="button" onClick={() => setDialog('bulk')} className={secondaryActionClass}><FileSpreadsheet size={14} />Add users by template</button>
          {isDirectDepartmentUserView && <button type="button" onClick={() => { setCreatingSubdepartmentIn(activeDepartment); setDialog('department'); }} className={secondaryActionClass}><Building2 size={14} />Add subdepartment</button>}
          {!isAllUsersView && <button type="button" onClick={() => openDepartment('all')} className={secondaryActionClass}>All users</button>}
        </div>
      </div>

      <div className="flex flex-col gap-3 border-b border-subtle px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
            <input value={search} onChange={(event) => { setSearch(event.target.value); setPageIndex(1); }} placeholder="Search name, email, role…" className="field w-full pl-8 sm:w-64" />
          </div>
          <select value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value); setPageIndex(1); }} aria-label="Filter by role" className="field w-40"><option value="">All roles</option>{roleOptions.map((role) => <option key={role.slug} value={role.slug}>{roleOptionLabel(role)}</option>)}</select>
          <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPageIndex(1); }} aria-label="Filter by status" className="field w-40"><option value="active">Active accounts</option><option value="inactive">Inactive accounts</option><option value="all">All accounts</option></select>
        </div>
        <p className="text-xs text-black">{departmentLoading ? 'Loading users…' : `${visibleUsers.length} account(s) shown · page ${safePage} of ${totalPages}`}</p>
      </div>

      {departmentLoading ? <div role="status" className="grid min-h-40 place-items-center gap-2 text-xs text-black"><LoaderCircle size={20} className="animate-spin text-black" />Loading users…</div>
        : departmentError ? <div role="alert" className="m-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">
          <span>{departmentError}</span>
          <button onClick={() => openDepartment(selectedDepartment)} className="flex items-center gap-1 rounded-lg border border-brand bg-white px-3 py-1.5 font-bold"><RefreshCw size={13} />Retry</button>
        </div>
        : pagedUsers.length ? <div className="overflow-x-auto"><table className="w-full min-w-[1100px] table-fixed text-left text-xs">
          <colgroup>
            <col style={{ width: '13%' }} /><col style={{ width: '16%' }} />
            <col style={{ width: '12%' }} /><col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} /><col style={{ width: '10%' }} />
            <col style={{ width: '9%' }} /><col style={{ width: '18%' }} />
          </colgroup>
          <thead className="bg-hover text-[10px] uppercase tracking-[.08em] text-black"><tr>{['Full Name', 'Email', 'Role', 'Department', 'Phone Number', 'Account Status', 'Date Created', 'Actions'].map((cell) => <th key={cell} className="whitespace-nowrap px-4 py-3.5 font-bold">{cell}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">{pagedUsers.map((person) => <tr key={person.id} className="transition-colors hover:bg-hover">
            <td className="break-words px-4 py-4 align-middle font-semibold">{person.name}</td>
            <td className="break-all px-4 py-4 align-middle">{person.email}</td>
            <td className="px-4 py-4 align-middle">{roleNames(person)}</td>
            <td className="break-words px-4 py-4 align-middle">{person.department || <span className="text-black">Unassigned</span>}</td>
            <td className="px-4 py-4 align-middle">{person.phone || '—'}</td>
            <td className="px-4 py-4 align-middle"><StatusBadge value={person.active ? 'Active' : 'Inactive'} /></td>
            <td className="whitespace-nowrap px-4 py-4 align-middle text-black">{dateLabel(person.createdAt)}</td>
            <td className="px-4 py-4 align-middle"><div className="flex items-center gap-1.5">
              <button type="button" onClick={() => viewDetails(person)} title="View account details" aria-label="View account details" className={iconActionClass}><Eye size={15} /></button>
              <button type="button" onClick={() => { setSelectedUser(person); setDialog('user'); }} title="Edit account" aria-label="Edit account" className={iconActionClass}><Pencil size={15} /></button>
              <button type="button" onClick={() => { setSelectedUser(person); setDialog('reset'); }} title="Reset password" aria-label="Reset password" className={iconActionClass}><KeyRound size={15} /></button>
              <div className="relative">
                <button type="button" onClick={() => setMenuFor(menuFor === person.id ? null : person.id)} title="More actions" aria-label="More actions" className={iconActionClass}><MoreHorizontal size={15} /></button>
                {menuFor === person.id && <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-strong bg-white p-1">
                  <button type="button" disabled={busy || dialogBusy} onClick={() => { setMenuFor(null); setSelectedUser(person); setRequestedActive(!person.active); setDialog('toggle-user'); }} className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-hover disabled:opacity-50"><Ban size={13} />{person.active ? 'Deactivate' : 'Activate'}</button>
                  <button type="button" disabled={busy || dialogBusy} onClick={() => { setMenuFor(null); setSelectedUser(person); setDialog('delete-user'); }} className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs text-black hover:bg-hover disabled:opacity-50"><Trash2 size={13} />Delete account</button>
                </div>}
              </div>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        : <EmptyState>{isAllUsersView || (departmentUsers ?? []).length > 0 ? 'No accounts match the current search or filter.' : 'No users found in this subdepartment'}</EmptyState>}

      {!departmentLoading && !departmentError && visibleUsers.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle px-5 py-3 text-xs">
        <span className="text-black">Showing {startIndex + 1}–{Math.min(startIndex + USERS_PAGE_SIZE, visibleUsers.length)} of {visibleUsers.length}</span>
        <div className="flex items-center gap-2">
          <button disabled={safePage <= 1} onClick={() => setPageIndex(safePage - 1)} className="rounded-lg border border-brand px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
          <span className="font-bold">Page {safePage} of {totalPages}</span>
          <button disabled={safePage >= totalPages} onClick={() => setPageIndex(safePage + 1)} className="rounded-lg border border-brand px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
        </div>
      </div>}
    </section>}

    {dialog === 'user' && <UserForm departments={assignableDepartments} roleOptions={roleOptions} rolesLoading={rolesLoading} initial={selectedUser?.email ? selectedUser : null} defaultDepartmentId={isSubdepartmentView ? selectedSubdepartment : isDepartmentView ? selectedDepartment : null} onClose={closeDialog} onSubmit={async (payload, id) => {
      await run(() => id ? onUpdateUser(id, payload) : onCreateUser(payload), id ? 'Account updated.' : 'Account created.');
      refreshCurrentDepartment();
    }} />}
    {dialog === 'department' && <DepartmentForm
      initial={selectedDepartmentForEdit}
      parentId={selectedDepartmentForEdit ? selectedDepartmentForEdit.parentId : (creatingSubdepartmentIn?.id || null)}
      parentName={departments.find((department) => department.id === (selectedDepartmentForEdit?.parentId ?? creatingSubdepartmentIn?.id))?.name || creatingSubdepartmentIn?.name}
      onClose={closeDialog}
      onSubmit={async (payload, id) => {
        await run(() => id ? onUpdateDepartment(id, payload) : onCreateDepartment(payload),
          id ? 'Department updated.' : payload.parentId ? 'Subdepartment created.' : 'Department created.');
      }}
    />}
    {dialog === 'reset' && <ResetPasswordDialog user={selectedUser} onClose={closeDialog} onSubmit={(id, password) => onResetPassword(id, password)} />}
    {dialog === 'details' && details && <UserDetailsDialog data={details} onClose={closeDialog} />}
    {dialog === 'bulk' && <BulkImportDialog departments={assignableDepartments} defaultDepartment={isDepartmentView ? activeDepartment : null} onValidate={onBulkValidate} onImport={async (rows) => {
      const result = await onBulkImport(rows);
      refreshCurrentDepartment();
      return result;
    }} onClose={closeDialog} />}
    {dialog === 'toggle-user' && selectedUser && <ConfirmDialog
      title={`${requestedActive ? 'Activate' : 'Deactivate'} account · ${selectedUser.name}`}
      message={`${requestedActive ? 'Activate' : 'Deactivate'} ${selectedUser.name} (${selectedUser.email})? Confirm only if this status change is intended.`}
      confirmLabel={requestedActive ? 'Confirm Activate' : 'Confirm Deactivate'}
      busy={dialogBusy}
      error={dialogError}
      onClose={() => closeDialog()}
      onConfirm={() => {
        const person = selectedUser;
        const nextActive = requestedActive;
        return runConfirmed(
          () => onToggleUser(person.id, nextActive),
          `Account ${nextActive ? 'activated' : 'deactivated'}.`,
          () => {
            updateDepartmentUser(person.id, { active: nextActive });
            refreshCurrentDepartment();
          }
        );
      }}
    >
      <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-black"><AlertTriangle size={14} />{requestedActive ? 'The account will be able to sign in again. Activation is blocked if this Department already has an active Supervisor.' : 'The account will no longer be able to sign in. This status change is reversible; historical records remain intact.'}</p>
    </ConfirmDialog>}
    {dialog === 'delete-user' && selectedUser && <ConfirmDialog
      title={`Delete account · ${selectedUser.name}`}
      message={`Delete ${selectedUser.name} (${selectedUser.email})? This action may be irreversible from this screen. The account will be deactivated instead of permanently removed so historical transactions and audit records remain intact.`}
      confirmLabel="Confirm Delete"
      busy={dialogBusy}
      error={dialogError}
      onClose={() => closeDialog()}
      onConfirm={() => {
        const person = selectedUser;
        return runConfirmed(
          () => onDeleteUser(person.id),
          'Account deactivated.',
          () => {
            removeDepartmentUser(person.id, person.active);
            refreshCurrentDepartment();
          }
        );
      }}
    >
      <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-black"><AlertTriangle size={14} />The record will disappear from this list immediately after the server confirms the deactivation. Purchase, approval, stock, and audit history is preserved.</p>
    </ConfirmDialog>}
    {dialog === 'delete-department' && selectedDepartmentForDelete && <ConfirmDialog
      title={`Delete ${selectedDepartmentForDelete.parentId ? 'subdepartment' : 'department'} · ${selectedDepartmentForDelete.name}`}
      message={`Delete ${selectedDepartmentForDelete.name}? This action may be irreversible and must be confirmed explicitly.`}
      confirmLabel="Confirm Delete"
      busy={dialogBusy}
      error={dialogError}
      disabled={requiresDepartmentReassignment(selectedDepartmentForDelete) && !reassignTo}
      onClose={() => closeDialog()}
      onConfirm={() => {
        const department = selectedDepartmentForDelete;
        return runConfirmed(
          () => onDeleteDepartment(department.id, reassignTo ? Number(reassignTo) : null),
          'Department deleted.',
          () => {
            if (selectedDepartment === department.id) resetView();
          }
        );
      }}
    >
      {requiresDepartmentReassignment(selectedDepartmentForDelete) && <label className="block text-xs font-bold">Reassign users and historical records to a subdepartment
        <select value={reassignTo} onChange={(event) => setReassignTo(event.target.value)} className="field" aria-label="Reassign department records to">
          <option value="">Choose a subdepartment…</option>
          {subdepartments.filter((department) => department.id !== selectedDepartmentForDelete.id).map((department) => <option key={department.id} value={department.id}>{departments.find((parent) => parent.id === department.parentId)?.name} → {department.name}</option>)}
        </select>
      </label>}
      <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-black"><AlertTriangle size={14} className="mt-0.5 shrink-0" /><span>{departmentDependencyText(selectedDepartmentForDelete)}{requiresDepartmentReassignment(selectedDepartmentForDelete) ? ' Choose a destination subdepartment to enable deletion.' : ''}</span></p>
    </ConfirmDialog>}
  </>;
}

export function AuditLogsPage({ onLoad }) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const result = await onLoad();
      setLogs(result.logs || []);
    } catch (exception) {
      setError(exception.message || 'Audit history could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [onLoad]);

  return <PageCard title="Audit logs" description="Read-only history of account and system activity.">
    <div className="flex justify-end border-b border-subtle px-5 py-3">
      <button type="button" onClick={load} disabled={loading} className={secondaryActionClass}><RefreshCw size={13} />Refresh</button>
    </div>
    {error && <div role="alert" className="m-4 rounded-lg border border-brand px-4 py-3 text-xs">{error}</div>}
    {loading ? <div role="status" className="p-8 text-center text-xs">Loading audit history…</div>
      : logs.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
            {['Date', 'User', 'Action', 'Record', 'Status change'].map((heading) => <th key={heading} className="px-4 py-3">{heading}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-subtle">{logs.map((entry) => <tr key={entry.id}>
            <td className="whitespace-nowrap px-4 py-3">{dateLabel(entry.createdAt)}</td>
            <td className="px-4 py-3">{entry.actor || 'System'}</td>
            <td className="px-4 py-3 font-semibold">{entry.action}</td>
            <td className="px-4 py-3">{[entry.entityType, entry.entityId].filter(Boolean).join(' · ') || '—'}</td>
            <td className="px-4 py-3">{[entry.previousStatus, entry.newStatus].filter(Boolean).join(' → ') || '—'}</td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState>No audit records were found.</EmptyState>}
  </PageCard>;
}
