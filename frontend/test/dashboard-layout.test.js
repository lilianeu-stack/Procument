import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const dashboard = read('../src/components/portals/RoleBasedDashboard.jsx');
const requesterDashboard = read('../src/components/portals/RequesterDashboard.jsx');
const stockKeeperDashboard = read('../src/components/portals/StockKeeperDashboard.jsx');

test('supervisor overview renders cards only', () => {
  const supervisorCards = dashboard.slice(dashboard.indexOf('const cards = isSupervisor ? ['), dashboard.indexOf('] : ['));
  assert.match(supervisorCards, /label: 'Total requests', value: stats\.total/);
  assert.match(supervisorCards, /label: 'Pending requests', value: stats\.pending/);
  assert.match(supervisorCards, /label: 'Accepted', value: stats\.approved/);
  assert.equal((supervisorCards.match(/label:/g) || []).length, 3);

  const supervisorStart = dashboard.indexOf('if (isSupervisor) return');
  const requesterStart = dashboard.indexOf('return <div className="space-y-6">');
  assert.ok(supervisorStart > -1);
  assert.ok(requesterStart > supervisorStart);

  const supervisorBranch = dashboard.slice(supervisorStart, requesterStart);
  assert.match(supervisorBranch, /<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">/);
  assert.match(supervisorBranch, /visibleCards\.map\(\(card\) => <WorkspaceStatCard/);
  for (const removed of ['<Hero', 'Recent Department requests', 'Unread notifications', 'Need help?']) {
    assert.doesNotMatch(supervisorBranch, new RegExp(removed.replace(/[?*+()]/g, '\\$&')), `${removed} must not appear in the supervisor branch`);
  }
});

test('supervisor overview does not load the recent-requests list it no longer renders', () => {
  assert.match(dashboard, /useRecentRequests\(portalApi, portal, !isSupervisor\)/);
  assert.match(dashboard, /function useRecentRequests\(portalApi, portal, enabled = true\)/);
  assert.match(dashboard, /if \(!enabled\)/);
});

test('requester overview shows only authenticated-user request context and authorized actions', () => {
  const returnStart = requesterDashboard.indexOf('return <div data-testid="requester-dashboard"');
  assert.ok(returnStart > -1);
  const rendered = requesterDashboard.slice(returnStart);
  assert.match(rendered, /data-testid="workspace-grid"/);
  assert.match(rendered, /cards\.map\(\(card\) => <WorkspaceCard/);
  for (const required of [
    'Requester quick access', 'My recent requests',
    'Recent notifications', 'Messages'
  ]) {
    assert.ok(rendered.includes(required), `requester dashboard should render ${required}`);
  }
  for (const forbidden of ['Finance statistics', 'Petty Cash', 'Stock Keeper management', 'Other users']) {
    assert.doesNotMatch(rendered, new RegExp(forbidden, 'i'));
  }
  for (const removedCard of ['Information required', 'Unread messages', 'Unread notices']) {
    assert.doesNotMatch(requesterDashboard, new RegExp(`label: '${removedCard}'`), `${removedCard} card must be removed`);
  }
});

test('Requester quick access contains no management or cross-department pages', () => {
  const quickLinks = requesterDashboard.slice(requesterDashboard.indexOf('const quickLinks = ['), requesterDashboard.indexOf('];', requesterDashboard.indexOf('const quickLinks = [')));
  assert.match(quickLinks, /Requester Dashboard/);
  assert.match(quickLinks, /REQUESTS_PAGE/);
  assert.match(quickLinks, /CREATE_PAGE/);
  assert.doesNotMatch(quickLinks, /HISTORY_PAGE|My Request History/);
  for (const removed of ['Finance', 'Petty Cash', 'Stock Keeper', 'Administrator', 'Reports']) {
    assert.doesNotMatch(quickLinks, new RegExp(removed.replace(/[?*+()]/g, '\\$&')), `${removed} must not appear in requester quick access`);
  }
});

test('Storekeeper overview renders datacards only', () => {
  const returnStart = stockKeeperDashboard.indexOf('return <div className="space-y-5">');
  assert.ok(returnStart > -1);
  const rendered = stockKeeperDashboard.slice(returnStart);
  assert.match(rendered, /cards\.map\(\(card\) => <StatCard/);
  for (const removed of [
    '<PageHeader', 'MovementTable', 'Recent stock-in transactions',
    'Recent stock-out transactions', 'Recently updated Bin Cards',
    'Low-stock alerts', 'Notifications requiring attention',
    'attentionNotifications', 'PageCard', 'EmptyState', 'TableScroll',
    'TextLink', 'PortalBadge', 'dateTimeLabel'
  ]) {
    assert.doesNotMatch(rendered, new RegExp(removed.replace(/[?*+()]/g, '\\$&')), `${removed} must not appear in the Storekeeper overview`);
  }
});
