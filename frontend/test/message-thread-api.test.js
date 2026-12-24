import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const messages = readFileSync(new URL('../src/components/portals/PortalMessages.jsx', import.meta.url), 'utf8');

test('message thread requests pass the participant ID in the API wrapper shape', () => {
  assert.match(messages, /portalApi\.getThread\(selectedKind === 'announcement'[\s\S]*\{ userId: selectedId \}\)/);
});
