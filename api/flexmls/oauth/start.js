import { getFlexmlsRuntimeConfig, redactSensitiveText } from '../../_lib/flexmlsAdapter.js';
import {
  DEFAULT_FLEXMLS_SCOPES,
  PKCE_COOKIE_BASE,
  buildFlexmlsAuthorizeUrl,
  generatePkceChallenge,
  resolveOrRegisterOAuthClient,
  resolveRedirectUri,
  setEncryptedCookie,
  verifySyndicateCaller
} from '../../_lib/flexmlsOAuth.js';

export function createFlexmlsOAuthStartHandler({
  env = process.env,
  verifyCallerFn = verifySyndicateCaller,
  fetchImpl = fetch
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

    if (req.method === 'OPTIONS') {
      return res.status(200).json({ ok: true });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
    }

    try {
      const config = getFlexmlsRuntimeConfig(env);
      if (!config.enabled) {
        return res.status(400).json({
          error: 'FlexMLS MCP integration is currently disabled (set FLEXMLS_MCP_ENABLED=true).'
        });
      }

      const emulated = String(req.headers?.['x-emulated-session'] || '').toLowerCase();
      if (emulated === 'true' || emulated === '1') {
        return res.status(403).json({
          error: 'Cannot connect a personal FlexMLS account while emulating another user.'
        });
      }

      const verifiedUser = await verifyCallerFn(req, env);
      const claimedEmail = String(req.headers?.['x-client-user-email'] || '')
        .trim()
        .toLowerCase();
      if (claimedEmail && claimedEmail !== verifiedUser.email) {
        return res.status(403).json({
          error: 'Session mismatch between authenticated user and active client profile.'
        });
      }

      const redirectUri = resolveRedirectUri(req, env);
      const { clientId, clientSecret } = await resolveOrRegisterOAuthClient({
        redirectUri,
        env,
        fetchImpl
      });

      const { codeVerifier, codeChallenge, state } = generatePkceChallenge();
      const requestedReturn = String(req.body?.returnPath || '/open-houses').trim();
      const safeReturnPath =
        requestedReturn.startsWith('/') && !requestedReturn.startsWith('//')
          ? requestedReturn
          : '/open-houses';

      setEncryptedCookie(
        req,
        res,
        PKCE_COOKIE_BASE,
        {
          state,
          codeVerifier,
          redirectUri,
          clientId,
          clientSecret,
          userId: verifiedUser.id,
          userEmail: verifiedUser.email,
          returnPath: safeReturnPath,
          createdAt: Date.now()
        },
        { env, maxAgeSeconds: 600 }
      );

      const authorizeUrl = buildFlexmlsAuthorizeUrl({
        clientId,
        redirectUri,
        state,
        codeChallenge,
        scopes: env.FLEXMLS_OAUTH_SCOPES || DEFAULT_FLEXMLS_SCOPES
      });

      return res.status(200).json({
        authorizeUrl,
        redirectUri
      });
    } catch (err) {
      const status = Number(err?.statusCode) || 500;
      const safeError = redactSensitiveText(err?.message || 'Unable to initiate FlexMLS sign-in.');
      console.error('[FlexMLS OAuth Start]', safeError);
      return res.status(status).json({ error: safeError });
    }
  };
}

export default createFlexmlsOAuthStartHandler();
