import crypto from 'node:crypto';
import os from 'node:os';
import { createClient } from '@supabase/supabase-js';
import { redactSensitiveText } from './flexmlsAdapter.js';

export const FLEXMLS_OAUTH_ISSUER = 'https://mcp.flexmls.com';
export const FLEXMLS_AUTHORIZE_ENDPOINT = 'https://mcp.flexmls.com/oauth2/authorize';
export const FLEXMLS_TOKEN_ENDPOINT = 'https://mcp.flexmls.com/oauth2/token';
export const FLEXMLS_REGISTER_ENDPOINT = 'https://mcp.flexmls.com/oauth2/register';
export const FLEXMLS_RESOURCE_URI = 'https://mcp.flexmls.com';
export const DEFAULT_FLEXMLS_SCOPES = 'openid profile email RESO FBS';

export const PKCE_COOKIE_BASE = 'flexmls_pkce';
export const SESSION_COOKIE_BASE = 'flexmls_sess';
const MAX_COOKIE_CHUNK_LENGTH = 3200;
const MAX_COOKIE_CHUNKS = 6;

const MASTER_ADMINS = new Set(['brian@brianburds.com', 'brenda@brianburds.com']);

// Stable machine-local fallback key ONLY for local dev/tests when FLEXMLS_SESSION_SECRET is unset
const DEV_EPHEMERAL_SECRET = crypto
  .createHash('sha256')
  .update(`flexmls-local-dev:${process.cwd()}:${os.hostname()}`)
  .digest();

// Cache dynamically registered public client_ids per redirectUri
const dcrClientCache = new Map();

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

/**
 * Derive a 32-byte AES-256-GCM key from FLEXMLS_SESSION_SECRET.
 * In production (VERCEL_ENV=production or NODE_ENV=production), FLEXMLS_SESSION_SECRET is mandatory.
 */
export function resolveSessionEncryptionKey(env = process.env) {
  const rawSecret = String(env.FLEXMLS_SESSION_SECRET || '').trim();
  const isProd =
    String(env.VERCEL_ENV || '').toLowerCase() === 'production' ||
    String(env.NODE_ENV || '').toLowerCase() === 'production';

  if (!rawSecret) {
    if (isProd) {
      const err = new Error(
        'FLEXMLS_SESSION_SECRET must be set in production server environment variables.'
      );
      err.statusCode = 500;
      throw err;
    }
    return DEV_EPHEMERAL_SECRET;
  }

  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
}

export function sealPayload(payloadObj, keyBuffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${toBase64Url(iv)}.${toBase64Url(authTag)}.${toBase64Url(encrypted)}`;
}

export function unsealPayload(sealedStr, keyBuffer) {
  if (!sealedStr || typeof sealedStr !== 'string') return null;
  const parts = sealedStr.split('.');
  if (parts.length !== 3) return null;

  try {
    const iv = fromBase64Url(parts[0]);
    const authTag = fromBase64Url(parts[1]);
    const encrypted = fromBase64Url(parts[2]);
    if (iv.length !== 12 || authTag.length !== 16) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    return null;
  }
}

export function parseRequestCookies(req) {
  const header = String(req?.headers?.cookie || '');
  const map = new Map();
  if (!header) return map;

  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) {
      try {
        map.set(k, decodeURIComponent(v));
      } catch {
        map.set(k, v);
      }
    }
  }
  return map;
}

function appendSetCookieHeaders(res, newCookies) {
  const existing = res.getHeader ? res.getHeader('Set-Cookie') : null;
  const combined = [
    ...(Array.isArray(existing) ? existing : existing ? [existing] : []),
    ...newCookies
  ];
  res.setHeader('Set-Cookie', combined);
}

function isHttpsRequest(req, env = process.env) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto === 'https') return true;
  if (String(env.VERCEL_ENV || '').toLowerCase() === 'production') return true;
  return false;
}

export function setEncryptedCookie(
  req,
  res,
  baseName,
  payloadObj,
  { env = process.env, maxAgeSeconds = 86400 * 14, path = '/api/flexmls' } = {}
) {
  const key = resolveSessionEncryptionKey(env);
  const sealed = sealPayload(payloadObj, key);
  const chunks = [];
  for (let i = 0; i < sealed.length; i += MAX_COOKIE_CHUNK_LENGTH) {
    chunks.push(sealed.slice(i, i + MAX_COOKIE_CHUNK_LENGTH));
  }

  if (chunks.length > MAX_COOKIE_CHUNKS) {
    throw new Error('Encrypted FlexMLS session exceeds safe cookie size limit.');
  }

  const secureFlag = isHttpsRequest(req, env) ? '; Secure' : '';
  const attrs = `Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureFlag}`;
  const clearAttrs = `Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;

  const cookieLines = chunks.map(
    (chunk, idx) => `${baseName}.${idx}=${encodeURIComponent(chunk)}; ${attrs}`
  );
  // Clear any leftover higher-index chunks from previous sessions
  for (let idx = chunks.length; idx < MAX_COOKIE_CHUNKS; idx++) {
    cookieLines.push(`${baseName}.${idx}=; ${clearAttrs}`);
  }

  appendSetCookieHeaders(res, cookieLines);
}

export function readEncryptedCookie(req, baseName, { env = process.env } = {}) {
  const cookies = parseRequestCookies(req);
  const parts = [];
  for (let idx = 0; idx < MAX_COOKIE_CHUNKS; idx++) {
    const val = cookies.get(`${baseName}.${idx}`);
    if (!val) break;
    parts.push(val);
  }
  if (parts.length === 0) return null;

  const key = resolveSessionEncryptionKey(env);
  return unsealPayload(parts.join(''), key);
}

export function clearEncryptedCookie(req, res, baseName, { env = process.env, path = '/api/flexmls' } = {}) {
  const secureFlag = isHttpsRequest(req, env) ? '; Secure' : '';
  const clearAttrs = `Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
  const lines = [];
  for (let idx = 0; idx < MAX_COOKIE_CHUNKS; idx++) {
    lines.push(`${baseName}.${idx}=; ${clearAttrs}`);
  }
  appendSetCookieHeaders(res, lines);
}

/**
 * Generate OAuth 2.1 PKCE S256 verifier, challenge, and state token.
 */
export function generatePkceChallenge() {
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(
    crypto.createHash('sha256').update(codeVerifier, 'ascii').digest()
  );
  const state = toBase64Url(crypto.randomBytes(24));
  return { codeVerifier, codeChallenge, state };
}

export function resolveAppOrigin(req, env = process.env) {
  if (env.FLEXMLS_OAUTH_REDIRECT_URI) {
    return new URL(env.FLEXMLS_OAUTH_REDIRECT_URI).origin;
  }
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const forwardedHost = String(
    req?.headers?.['x-forwarded-host'] || req?.headers?.host || 'localhost:5173'
  )
    .split(',')[0]
    .trim();
  const protocol =
    forwardedProto ||
    (forwardedHost.startsWith('localhost') || forwardedHost.startsWith('127.0.0.1')
      ? 'http'
      : 'https');
  return `${protocol}://${forwardedHost}`;
}

export function resolveRedirectUri(req, env = process.env) {
  if (env.FLEXMLS_OAUTH_REDIRECT_URI) {
    return String(env.FLEXMLS_OAUTH_REDIRECT_URI).trim();
  }
  return `${resolveAppOrigin(req, env)}/api/flexmls/oauth/callback`;
}

/**
 * Obtain OAuth client_id either from FLEXMLS_OAUTH_CLIENT_ID or via RFC 7591 Dynamic Client Registration
 * on https://mcp.flexmls.com/oauth2/register.
 */
export async function resolveOrRegisterOAuthClient({
  redirectUri,
  env = process.env,
  fetchImpl = fetch
} = {}) {
  const configuredClientId = String(env.FLEXMLS_OAUTH_CLIENT_ID || '').trim();
  if (configuredClientId) {
    return {
      clientId: configuredClientId,
      clientSecret: String(env.FLEXMLS_OAUTH_CLIENT_SECRET || '').trim() || null,
      registrationSource: 'env'
    };
  }

  const cached = dcrClientCache.get(redirectUri);
  if (cached) {
    return cached;
  }

  const res = await fetchImpl(FLEXMLS_REGISTER_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      client_name: 'eXp Syndicate Open House Portal',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: env.FLEXMLS_OAUTH_SCOPES || DEFAULT_FLEXMLS_SCOPES
    })
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const cleanDetail = redactSensitiveText(errBody.slice(0, 260));
    const err = new Error(
      `FlexMLS Dynamic Client Registration declined redirect URI (${redirectUri}) with HTTP ${res.status}. ` +
        `Register this redirect URI with FBS or set FLEXMLS_OAUTH_CLIENT_ID. ${cleanDetail}`.trim()
    );
    err.statusCode = 502;
    err.code = 'DCR_REGISTRATION_FAILED';
    throw err;
  }

  const data = await res.json();
  if (!data?.client_id) {
    const err = new Error('FlexMLS Dynamic Client Registration did not return a client_id.');
    err.statusCode = 502;
    throw err;
  }

  const registered = {
    clientId: String(data.client_id),
    clientSecret: data.client_secret ? String(data.client_secret) : null,
    registrationSource: 'dcr'
  };
  dcrClientCache.set(redirectUri, registered);
  return registered;
}

export function buildFlexmlsAuthorizeUrl({
  clientId,
  redirectUri,
  state,
  codeChallenge,
  scopes = DEFAULT_FLEXMLS_SCOPES
}) {
  const url = new URL(FLEXMLS_AUTHORIZE_ENDPOINT);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scopes);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', FLEXMLS_RESOURCE_URI);
  return url.toString();
}

export async function exchangeAuthorizationCode({
  code,
  codeVerifier,
  redirectUri,
  clientId,
  clientSecret = null,
  fetchImpl = fetch
}) {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
    resource: FLEXMLS_RESOURCE_URI
  });
  if (clientSecret) {
    params.set('client_secret', clientSecret);
  }

  const res = await fetchImpl(FLEXMLS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: params.toString()
  });

  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    const err = new Error(
      `FlexMLS token exchange failed (HTTP ${res.status}): ${redactSensitiveText(rawText.slice(0, 200))}`
    );
    err.statusCode = 502;
    throw err;
  }

  const tokenData = await res.json();
  if (!tokenData?.access_token) {
    throw new Error('FlexMLS token response missing access_token.');
  }

  const expiresInSec = Number(tokenData.expires_in) || 3600;
  return {
    accessToken: String(tokenData.access_token),
    refreshToken: tokenData.refresh_token ? String(tokenData.refresh_token) : null,
    expiresAt: Date.now() + expiresInSec * 1000
  };
}

export async function refreshMemberAccessToken({
  refreshToken,
  clientId,
  clientSecret = null,
  fetchImpl = fetch
}) {
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    resource: FLEXMLS_RESOURCE_URI
  });
  if (clientSecret) {
    params.set('client_secret', clientSecret);
  }

  const res = await fetchImpl(FLEXMLS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: params.toString()
  });

  if (!res.ok) {
    const err = new Error(`FlexMLS token refresh returned HTTP ${res.status}.`);
    err.statusCode = 401;
    throw err;
  }

  const tokenData = await res.json();
  if (!tokenData?.access_token) {
    const err = new Error('FlexMLS token refresh did not return an access_token.');
    err.statusCode = 401;
    throw err;
  }

  const expiresInSec = Number(tokenData.expires_in) || 3600;
  return {
    accessToken: String(tokenData.access_token),
    refreshToken: tokenData.refresh_token ? String(tokenData.refresh_token) : refreshToken,
    expiresAt: Date.now() + expiresInSec * 1000
  };
}

/**
 * Verify the caller's Supabase Bearer JWT and confirm non-guest Syndicate agent/admin membership.
 */
export async function verifySyndicateCaller(req, env = process.env) {
  const authHeader = String(req.headers?.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    const err = new Error('Authentication required: missing Supabase session bearer token.');
    err.statusCode = 401;
    throw err;
  }

  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const supabaseKey =
    env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    const err = new Error('Server authentication verifier is not configured.');
    err.statusCode = 500;
    throw err;
  }

  const client = createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  const { data: authData, error: authErr } = await client.auth.getUser(match[1].trim());
  if (authErr || !authData?.user) {
    const err = new Error('Invalid or expired user session.');
    err.statusCode = 401;
    throw err;
  }

  const user = authData.user;
  const email = String(user.email || '').trim().toLowerCase();
  if (!email) {
    const err = new Error('Authenticated account must have a verified email identity.');
    err.statusCode = 403;
    throw err;
  }

  let role;
  if (MASTER_ADMINS.has(email)) {
    role = 'admin';
  } else {
    try {
      const { data: agentRow } = await client
        .from('agents')
        .select('id, status, profile')
        .ilike('id', email)
        .maybeSingle();

      if (agentRow) {
        if (agentRow.status === 'guest' || agentRow.profile?.role === 'Guest') {
          role = 'guest';
        } else if (agentRow.status === 'admin' || agentRow.profile?.role === 'Administrator') {
          role = 'admin';
        } else {
          role = 'agent';
        }
      } else {
        const { data: adminRow } = await client
          .from('admins')
          .select('email')
          .ilike('email', email)
          .maybeSingle();
        if (adminRow) {
          role = 'admin';
        } else {
          const err = new Error('Unauthorized: account is not an approved Syndicate agent.');
          err.statusCode = 403;
          throw err;
        }
      }
    } catch (lookupErr) {
      if (lookupErr.statusCode) throw lookupErr;
      const err = new Error('Unable to verify Syndicate membership authorization.');
      err.statusCode = 403;
      throw err;
    }
  }

  if (role === 'guest') {
    const err = new Error('Forbidden: guest accounts cannot access MLS listings.');
    err.statusCode = 403;
    throw err;
  }

  return {
    id: user.id,
    email,
    role
  };
}
