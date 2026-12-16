import { redactSensitiveText } from '../../_lib/flexmlsAdapter.js';
import {
  PKCE_COOKIE_BASE,
  SESSION_COOKIE_BASE,
  clearEncryptedCookie,
  exchangeAuthorizationCode,
  readEncryptedCookie,
  resolveAppOrigin,
  setEncryptedCookie
} from '../../_lib/flexmlsOAuth.js';

function sendRedirect(res, locationUrl) {
  res.statusCode = 302;
  res.setHeader('Location', locationUrl);
  res.end();
}

export function createFlexmlsOAuthCallbackHandler({
  env = process.env,
  fetchImpl = fetch
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    }

    const appOrigin = resolveAppOrigin(req, env);
    const urlObj = new URL(req.originalUrl || req.url || '/api/flexmls/oauth/callback', appOrigin);
    const code = urlObj.searchParams.get('code');
    const state = urlObj.searchParams.get('state');
    const oauthError = urlObj.searchParams.get('error');
    const oauthErrorDesc = urlObj.searchParams.get('error_description');

    const pkceSession = readEncryptedCookie(req, PKCE_COOKIE_BASE, { env });
    clearEncryptedCookie(req, res, PKCE_COOKIE_BASE, { env });

    const returnBase =
      pkceSession?.returnPath && pkceSession.returnPath.startsWith('/')
        ? pkceSession.returnPath
        : '/open-houses';

    const redirectWithError = (reason) => {
      const target = new URL(returnBase, appOrigin);
      target.searchParams.set('flexmls_error', redactSensitiveText(reason).slice(0, 180));
      return sendRedirect(res, target.toString());
    };

    if (oauthError) {
      return redirectWithError(oauthErrorDesc || `FlexMLS authorization declined (${oauthError}).`);
    }

    if (!code || !state || !pkceSession) {
      return redirectWithError('Missing or expired FlexMLS sign-in state. Please try connecting again.');
    }

    if (pkceSession.state !== state) {
      return redirectWithError('FlexMLS OAuth state verification failed.');
    }

    if (Date.now() - Number(pkceSession.createdAt || 0) > 10 * 60 * 1000) {
      return redirectWithError('FlexMLS sign-in request expired. Please click Connect FlexMLS again.');
    }

    try {
      const tokens = await exchangeAuthorizationCode({
        code,
        codeVerifier: pkceSession.codeVerifier,
        redirectUri: pkceSession.redirectUri,
        clientId: pkceSession.clientId,
        clientSecret: pkceSession.clientSecret || null,
        fetchImpl
      });

      setEncryptedCookie(
        req,
        res,
        SESSION_COOKIE_BASE,
        {
          userId: pkceSession.userId,
          userEmail: pkceSession.userEmail,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresAt: tokens.expiresAt,
          clientId: pkceSession.clientId,
          clientSecret: pkceSession.clientSecret || null,
          connectedAt: new Date().toISOString()
        },
        { env, maxAgeSeconds: 86400 * 14 }
      );

      const successUrl = new URL(returnBase, appOrigin);
      successUrl.searchParams.set('flexmls', 'connected');
      return sendRedirect(res, successUrl.toString());
    } catch (err) {
      const safeErr = redactSensitiveText(err?.message || 'FlexMLS token exchange failed.');
      console.error('[FlexMLS OAuth Callback]', safeErr);
      return redirectWithError(safeErr);
    }
  };
}

export default createFlexmlsOAuthCallbackHandler();
