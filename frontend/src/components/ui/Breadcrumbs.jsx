import { createContext, useContext, useEffect, useId } from 'react';

export const HeaderBreadcrumbContext = createContext(null);

export default function Breadcrumbs({ items = [], className = '', wrap = true, inHeader = false }) {
  const registry = useContext(HeaderBreadcrumbContext);
  const owner = useId();

  useEffect(() => {
    if (!registry || inHeader) return;
    if (items.length) registry.register(owner, items);
    else registry.unregister(owner);
  }, [inHeader, items, owner, registry]);

  useEffect(() => {
    if (!registry || inHeader) return undefined;
    return () => registry.unregister(owner);
  }, [inHeader, owner, registry]);

  if (registry && !inHeader) return null;
  if (!items.length) return null;

  return <nav aria-label="Breadcrumb" className={`no-print ${className}`.trim()}>
    <ol className={`flex ${wrap ? 'flex-wrap' : 'flex-nowrap whitespace-nowrap'} items-center gap-x-2 gap-y-1 text-xs`}>
      {items.map((item, index) => <li key={`${item.label}-${index}`} className="inline-flex items-center gap-2">
        {index > 0 && <span aria-hidden="true" className="text-black/50">&gt;</span>}
        {item.onClick
          ? <button type="button" onClick={item.onClick}
            className="rounded-sm font-semibold text-black hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
            {item.label}
          </button>
          : <span aria-current={index === items.length - 1 ? 'page' : undefined}
            className={index === items.length - 1 ? 'font-bold text-black' : 'font-semibold text-black'}>
            {item.label}
          </span>}
      </li>)}
    </ol>
  </nav>;
}
