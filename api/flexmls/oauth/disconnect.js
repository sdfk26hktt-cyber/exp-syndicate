import {
  PKCE_COOKIE_BASE,
  SESSION_COOKIE_BASE,
  clearEncryptedCookie,
  verifySyndicateCaller
} from '../../_lib/flexmlsOAuth.js';
import { sharedPerUserFlexmlsCache } from '../listings.js';

export function createFlexmlsOAuthDisconnectHandler({
  env = process.env,
  verifyCallerFn = verifySyndicateCaller,
  cache = sharedPerUserFlexmlsCache
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

    if (req.method === 'OPTIONS') {
      return res.status(200).json({ ok: true });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
    }

    clearEncryptedCookie(req, res, SESSION_COOKIE_BASE, { env });
    clearEncryptedCookie(req, res, PKCE_COOKIE_BASE, { env });

    try {
      const verifiedUser = await verifyCallerFn(req, env);
      if (cache && verifiedUser) {
        cache.clearForUser(verifiedUser);
      }
    } catch {
      // Cookie cleared regardless of auth expiry
    }

    return res.status(200).json({ success: true, disconnected: true });
  };
}

export default createFlexmlsOAuthDisconnectHandler();
