import { useCallback, useMemo, useRef, useState } from 'react';
import { defaultPageForPortal, pageDisplayLabel } from '../../utils/access.js';
import { HeaderBreadcrumbContext } from '../ui/Breadcrumbs.jsx';

export default function useHeaderBreadcrumbs({ portal, page, homePage, onNavigate, headerBreadcrumbs }) {
  const [registeredBreadcrumbSignature, setRegisteredBreadcrumbSignature] = useState('[]');
  const breadcrumbEntries = useRef({ entries: new Map(), nextOrder: 0 });
  const registeredBreadcrumbs = useRef({ owner: '', items: [] });
  const dashboardPage = homePage || defaultPageForPortal(portal) || 'Dashboard';
  const dashboardLabel = 'Dashboard';

  const syncRegisteredBreadcrumbs = useCallback(() => {
    let active = null;
    breadcrumbEntries.current.entries.forEach((entry, owner) => {
      if (!active || entry.order > active.order) active = { ...entry, owner };
    });
    registeredBreadcrumbs.current = active
      ? { owner: active.owner, items: active.items }
      : { owner: '', items: [] };
    const signature = JSON.stringify((active?.items || []).map((item) => [item.label, Boolean(item.onClick)]));
    setRegisteredBreadcrumbSignature((current) => current === signature ? current : signature);
  }, []);

  const registerBreadcrumbs = useCallback((owner, items) => {
    const registry = breadcrumbEntries.current;
    const existing = registry.entries.get(owner);
    registry.entries.set(owner, { items, order: existing?.order ?? ++registry.nextOrder });
    syncRegisteredBreadcrumbs();
  }, [syncRegisteredBreadcrumbs]);

  const unregisterBreadcrumbs = useCallback((owner) => {
    if (!breadcrumbEntries.current.entries.delete(owner)) return;
    syncRegisteredBreadcrumbs();
  }, [syncRegisteredBreadcrumbs]);

  const breadcrumbRegistry = useMemo(() => ({
    register: registerBreadcrumbs,
    unregister: unregisterBreadcrumbs
  }), [registerBreadcrumbs, unregisterBreadcrumbs]);

  const registeredItems = registeredBreadcrumbs.current.items.map((item, index) => ({
    label: item.label,
    ...(item.onClick ? {
      onClick: (...args) => registeredBreadcrumbs.current.items[index]?.onClick?.(...args)
    } : {})
  }));
  const dashboardCrumb = {
    label: dashboardLabel,
    onClick: () => onNavigate(dashboardPage)
  };
  const registeredHeaderItems = registeredItems[0]?.label === dashboardLabel
    ? [{ ...registeredItems[0], onClick: registeredItems[0].onClick || dashboardCrumb.onClick }, ...registeredItems.slice(1)]
    : [dashboardCrumb, ...registeredItems];
  const defaultBreadcrumbs = page === dashboardPage
    ? [{ label: dashboardLabel }]
    : [dashboardCrumb, { label: pageDisplayLabel(page) }];
  const items = headerBreadcrumbs?.length ? headerBreadcrumbs
    : registeredBreadcrumbSignature !== '[]' ? registeredHeaderItems : defaultBreadcrumbs;

  return { breadcrumbRegistry, headerBreadcrumbs: items };
}

export { HeaderBreadcrumbContext };
