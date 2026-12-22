import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const VERSION = 's1';

function secret() {
  const value = String(process.env.JWT_SECRET || '');
  if (!value) throw new Error('JWT_SECRET is required to sign shared RFQ links.');
  return value;
}

function sign(payload) {
  return createHmac('sha256', secret()).update(payload).digest('base64url');
}

export function createRfqSharedToken(rfqId) {
  const payload = Buffer.from(String(Number(rfqId)), 'utf8').toString('base64url');
  return `${VERSION}.${payload}.${sign(payload)}`;
}

export function parseRfqSharedToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const [, payload, signature] = parts;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const rfqId = Number(Buffer.from(payload, 'base64url').toString('utf8'));
  return Number.isInteger(rfqId) && rfqId > 0 ? rfqId : null;
}

export function extractRfqSharedId(token) {
  const match = /^s1\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(String(token || ''));
  if (!match) return null;
  const rfqId = Number(Buffer.from(match[1], 'base64url').toString('utf8'));
  return Number.isInteger(rfqId) && rfqId > 0 ? rfqId : null;
}

export function hashRfqSharedToken(token) {
  return createHash('sha256').update(String(token || '')).digest('hex');
}

