import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildGoogleAuthorizationUrl, decryptRefreshToken, encryptRefreshToken,
  googleEmailConfigStatus, parseGoogleMessage
} from '../src/services/google-email.js';

const configNames = [
  'PUBLIC_BASE_URL_FILE',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
  'GOOGLE_MAILBOX',
  'GOOGLE_TOKEN_ENCRYPTION_KEY',
  'NODE_ENV'
];
const previousConfig = Object.fromEntries(configNames.map((name) => [name, process.env[name]]));
const temporaryPublicUrlFiles = [];

afterEach(() => {
  for (const name of configNames) {
    if (previousConfig[name] === undefined) delete process.env[name];
    else process.env[name] = previousConfig[name];
  }
  for (const file of temporaryPublicUrlFiles.splice(0)) {
    unlinkSync(file);
    rmdirSync(dirname(file));
  }
});

function configureGoogleEmail() {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = 'http://localhost:4000/api/email/google/callback';
  process.env.GOOGLE_MAILBOX = 'procurement@hopehavenschool.org';
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  process.env.NODE_ENV = 'development';
}

function configurePublicBaseUrl(url) {
  const directory = mkdtempSync(join(tmpdir(), 'procument-google-oauth-'));
  const file = join(directory, 'public-url');
  writeFileSync(file, url);
  temporaryPublicUrlFiles.push(file);
  process.env.PUBLIC_BASE_URL_FILE = file;
}

test('Google refresh tokens encrypt and decrypt with the configured key', () => {
  configureGoogleEmail();
  const secret = 'refresh-token-value';
  const encrypted = encryptRefreshToken(secret);
  assert.notEqual(encrypted.ciphertext, secret);
  assert.equal(decryptRefreshToken(encrypted.ciphertext, encrypted.iv, encrypted.tag), secret);
  assert.throws(() => decryptRefreshToken(encrypted.ciphertext, encrypted.iv, '0'.repeat(32)));
});

test('Google authorization URL requests least-privilege inbox access with one-time state', () => {
  configureGoogleEmail();
  const url = new URL(buildGoogleAuthorizationUrl('state-token'));
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), process.env.GOOGLE_OAUTH_REDIRECT_URI);
  assert.equal(url.searchParams.get('state'), 'state-token');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.ok(url.searchParams.get('scope').includes('https://www.googleapis.com/auth/gmail.readonly'));
  assert.ok(url.searchParams.get('scope').includes('https://www.googleapis.com/auth/gmail.send'));
  assert.ok(!url.href.includes(process.env.GOOGLE_OAUTH_CLIENT_SECRET));
});

test('external Google OAuth callback follows the current public tunnel URL', () => {
  configureGoogleEmail();
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
  configurePublicBaseUrl('https://public.example.test');

  const expectedRedirect = 'https://public.example.test/api/email/google/callback';
  const status = googleEmailConfigStatus();
  const authorizationUrl = new URL(buildGoogleAuthorizationUrl('state-token'));

  assert.equal(status.redirectUri, expectedRedirect);
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), expectedRedirect);

  writeFileSync(temporaryPublicUrlFiles[0], 'https://rotated.example.test');
  assert.equal(
    new URL(buildGoogleAuthorizationUrl('new-state')).searchParams.get('redirect_uri'),
    'https://rotated.example.test/api/email/google/callback'
  );
});

test('explicit local callback overrides a public tunnel URL in development', () => {
  configureGoogleEmail();
  configurePublicBaseUrl('https://public.example.test');

  const expectedRedirect = 'http://localhost:4000/api/email/google/callback';
  const status = googleEmailConfigStatus();
  const authorizationUrl = new URL(buildGoogleAuthorizationUrl('state-token'));

  assert.equal(status.redirectUri, expectedRedirect);
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), expectedRedirect);
});

test('production rejects a local callback and uses the HTTPS public callback', () => {
  configureGoogleEmail();
  process.env.NODE_ENV = 'production';
  configurePublicBaseUrl('https://public.example.test');

  const expectedRedirect = 'https://public.example.test/api/email/google/callback';
  const status = googleEmailConfigStatus();
  const authorizationUrl = new URL(buildGoogleAuthorizationUrl('state-token'));

  assert.equal(status.redirectUri, expectedRedirect);
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), expectedRedirect);
});

test('OAuth configuration fails closed when the configured public URL file is unavailable', () => {
  configureGoogleEmail();
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
  const missingFile = join(tmpdir(), `missing-public-url-${Date.now()}-${Math.random()}`);
  process.env.PUBLIC_BASE_URL_FILE = missingFile;

  const status = googleEmailConfigStatus();

  assert.equal(status.configured, false);
  assert.ok(status.missing.includes('GOOGLE_OAUTH_REDIRECT_URI'));
  assert.equal(status.redirectUri, '');
  assert.throws(() => buildGoogleAuthorizationUrl('state-token'), /not configured/i);
});

test('Google message parsing returns safe plain-text inbox data and unread status', () => {
  const body = 'Purchase order update';
  const message = parseGoogleMessage({
    id: 'gmail-id',
    threadId: 'thread-id',
    internalDate: '1795456800000',
    snippet: 'Your order has shipped',
    labelIds: ['INBOX', 'UNREAD'],
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: 'Supplier <sales@example.test>' },
        { name: 'To', value: 'procurement@hopehavenschool.org' },
        { name: 'Subject', value: 'Shipment update' }
      ],
      parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') } }]
    }
  });
  assert.equal(message.id, 'gmail-id');
  assert.equal(message.from, 'Supplier <sales@example.test>');
  assert.equal(message.subject, 'Shipment update');
  assert.equal(message.body, body);
  assert.equal(message.unread, true);
  assert.equal(message.receivedAt, '2026-11-23 18:00:00');
});

test('Google email status never exposes OAuth client secrets', () => {
  configureGoogleEmail();
  const status = googleEmailConfigStatus();
  assert.equal(status.configured, true);
  assert.equal(status.mailbox, 'procurement@hopehavenschool.org');
  assert.ok(!JSON.stringify(status).includes(process.env.GOOGLE_OAUTH_CLIENT_SECRET));
});
