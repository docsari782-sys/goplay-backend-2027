import 'server-only';

import { createDecipheriv } from 'node:crypto';
import { createServiceRoleSupabaseClient } from './server-supabase';

const PROVIDER_KEY = 'fmuser';

function encryptionKey(): Buffer {
  const raw = process.env.FMUSER_SESSION_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(raw)) {
    throw new Error('FMUSER_SESSION_ENCRYPTION_KEY must be a 32-byte hex key');
  }
  return Buffer.from(raw, 'hex');
}

export function encryptFmuserSessionCookie(cookie: string) {
  const { randomBytes, createCipheriv } = require('node:crypto') as typeof import('node:crypto');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(cookie, 'utf8'), cipher.final()]);
  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export async function getFmuserSessionCookie(): Promise<string | null> {
  const supabase = createServiceRoleSupabaseClient();
  const { data, error } = await supabase.from('scraper_providers')
    .select('config').eq('provider_key', PROVIDER_KEY).maybeSingle();
  if (error) throw new Error('FMUSER_SESSION_LOOKUP_FAILED');
  const sealed = data?.config?.session_cookie;
  if (!sealed || sealed.version !== 1 || sealed.algorithm !== 'aes-256-gcm') return null;
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
