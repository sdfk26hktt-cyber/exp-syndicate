import {
  createPerUserListingCache,
  fetchFlexmlsActiveListingsForMember,
  getFlexmlsRuntimeConfig,
  redactSensitiveText
} from '../_lib/flexmlsAdapter.js';
import {
  SESSION_COOKIE_BASE,
  clearEncryptedCookie,
  readEncryptedCookie,
  refreshMemberAccessToken,
  setEncryptedCookie,
  verifySyndicateCaller
} from '../_lib/flexmlsOAuth.js';

export const sharedPerUserFlexmlsCache = createPerUserListingCache();

export function createFlexmlsListingsHandler({
  env = process.env,
  verifyCallerFn = verifySyndicateCaller,
  cache = sharedPerUserFlexmlsCache,
  fetchImpl = fetch
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Vary', 'Authorization, Cookie');

    if (req.method === 'OPTIONS') {
      return res.status(200).json({ ok: true });
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method Not Allowed. Read-only GET endpoint.' });
    }

    try {
      const config = getFlexmlsRuntimeConfig(env);

      // Fast path when disabled by default: keep working feed active without touching auth/MCP
      if (!config.enabled || config.mode === 'disabled') {
        return res.status(200).json({
          enabled: false,
          mode: 'disabled',
          connected: false,
          listings: [],
          message: 'FlexMLS MCP integration is disabled by default.'
        });
      }

      // Block cross-user display during admin emulation
      const emulatedHeader = String(req.headers?.['x-emulated-session'] || '').toLowerCase();
      if (emulatedHeader === 'true' || emulatedHeader === '1') {
        return res.status(403).json({
          error: 'Cross-user MLS isolation: FlexMLS member data is hidden while emulating another user.'
        });
      }

      const verifiedUser = await verifyCallerFn(req, env);

      const claimedEmail = String(req.headers?.['x-client-user-email'] || '')
        .trim()
        .toLowerCase();
      if (claimedEmail && claimedEmail !== verifiedUser.email) {
        return res.status(403).json({
          error: 'Session mismatch: authenticated user does not match active client user.'
        });
      }

      // Read encrypted HttpOnly per-member FlexMLS OAuth cookie & strictly verify ownership
      let memberAccessToken = null;
      const cookieSession = readEncryptedCookie(req, SESSION_COOKIE_BASE, { env });

      if (
        cookieSession &&
        String(cookieSession.userId || '').trim() === String(verifiedUser.id).trim() &&
        String(cookieSession.userEmail || '').trim().toLowerCase() === verifiedUser.email
      ) {
        const isExpiring = Date.now() >= Number(cookieSession.expiresAt || 0) - 60_000;
        if (isExpiring && cookieSession.refreshToken && cookieSession.clientId) {
          try {
            const refreshed = await refreshMemberAccessToken({
              refreshToken: cookieSession.refreshToken,
              clientId: cookieSession.clientId,
              clientSecret: cookieSession.clientSecret || null,
              fetchImpl
            });
            memberAccessToken = refreshed.accessToken;
            setEncryptedCookie(
              req,
              res,
              SESSION_COOKIE_BASE,
              {
                ...cookieSession,
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken,
                expiresAt: refreshed.expiresAt
              },
              { env, maxAgeSeconds: 86400 * 14 }
            );
          } catch {
            clearEncryptedCookie(req, res, SESSION_COOKIE_BASE, { env });
            memberAccessToken = null;
          }
        } else if (!isExpiring) {
          memberAccessToken = cookieSession.accessToken || null;
        }
      }

      const urlObj = new URL(req.originalUrl || req.url || '/api/flexmls/listings', 'http://localhost');
      const requestedScenario = urlObj.searchParams.get('scenario') || 'active';
      const forceRefresh =
        urlObj.searchParams.get('refresh') === '1' ||
        urlObj.searchParams.get('refresh') === 'true';
      const rawMlsParam = String(urlObj.searchParams.get('mls_numbers') || '').trim();
      const bookedMlsNumbers = rawMlsParam
        ? rawMlsParam
            .split(',')
            .map((s) => s.replace(/[^A-Za-z0-9-]/g, '').trim())
            .filter(Boolean)
            .slice(0, 30)
        : [];

      const result = await fetchFlexmlsActiveListingsForMember({
        env,
        authenticatedUser: verifiedUser,
        memberAccessToken,
        fixtureScenario: config.mode === 'fixture' ? requestedScenario : 'active',
        forceRefresh,
        bookedMlsNumbers,
        cache,
        fetchImpl
      });

      if (cookieSession && result.authRequired && config.mode === 'live') {
        clearEncryptedCookie(req, res, SESSION_COOKIE_BASE, { env });
      }

      return res.status(200).json(result);
    } catch (err) {
      const status = Number(err?.statusCode) || 500;
      const safeError = redactSensitiveText(err?.message || 'FlexMLS listing fetch failed.');
      console.error('[FlexMLS Adapter]', safeError);
      return res.status(status).json({
        enabled: true,
        error: safeError,
        listings: []
      });
    }
  };
}

export default createFlexmlsListingsHandler();
