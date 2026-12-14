import { Eye } from 'lucide-react';

// Every "View" action across the app uses this one button so they all look
// the same: the eye icon, the same border, size and hover state.
export const viewButtonClass = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-2.5 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';

export default function ViewButton({ children = 'View', className = '', ...props }) {
  return <button type="button" {...props} className={`${viewButtonClass} ${className}`.trim()}>
    <Eye size={12} aria-hidden="true" />{children}
  </button>;
}
