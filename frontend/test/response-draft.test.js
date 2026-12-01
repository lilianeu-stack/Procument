import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  clearResponseDraft, readResponseDraft, responseDraftKey, saveResponseDraft
} from '../src/utils/responseDraft.js';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

test('a typed response survives a reload and is scoped to its link', () => {
  const previous = globalThis.sessionStorage;
  globalThis.sessionStorage = memoryStorage();
  try {
    saveResponseDraft('token-a', { responderName: 'Jane', comment: 'Please deliver on Tuesday.' });
    saveResponseDraft('token-b', { responderName: 'John', comment: 'Different request.' });

    assert.deepEqual(readResponseDraft('token-a'), {
      responderName: 'Jane',
      comment: 'Please deliver on Tuesday.'
    });
    assert.equal(readResponseDraft('token-b').responderName, 'John');

    clearResponseDraft('token-a');
    assert.deepEqual(readResponseDraft('token-a'), { responderName: '', comment: '' });
    assert.equal(readResponseDraft('token-b').responderName, 'John');
    assert.equal(responseDraftKey('token-a'), 'request-response-draft:token-a');
  } finally {
    if (previous === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previous;
  }
});

test('unavailable or corrupted draft storage never breaks the form', () => {
  const previous = globalThis.sessionStorage;
  globalThis.sessionStorage = undefined;
  try {
    assert.deepEqual(readResponseDraft('token'), { responderName: '', comment: '' });
    assert.doesNotThrow(() => saveResponseDraft('token', { responderName: 'A', comment: 'B' }));
    assert.doesNotThrow(() => clearResponseDraft('token'));
  } finally {
    if (previous === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previous;
  }

  globalThis.sessionStorage = memoryStorage();
  try {
    globalThis.sessionStorage.setItem(responseDraftKey('token'), '{not-json');
    assert.deepEqual(readResponseDraft('token'), { responderName: '', comment: '' });
  } finally {
    if (previous === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previous;
  }
});

test('the response form keeps drafts and closes immediately after a successful submit', () => {
  const page = source('../src/components/portals/RequestResponsePage.jsx');
  assert.match(page, /readResponseDraft\(token\)/);
  assert.match(page, /saveResponseDraft\(token, \{ responderName, comment \}\)/);
  assert.match(page, /clearResponseDraft\(token\)/);
  assert.match(page, /setSubmitted\(true\)/);
  assert.match(page, /const responded = submitted \|\| Boolean\(request\?\.responded\)/);
  assert.doesNotMatch(page, /setComment\(''\)/);
  assert.doesNotMatch(page, /location\.reload/);
  assert.doesNotMatch(page, /window\.location/);
  assert.doesNotMatch(page, /setInterval/);
});

test('the public form is served from the production build, not the Vite dev client', () => {
  const config = source('../vite.config.js');
  const dockerfile = source('../Dockerfile');
  const packageJson = source('../package.json');

  assert.match(config, /hmr: false/);
  assert.match(config, /preview:\s*\{[\s\S]*port:\s*5173/);
  assert.match(config, /preview:\s*\{[\s\S]*proxy:/);
  assert.match(dockerfile, /RUN npm run build/);
  assert.match(dockerfile, /CMD \["npm", "run", "preview"\]/);
  assert.doesNotMatch(dockerfile, /CMD \["npm", "run", "dev"\]/);
  assert.match(packageJson, /"preview": "vite preview --host 0\.0\.0\.0 --strictPort"/);
});
