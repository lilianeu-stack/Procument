import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { emailConfigStatus } from '../src/utils/email-config.js';
import { requestResponseLink } from '../src/services/email.js';

function restoreEnv(names, saved) {
  for (const name of names) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
}

test('public URL file overrides the configured link base and is re-read on each call', () => {
  const names = ['APP_BASE_URL', 'CLIENT_ORIGIN', 'PUBLIC_BASE_URL_FILE'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const dir = mkdtempSync(join(tmpdir(), 'pims-public-url-'));
  const file = join(dir, 'public-url');

  try {
    process.env.APP_BASE_URL = 'https://old.example.test';
    process.env.CLIENT_ORIGIN = 'https://old.example.test';
    process.env.PUBLIC_BASE_URL_FILE = file;

    writeFileSync(file, 'https://first.example.test\n');
    assert.equal(emailConfigStatus().appBaseUrl, 'https://first.example.test');
    assert.equal(requestResponseLink('abc123'), 'https://first.example.test/response/abc123');

    // Simulate a tunnel restart producing a new hostname without a backend restart.
    writeFileSync(file, 'https://second.example.test\n');
    assert.equal(emailConfigStatus().appBaseUrl, 'https://second.example.test');
    assert.equal(requestResponseLink('abc123'), 'https://second.example.test/response/abc123');
  } finally {
    restoreEnv(names, saved);
    rmSync(dir, { recursive: true, force: true });
  }
});
