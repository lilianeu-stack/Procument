import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('portal breadcrumb links back to the current portal home page', () => {
  const header = read('../src/components/portals/SharedHeader.jsx');
  const layout = read('../src/components/portals/PortalLayout.jsx');

  assert.match(header, /href=\{portalHomeRoute\}/);
  assert.match(header, /buildRoute\(portal, homePage\)/);
  assert.match(header, /Go to \$\{style\.label\} dashboard/);
  assert.match(layout, /rolesForUser\(user\)\.length > 1[\s\S]*\? canAccessPage\(user, 'Dashboard'\) \? 'Dashboard' : PROFILE_PAGE/);
  assert.match(layout, /homePage=\{portalHomePage\}/);
});
