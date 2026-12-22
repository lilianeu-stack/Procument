import { Printer } from 'lucide-react';
import { exportActionClass } from './exportActionStyle.js';

export default function PrintButton({ label = 'Print', className = '', disabled = false, title, tone = 'default', onClick }) {
  return <button
    type="button"
    onClick={onClick || (() => window.print())}
    disabled={disabled}
    title={title || label}
    className={`no-print ${exportActionClass} ${className}`}
  >
    <Printer size={16} aria-hidden="true" />
    Print
  </button>;
}
