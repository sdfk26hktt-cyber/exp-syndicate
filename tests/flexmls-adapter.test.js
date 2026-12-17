import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  OFFICIAL_FLEXMLS_MCP_ENDPOINT,
  assertReadOnlyMcpCall,
  createPerUserListingCache,
  extractListingsFromMcpResponse,
  extractOpenHousesFromMcpResponse,
  extractPhotosFromMcpResponse,
  fetchFlexmlsActiveListingsForMember,
  getFlexmlsRuntimeConfig,
  inspectFlexmlsAuthBoundary,
  mapFlexmlsListing,
  matchFlexmlsListingsToFubDeals,
  redactSensitiveText
} from '../api/_lib/flexmlsAdapter.js';
import { reconcileOpenHousesWithMls } from '../src/utils/openHouseReconciliation.js';
import {
  FALLBACK_LISTING_PLACEHOLDER_SVG,
  buildFakeFlexmlsToolPayload
} from '../api/_lib/flexmlsFixtures.js';
import { createFlexmlsListingsHandler } from '../api/flexmls/listings.js';
import { createFlexmlsOAuthStartHandler } from '../api/flexmls/oauth/start.js';
import { createFlexmlsOAuthCallbackHandler } from '../api/flexmls/oauth/callback.js';
import { createFlexmlsOAuthDisconnectHandler } from '../api/flexmls/oauth/disconnect.js';

function createMockRes() {
  const headers = new Map();
  return {
    statusCode: 200,
    body: null,
    ended: false,
    headers,
    getHeader(k) {
      return headers.get(k.toLowerCase());
    },
    setHeader(k, v) {
      headers.set(k.toLowerCase(), v);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end(raw) {
      if (raw !== undefined) this.body = raw;
      this.ended = true;
      return this;
    }
  };
}

function setCookiesToCookieHeader(setCookieHeader) {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const pairs = [];
  for (const line of arr) {
    const [nv] = String(line).split(';');
    const eqIdx = nv.indexOf('=');
    if (eqIdx > 0) {
      const k = nv.slice(0, eqIdx).trim();
      const v = nv.slice(eqIdx + 1).trim();
      if (v) pairs.push(`${k}=${v}`);
    }
  }
  return pairs.join('; ');
}

test('disabled by default: runtime config and API handler preserve default feed without auth or network calls', async () => {
  const config = getFlexmlsRuntimeConfig({});
  assert.equal(config.enabled, false);
  assert.equal(config.mode, 'disabled');
  assert.equal(config.endpointUrl, OFFICIAL_FLEXMLS_MCP_ENDPOINT);

  let verifyCalled = false;
  let fetchCalled = false;
  const handler = createFlexmlsListingsHandler({
    env: {},
    verifyCallerFn: async () => {
      verifyCalled = true;
      return { id: 'u1', email: 'agent@example.test', role: 'agent' };
    },
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('Should never call network when disabled');
    }
  });

  const res = createMockRes();
  await handler({ method: 'GET', url: '/api/flexmls/listings', headers: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.enabled, false);
  assert.equal(res.body.mode, 'disabled');
  assert.deepEqual(res.body.listings, []);
  assert.equal(verifyCalled, false);
  assert.equal(fetchCalled, false);
  assert.equal(res.headers.get('cache-control'), 'private, no-store, max-age=0');
});

test('endpoint validation blocks non-HTTPS and untrusted MCP hosts', () => {
  assert.throws(
    () =>
      getFlexmlsRuntimeConfig({
        FLEXMLS_MCP_ENABLED: 'true',
        FLEXMLS_MCP_MODE: 'fixture',
        FLEXMLS_MCP_URL: 'http://mcp.flexmls.com/mcp'
      }),
    /must use HTTPS/
  );

  assert.throws(
    () =>
      getFlexmlsRuntimeConfig({
        FLEXMLS_MCP_ENABLED: 'true',
        FLEXMLS_MCP_MODE: 'fixture',
        FLEXMLS_MCP_URL: 'https://evil-example.test/mcp'
      }),
    /mcp\.flexmls\.com/
  );
});

test('read-only MCP guard permits search/get tools and blocks mutating methods or tools', () => {
  assert.doesNotThrow(() => assertReadOnlyMcpCall('initialize'));
  assert.doesNotThrow(() => assertReadOnlyMcpCall('tools/list'));
  assert.doesNotThrow(() =>
    assertReadOnlyMcpCall('tools/call', { name: 'search_listings' })
  );
  assert.doesNotThrow(() =>
    assertReadOnlyMcpCall('tools/call', { name: 'get_listing_details' })
  );

  assert.throws(() => assertReadOnlyMcpCall('prompts/set'), /Blocked non-allowlisted/);
  assert.throws(
    () => assertReadOnlyMcpCall('tools/call', { name: 'create_listing' }),
    /Blocked mutating MCP tool/
  );
  assert.throws(
    () => assertReadOnlyMcpCall('tools/call', { name: 'update_property_price' }),
    /Blocked mutating MCP tool/
  );
  assert.throws(
    () => assertReadOnlyMcpCall('tools/call', { name: 'delete_listing_photo' }),
    /Blocked mutating MCP tool/
  );
});

test('OAuth boundary discovery parses RFC 9728 protected-resource metadata and flags FBS/MLS app approval requirement', async () => {
  const mockFetch = async (url) => {
    const urlStr = String(url);
    if (urlStr === 'https://mcp.flexmls.com/mcp') {
      return {
        status: 401,
        ok: false,
        headers: {
          get(name) {
            if (name.toLowerCase() === 'www-authenticate') {
              return 'Bearer resource_metadata="https://mcp.flexmls.com/.well-known/oauth-protected-resource"';
            }
            return null;
          }
        }
      };
    }
    if (urlStr === 'https://mcp.flexmls.com/.well-known/oauth-protected-resource') {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            resource: 'https://mcp.flexmls.com/mcp',
            authorization_servers: ['https://sparkplatform.com']
          };
        }
      };
    }
    if (urlStr === 'https://sparkplatform.com/.well-known/oauth-authorization-server') {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            issuer: 'https://sparkplatform.com',
            authorization_endpoint: 'https://sparkplatform.com/openid/authorize',
            token_endpoint: 'https://sparkplatform.com/openid/token',
            code_challenge_methods_supported: ['S256']
          };
        }
      };
    }
    throw new Error(`Unexpected URL: ${urlStr}`);
  };

  const discovery = await inspectFlexmlsAuthBoundary({ fetchImpl: mockFetch });
  assert.equal(discovery.requiresMemberOAuth, true);
  assert.equal(discovery.httpStatus, 401);
  assert.equal(discovery.authorizationServer, 'https://sparkplatform.com');
  assert.equal(discovery.authorizationEndpoint, 'https://sparkplatform.com/openid/authorize');
  assert.equal(discovery.supportsDynamicRegistration, false);
  assert.equal(discovery.supportsPkceS256, true);
  assert.equal(discovery.requiresFbsOrMlsAppApproval, true);
});

test('payload mapping extracts media gallery, core specs, location, attribution, and placeholder fallback', () => {
  const payload = buildFakeFlexmlsToolPayload({ memberLabel: 'agent1@example.test' });
  const mapped = extractListingsFromMcpResponse(payload);

  assert.equal(mapped.length, 4);

  const primary = mapped[0];
  assert.equal(primary.mls_number, 'FX-100201');
  assert.equal(primary.price, 489000);
  assert.equal(primary.price_formatted, '$489,000');
  assert.equal(primary.bedrooms, 4);
  assert.equal(primary.bathrooms_full, 3);
  assert.equal(primary.bathrooms_half, 1);
  assert.equal(primary.bathrooms, 3.5);
  assert.equal(primary.sqft, 2780);
  assert.equal(primary.lot_size, '0.21 acres');
  assert.equal(primary.property_type, 'Single Family');
  assert.equal(primary.address, '7420 Desert Crest Way, El Paso, TX 79912');
  assert.equal(primary.subdivision, 'Coronado Foothills Estates');
  assert.equal(primary.latitude, 31.8452);
  assert.equal(primary.longitude, -106.5489);
  assert.equal(primary.days_on_market, 11);
  assert.equal(primary.year_built, 2021);
  assert.equal(primary.hoa_fee, 45);
  assert.equal(primary.hoa_frequency, 'Monthly');
  assert.equal(primary.photos.length, 3);
  assert.equal(primary.photos[0].caption, 'Front elevation at dusk');
  assert.equal(primary.listing_office_name, 'eXp Realty LLC (Fixture)');
  assert.ok(primary.idx_disclaimer.includes('Fixture MLS data'));

  // Zero-photo Condo listing uses clean fallback SVG placeholder
  const noPhotoCondo = mapped.find((l) => l.mls_number === 'FX-100203');
  assert.ok(noPhotoCondo);
  assert.equal(noPhotoCondo.property_type, 'Condo');
  assert.equal(noPhotoCondo.has_mls_photos, false);
  assert.equal(noPhotoCondo.cover_image, FALLBACK_LISTING_PLACEHOLDER_SVG);
  assert.equal(noPhotoCondo.photos.length, 1);
  assert.equal(noPhotoCondo.photos[0].isPlaceholder, true);

  // Also verify Spark nested StandardFields structure directly via mapFlexmlsListing
  const sparkNested = mapFlexmlsListing({
    StandardFields: {
      ListingId: 'FX-SPARK-77',
      ListPrice: 399000,
      UnparsedAddress: '900 Mesa Hills Dr, El Paso, TX 79912',
      PropertySubType: 'Townhouse',
      Photos: [{ Uri1600: 'http://cdn.resize.sparkplatform.com/ep/1600x1200/true/test.jpg', Primary: true }]
    }
  });
  assert.equal(sparkNested.mls_number, 'FX-SPARK-77');
  assert.equal(sparkNested.property_type, 'Townhouse');
  assert.equal(sparkNested.cover_image, 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/test.jpg');
});

test('FUB deal matching enriches team listings and excludes outside brokerage or non-active stage deals', () => {
  const mapped = extractListingsFromMcpResponse(buildFakeFlexmlsToolPayload());
  const deals = [
    {
      id: 501,
      pipelineName: 'Sisu Sellers',
      status: 'Active',
      stageName: 'MLS Live Listings',
      customAddressLine1: '7420 Desert Crest Way',
      people: [{ id: 777, name: 'Verified Seller' }],
      customLockboxSerialNumber: 'LB-777'
    },
    {
      id: 502,
      pipelineName: 'Sisu Sellers',
      status: 'Active',
      stageName: 'Pending Under Contract',
      customAddressLine1: '1180 Horizon Vista Pl'
    }
  ];

  const matched = matchFlexmlsListingsToFubDeals(mapped, deals);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].mls_number, 'FX-100201');
  assert.equal(matched[0].seller_contact_id, '777');
  assert.equal(matched[0].seller_contact_name, 'Verified Seller');
  assert.match(matched[0].notes, /LB-777/);
});

test('access control & cross-user isolation: blocks unauthenticated, guest, emulated, mismatched, and cross-agent cache reads', async () => {
  const env = {
    FLEXMLS_MCP_ENABLED: 'true',
    FLEXMLS_MCP_MODE: 'fixture',
    FLEXMLS_CACHE_TTL_SECONDS: '3600'
  };
  const cache = createPerUserListingCache({ ttlSeconds: 3600 });

  let currentMockCaller = null;
  const handler = createFlexmlsListingsHandler({
    env,
    cache,
    verifyCallerFn: async () => {
      if (!currentMockCaller) {
        const err = new Error('Authentication required');
        err.statusCode = 401;
        throw err;
      }
      if (currentMockCaller.role === 'guest') {
        const err = new Error('Forbidden: guest accounts cannot access MLS listings.');
        err.statusCode = 403;
        throw err;
      }
      return currentMockCaller;
    }
  });

  // 1. Reject POST requests (read-only)
  const postRes = createMockRes();
  await handler({ method: 'POST', url: '/api/flexmls/listings', headers: {} }, postRes);
  assert.equal(postRes.statusCode, 405);

  // 2. Reject unauthenticated
  const unauthRes = createMockRes();
  await handler({ method: 'GET', url: '/api/flexmls/listings', headers: {} }, unauthRes);
  assert.equal(unauthRes.statusCode, 401);

  // 3. Reject guest role
  currentMockCaller = { id: 'guest-1', email: 'guest@example.test', role: 'guest' };
  const guestRes = createMockRes();
  await handler({ method: 'GET', url: '/api/flexmls/listings', headers: {} }, guestRes);
  assert.equal(guestRes.statusCode, 403);

  // 4. Reject admin emulation mode
  currentMockCaller = { id: 'admin-1', email: 'admin@example.test', role: 'admin' };
  const emulatedRes = createMockRes();
  await handler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: { 'x-emulated-session': 'true' }
    },
    emulatedRes
  );
  assert.equal(emulatedRes.statusCode, 403);

  // 5. Reject client email mismatch
  const mismatchRes = createMockRes();
  await handler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: { 'x-client-user-email': 'other-agent@example.test' }
    },
    mismatchRes
  );
  assert.equal(mismatchRes.statusCode, 403);

  // 6. Agent A caches response; Agent B gets isolated cache miss and own viewerEmail
  currentMockCaller = { id: 'agent-a', email: 'agenta@example.test', role: 'agent' };
  const agentARes1 = createMockRes();
  await handler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: { 'x-client-user-email': 'agenta@example.test' }
    },
    agentARes1
  );
  assert.equal(agentARes1.statusCode, 200);
  assert.equal(agentARes1.body.fromCache, false);
  assert.equal(agentARes1.body.viewerEmail, 'agenta@example.test');
  assert.equal(agentARes1.body.listings.length, 3);

  const agentARes2 = createMockRes();
  await handler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: { 'x-client-user-email': 'agenta@example.test' }
    },
    agentARes2
  );
  assert.equal(agentARes2.body.fromCache, true);

  currentMockCaller = { id: 'agent-b', email: 'agentb@example.test', role: 'agent' };
  const agentBRes = createMockRes();
  await handler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: { 'x-client-user-email': 'agentb@example.test' }
    },
    agentBRes
  );
  assert.equal(agentBRes.statusCode, 200);
  assert.equal(agentBRes.body.fromCache, false);
  assert.equal(agentBRes.body.viewerEmail, 'agentb@example.test');
});

test('fixture scenarios cover empty, timeout, MCP error, live MLS policy gate, and secret redaction', async () => {
  const user = { id: 'agent-1', email: 'agent1@example.test', role: 'agent' };
  const fixtureEnv = { FLEXMLS_MCP_ENABLED: 'true', FLEXMLS_MCP_MODE: 'fixture' };

  const emptyRes = await fetchFlexmlsActiveListingsForMember({
    env: fixtureEnv,
    authenticatedUser: user,
    fixtureScenario: 'empty'
  });
  assert.deepEqual(emptyRes.listings, []);

  await assert.rejects(
    () =>
      fetchFlexmlsActiveListingsForMember({
        env: fixtureEnv,
        authenticatedUser: user,
        fixtureScenario: 'timeout'
      }),
    (err) => err.statusCode === 504 && /timed out/i.test(err.message)
  );

  await assert.rejects(
    () =>
      fetchFlexmlsActiveListingsForMember({
        env: fixtureEnv,
        authenticatedUser: user,
        fixtureScenario: 'mcp_error'
      }),
    /unavailable/i
  );

  // Live mode stays gated off when FLEXMLS_MLS_DISPLAY_APPROVED is false
  let liveNetworkCalled = false;
  const gatedLive = await fetchFlexmlsActiveListingsForMember({
    env: {
      FLEXMLS_MCP_ENABLED: 'true',
      FLEXMLS_MCP_MODE: 'live',
      FLEXMLS_MLS_DISPLAY_APPROVED: 'false'
    },
    authenticatedUser: user,
    fetchImpl: async () => {
      liveNetworkCalled = true;
      throw new Error('Should not invoke live MCP');
    }
  });
  assert.equal(gatedLive.enabled, false);
  assert.equal(gatedLive.mode, 'blocked_mls_policy');
  assert.equal(gatedLive.authRequired, true);
  assert.equal(liveNetworkCalled, false);

  // Redaction check
  const dirty =
    'Failed with Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 and key fka_12345ABCDE and client_secret="topsecret"';
  const scrubbed = redactSensitiveText(dirty);
  assert.ok(!scrubbed.includes('eyJhbGciOi'));
  assert.ok(!scrubbed.includes('fka_12345ABCDE'));
  assert.ok(!scrubbed.includes('topsecret'));
});

test('client bundle hygiene: no VITE_FLEXMLS secrets or FlexMLS tokens appear in source files', () => {
  const dirsToScan = ['src', 'api'];
  const forbidden = /VITE_FLEXMLS|FLEXMLS_ACCESS_TOKEN|FLEXMLS_API_KEY/;

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        assert.equal(
          forbidden.test(content),
          false,
          `Found forbidden client-exposed FlexMLS variable in ${full}`
        );
      }
    }
  }

  for (const d of dirsToScan) {
    walk(path.resolve(process.cwd(), d));
  }
});

test('end-to-end OAuth 2.1 PKCE + Dynamic Client Registration + Streamable HTTP SSE + cross-user cookie guard', async () => {
  const testEnv = {
    FLEXMLS_MCP_ENABLED: 'true',
    FLEXMLS_MCP_MODE: 'live',
    FLEXMLS_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  };
  const cache = createPerUserListingCache({ ttlSeconds: 3600 });

  const brianUser = { id: 'user-brian', email: 'brian@brianburds.com', role: 'admin' };
  const otherAgent = { id: 'user-agent2', email: 'agent2@brianburds.com', role: 'agent' };
  let activeCaller = brianUser;

  let mcpSessionHeaderEchoed = false;

  const mockFetch = async (url, init = {}) => {
    const urlStr = String(url);

    // 1. Dynamic Client Registration
    if (urlStr === 'https://mcp.flexmls.com/oauth2/register') {
      const regBody = JSON.parse(init.body);
      assert.equal(regBody.token_endpoint_auth_method, 'none');
      assert.deepEqual(regBody.redirect_uris, ['http://localhost:5173/api/flexmls/oauth/callback']);
      return {
        ok: true,
        status: 201,
        async json() {
          return { client_id: 'dcr-client-9001' };
        }
      };
    }

    // 2. OAuth Token Exchange
    if (urlStr === 'https://mcp.flexmls.com/oauth2/token') {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('client_id'), 'dcr-client-9001');
      assert.ok(form.get('code_verifier'));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'mock-member-oauth-token-brian',
            refresh_token: 'mock-member-refresh-token-brian',
            expires_in: 3600
          };
        }
      };
    }

    // 3. Streamable HTTP MCP Endpoint (SSE responses + Mcp-Session-Id)
    if (urlStr === 'https://mcp.flexmls.com/mcp') {
      assert.equal(init.headers.Authorization, 'Bearer mock-member-oauth-token-brian');
      const rpc = JSON.parse(init.body);

      if (rpc.method === 'initialize') {
        return {
          ok: true,
          status: 200,
          headers: {
            get(k) {
              const lower = k.toLowerCase();
              if (lower === 'content-type') return 'application/json';
              if (lower === 'mcp-session-id') return 'flex-mcp-sess-42';
              return null;
            }
          },
          async json() {
            return { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } };
          }
        };
      }

      if (init.headers['Mcp-Session-Id'] === 'flex-mcp-sess-42') {
        mcpSessionHeaderEchoed = true;
      }

      if (rpc.method === 'notifications/initialized') {
        return { ok: true, status: 202, headers: { get: () => null } };
      }

      if (rpc.method === 'tools/list') {
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: 'get_my_listings',
                    description: 'Fetch authenticated Flexmls member active listings',
                    inputSchema: { properties: { status: { type: 'string' } } }
                  }
                ]
              }
            };
          }
        };
      }

      if (rpc.method === 'tools/call' && rpc.params.name === 'get_my_listings') {
        // Respond using text/event-stream SSE framing to verify SSE parser!
        const ssePayload = {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            structuredContent: {
              source_mls: 'GEPAR FlexMLS',
              listings: [
                {
                  ListingKey: 'GEPAR-2026-1',
                  ListingId: '954888',
                  StandardStatus: 'Active',
                  PropertySubType: 'Single Family Residence',
                  ListPrice: 425000,
                  BedroomsTotal: 4,
                  BathroomsFull: 3,
                  BuildingAreaTotal: 2510,
                  UnparsedAddress: '6100 Westside View Dr, El Paso, TX 79912',
                  ListAgentFullName: 'Brian Burds',
                  ListOfficeName: 'eXp Realty LLC',
                  Photos: [
                    {
                      Order: 1,
                      Primary: true,
                      Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/p1.jpg',
                      Caption: 'Front Exterior'
                    },
                    {
                      Order: 2,
                      Primary: false,
                      Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/p2.jpg',
                      Caption: 'Kitchen'
                    }
                  ]
                }
              ]
            }
          }
        };
        return {
          ok: true,
          status: 200,
          headers: {
            get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null)
          },
          async text() {
            return `event: message\ndata: ${JSON.stringify(ssePayload)}\n\n`;
          }
        };
      }
    }

    throw new Error(`Unexpected mock fetch URL: ${urlStr}`);
  };

  // Step 1: Brian initiates OAuth PKCE start
  const startHandler = createFlexmlsOAuthStartHandler({
    env: testEnv,
    verifyCallerFn: async () => activeCaller,
    fetchImpl: mockFetch
  });

  const startRes = createMockRes();
  await startHandler(
    {
      method: 'POST',
      headers: { host: 'localhost:5173', 'x-client-user-email': 'brian@brianburds.com' },
      body: { returnPath: '/open-houses' }
    },
    startRes
  );

  assert.equal(startRes.statusCode, 200);
  const authUrl = new URL(startRes.body.authorizeUrl);
  assert.equal(authUrl.origin + authUrl.pathname, 'https://mcp.flexmls.com/oauth2/authorize');
  assert.equal(authUrl.searchParams.get('client_id'), 'dcr-client-9001');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  const oauthState = authUrl.searchParams.get('state');
  const pkceCookieHeader = setCookiesToCookieHeader(startRes.getHeader('Set-Cookie'));
  assert.ok(pkceCookieHeader.includes('flexmls_pkce.0='));

  // Step 2: OAuth Callback exchanges code and sets encrypted HttpOnly session cookie
  const callbackHandler = createFlexmlsOAuthCallbackHandler({
    env: testEnv,
    fetchImpl: mockFetch
  });
  const cbRes = createMockRes();
  await callbackHandler(
    {
      method: 'GET',
      url: `/api/flexmls/oauth/callback?code=authcode-xyz&state=${encodeURIComponent(oauthState)}`,
      headers: { host: 'localhost:5173', cookie: pkceCookieHeader }
    },
    cbRes
  );

  assert.equal(cbRes.statusCode, 302);
  assert.equal(cbRes.getHeader('Location'), 'http://localhost:5173/open-houses?flexmls=connected');
  const sessionCookieHeader = setCookiesToCookieHeader(cbRes.getHeader('Set-Cookie'));
  assert.ok(sessionCookieHeader.includes('flexmls_sess.0='));
  assert.ok(!sessionCookieHeader.includes('mock-member-oauth-token-brian')); // Encrypted!

  // Step 3: Brian fetches live listings using his encrypted cookie
  const listingsHandler = createFlexmlsListingsHandler({
    env: testEnv,
    verifyCallerFn: async () => activeCaller,
    cache,
    fetchImpl: mockFetch
  });

  const brianListingsRes = createMockRes();
  await listingsHandler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: {
        cookie: sessionCookieHeader,
        'x-client-user-email': 'brian@brianburds.com'
      }
    },
    brianListingsRes
  );

  assert.equal(brianListingsRes.statusCode, 200);
  assert.equal(brianListingsRes.body.connected, true);
  assert.equal(mcpSessionHeaderEchoed, true);
  assert.equal(brianListingsRes.body.listings.length, 1);
  assert.equal(brianListingsRes.body.listings[0].mls_number, '954888');
  assert.equal(brianListingsRes.body.listings[0].photos.length, 2);
  assert.equal(
    brianListingsRes.body.listings[0].cover_image,
    'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/p1.jpg'
  );

  // Step 4: CRITICAL — Different logged-in agent CANNOT read Brian's FlexMLS session even with the same cookie!
  activeCaller = otherAgent;
  const otherAgentRes = createMockRes();
  await listingsHandler(
    {
      method: 'GET',
      url: '/api/flexmls/listings',
      headers: {
        cookie: sessionCookieHeader,
        'x-client-user-email': 'agent2@brianburds.com'
      }
    },
    otherAgentRes
  );
  assert.equal(otherAgentRes.statusCode, 200);
  assert.equal(otherAgentRes.body.connected, false);
  assert.equal(otherAgentRes.body.authRequired, true);
  assert.deepEqual(otherAgentRes.body.listings, []);

  // Step 5: Disconnect clears session cookie and cache
  activeCaller = brianUser;
  const disconnectHandler = createFlexmlsOAuthDisconnectHandler({
    env: testEnv,
    verifyCallerFn: async () => activeCaller,
    cache
  });
  const discRes = createMockRes();
  await disconnectHandler({ method: 'POST', headers: { cookie: sessionCookieHeader } }, discRes);
  assert.equal(discRes.statusCode, 200);
  assert.equal(discRes.body.disconnected, true);
});

test('Open House reconciliation detects matches, missing MLS entries, time mismatches, and cancelled/untracked MLS open houses', () => {
  const teamListings = [
    {
      id: 'fub-flexmls-1',
      sisu_listing_id: 'MLS-953519',
      mls_number: '953519',
      address: '5316 Nome Ave, El Paso, TX 79924',
      status: 'active',
      is_open_house_enabled: true
    },
    {
      id: 'fub-flexmls-2',
      sisu_listing_id: 'MLS-954217',
      mls_number: '954217',
      address: '441 Cactus Bloom Ct, Horizon City, TX 79928',
      status: 'active',
      is_open_house_enabled: true
    },
    {
      id: 'fub-flexmls-3',
      sisu_listing_id: 'MLS-951669',
      mls_number: '951669',
      address: '5712 Pebble Beach Dr, El Paso, TX 79912',
      status: 'active',
      is_open_house_enabled: true
    },
    {
      id: 'fub-flexmls-4',
      sisu_listing_id: 'MLS-952598',
      mls_number: '952598',
      address: '1412 Harlan Point Place, El Paso, TX 79928',
      status: 'active',
      is_open_house_enabled: true
    }
  ];

  const mlsOpenHouses = extractOpenHousesFromMcpResponse({
    jsonrpc: '2.0',
    id: 'oh-1',
    result: {
      structuredContent: {
        open_houses: [
          // Exact match with booking-1
          {
            OpenHouseKey: 'MLS-OH-1',
            ListingId: '953519',
            OpenHouseDate: '2026-12-19',
            OpenHouseStartTime: '1:00 PM',
            OpenHouseEndTime: '3:00 PM',
            OpenHouseStatus: 'Active'
          },
          // Time mismatch against booking-2 (Syndicate has 13:00-15:00, MLS has 12:00-14:00)
          {
            OpenHouseKey: 'MLS-OH-2',
            ListingId: '954217',
            OpenHouseDate: '2026-12-19',
            OpenHouseStartTime: '12:00 PM',
            OpenHouseEndTime: '2:00 PM',
            OpenHouseStatus: 'Active'
          },
          // Cancelled in Syndicate, still live on FlexMLS!
          {
            OpenHouseKey: 'MLS-OH-4',
            ListingId: '952598',
            OpenHouseDate: '2026-12-20',
            OpenHouseStartTime: '14:00',
            OpenHouseEndTime: '16:00',
            OpenHouseStatus: 'Active'
          }
        ]
      }
    }
  });

  const syndicateBookings = [
    {
      id: 'booking-1',
      listing_id: 'fub-flexmls-1',
      listing_address: '5316 Nome Ave, El Paso, TX 79924',
      agent_name: 'Joseph Ortiz',
      date: '2026-12-19',
      start_time: '13:00',
      end_time: '15:00',
      status: 'approved'
    },
    {
      id: 'booking-2',
      listing_id: 'fub-flexmls-2',
      listing_address: '441 Cactus Bloom Ct, Horizon City, TX 79928',
      agent_name: 'Billy Lopez',
      date: '2026-12-19',
      start_time: '13:00',
      end_time: '15:00',
      status: 'approved'
    },
    {
      id: 'booking-3',
      listing_id: 'fub-flexmls-3',
      listing_address: '5712 Pebble Beach Dr, El Paso, TX 79912',
      agent_name: 'Lucy Elizondo',
      date: '2026-12-20',
      start_time: '13:00',
      end_time: '15:00',
      status: 'approved'
    },
    {
      id: 'booking-4',
      listing_id: 'fub-flexmls-4',
      listing_address: '1412 Harlan Point Place, El Paso, TX 79928',
      agent_name: 'Cassandra Urrutia',
      date: '2026-12-20',
      start_time: '14:00',
      end_time: '16:00',
      status: 'cancelled'
    }
  ];

  const report = reconcileOpenHousesWithMls({
    bookings: syndicateBookings,
    mlsOpenHouses,
    listings: teamListings,
    referenceDateYmd: '2026-12-15',
    isMlsConnected: true
  });

  assert.equal(report.connected, true);
  assert.deepEqual(report.verifiedBookingIds, ['booking-1']);
  assert.equal(report.contradictions.length, 3);

  const types = report.contradictions.map((c) => c.type).sort();
  assert.deepEqual(types, ['cancelled_still_on_mls', 'missing_on_mls', 'time_mismatch']);
});

test('photo hydration parses MCP content[].text Spark envelopes, extensionless -o URLs, and 26-digit Spark listing_key IDs', async () => {
  // 1. Direct extractPhotosFromMcpResponse on stringified JSON inside content[].text
  const contentTextPhotos = extractPhotosFromMcpResponse({
    jsonrpc: '2.0',
    id: 'ph-1',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            D: {
              Results: [
                {
                  Id: 'p2',
                  Order: 2,
                  Primary: false,
                  Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/202604120002-o',
                  Caption: 'Living Room'
                },
                {
                  Id: 'p1',
                  Order: 1,
                  Primary: true,
                  Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/202604120001-o',
                  Caption: 'Front View'
                }
              ]
            }
          })
        }
      ]
    }
  });
  assert.equal(contentTextPhotos.length, 2);
  assert.equal(
    contentTextPhotos[0].url,
    'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/202604120001-o'
  );
  assert.equal(contentTextPhotos[0].caption, 'Front View');

  // 2. Object-valued PrimaryPhoto on listing summary
  const singleObjPhotoListing = mapFlexmlsListing({
    ListingId: '955001',
    ListingKey: '20260412183402849201000000',
    UnparsedAddress: '100 Main St, El Paso, TX 79901',
    ListPrice: 310000,
    PrimaryPhoto: {
      Uri1280: 'https://cdn.resize.sparkplatform.com/ep/1280x1024/true/202604129999-o'
    }
  });
  assert.equal(singleObjPhotoListing.has_mls_photos, true);
  assert.equal(
    singleObjPhotoListing.cover_image,
    'https://cdn.resize.sparkplatform.com/ep/1280x1024/true/202604129999-o'
  );

  // 3. End-to-end live session hydrating omitted photos via get_listing_photos(listing_id = 26-digit Spark ID)
  let photoToolListingIdArg = null;
  const mockLiveFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === 'initialize') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } };
        }
      };
    }
    if (rpc.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers: { get: () => null } };
    }
    if (rpc.method === 'tools/list') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'search_listings',
                  inputSchema: { properties: { status: { type: 'string' } } }
                },
                {
                  name: 'get_listing_photos',
                  inputSchema: {
                    properties: { listing_id: { type: 'string' } },
                    required: ['listing_id']
                  }
                }
              ]
            }
          };
        }
      };
    }
    if (rpc.method === 'tools/call' && rpc.params.name === 'search_listings') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    D: {
                      Results: [
                        {
                          Id: '20260412183402849201000000',
                          StandardFields: {
                            ListingKey: '20260412183402849201000000',
                            ListingId: '953519',
                            StandardStatus: 'Active',
                            ListPrice: 235000,
                            UnparsedAddress: '5316 Nome Ave, El Paso, TX 79924'
                            // No Photos array included in search summary!
                          }
                        }
                      ]
                    }
                  })
                }
              ]
            }
          };
        }
      };
    }
    if (rpc.method === 'tools/call' && rpc.params.name === 'get_listing_photos') {
      photoToolListingIdArg = rpc.params.arguments.listing_id;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify([
                    {
                      Order: 1,
                      Primary: true,
                      Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/nome-01-o'
                    },
                    {
                      Order: 2,
                      Primary: false,
                      Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/nome-02-o'
                    }
                  ])
                }
              ]
            }
          };
        }
      };
    }
    throw new Error(`Unexpected RPC: ${rpc.method}`);
  };

  const liveRes = await fetchFlexmlsActiveListingsForMember({
    env: { FLEXMLS_MCP_ENABLED: 'true', FLEXMLS_MCP_MODE: 'live' },
    authenticatedUser: { id: 'u1', email: 'brian@brianburds.com', role: 'admin' },
    memberAccessToken: 'mock-live-token',
    fubDealsOverride: [],
    fetchImpl: mockLiveFetch
  });

  assert.equal(photoToolListingIdArg, '20260412183402849201000000');
  assert.equal(liveRes.listings.length, 1);
  assert.equal(liveRes.listings[0].has_mls_photos, true);
  assert.equal(liveRes.listings[0].photos.length, 2);
  assert.equal(
    liveRes.listings[0].cover_image,
    'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/nome-01-o'
  );
});

test('Spark Public Open House shapes, multi-line Markdown, RESO UTC timestamps, and targeted per-booking hydration verify MLS #955625 without false positives', async () => {
  // 1. Exact Spark PascalCase OpenHouse nested inside listing StandardFields in content[].text (matches Flexmls UI: MLS #955625, 12/16/2026, 1:00 PM - 3:00 PM)
  const sparkOpenHouses = extractOpenHousesFromMcpResponse({
    jsonrpc: '2.0',
    id: 'oh-spark-955625',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            D: {
              Results: [
                {
                  Id: '20260412000095562500000000',
                  StandardFields: {
                    ListingId: '955625',
                    UnparsedAddress: '158 Gibbs Street, El Paso, TX 79907',
                    OpenHouses: [
                      {
                        Id: 'oh-gibbs-1',
                        Date: '12/16/2026',
                        StartTime: '1:00 PM',
                        EndTime: '3:00 PM',
                        Type: 'In-Person',
                        Comments: 'Open House at this beautiful home hosted by Stephen T'
                      }
                    ]
                  }
                }
              ]
            }
          })
        }
      ]
    }
  });

  assert.equal(sparkOpenHouses.length, 1);
  assert.equal(sparkOpenHouses[0].mls_number, '955625');
  assert.equal(sparkOpenHouses[0].date, '2026-12-16');
  assert.equal(sparkOpenHouses[0].start_time, '13:00');
  assert.equal(sparkOpenHouses[0].end_time, '15:00');

  // 2. Multi-line Markdown text Open House block + RESO UTC Z timestamp conversion to America/Denver (3:30 PM - 5:30 PM MST = 22:30Z - 00:30Z next UTC day)
  const markdownOpenHouses = extractOpenHousesFromMcpResponse({
    jsonrpc: '2.0',
    id: 'oh-md-1',
    result: {
      content: [
        {
          type: 'text',
          text: [
            '### Public Open House',
            'MLS Number: 953187',
            'Address: 1601 Tony Harper St, El Paso, TX 79928',
            'Public Open House Date: 12/17/2026',
            'Public Open House Time: 2:00 PM - 4:00 PM'
          ].join('\n')
        }
      ]
    }
  });
  assert.equal(markdownOpenHouses.length, 1);
  assert.equal(markdownOpenHouses[0].mls_number, '953187');
  assert.equal(markdownOpenHouses[0].date, '2026-12-17');
  assert.equal(markdownOpenHouses[0].start_time, '14:00');
  assert.equal(markdownOpenHouses[0].end_time, '16:00');

  const resoUtcOpenHouses = extractOpenHousesFromMcpResponse({
    jsonrpc: '2.0',
    id: 'oh-reso-utc',
    result: {
      structuredContent: {
        value: [
          {
            OpenHouseKey: 'oh-lolo-1',
            ListingId: '955257',
            OpenHouseStartTime: '2026-12-17T22:30:00Z',
            OpenHouseEndTime: '2026-12-18T00:30:00Z'
          }
        ]
      }
    }
  });
  assert.equal(resoUtcOpenHouses.length, 1);
  assert.equal(resoUtcOpenHouses[0].date, '2026-12-17');
  assert.equal(resoUtcOpenHouses[0].start_time, '15:30');
  assert.equal(resoUtcOpenHouses[0].end_time, '17:30');

  // 2b. Space-separated datetime strings & { start, end } objects
  const spaceDtOpenHouses = extractOpenHousesFromMcpResponse({
    jsonrpc: '2.0',
    id: 'oh-space-dt',
    result: {
      structuredContent: {
        open_houses: [
          {
            mls_number: '953201',
            start: '2026-12-17 13:00:00',
            end: '12/17/2026 3:00 PM'
          }
        ]
      }
    }
  });
  assert.equal(spaceDtOpenHouses.length, 1);
  assert.equal(spaceDtOpenHouses[0].date, '2026-12-17');
  assert.equal(spaceDtOpenHouses[0].start_time, '13:00');
  assert.equal(spaceDtOpenHouses[0].end_time, '15:00');

  // 3. End-to-end live session: broad search_open_houses misses 955625 (pagination/other city),
  // so Step 5b runs targeted per-booking lookup by mls_number/listing_id and Step 5c hydrates detail open houses for 955257!
  const calledOhArgs = [];
  const mockSessionFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === 'initialize') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } };
        }
      };
    }
    if (rpc.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers: { get: () => null } };
    }
    if (rpc.method === 'tools/list') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'search_listings',
                  inputSchema: {
                    properties: {
                      status: { type: 'string' },
                      mls_number: { type: 'string' },
                      limit: { type: 'integer', maximum: 25 }
                    }
                  }
                },
                {
                  name: 'get_listing_details',
                  inputSchema: {
                    properties: {
                      listing_id: { type: 'string' },
                      _expand: { type: 'string' }
                    },
                    required: ['listing_id']
                  }
                },
                {
                  name: 'search_open_houses',
                  description: 'Search upcoming public open houses in Flexmls',
                  inputSchema: {
                    properties: {
                      mls_number: { type: 'string' },
                      start_date: { type: 'string' },
                      limit: { type: 'integer', maximum: 50 }
                    }
                  }
                }
              ]
            }
          };
        }
      };
    }
    if (rpc.method === 'tools/call' && rpc.params.name === 'search_listings') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    D: {
                      Results: [
                        {
                          Id: '20260412000095562500000000',
                          StandardFields: {
                            ListingKey: '20260412000095562500000000',
                            ListingId: '955625',
                            StandardStatus: 'Active',
                            ListPrice: 245000,
                            UnparsedAddress: '158 Gibbs Street, El Paso, TX 79907',
                            Photos: [
                              {
                                Order: 1,
                                Primary: true,
                                Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/gibbs-1-o'
                              },
                              {
                                Order: 2,
                                Primary: false,
                                Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/gibbs-2-o'
                              }
                            ]
                          }
                        },
                        {
                          Id: '20260412000095525700000000',
                          StandardFields: {
                            ListingKey: '20260412000095525700000000',
                            ListingId: '955257',
                            StandardStatus: 'Active',
                            ListPrice: 389000,
                            UnparsedAddress: '4624 Lolo Caldera Way, El Paso, TX 79938',
                            Photos: [
                              {
                                Order: 1,
                                Primary: true,
                                Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/lolo-1-o'
                              },
                              {
                                Order: 2,
                                Primary: false,
                                Uri1600: 'https://cdn.resize.sparkplatform.com/ep/1600x1200/true/lolo-2-o'
                              }
                            ]
                          }
                        }
                      ]
                    }
                  })
                }
              ]
            }
          };
        }
      };
    }
    if (rpc.method === 'tools/call' && rpc.params.name === 'search_open_houses') {
      calledOhArgs.push(rpc.params.arguments);
      const mlsFilter = rpc.params.arguments?.mls_number;
      const results =
        mlsFilter === '955625'
          ? [
              {
                Id: 'oh-955625',
                Date: '12/16/2026',
                StartTime: '1:00 PM',
                EndTime: '3:00 PM',
                Comments: 'Open House at this beautiful home hosted by Stephen T'
              }
            ]
          : []; // Broad unfiltered call returns 0 matching team open houses
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text: JSON.stringify({ D: { Results: results } }) }] }
          };
        }
      };
    }
    if (rpc.method === 'tools/call' && rpc.params.name === 'get_listing_details') {
      const lid = rpc.params.arguments?.listing_id;
      if (lid === '20260412000095525700000000' || lid === '955257') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      D: {
                        Results: [
                          {
                            Id: '20260412000095525700000000',
                            StandardFields: {
                              ListingKey: '20260412000095525700000000',
                              ListingId: '955257',
                              StandardStatus: 'Active',
                              ListPrice: 389000,
                              UnparsedAddress: '4624 Lolo Caldera Way, El Paso, TX 79938',
                              PublicOpenHouses: [
                                {
                                  Id: 'oh-955257',
                                  PublicOpenHouseDate: '12/17/2026',
                                  PublicOpenHouseTime: '3:30 PM - 5:30 PM'
                                }
                              ]
                            }
                          }
                        ]
                      }
                    })
                  }
                ]
              }
            };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: '{}' }] } };
        }
      };
    }
    throw new Error(`Unexpected RPC: ${rpc.method}`);
  };

  const upcomingApprovedBookings = [
    {
      id: 'book-gibbs',
      listing_id: 'fub-sisu-gibbs',
      listing_address: '158 Gibbs Street El Paso, TX 79907',
      agent_name: 'Stephen Tibbs',
      date: '2026-12-16',
      start_time: '13:00',
      end_time: '15:00',
      status: 'approved'
    },
    {
      id: 'book-lolo',
      listing_id: 'fub-sisu-lolo',
      listing_address: '4624 Lolo Caldera Way, El Paso, TX 79938',
      agent_name: 'Jesus Alejandro Vega',
      date: '2026-12-17',
      start_time: '15:30',
      end_time: '17:30',
      status: 'approved'
    }
  ];

  const livePayload = await fetchFlexmlsActiveListingsForMember({
    env: { FLEXMLS_MCP_ENABLED: 'true', FLEXMLS_MCP_MODE: 'live' },
    authenticatedUser: { id: 'u1', email: 'brian@brianburds.com', role: 'admin' },
    memberAccessToken: 'mock-live-token',
    fubDealsOverride: [],
    bookingsOverride: upcomingApprovedBookings,
    bookedMlsNumbers: ['955625', '955257'],
    fetchImpl: mockSessionFetch
  });

  // Broad limit uses Spark-safe <=25 cap, and targeted mls_number lookup executed without extra date/address filters
  assert.ok(calledOhArgs.some((a) => a.limit === 25 && !a.mls_number));
  assert.ok(calledOhArgs.some((a) => a.mls_number === '955625' && !a.start_date));
  assert.equal(livePayload.openHouses.length, 2);
  assert.equal(livePayload.openHouseSyncMeta.toolSchemas.length, 3);
  assert.ok(livePayload.openHouseSyncMeta.openHouseTraces.length > 0);

  const reconciliation = reconcileOpenHousesWithMls({
    bookings: upcomingApprovedBookings,
    mlsOpenHouses: livePayload.openHouses,
    listings: livePayload.listings,
    referenceDateYmd: '2026-12-16',
    isMlsConnected: true
  });

  assert.equal(reconciliation.contradictions.length, 0);
  assert.deepEqual(reconciliation.verifiedBookingIds, ['book-gibbs', 'book-lolo']);
});

test('Exact production FlexMLS MCP tool suite: enforces _limit<=25, skips Metadata/ShowPhoto/CreateSharedLink, resolves Spark listing_keys, and verifies 4624 Lolo Caldera Way & 5304 Cornell Ave via ListingsListOpenHouses', async () => {
  const invokedTools = [];

  const mockRealFlexmlsFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === 'initialize') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } };
        }
      };
    }
    if (rpc.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers: { get: () => null } };
    }
    if (rpc.method === 'tools/list') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'MarketStatisticsAbsorption',
                  inputSchema: { properties: { Options: { type: 'string' } } }
                },
                {
                  name: 'ListingMetadataOpenHousesAdditinalInfo',
                  inputSchema: { properties: {} }
                },
                {
                  name: 'ListingsListingSearch',
                  inputSchema: {
                    properties: {
                      property_type_codes: { type: 'array' },
                      status_values: { type: 'array' },
                      _orderby: { type: 'string' },
                      _limit: { type: 'integer' },
                      _page: { type: 'integer' },
                      _filter: { type: 'string' },
                      _select: { type: 'string' }
                    }
                  }
                },
                {
                  name: 'ListingsListOpenHouses',
                  inputSchema: {
                    properties: { listing_key: { type: 'string' } },
                    required: ['listing_key']
                  }
                },
                {
                  name: 'ListingsListPhotos',
                  inputSchema: {
                    properties: { listing_key: { type: 'string' } },
                    required: ['listing_key']
                  }
                },
                {
                  name: 'ListingsMyListings',
                  inputSchema: {
                    properties: {
                      _orderby: { type: 'string' },
                      _limit: { type: 'integer' },
                      _page: { type: 'integer' },
                      _filter: { type: 'string' },
                      _select: { type: 'string' }
                    }
                  }
                },
                {
                  name: 'ListingsShowPhoto',
                  inputSchema: {
                    properties: { listing_key: { type: 'string' }, photo_id: { type: 'string' } },
                    required: ['listing_key', 'photo_id']
                  }
                },
                {
                  name: 'ListingsCreateSharedLink',
                  inputSchema: {
                    properties: { listing_ids: { type: 'array' }, type: { type: 'string' } }
                  }
                }
              ]
            }
          };
        }
      };
    }

    if (rpc.method === 'tools/call') {
      const { name, arguments: args } = rpc.params;
      invokedTools.push({ name, args });

      // Enforce real FlexMLS server constraint: _limit must be between 0 and 25!
      if ((name === 'ListingsListingSearch' || name === 'ListingsMyListings') && args._limit > 25) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Error: _limit must be an integer between 0 and 25' }]
              }
            };
          }
        };
      }

      if (name === 'ListingsMyListings') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return { jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { results: [] } } };
          }
        };
      }

      if (name === 'ListingsListingSearch') {
        const f = String(args._filter || '');
        const sel = String(args._select || '');
        const includeKey = sel.includes('ListingKey');
        const matchedResults = [];
        if (f.includes("'955257'")) {
          // Simulate default _select omitting ListingKey until _select='ListingKey,ListingId' is requested
          matchedResults.push({
            StandardFields: {
              ...(includeKey ? { ListingKey: '20260501000095525700000000' } : { ListingKey: '********' }),
              ListingId: '955257',
              MlsStatus: 'Active',
              ListPrice: 210000,
              UnparsedAddress: '4624 Lolo Caldera Way, El Paso, TX 79938'
            }
          });
        }
        if (f.includes("StreetNumber Eq '5304'") && f.includes("StreetName Eq 'Cornell'")) {
          matchedResults.push({
            ResourceUri: '/v1/listings/20260501000095600000000000',
            StandardFields: {
              ListingId: '956000',
              MlsStatus: 'Active',
              ListPrice: 265000,
              UnparsedAddress: '5304 Cornell Ave, El Paso, TX 79924'
            }
          });
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: { structuredContent: { results: matchedResults } }
            };
          }
        };
      }

      if (name === 'ListingsListPhotos') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                structuredContent: {
                  results: [
                    {
                      Order: 1,
                      Primary: true,
                      Uri1600: `https://cdn.resize.sparkplatform.com/ep/1600x1200/true/${args.listing_key}-1-o`
                    }
                  ]
                }
              }
            };
          }
        };
      }

      if (name === 'ListingsListOpenHouses') {
        if (!/^\d{26}$/.test(String(args.listing_key || ''))) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() {
              return {
                jsonrpc: '2.0',
                id: rpc.id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: `Error: ${args.listing_key} is not in the proper format` }]
                }
              };
            }
          };
        }
        const ohByKey = {
          '20260501000095525700000000': [
            {
              Id: 'oh-lolo-upcoming',
              Date: '12/17/2026',
              StartTime: '03:30 PM',
              EndTime: '05:30 PM',
              Comments: 'Open House at this beautiful home hosted by Jesus V.'
            },
            {
              Id: 'oh-lolo-past',
              Date: '12/13/2026',
              StartTime: '02:00 PM',
              EndTime: '04:00 PM',
              Comments: 'Open House at this beautiful home hosted by Kijana'
            }
          ],
          '20260501000095600000000000': []
        };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() {
            return {
              jsonrpc: '2.0',
              id: rpc.id,
              result: { structuredContent: { results: ohByKey[args.listing_key] || [] } }
            };
          }
        };
      }
    }
    throw new Error(`Unexpected RPC: ${rpc.method}`);
  };

  const bookings = [
    {
      id: 'book-lolo-1217',
      listing_id: 'fub-sisu-1',
      listing_address: '4624 Lolo Caldera Way, El Paso, TX 79938',
      agent_name: 'Jesus Alejandro Vega',
      date: '2026-12-17',
      start_time: '15:30',
      end_time: '17:30',
      status: 'approved'
    },
    {
      id: 'book-cornell-1217',
      listing_id: 'fub-sisu-2',
      listing_address: '5304 Cornell Ave, El Paso, TX 79924',
      agent_name: 'Syndicate Host',
      date: '2026-12-17',
      start_time: '13:00',
      end_time: '15:00',
      status: 'approved'
    }
  ];

  const res = await fetchFlexmlsActiveListingsForMember({
    env: { FLEXMLS_MCP_ENABLED: 'true', FLEXMLS_MCP_MODE: 'live' },
    authenticatedUser: { id: 'u1', email: 'brian@brianburds.com', role: 'admin' },
    memberAccessToken: 'mock-live-token',
    fubDealsOverride: [],
    bookingsOverride: bookings,
    bookedMlsNumbers: ['955257'],
    fetchImpl: mockRealFlexmlsFetch
  });

  // Never called metadata, single-photo, or mutating CreateSharedLink tools
  assert.ok(!invokedTools.some((c) => c.name === 'ListingMetadataOpenHousesAdditinalInfo'));
  assert.ok(!invokedTools.some((c) => c.name === 'ListingsShowPhoto'));
  assert.ok(!invokedTools.some((c) => c.name === 'ListingsCreateSharedLink'));
  assert.ok(!res.openHouseSyncMeta.discoveredTools.includes('ListingsCreateSharedLink'));

  // Called ListingsListOpenHouses with 26-digit Spark listing_key
  assert.ok(
    invokedTools.some(
      (c) =>
        c.name === 'ListingsListOpenHouses' &&
        c.args.listing_key === '20260501000095525700000000'
    )
  );

  // Reconcile on 2026-12-17: 4624 Lolo Caldera Way is VERIFIED, 5304 Cornell Ave is accurately flagged MISSING ON FLEXMLS (with resolved MLS #956000!)
  const rec = reconcileOpenHousesWithMls({
    bookings,
    mlsOpenHouses: res.openHouses,
    listings: res.listings,
    referenceDateYmd: '2026-12-17',
    isMlsConnected: true
  });

  assert.deepEqual(rec.verifiedBookingIds, ['book-lolo-1217']);
  assert.equal(rec.contradictions.length, 1);
  assert.equal(rec.contradictions[0].booking.id, 'book-cornell-1217');
  assert.equal(rec.contradictions[0].mls_number, '956000');
});

test('Member with MCP Server toggle OFF in Flexmls AI Settings (tools/list returns 0 tools) sets mcpSetupRequired and suppresses false contradictions', async () => {
  const mockZeroToolsFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === 'initialize') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } };
        }
      };
    }
    if (rpc.method === 'notifications/initialized') {
      return { ok: true, status: 202, headers: { get: () => null } };
    }
    if (rpc.method === 'tools/list') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return { jsonrpc: '2.0', id: rpc.id, result: { tools: [] } };
        }
      };
    }
    throw new Error(`Should not invoke tools/call when 0 MCP tools discovered: ${rpc.method}`);
  };

  const res = await fetchFlexmlsActiveListingsForMember({
    env: { FLEXMLS_MCP_ENABLED: 'true', FLEXMLS_MCP_MODE: 'live' },
    authenticatedUser: { id: 'u2', email: 'lucy@brianburds.com', role: 'admin' },
    memberAccessToken: 'mock-lucy-token',
    fubDealsOverride: [],
    bookingsOverride: [
      {
        id: 'book-1',
        listing_id: 'fub-sisu-1',
        listing_address: '4624 Lolo Caldera Way, El Paso, TX 79938',
        agent_name: 'Jesus Alejandro Vega',
        date: '2026-12-17',
        start_time: '15:30',
        end_time: '17:30',
        status: 'approved'
      }
    ],
    bookedMlsNumbers: ['955257'],
    fetchImpl: mockZeroToolsFetch
  });

  assert.equal(res.connected, true);
  assert.equal(res.mcpSetupRequired, true);
  assert.equal(res.discoveredToolsCount, 0);
  assert.match(res.boundaryReason, /AI Settings/i);

  const rec = reconcileOpenHousesWithMls({
    bookings: [
      {
        id: 'book-1',
        listing_id: 'fub-sisu-1',
        listing_address: '4624 Lolo Caldera Way, El Paso, TX 79938',
        agent_name: 'Jesus Alejandro Vega',
        date: '2026-12-17',
        start_time: '15:30',
        end_time: '17:30',
        status: 'approved'
      }
    ],
    mlsOpenHouses: res.openHouses,
    listings: [],
    referenceDateYmd: '2026-12-17',
    isMlsConnected: Boolean(res.connected && !res.authRequired && !res.mcpSetupRequired)
  });

  assert.equal(rec.connected, false);
  assert.equal(rec.contradictions.length, 0);
});



