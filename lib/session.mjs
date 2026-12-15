import { createHmac, timingSafeEqual } from 'node:crypto';

export const signed = (value, secret) => `${value}.${createHmac('sha256', secret).update(value).digest('base64url')}`;

export function verify(value, secret) {
  if (!value) return null;
  const i = value.lastIndexOf('.'); if (i < 1) return null;
  const token = value.slice(0, i), expected = signed(token, secret).slice(i + 1), actual = value.slice(i + 1);
  if (actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return null;
  try { const x = JSON.parse(Buffer.from(token, 'base64url').toString()); return x.exp > Date.now() ? x : null; } catch { return null; }
}

export const pack = (data, secret) => signed(Buffer.from(JSON.stringify(data)).toString('base64url'), secret);

export const cookie = (name, value, { maxAge, secure }) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
