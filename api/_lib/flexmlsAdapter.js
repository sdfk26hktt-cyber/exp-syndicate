import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import {
  FALLBACK_LISTING_PLACEHOLDER_SVG,
  FAKE_FUB_ACTIVE_DEALS,
  buildFakeFlexmlsToolPayload
} from './flexmlsFixtures.js';
import {
  mapRawMlsOpenHouse,
  normalizeDateYmd
} from '../../src/utils/openHouseReconciliation.js';

export const OFFICIAL_FLEXMLS_MCP_ENDPOINT = 'https://mcp.flexmls.com/mcp';
export const DEFAULT_CACHE_TTL_SECONDS = 3600;

const ALLOWED_MCP_METHODS = new Set([
  'initialize',
  'notifications/initialized',
  'tools/list',
  'tools/call'
]);

const MUTATING_TOOL_PATTERN =
  /(?:^|[_-]|(?<=[a-z]))(create|update|delete|remove|insert|upsert|patch|put|post|write|send|approve|reject|cancel|modify|mutate|save|edit|publish|archive)(?:$|[_-]|(?=[A-Z]))/i;

const NON_DATA_METADATA_OR_STATS_TOOL_PATTERN =
  /(?:metadata|marketstatistics|market[_-]?stat|intranetdocs|flexmlshelp|\bhelp\b|\bdocs\b)/i;

/**
 * Scrub tokens, authorization headers, API keys, and secrets before logging or returning errors.
 */
export function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]')
    .replace(/\bfka_[A-Za-z0-9_]+\b/g, '[REDACTED_KEY]')
    .replace(
      /((?:access_token|refresh_token|client_secret|api_key|apikey|authorization|token)\s*[:=]\s*["']?)([^"'\s,&}]+)/gi,
      '$1[REDACTED]'
    );
}

/**
 * Evaluate server-only FlexMLS MCP configuration.
 * Disabled by default (FLEXMLS_MCP_ENABLED=false).
 * When FLEXMLS_MCP_ENABLED=true, defaults to 'live' per-member OAuth mode unless FLEXMLS_MCP_MODE=fixture.
 */
export function getFlexmlsRuntimeConfig(env = process.env) {
  const enabled = String(env.FLEXMLS_MCP_ENABLED || 'false').trim().toLowerCase() === 'true';
  const rawMode = String(env.FLEXMLS_MCP_MODE || '').trim().toLowerCase();

  // Per-member OAuth view is permitted by default once FLEXMLS_MCP_ENABLED=true unless explicitly set to 'false'
  const rawMlsApproved = env.FLEXMLS_MLS_DISPLAY_APPROVED;
  const mlsDisplayApproved =
    rawMlsApproved === undefined || rawMlsApproved === ''
      ? true
      : String(rawMlsApproved).trim().toLowerCase() === 'true';

  const ttlRaw = Number(env.FLEXMLS_CACHE_TTL_SECONDS);
  const cacheTtlSeconds =
    Number.isFinite(ttlRaw) && ttlRaw >= 0 ? ttlRaw : DEFAULT_CACHE_TTL_SECONDS;

  const endpointUrl = String(env.FLEXMLS_MCP_URL || OFFICIAL_FLEXMLS_MCP_ENDPOINT).trim();

  if (!enabled || rawMode === 'disabled') {
    return {
      enabled: false,
      mode: 'disabled',
      endpointUrl: OFFICIAL_FLEXMLS_MCP_ENDPOINT,
      mlsDisplayApproved: false,
      cacheTtlSeconds
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(endpointUrl);
  } catch {
    throw new Error('Invalid FLEXMLS_MCP_URL configuration.');
  }

  const allowCustomHost = String(env.FLEXMLS_ALLOW_TEST_ENDPOINT || 'false') === 'true';
  if (parsedUrl.protocol !== 'https:' || (!allowCustomHost && parsedUrl.hostname !== 'mcp.flexmls.com')) {
    throw new Error(
      'FLEXMLS_MCP_URL must use HTTPS on mcp.flexmls.com unless FLEXMLS_ALLOW_TEST_ENDPOINT is enabled in tests.'
    );
  }

  const mode = rawMode === 'fixture' ? 'fixture' : 'live';

  return {
    enabled: true,
    mode,
    endpointUrl: parsedUrl.toString(),
    mlsDisplayApproved,
    cacheTtlSeconds
  };
}

/**
 * Enforce strictly read-only MCP JSON-RPC calls.
 */
export function assertReadOnlyMcpCall(method, params = {}) {
  if (!ALLOWED_MCP_METHODS.has(method)) {
    throw new Error(`Blocked non-allowlisted MCP method: ${method}`);
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '').trim();
    if (!toolName) {
      throw new Error('MCP tools/call requires a tool name.');
    }
    if (MUTATING_TOOL_PATTERN.test(toolName)) {
      throw new Error(`Blocked mutating MCP tool "${toolName}" in read-only FlexMLS adapter.`);
    }
  }
}

export function parseWwwAuthenticateResourceMetadata(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const match = headerValue.match(/resource_metadata="([^"]+)"/i);
  return match ? match[1] : null;
}

/**
 * Inspect OAuth 2.1 / RFC 9728 discovery metadata for https://mcp.flexmls.com/mcp
 * without submitting credentials, accepting terms, or authorizing any account.
 */
export async function inspectFlexmlsAuthBoundary({
  endpointUrl = OFFICIAL_FLEXMLS_MCP_ENDPOINT,
  fetchImpl = fetch,
  timeoutMs = 8000
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const probeRes = await fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'auth-discovery-probe',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'exp-syndicate-discovery-check', version: '1.0.0' }
        }
      }),
      signal: controller.signal
    });

    if (probeRes.status !== 401 && probeRes.status !== 403) {
      return {
        requiresMemberOAuth: true,
        status: probeRes.status,
        summary: 'Unexpected non-401 response from MCP endpoint; keeping live integration gated.'
      };
    }

    const wwwAuth = probeRes.headers?.get?.('www-authenticate') || '';
    const origin = new URL(endpointUrl).origin;
    const resourceMetadataUrl =
      parseWwwAuthenticateResourceMetadata(wwwAuth) ||
      `${origin}/.well-known/oauth-protected-resource`;

    let protectedResource = null;
    let authServer = null;

    const prRes = await fetchImpl(resourceMetadataUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (prRes.ok) {
      protectedResource = await prRes.json();
    }

    const authIssuer = protectedResource?.authorization_servers?.[0] || origin;
    const asUrl = `${String(authIssuer).replace(/\/$/, '')}/.well-known/oauth-authorization-server`;
    const asRes = await fetchImpl(asUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (asRes.ok) {
      authServer = await asRes.json();
    }

    const supportsDynamicRegistration = Boolean(authServer?.registration_endpoint);
    const supportsPkceS256 = Array.isArray(authServer?.code_challenge_methods_supported)
      ? authServer.code_challenge_methods_supported.includes('S256')
      : false;

    return {
      requiresMemberOAuth: true,
      httpStatus: probeRes.status,
      resourceMetadataUrl,
      authorizationServer: authIssuer,
      authorizationEndpoint: authServer?.authorization_endpoint || null,
      tokenEndpoint: authServer?.token_endpoint || null,
      registrationEndpoint: authServer?.registration_endpoint || null,
      supportsDynamicRegistration,
      supportsPkceS256,
      requiresFbsOrMlsAppApproval: !supportsDynamicRegistration
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Per-user isolated TTL cache.
 * Guarantees MLS data fetched under Member A's token can never be read by Member B.
 */
export function createPerUserListingCache({ ttlSeconds = DEFAULT_CACHE_TTL_SECONDS } = {}) {
  const store = new Map();

  function buildKey(user, scope = 'default') {
    const userId = String(user?.id || '').trim();
    const userEmail = String(user?.email || '').trim().toLowerCase();
    if (!userId || !userEmail) {
      throw new Error('Authenticated user id and email are required for MLS cache isolation.');
    }
    return `${userId}::${userEmail}::${scope}`;
  }

  return {
    get(user, scope = 'default', now = Date.now()) {
      if (ttlSeconds <= 0) return null;
      const key = buildKey(user, scope);
      const entry = store.get(key);
      if (!entry) return null;

      if (now >= entry.expiresAt) {
        store.delete(key);
        return null;
      }

      if (
        entry.ownerId !== String(user.id).trim() ||
        entry.ownerEmail !== String(user.email).trim().toLowerCase()
      ) {
        return null;
      }

      return structuredClone(entry.payload);
    },

    set(user, payload, scope = 'default', now = Date.now()) {
      if (ttlSeconds <= 0) return;
      const key = buildKey(user, scope);
      store.set(key, {
        ownerId: String(user.id).trim(),
        ownerEmail: String(user.email).trim().toLowerCase(),
        expiresAt: now + ttlSeconds * 1000,
        payload: structuredClone(payload)
      });
    },

    clearForUser(user) {
      const prefix = `${String(user?.id || '').trim()}::${String(user?.email || '').trim().toLowerCase()}::`;
      for (const k of store.keys()) {
        if (k.startsWith(prefix)) store.delete(k);
      }
    },

    clearAll() {
      store.clear();
    },

    size() {
      return store.size;
    }
  };
}

export function normalizeStreetAddress(addr) {
  return String(addr || '')
    .toLowerCase()
    .replace(/[,.#]/g, ' ')
    .replace(/\b(street|st)\b/g, 'st')
    .replace(/\b(drive|dr)\b/g, 'dr')
    .replace(/\b(avenue|ave)\b/g, 'ave')
    .replace(/\b(lane|ln)\b/g, 'ln')
    .replace(/\b(court|ct)\b/g, 'ct')
    .replace(/\b(place|pl)\b/g, 'pl')
    .replace(/\b(road|rd)\b/g, 'rd')
    .replace(/\b(boulevard|blvd)\b/g, 'blvd')
    .replace(/\b(circle|cir)\b/g, 'cir')
    .replace(/\b(way|wy)\b/g, 'way')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatCurrency(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return 'Contact Team';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0
  }).format(num);
}

function normalizePhotoUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return null;
}

function normalizePropertyType(rawType, rawSubType) {
  const combined = `${rawSubType || ''} ${rawType || ''}`.trim();
  if (!combined) return 'Single Family';
  const lower = combined.toLowerCase();
  if (lower.includes('condo')) return 'Condo';
  if (lower.includes('townhouse') || lower.includes('townhome')) return 'Townhouse';
  if (lower.includes('land') || lower.includes('lot')) return 'Land';
  if (lower.includes('multi')) return 'Multi-Family';
  if (lower.includes('single family')) return 'Single Family';
  return rawSubType || rawType;
}

function formatLotSize(raw) {
  const acres = Number(raw.LotSizeAcres ?? raw.lot_size_acres ?? 0);
  const sqft = Number(raw.LotSizeSquareFeet ?? raw.lot_size_sqft ?? 0);
  if (Number.isFinite(acres) && acres > 0) {
    return `${acres.toLocaleString(undefined, { maximumFractionDigits: 2 })} acres`;
  }
  if (Number.isFinite(sqft) && sqft > 0) {
    return `${Math.round(sqft).toLocaleString()} sqft lot`;
  }
  if (raw.LotSizeDimensions || raw.lot_size) {
    return String(raw.LotSizeDimensions || raw.lot_size);
  }
  return null;
}

function normalizeFeatureList(val) {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof val === 'object') {
    return Object.keys(val)
      .filter((k) => Boolean(val[k]))
      .map((k) => k.trim());
  }
  if (typeof val === 'string') {
    return val
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function extractUrlFromPhotoCandidate(m) {
  if (!m) return null;
  if (typeof m === 'string') return normalizePhotoUrl(m);
  if (typeof m !== 'object') return null;

  return normalizePhotoUrl(
    m.Uri2048 ||
      m.Uri1600 ||
      m.Uri1280 ||
      m.Uri1024 ||
      m.UriLarge ||
      m.Uri800 ||
      m.Uri640 ||
      m.Uri300 ||
      m.UriThumb ||
      m.Uri ||
      m.uri ||
      m.MediaURL ||
      m.mediaUrl ||
      m.media_url ||
      m.ImageUrl ||
      m.image_url ||
      m.PhotoUrl ||
      m.photo_url ||
      m.URL ||
      m.Url ||
      m.url ||
      m.src ||
      m.href
  );
}

function findRawPhotoArray(input, depth = 0) {
  if (!input || depth > 4) return [];
  if (Array.isArray(input)) {
    const valid = input.filter((item) => Boolean(extractUrlFromPhotoCandidate(item)));
    if (valid.length > 0) return valid;
    for (const el of input) {
      const nested = findRawPhotoArray(el, depth + 1);
      if (nested.length > 0) return nested;
    }
    return [];
  }
  if (typeof input !== 'object') return [];

  const directCandidates = [
    input.Media,
    input.media,
    input.Photos,
    input.photos,
    input.Images,
    input.images,
    input.StandardFields?.Photos,
    input.StandardFields?.Media,
    input.D?.Results,
    input.results,
    input.Results,
    input.data
  ];

  for (const arr of directCandidates) {
    if (Array.isArray(arr) && arr.length > 0) {
      const found = findRawPhotoArray(arr, depth + 1);
      if (found.length > 0) return found;
    }
  }

  return [];
}

export function extractPhotosArrayFromRaw(fields = {}, fallbackLabel = 'Property') {
  const rawMedia = findRawPhotoArray(fields);

  const ordered = rawMedia
    .map((m, idx) => {
      const url = extractUrlFromPhotoCandidate(m);
      if (!url) return null;
      const caption =
        typeof m === 'object'
          ? String(
              m?.ShortDescription ||
                m?.Caption ||
                m?.caption ||
                m?.Name ||
                m?.LongDescription ||
                ''
            ).trim()
          : '';
      const order =
        typeof m === 'object' && Number.isFinite(Number(m?.Order ?? m?.order ?? m?.MediaOrder))
          ? Number(m?.Order ?? m?.order ?? m?.MediaOrder)
          : idx + 1;
      const isPrimary =
        typeof m === 'object' ? Boolean(m?.Primary || m?.isPrimary || idx === 0) : idx === 0;
      return {
        url,
        caption,
        alt: caption || `${fallbackLabel} - Photo ${idx + 1}`,
        order,
        isPrimary
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a.isPrimary && !b.isPrimary) return -1;
      if (!a.isPrimary && b.isPrimary) return 1;
      return a.order - b.order;
    });

  // Fallback to single PrimaryPhoto / primary_photo / Thumbnail object or URL string if Media array omitted
  if (ordered.length === 0 && fields && typeof fields === 'object' && !Array.isArray(fields)) {
    const singleCandidates = [
      fields.PrimaryPhoto,
      fields.primary_photo,
      fields.PrimaryPhotoUrl,
      fields.primary_photo_url,
      fields.PhotoUrl,
      fields.photo_url,
      fields.MainPhoto,
      fields.main_photo,
      fields.ImageUrl,
      fields.image_url,
      fields.ThumbnailUrl,
      fields.thumbnail_url,
      fields.Thumbnail,
      fields.thumbnail,
      fields.hero_image,
      fields.cover_image
    ];

    for (const candidate of singleCandidates) {
      const singleUrl = extractUrlFromPhotoCandidate(candidate);
      if (singleUrl) {
        ordered.push({
          url: singleUrl,
          caption: '',
          alt: `${fallbackLabel} - Primary Photo`,
          order: 1,
          isPrimary: true
        });
        break;
      }
    }
  }

  return ordered;
}

function cleanUnmaskedString(val) {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  if (!str || /^\*+$/.test(str)) return '';
  return str;
}

function extractSparkListingKey(raw = {}, fields = {}, mlsNumber = '') {
  const candidates = [
    raw?.ListingKey,
    raw?.listing_key,
    raw?.Id,
    raw?.id,
    fields?.ListingKey,
    fields?.listing_key,
    fields?.ListingKeyNumeric,
    fields?.spark_id,
    fields?.Key,
    fields?.key,
    fields?.Id,
    fields?.id,
    fields?._id
  ];

  for (const c of candidates) {
    const str = cleanUnmaskedString(c);
    if (!str || str === mlsNumber) continue;
    // Accept 20-30 digit Spark keys, UUIDs, or explicit test keys >= 8 chars
    if (/^(?:19|20)\d{18,28}$/.test(str) || str.length >= 8) {
      return str;
    }
  }

  const uriCandidates = [
    raw?.ResourceUri,
    raw?.resource_uri,
    raw?.uri,
    fields?.ResourceUri,
    fields?.resource_uri,
    fields?.uri
  ];
  for (const u of uriCandidates) {
    const m = String(u || '').match(/\/listings\/([0-9]{20,30}|[0-9a-f-]{32,36})\b/i);
    if (m && m[1] !== mlsNumber) return m[1];
  }

  // Deep scan all primitive values on raw and fields for a 26-digit Spark key (starts with 19 or 20)
  for (const container of [raw, fields]) {
    if (!container || typeof container !== 'object') continue;
    for (const val of Object.values(container)) {
      if (typeof val === 'string' || typeof val === 'number') {
        const s = String(val).trim();
        if (/^(?:19|20)\d{22,28}$/.test(s) && s !== mlsNumber) {
          return s;
        }
      }
    }
  }

  return '';
}

/**
 * Map a single FlexMLS / RESO StandardFields / Spark / MCP tool listing into the UI listing shape.
 */
export function mapFlexmlsListing(raw = {}, { mlsSource = '', disclaimer = '' } = {}) {
  const nested =
    (raw.StandardFields && typeof raw.StandardFields === 'object' ? raw.StandardFields : null) ||
    (raw.standard_fields && typeof raw.standard_fields === 'object' ? raw.standard_fields : null) ||
    (raw.fields && typeof raw.fields === 'object' ? raw.fields : null) ||
    (raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : null);
  const fields = nested ? { ...raw, ...nested } : raw;

  const mlsNumber =
    cleanUnmaskedString(fields.ListingId) ||
    cleanUnmaskedString(fields.MlsNumber) ||
    cleanUnmaskedString(fields.MLSNumber) ||
    cleanUnmaskedString(fields.mls_number) ||
    cleanUnmaskedString(fields.mls_id) ||
    cleanUnmaskedString(fields.listing_id) ||
    cleanUnmaskedString(fields.ListingNumber) ||
    '';

  const listingKey = extractSparkListingKey(raw, fields, mlsNumber);

  const unitRaw = String(fields.UnitNumber || fields.unit_number || '').trim();
  const unitFormatted = unitRaw
    ? unitRaw.startsWith('#') || unitRaw.toLowerCase().startsWith('unit')
      ? unitRaw
      : `#${unitRaw}`
    : '';

  const streetParts = [
    fields.StreetNumber || fields.street_number,
    fields.StreetDirPrefix || fields.street_dir_prefix,
    fields.StreetName || fields.street_name,
    fields.StreetSuffix || fields.street_suffix,
    fields.StreetDirSuffix || fields.street_dir_suffix,
    unitFormatted
  ]
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join(' ');

  const city = String(fields.City || fields.city || '').trim();
  const state = String(fields.StateOrProvince || fields.state || '').trim();
  const zipCode = String(fields.PostalCode || fields.zip_code || fields.zip || '').trim();

  const unparsed = String(
    fields.UnparsedAddress || fields.unparsed_address || fields.full_address || fields.address || ''
  ).trim();
  const streetAddress = streetParts || unparsed.split(',')[0]?.trim() || 'Property Address';
  const cityStateZip = [city, [state, zipCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const fullAddress = unparsed.includes(',')
    ? unparsed
    : [streetAddress, cityStateZip].filter(Boolean).join(', ');

  const listPrice =
    Number(fields.ListPrice ?? fields.CurrentPrice ?? fields.list_price ?? fields.price ?? 0) || 0;
  const bedrooms =
    Number(fields.BedroomsTotal ?? fields.BedsTotal ?? fields.bedrooms ?? fields.beds ?? 0) || 0;
  const bathsFull =
    fields.BathroomsFull !== undefined ||
    fields.BathsFull !== undefined ||
    fields.bathrooms_full !== undefined
      ? Number(fields.BathroomsFull ?? fields.BathsFull ?? fields.bathrooms_full ?? 0)
      : null;
  const bathsHalf =
    fields.BathroomsHalf !== undefined ||
    fields.BathsHalf !== undefined ||
    fields.bathrooms_half !== undefined
      ? Number(fields.BathroomsHalf ?? fields.BathsHalf ?? fields.bathrooms_half ?? 0)
      : null;
  const bathroomsTotal =
    Number(
      fields.BathroomsTotalDecimal ??
        fields.BathsTotal ??
        fields.BathroomsTotalInteger ??
        fields.bathrooms ??
        fields.baths ??
        ((bathsFull || 0) + (bathsHalf || 0) * 0.5)
    ) || 0;

  const sqft =
    Number(
      fields.BuildingAreaTotal ??
        fields.LivingArea ??
        fields.AboveGradeFinishedArea ??
        fields.sqft ??
        fields.square_feet ??
        0
    ) || 0;

  const orderedPhotos = extractPhotosArrayFromRaw(fields, fullAddress);
  const hasPhotos = orderedPhotos.length > 0;
  const coverImage = hasPhotos ? orderedPhotos[0].url : FALLBACK_LISTING_PLACEHOLDER_SVG;

  const rawStatus = String(
    fields.MlsStatus || fields.StandardStatus || fields.status || 'Active'
  ).trim();
  const statusLower = rawStatus.toLowerCase();
  const normalizedStatus =
    statusLower.includes('pending') || statusLower.includes('under contract') || statusLower.includes('contingent')
      ? 'pending'
      : statusLower.includes('closed') ||
          statusLower.includes('sold') ||
          statusLower.includes('expired') ||
          statusLower.includes('withdrawn') ||
          statusLower.includes('cancelled') ||
          statusLower.includes('canceled')
        ? 'sold'
        : 'active';

  const hoaFeeNum = Number(fields.AssociationFee ?? fields.hoa_fee ?? 0);
  const hoaFee = Number.isFinite(hoaFeeNum) && hoaFeeNum > 0 ? hoaFeeNum : null;
  const hoaFrequency =
    String(fields.AssociationFeeFrequency || fields.hoa_frequency || '').trim() || null;

  const lat = Number(fields.Latitude ?? fields.latitude);
  const lng = Number(fields.Longitude ?? fields.longitude);

  const listingAgentName =
    String(
      fields.ListAgentFullName ||
        fields.ListAgentName ||
        fields.listing_agent_name ||
        [fields.ListAgentFirstName, fields.ListAgentLastName].filter(Boolean).join(' ') ||
        ''
    ).trim() || 'MLS Listing Agent';
  const listingOfficeName =
    String(fields.ListOfficeName || fields.listing_office_name || '').trim() || null;

  const rawEmbeddedOpenHouses = [
    ...(Array.isArray(fields.OpenHouses) ? fields.OpenHouses : []),
    ...(Array.isArray(fields.open_houses) ? fields.open_houses : []),
    ...(Array.isArray(fields.openHouses) ? fields.openHouses : []),
    ...(Array.isArray(fields.PublicOpenHouses) ? fields.PublicOpenHouses : []),
    ...(Array.isArray(fields.public_open_houses) ? fields.public_open_houses : []),
    ...(Array.isArray(fields.publicOpenHouses) ? fields.publicOpenHouses : []),
    ...(Array.isArray(fields.UpcomingOpenHouses) ? fields.UpcomingOpenHouses : []),
    ...(Array.isArray(fields.upcoming_open_houses) ? fields.upcoming_open_houses : []),
    ...(Array.isArray(fields.OpenHouse)
      ? fields.OpenHouse
      : fields.OpenHouse && typeof fields.OpenHouse === 'object'
        ? [fields.OpenHouse]
        : []),
    ...(fields.NextOpenHouse && typeof fields.NextOpenHouse === 'object'
      ? [fields.NextOpenHouse]
      : [])
  ];

  if (
    rawEmbeddedOpenHouses.length === 0 &&
    (fields.OpenHouseDate ||
      fields.PublicOpenHouseDate ||
      fields.NextOpenHouseDate ||
      fields.open_house_date)
  ) {
    rawEmbeddedOpenHouses.push({
      OpenHouseDate:
        fields.OpenHouseDate ||
        fields.PublicOpenHouseDate ||
        fields.NextOpenHouseDate ||
        fields.open_house_date,
      OpenHouseStartTime:
        fields.OpenHouseStartTime ||
        fields.NextOpenHouseStartTime ||
        fields.open_house_start_time ||
        '',
      OpenHouseEndTime:
        fields.OpenHouseEndTime ||
        fields.NextOpenHouseEndTime ||
        fields.open_house_end_time ||
        '',
      PublicOpenHouseTime: fields.PublicOpenHouseTime || fields.OpenHouseTime || ''
    });
  }

  const baseParent = {
    mls_number: mlsNumber,
    listing_key: listingKey,
    address: fullAddress,
    listing_agent_name: listingAgentName
  };
  const mappedOpenHouses = rawEmbeddedOpenHouses
    .map((oh) => mapRawMlsOpenHouse(oh, baseParent))
    .filter((oh) => oh.date && oh.status === 'active');

  const fallbackRowId = mlsNumber || listingKey || 'item';
  return {
    id: `flexmls-${fallbackRowId}`,
    sisu_listing_id: mlsNumber ? `MLS-${mlsNumber}` : `MLS-${fallbackRowId}`,
    mls_number: mlsNumber,
    listing_key: listingKey,
    data_source: 'flexmls_mcp',
    address: fullAddress,
    street_address: streetAddress,
    city,
    state,
    zip_code: zipCode,
    subdivision: String(fields.SubdivisionName || fields.subdivision || '').trim() || null,
    latitude: Number.isFinite(lat) && lat !== 0 ? lat : null,
    longitude: Number.isFinite(lng) && lng !== 0 ? lng : null,
    price: listPrice,
    price_formatted: formatCurrency(listPrice),
    bedrooms,
    bathrooms: bathroomsTotal,
    bathrooms_full: bathsFull,
    bathrooms_half: bathsHalf,
    sqft,
    lot_size: formatLotSize(fields),
    property_type: normalizePropertyType(
      fields.PropertyType || fields.PropertyClass || fields.property_type,
      fields.PropertySubType || fields.property_sub_type
    ),
    status: normalizedStatus,
    status_badge: rawStatus || 'Active',
    stage: 'MLS Live Listings',
    days_on_market:
      fields.DaysOnMarket !== undefined ||
      fields.CumulativeDaysOnMarket !== undefined ||
      fields.days_on_market !== undefined
        ? Number(fields.DaysOnMarket ?? fields.CumulativeDaysOnMarket ?? fields.days_on_market ?? 0)
        : null,
    year_built:
      fields.YearBuilt !== undefined || fields.year_built !== undefined
        ? Number(fields.YearBuilt ?? fields.year_built) || null
        : null,
    public_remarks:
      String(fields.PublicRemarks || fields.Supplement || fields.public_remarks || '').trim() ||
      null,
    interior_features: normalizeFeatureList(fields.InteriorFeatures ?? fields.interior_features),
    exterior_features: normalizeFeatureList(fields.ExteriorFeatures ?? fields.exterior_features),
    hoa_fee: hoaFee,
    hoa_frequency: hoaFrequency,
    listing_agent_name: listingAgentName,
    listing_agent_mls_id: String(fields.ListAgentMlsId || fields.ListAgentKey || '').trim() || null,
    listing_office_name: listingOfficeName,
    listing_office_mls_id:
      String(fields.ListOfficeMlsId || fields.ListOfficeKey || '').trim() || null,
    mls_source: String(fields.source_mls || mlsSource || 'FlexMLS').trim(),
    idx_disclaimer:
      String(fields.disclaimer || disclaimer || '').trim() ||
      'Listing information is provided via Flexmls MCP exclusively for authorized MLS participants.',
    cover_image: coverImage,
    has_mls_photos: hasPhotos,
    photos: hasPhotos
      ? orderedPhotos
      : [
          {
            url: FALLBACK_LISTING_PLACEHOLDER_SVG,
            caption: 'Photo placeholder — no MLS photos uploaded yet',
            alt: `${fullAddress} placeholder image`,
            order: 1,
            isPrimary: true,
            isPlaceholder: true
          }
        ],
    mls_open_houses: mappedOpenHouses,
    seller_contact_name: 'On File',
    seller_contact_id: null,
    is_available_for_open_house: true,
    is_open_house_enabled: true,
    notes: mlsNumber ? `MLS #${mlsNumber}` : '',
    last_synced_at: new Date().toISOString()
  };
}

export function filterActiveFubDeals(allDeals = []) {
  return (allDeals || []).filter((d) => {
    if (!d) return false;
    if (d.pipelineName !== 'Sisu Sellers' && d.pipelineName !== 'Sellers') return false;
    if (d.status !== 'Active') return false;

    const stage = String(d.stageName || '').toLowerCase().trim();
    const isActiveStage =
      stage === 'mls live listings' ||
      stage === 'active listing' ||
      stage === 'active listings' ||
      stage === 'listed' ||
      stage === 'active';

    const isExcluded =
      stage.includes('appointment') ||
      stage.includes('showing') ||
      stage.includes('signed') ||
      stage.includes('pending') ||
      stage.includes('under contract') ||
      stage.includes('closed') ||
      stage.includes('lost') ||
      stage.includes('pipeline') ||
      stage.includes('archive');

    const hasAddress = Boolean(d.customAddressLine1 || (d.name && /\d+/.test(d.name)));
    return isActiveStage && !isExcluded && hasAddress;
  });
}

export function matchFlexmlsListingsToFubDeals(
  mappedListings = [],
  rawFubDeals = [],
  { extraOwnActiveListings = [] } = {}
) {
  const activeDeals = filterActiveFubDeals(rawFubDeals);
  const matched = [];
  const includedKeys = new Set();

  for (const listing of mappedListings) {
    if (listing.status !== 'active') continue;

    const normListingStreet = normalizeStreetAddress(listing.street_address || listing.address);
    const listingStreetNum = normListingStreet.match(/^\d+/)?.[0] || null;

    const matchedDeal = activeDeals.find((deal) => {
      const rawDealAddr = `${deal.customAddressLine1 || ''} ${deal.name || ''} ${deal.customMlsNumber || ''}`;
      if (listing.mls_number && rawDealAddr.includes(listing.mls_number)) {
        return true;
      }

      const normDeal = normalizeStreetAddress(rawDealAddr);
      const dealNum = normDeal.match(/\b(\d{2,6})\b/)?.[1] || null;
      if (!listingStreetNum || !dealNum || listingStreetNum !== dealNum) return false;

      const streetWords = normListingStreet
        .replace(/^\d+\s*/, '')
        .split(/\s+/)
        .filter((w) => w.length > 2);

      return streetWords.length > 0 && streetWords.some((w) => normDeal.includes(w));
    });

    if (!matchedDeal) continue;

    const sellerId = matchedDeal.people?.[0]?.id ? String(matchedDeal.people[0].id) : null;
    const sellerName =
      matchedDeal.people?.[0]?.name || listing.seller_contact_name || 'Seller on File';
    const dealId = matchedDeal.id ? String(matchedDeal.id) : null;
    const lockbox = matchedDeal.customLockboxSerialNumber;

    const uniqueKey = listing.mls_number || listing.listing_key || listing.address;
    includedKeys.add(uniqueKey);

    matched.push({
      ...listing,
      id: dealId ? `fub-flexmls-${dealId}` : listing.id,
      fub_deal_id: dealId,
      fub_status: sellerId || dealId ? 'connected' : 'unlinked',
      fub_link: sellerId
        ? `https://brianburds.followupboss.com/2/people/view/${sellerId}`
        : dealId
          ? `https://brianburds.followupboss.com/2/deals/view/${dealId}`
          : null,
      listing_agent_id: matchedDeal.users?.[0]?.email || null,
      listing_agent_name:
        listing.listing_agent_name || matchedDeal.users?.[0]?.name || 'Syndicate Team',
      seller_contact_id: sellerId,
      seller_contact_name: sellerName,
      notes: lockbox
        ? `Lockbox Serial: ${lockbox} | MLS #${listing.mls_number}`
        : listing.notes
    });
  }

  // Also include the member's own active FlexMLS listings even if not yet entered in FUB
  for (const own of extraOwnActiveListings) {
    if (own.status !== 'active') continue;
    const uniqueKey = own.mls_number || own.listing_key || own.address;
    if (includedKeys.has(uniqueKey)) continue;
    includedKeys.add(uniqueKey);
    matched.push(own);
  }

  return matched;
}

function tryParseJsonFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Check for fenced ```json blocks inside natural-language tool responses
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isListingLikeObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (
    (obj.StandardFields && typeof obj.StandardFields === 'object') ||
    (obj.standard_fields && typeof obj.standard_fields === 'object')
  ) {
    return true;
  }
  const keys = Object.keys(obj);
  const hasIdOrAddr = keys.some((k) =>
    /^(ListingId|ListingKey|mls_number|mls_id|listing_id|listing_key|UnparsedAddress|StreetName|unparsed_address|street_address|address)$/i.test(
      k
    )
  );
  const hasPriceOrSpecs = keys.some((k) =>
    /^(ListPrice|CurrentPrice|list_price|price|BedroomsTotal|BedsTotal|bedrooms|beds|MlsStatus|StandardStatus|mls_status|standard_status|status|City|PostalCode)$/i.test(
      k
    )
  );
  const hasBothKeyAndId =
    keys.some((k) => /^(ListingKey|listing_key|Id|id|spark_id)$/i.test(k)) &&
    keys.some((k) => /^(ListingId|MlsNumber|mls_number|mls_id|listing_id)$/i.test(k));
  if (hasBothKeyAndId) return true;

  return hasIdOrAddr && hasPriceOrSpecs;
}

function unwrapListingRecords(container, depth = 0) {
  if (!container || depth > 5) return [];
  if (Array.isArray(container)) {
    const direct = container.filter((item) => isListingLikeObject(item));
    if (direct.length > 0) return direct;
    const nested = [];
    for (const el of container) {
      nested.push(...unwrapListingRecords(el, depth + 1));
    }
    return nested;
  }
  if (typeof container !== 'object') return [];

  if (isListingLikeObject(container)) {
    return [container];
  }

  const priorityArrays = [
    container.listings,
    container.results,
    container.Results,
    container.D?.Results,
    container.data?.listings,
    container.data?.results,
    container.data,
    container.items,
    container.properties
  ];

  for (const arr of priorityArrays) {
    if (Array.isArray(arr) && arr.length > 0) {
      const found = unwrapListingRecords(arr, depth + 1);
      if (found.length > 0) return found;
    }
  }

  // Deep scan remaining object properties
  const gathered = [];
  for (const val of Object.values(container)) {
    if (val && typeof val === 'object') {
      gathered.push(...unwrapListingRecords(val, depth + 1));
    }
  }
  return gathered;
}

/**
 * Fallback parser for MCP servers that return formatted Markdown / plain-text listing blocks
 * inside result.content[].text instead of raw JSON.
 */
export function parseMarkdownListingsFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  if (
    !/\$[\d,]{4,}/.test(rawText) &&
    !/\b(?:ListingKey|listing_key|(?:19|20)\d{24})\b/i.test(rawText)
  ) {
    return [];
  }

  // Split into sections by horizontal rules, numbered headings, or bold/heading MLS blocks
  const rawSections = rawText
    .split(/\n(?=#{1,4}\s|\*\*\d+\.\s|---\s*\n|\d+\.\s+\*\*|[-*]\s+\*\*)/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const sections = rawSections.length > 0 ? rawSections : [rawText];

  const results = [];
  for (const block of sections) {
    const keyMatch =
      block.match(
        /(?:Listing[\s_-]*Key|Spark[\s_-]*ID|\bKey)\s*[:#-]?\s*([A-Za-z0-9-]{15,40})/i
      ) || block.match(/\b((?:19|20)\d{22,28})\b/);
    const mlsMatch =
      block.match(/(?:MLS\s*#?|Listing\s*(?:ID|Number|#))\s*[:#-]?\s*([A-Za-z0-9-]{4,20})/i) ||
      block.match(/\bMLS\s+([0-9]{5,10})\b/i);
    const priceMatch = block.match(/\$\s*([\d,]{4,12})/);
    if (!mlsMatch && !priceMatch && !keyMatch) continue;

    const addrMatch =
      block.match(/(?:Address|Property|Location)\s*:\s*([^\n|*]+)/i) ||
      block.match(
        /(?:^|\n)[#*\s\d.-]*([0-9]{2,6}\s+[A-Za-z0-9\s.,#-]+,\s*[A-Za-z\s]+,\s*[A-Z]{2}\s*\d{5})/m
      );
    if (!addrMatch && !(keyMatch && mlsMatch)) continue;

    const bedsMatch = block.match(/(\d+(?:\.\d+)?)\s*(?:bed(?:room)?s?|bd|br)\b/i);
    const bathsMatch = block.match(/(\d+(?:\.\d+)?)\s*(?:bath(?:room)?s?|ba)\b/i);
    const sqftMatch = block.match(/([\d,]{3,7})\s*(?:sq\.?\s*ft\.?|sqft|square\s*feet)/i);
    const statusMatch = block.match(/(?:Status|MLS Status)\s*:\s*([A-Za-z\s]+?)(?:\n|\||$)/i);
    const agentMatch = block.match(/(?:Listing Agent|Listed by|Agent)\s*:\s*([^\n|*]+)/i);
    const officeMatch = block.match(/(?:Listing Office|Brokerage|Office)\s*:\s*([^\n|*]+)/i);

    const imageUrls = [];
    const mdImgRegex = /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi;
    let imgMatch;
    while ((imgMatch = mdImgRegex.exec(block)) !== null) {
      imageUrls.push({ MediaURL: imgMatch[2], ShortDescription: imgMatch[1] || '' });
    }
    if (imageUrls.length === 0) {
      const bareImgRegex =
        /(https?:\/\/(?:(?:cdn\.resize|photos)\.sparkplatform\.com\/[^\s)"'>\]]+|[^\s)"'>\]]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s)"'>\]]*)?))/gi;
      let bareMatch;
      while ((bareMatch = bareImgRegex.exec(block)) !== null) {
        imageUrls.push({ MediaURL: bareMatch[1] });
      }
    }

    const mappedItem = mapFlexmlsListing({
      ListingKey: keyMatch ? keyMatch[1].trim() : '',
      ListingId: mlsMatch ? mlsMatch[1].trim() : '',
      UnparsedAddress: addrMatch ? addrMatch[1].replace(/\*\*/g, '').trim() : '',
      ListPrice: priceMatch ? Number(priceMatch[1].replace(/,/g, '')) : 0,
      BedroomsTotal: bedsMatch ? Number(bedsMatch[1]) : 0,
      BathroomsTotalDecimal: bathsMatch ? Number(bathsMatch[1]) : 0,
      BuildingAreaTotal: sqftMatch ? Number(sqftMatch[1].replace(/,/g, '')) : 0,
      StandardStatus: statusMatch ? statusMatch[1].trim() : 'Active',
      ListAgentFullName: agentMatch ? agentMatch[1].replace(/\*\*/g, '').trim() : '',
      ListOfficeName: officeMatch ? officeMatch[1].replace(/\*\*/g, '').trim() : '',
      Media: imageUrls
    });

    const textOpenHouses = parseOpenHousesFromText(block, mappedItem);
    if (textOpenHouses.length > 0) {
      mappedItem.mls_open_houses = textOpenHouses;
    }

    results.push(mappedItem);
  }

  return results;
}

/**
 * Parse a JSON-RPC MCP tools/call response payload into an array of mapped listings.
 */
export function extractListingsFromMcpResponse(mcpJson) {
  if (!mcpJson || typeof mcpJson !== 'object') {
    throw new Error('Malformed MCP response payload.');
  }

  if (mcpJson.error) {
    const safeMessage = redactSensitiveText(mcpJson.error.message || 'MCP tool returned an error.');
    const err = new Error(safeMessage);
    err.code = 'MCP_TOOL_ERROR';
    throw err;
  }

  const result = mcpJson.result || {};
  if (result.isError) {
    const errText = Array.isArray(result.content)
      ? result.content.map((c) => c?.text || '').join(' ').trim()
      : 'MCP tool reported an execution error.';
    const err = new Error(redactSensitiveText(errText || 'MCP tool error.'));
    err.code = 'MCP_TOOL_ERROR';
    throw err;
  }

  const collectedContainers = [];
  if (result.structuredContent) {
    collectedContainers.push(result.structuredContent);
  }

  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const parsed = tryParseJsonFromText(block.text);
        if (parsed) collectedContainers.push(parsed);
      } else if (block?.resource?.text) {
        const parsed = tryParseJsonFromText(block.resource.text);
        if (parsed) collectedContainers.push(parsed);
      }
    }
  }

  if (collectedContainers.length === 0 && (result.listings || result.D?.Results)) {
    collectedContainers.push(result);
  }

  const mapped = [];
  for (const container of collectedContainers) {
    const mlsSource = container?.source_mls || '';
    const disclaimer = container?.disclaimer || '';
    const rawItems = unwrapListingRecords(container);
    for (const item of rawItems) {
      mapped.push(mapFlexmlsListing(item, { mlsSource, disclaimer }));
    }
  }

  // Fallback to Markdown / formatted text parsing when an MCP tool returns human-readable text
  if (mapped.length === 0 && Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        mapped.push(...parseMarkdownListingsFromText(block.text));
      }
    }
  }

  return mapped;
}

function isOpenHouseLikeObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const fields =
    obj.StandardFields && typeof obj.StandardFields === 'object'
      ? { ...obj, ...obj.StandardFields }
      : obj;

  if (
    fields.OpenHouseKey ||
    fields.OpenHouseId ||
    fields.open_house_key ||
    fields.open_house_id ||
    fields.OpenHouseDate ||
    fields.open_house_date ||
    fields.PublicOpenHouseDate ||
    fields.public_open_house_date ||
    fields.OpenHouseStartTime ||
    fields.open_house_start_time ||
    fields.OpenHouseStartTimestamp ||
    fields.PublicOpenHouseTime ||
    /\/openhouses\b/i.test(String(fields.ResourceUri || fields.resource_uri || ''))
  ) {
    return true;
  }

  // Spark Platform & generic MCP OpenHouse shape: { Id, Date: "12/16/2026", StartTime: "1:00 PM", EndTime: "3:00 PM", Comments }
  const hasDateField = Boolean(
    fields.Date ||
      fields.date ||
      fields.day ||
      fields.EventDate ||
      fields.event_date ||
      fields.OpenHouseStart ||
      fields.open_house_start ||
      fields.StartDateTime ||
      fields.start_datetime ||
      fields.StartTimestamp ||
      fields.start_timestamp ||
      fields.starts_at ||
      fields.start_at ||
      (fields.start && normalizeDateYmd(fields.start))
  );
  const hasTimeField = Boolean(
    fields.StartTime ||
      fields.startTime ||
      fields.start_time ||
      fields.EndTime ||
      fields.endTime ||
      fields.end_time ||
      fields.OpenHouseStart ||
      fields.open_house_start ||
      fields.OpenHouseEnd ||
      fields.open_house_end ||
      fields.StartDateTime ||
      fields.start_datetime ||
      fields.EndDateTime ||
      fields.end_datetime ||
      fields.starts_at ||
      fields.start_at ||
      fields.ends_at ||
      fields.end_at ||
      fields.from_time ||
      fields.TimeRange ||
      fields.time_range ||
      fields.window ||
      fields.schedule ||
      fields.Time ||
      fields.time ||
      fields.hours ||
      fields.StartTimestamp ||
      fields.start_timestamp ||
      (fields.start && fields.end)
  );

  return hasDateField && hasTimeField;
}

function extractEnclosingListingContext(obj, fallbackParent = null) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fallbackParent;
  const fields =
    obj.StandardFields && typeof obj.StandardFields === 'object'
      ? { ...obj, ...obj.StandardFields }
      : obj;

  const mlsNumber = String(
    fields.ListingId ||
      fields.MlsNumber ||
      fields.MLSNumber ||
      fields.mls_number ||
      fields.mls_id ||
      fields.ListingNumber ||
      fallbackParent?.mls_number ||
      ''
  ).trim();
  const listingKey = String(
    fields.ListingKey ||
      fields.listing_key ||
      (isListingLikeObject(obj) ? fields.Id || fields.id || '' : '') ||
      fallbackParent?.listing_key ||
      ''
  ).trim();
  const streetParts = [
    fields.StreetNumber || fields.street_number,
    fields.StreetDirPrefix || fields.street_dir_prefix,
    fields.StreetName || fields.street_name,
    fields.StreetSuffix || fields.street_suffix
  ]
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join(' ');
  const address = String(
    fields.UnparsedAddress ||
      fields.unparsed_address ||
      fields.full_address ||
      fields.Address ||
      fields.address ||
      streetParts ||
      fallbackParent?.address ||
      ''
  ).trim();
  const listingAgentName = String(
    fields.ListAgentFullName ||
      fields.ListAgentName ||
      fields.listing_agent_name ||
      fallbackParent?.listing_agent_name ||
      ''
  ).trim();

  if (!mlsNumber && !listingKey && !address) return fallbackParent;
  return {
    mls_number: mlsNumber,
    listing_key: listingKey,
    address,
    listing_agent_name: listingAgentName
  };
}

function unwrapOpenHouseRecords(container, parentContext = null, depth = 0) {
  if (!container || depth > 6) return [];
  if (Array.isArray(container)) {
    const direct = container
      .filter((item) => isOpenHouseLikeObject(item))
      .map((item) => (parentContext ? { ...item, _parentListing: parentContext } : item));
    if (direct.length > 0) return direct;
    const nested = [];
    for (const el of container) {
      nested.push(...unwrapOpenHouseRecords(el, parentContext, depth + 1));
    }
    return nested;
  }
  if (typeof container !== 'object') return [];

  const nextParent = extractEnclosingListingContext(container, parentContext);

  // If this object is a listing that embeds an OpenHouses array, unwrap those child open houses with parent context!
  const embeddedArrays = [
    container.OpenHouses,
    container.open_houses,
    container.openHouses,
    container.PublicOpenHouses,
    container.public_open_houses,
    container.publicOpenHouses,
    container.UpcomingOpenHouses,
    container.upcoming_open_houses,
    container.StandardFields?.OpenHouses,
    container.StandardFields?.PublicOpenHouses
  ];
  for (const emb of embeddedArrays) {
    if (Array.isArray(emb) && emb.length > 0) {
      const fromEmbedded = emb
        .filter((el) => el && typeof el === 'object' && (isOpenHouseLikeObject(el) || Boolean(mapRawMlsOpenHouse(el, nextParent).date)))
        .map((el) => (nextParent ? { ...el, _parentListing: nextParent } : el));
      if (fromEmbedded.length > 0) return fromEmbedded;
    }
  }

  if (isOpenHouseLikeObject(container)) {
    return [nextParent ? { ...container, _parentListing: nextParent } : container];
  }

  const candidateArrays = [
    container.results,
    container.Results,
    container.D?.Results,
    container.data?.open_houses,
    container.data?.openHouses,
    container.data?.results,
    container.data,
    container.items,
    container.events
  ];
  for (const arr of candidateArrays) {
    if (Array.isArray(arr) && arr.length > 0) {
      const found = unwrapOpenHouseRecords(arr, nextParent, depth + 1);
      if (found.length > 0) return found;
    }
  }

  const gathered = [];
  for (const [k, val] of Object.entries(container)) {
    if (k === '_parentListing') continue;
    if (val && typeof val === 'object') {
      gathered.push(...unwrapOpenHouseRecords(val, nextParent, depth + 1));
    }
  }
  return gathered;
}

/**
 * Extract open houses from human-readable Markdown / multi-line text blocks returned by MCP tools.
 */
function parseOpenHousesFromText(rawText, parentListing = null) {
  if (!rawText || typeof rawText !== 'string') return [];
  const extracted = [];

  const dateRegex =
    /(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4})/i;
  const timeRangeRegex =
    /(\d{1,2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?)?)\s*(?:-|–|—|\bto\b)\s*(\d{1,2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?))/i;

  // 1. Scan individual lines that carry both a date and a time range
  let rollingMls = parentListing?.mls_number || '';
  let rollingAddr = parentListing?.address || '';

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const lineMls =
      line.match(/(?:MLS\s*(?:Number|ID|#)?|Listing\s*(?:ID|Number|#))\s*[:#-]?\s*([0-9]{5,10})\b/i)?.[1] ||
      line.match(/\bMLS\s*#\s*([0-9]{5,10})\b/i)?.[1];
    if (lineMls) rollingMls = lineMls;

    const lineAddr =
      line.match(/(?:Address|Property|Location)\s*:\s*([^\n|*]+)/i)?.[1] ||
      line.match(/\b([0-9]{2,6}\s+[A-Za-z0-9\s.,#-]+,\s*[A-Za-z\s]+,\s*[A-Z]{2}\s*\d{5})\b/)?.[1];
    if (lineAddr) rollingAddr = lineAddr.replace(/\*\*/g, '').trim();

    const sameLineDate = line.match(dateRegex);
    const sameLineTime = line.match(timeRangeRegex);
    if (sameLineDate && sameLineTime) {
      const mapped = mapRawMlsOpenHouse(
        {
          ListingId: lineMls || rollingMls,
          OpenHouseDate: sameLineDate[1],
          PublicOpenHouseTime: `${sameLineTime[1]} - ${sameLineTime[2]}`,
          UnparsedAddress: rollingAddr || parentListing?.address || ''
        },
        parentListing
      );
      if (mapped.date && mapped.start_time) {
        extracted.push(mapped);
        continue;
      }
    }

    // 2. Multi-line block: e.g. "Public Open House Date: 12/16/2026" followed within 1-4 lines by "Time: 1:00 PM - 3:00 PM"
    const isDateLabelLine =
      /(?:open\s*house.*date|^\s*[-*]*\s*\**date\**\s*:)/i.test(line) && sameLineDate;
    if (isDateLabelLine) {
      const windowText = lines.slice(i, Math.min(lines.length, i + 5)).join('\n');
      const nearTimeRange = windowText.match(timeRangeRegex);
      const nearStart = windowText.match(
        /(?:start(?:\s*time)?)\s*:\s*(\d{1,2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?)?)/i
      );
      const nearEnd = windowText.match(
        /(?:end(?:\s*time)?)\s*:\s*(\d{1,2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?)?)/i
      );

      if (nearTimeRange || (nearStart && nearEnd)) {
        const mapped = mapRawMlsOpenHouse(
          {
            ListingId: lineMls || rollingMls,
            OpenHouseDate: sameLineDate[1],
            OpenHouseStartTime: nearStart ? nearStart[1] : '',
            OpenHouseEndTime: nearEnd ? nearEnd[1] : '',
            PublicOpenHouseTime: nearTimeRange ? `${nearTimeRange[1]} - ${nearTimeRange[2]}` : '',
            UnparsedAddress: rollingAddr || parentListing?.address || ''
          },
          parentListing
        );
        if (mapped.date && mapped.start_time) {
          extracted.push(mapped);
        }
      }
    }
  }

  return extracted;
}

export function extractOpenHousesFromMcpResponse(mcpJson, parentListing = null) {
  if (!mcpJson || typeof mcpJson !== 'object' || mcpJson.error) return [];
  const result = mcpJson.result || {};
  if (result.isError) return [];

  const containers = [];
  if (result.structuredContent) containers.push(result.structuredContent);
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const parsed = tryParseJsonFromText(block.text);
        if (parsed) containers.push(parsed);
      } else if (block?.resource?.text) {
        const parsed = tryParseJsonFromText(block.resource.text);
        if (parsed) containers.push(parsed);
      }
    }
  }
  if (
    containers.length === 0 &&
    (result.open_houses ||
      result.openHouses ||
      result.OpenHouses ||
      result.PublicOpenHouses ||
      result.D?.Results)
  ) {
    containers.push(result);
  }

  const extracted = [];
  for (const c of containers) {
    const rawItems = unwrapOpenHouseRecords(c, parentListing);
    for (const item of rawItems) {
      const effectiveParent = item?._parentListing || parentListing;
      const mapped = mapRawMlsOpenHouse(item, effectiveParent);
      if (mapped.date && mapped.status === 'active') {
        extracted.push(mapped);
      }
    }
  }

  // Fallback Markdown/text open house extraction if returned as prose/multi-line blocks
  if (extracted.length === 0 && Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue;
      extracted.push(...parseOpenHousesFromText(block.text, parentListing));
    }
  }

  return extracted;
}

/**
 * Extract ordered photos from an MCP photo/detail tool response, supporting structuredContent,
 * JSON serialized inside result.content[].text, image blocks, and bare Spark CDN URLs.
 */
export function extractPhotosFromMcpResponse(mcpJson, fallbackLabel = 'Property') {
  if (!mcpJson || typeof mcpJson !== 'object' || mcpJson.error) return [];
  const result = mcpJson.result || {};
  if (result.isError) return [];

  const containers = [];
  if (result.structuredContent) containers.push(result.structuredContent);

  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const parsed = tryParseJsonFromText(block.text);
        if (parsed) containers.push(parsed);
      } else if (block?.resource?.text) {
        const parsed = tryParseJsonFromText(block.resource.text);
        if (parsed) containers.push(parsed);
      }
    }
  }

  if (containers.length === 0) {
    containers.push(result);
  }

  for (const container of containers) {
    const photos = extractPhotosArrayFromRaw(container, fallbackLabel);
    if (photos.length > 0) return photos;

    // Also check if container wraps a listing object with photos
    const unwrappedListings = unwrapListingRecords(container);
    for (const rawListing of unwrappedListings) {
      const listingPhotos = extractPhotosArrayFromRaw(rawListing, fallbackLabel);
      if (listingPhotos.length > 0) return listingPhotos;
    }
  }

  // Fallback: scan text/image content blocks for Markdown images or Spark CDN photo URLs
  const fallbackUrls = [];
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'image' && typeof block.url === 'string') {
        fallbackUrls.push({ MediaURL: block.url });
      } else if (block?.type === 'text' && typeof block.text === 'string') {
        const mdRegex = /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi;
        let m;
        while ((m = mdRegex.exec(block.text)) !== null) {
          fallbackUrls.push({ MediaURL: m[2], ShortDescription: m[1] || '' });
        }
        if (fallbackUrls.length === 0) {
          const sparkUrlRegex =
            /(https?:\/\/(?:(?:cdn\.resize|photos)\.sparkplatform\.com\/[^\s)"'>\]]+|[^\s)"'>\]]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s)"'>\]]*)?))/gi;
          let u;
          while ((u = sparkUrlRegex.exec(block.text)) !== null) {
            fallbackUrls.push({ MediaURL: u[1] });
          }
        }
      }
    }
  }

  if (fallbackUrls.length > 0) {
    return extractPhotosArrayFromRaw({ Media: fallbackUrls }, fallbackLabel);
  }

  return [];
}

/**
 * Parse Streamable HTTP MCP response body supporting both application/json and text/event-stream (SSE).
 */
export async function parseMcpStreamableHttpResponse(res, expectedId = null) {
  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();

  if (contentType.includes('text/event-stream')) {
    const rawText = await res.text();
    const events = [];
    let dataBuffer = [];

    for (const line of rawText.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataBuffer.push(line.slice(5).trimStart());
      } else if (line.trim() === '' && dataBuffer.length > 0) {
        const joined = dataBuffer.join('\n').trim();
        dataBuffer = [];
        if (joined && joined !== '[DONE]') {
          try {
            events.push(JSON.parse(joined));
          } catch {
            // ignore non-JSON keepalive lines
          }
        }
      }
    }
    if (dataBuffer.length > 0) {
      try {
        events.push(JSON.parse(dataBuffer.join('\n').trim()));
      } catch {
        // ignore
      }
    }

    if (expectedId !== null && expectedId !== undefined) {
      const exact = events.find((e) => e?.id === expectedId);
      if (exact) return exact;
    }
    return events[events.length - 1] || {};
  }

  // Fallback for standard application/json (or mock test responses without content-type header)
  if (typeof res.json === 'function' && !contentType.includes('text/')) {
    return res.json();
  }

  const rawText = await res.text();
  if (!rawText.trim()) return {};
  return JSON.parse(rawText);
}

/**
 * Pull active Follow Up Boss seller deals using server-only FUB_API_KEY,
 * plus fallback reference inventory from Supabase (__SYSTEM_CONFIG_LISTINGS__) so we know
 * every team MLS # / address to refresh via FlexMLS MCP instead of Sierra.
 */
export async function fetchActiveFubSellerDeals({ env = process.env, fetchImpl = fetch } = {}) {
  const candidateFubKeys = [env.FUB_API_KEY, env.VITE_FUB_API_KEY]
    .map((k) => String(k || '').trim())
    .filter((k) => k && !k.toLowerCase().includes('your-'));

  const fubApiKey = candidateFubKeys[0] || '';
  const allDeals = [];

  if (fubApiKey) {
    const fubAuth = Buffer.from(`${fubApiKey}:`).toString('base64');
    const targetPipelines = [4, 2];

    for (const pipeId of targetPipelines) {
      let nextUrl = `https://api.followupboss.com/v1/deals?pipelineId=${pipeId}&status=Active&limit=100`;
      let pageCount = 0;
      while (nextUrl && pageCount < 5) {
        pageCount++;
        const res = await fetchImpl(nextUrl, {
          headers: {
            Authorization: `Basic ${fubAuth}`,
            Accept: 'application/json'
          }
        });
        if (!res.ok) break;
        const data = await res.json();
        const deals = data?.deals || [];
        allDeals.push(...deals);
        nextUrl = data?._metadata?.nextLink || null;
        if (!deals.length) break;
      }
    }
  }

  const filtered = filterActiveFubDeals(allDeals);
  if (filtered.length > 0) {
    return filtered;
  }

  // Fallback: read team listing addresses & MLS numbers from Supabase __SYSTEM_CONFIG_LISTINGS__
  // so FlexMLS can refresh live MLS status & photos for those exact team listings without Sierra!
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const supabaseKey =
    env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

  if (supabaseUrl && supabaseKey && !supabaseUrl.includes('your-project')) {
    try {
      const sb = createClient(supabaseUrl, supabaseKey, {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const { data: row } = await sb
        .from('agents')
        .select('profile')
        .eq('id', '__SYSTEM_CONFIG_LISTINGS__')
        .maybeSingle();

      const stored = row?.profile?.listings;
      if (Array.isArray(stored) && stored.length > 0) {
        return stored.map((item, idx) => ({
          id: item.fub_deal_id || String(item.id || idx).replace(/^fub-sisu-/, ''),
          pipelineName: 'Sisu Sellers',
          status: 'Active',
          stageName: 'MLS Live Listings',
          name: item.address || '',
          customAddressLine1: (item.address || '').split(',')[0]?.trim() || '',
          customCity: (item.address || '').split(',')[1]?.trim() || 'El Paso',
          customState: 'TX',
          customMlsNumber:
            item.mls_number ||
            (String(item.sisu_listing_id || '').startsWith('MLS-')
              ? String(item.sisu_listing_id).replace('MLS-', '')
              : ''),
          price: item.price || 0,
          users: [{ name: item.listing_agent_name || 'Syndicate Team', email: item.listing_agent_id || '' }],
          people: item.seller_contact_id
            ? [{ id: item.seller_contact_id, name: item.seller_contact_name || 'Seller on File' }]
            : []
        }));
      }
    } catch {
      // ignore fallback error
    }
  }

  return [];
}

/**
 * Read upcoming approved/pending Syndicate Open House bookings from Supabase (__SYSTEM_CONFIG_OPEN_HOUSES__)
 * so the live FlexMLS MCP session can explicitly verify open house schedules for every booked property.
 */
export async function fetchUpcomingSyndicateBookings({ env = process.env } = {}) {
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const supabaseKey =
    env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey || supabaseUrl.includes('your-project')) {
    return [];
  }

  try {
    const sb = createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data: rows } = await sb
      .from('agents')
      .select('id, profile')
      .in('id', ['__SYSTEM_CONFIG_OPEN_HOUSES__', '__SYSTEM_CONFIG_LISTINGS__']);

    const bookingsRow = (rows || []).find((r) => r.id === '__SYSTEM_CONFIG_OPEN_HOUSES__');
    const listingsRow = (rows || []).find((r) => r.id === '__SYSTEM_CONFIG_LISTINGS__');
    const rawBookings = bookingsRow?.profile?.bookings;
    const storedListings = Array.isArray(listingsRow?.profile?.listings)
      ? listingsRow.profile.listings
      : [];

    if (!Array.isArray(rawBookings) || rawBookings.length === 0) return [];

    // Use a 36-hour lookback from UTC so Mountain Time evening dates are never excluded
    const minDateIso = new Date(Date.now() - 36 * 3600 * 1000).toISOString().split('T')[0];
    return rawBookings
      .filter(
        (b) =>
          b &&
          (b.status === 'approved' || b.status === 'pending') &&
          normalizeDateYmd(b.date) >= minDateIso
      )
      .map((b) => {
        const linked = storedListings.find(
          (l) => l && (l.id === b.listing_id || l.sisu_listing_id === b.listing_id)
        );
        const resolvedMls =
          b.mls_number ||
          linked?.mls_number ||
          (String(linked?.sisu_listing_id || '').startsWith('MLS-')
            ? String(linked.sisu_listing_id).replace(/^MLS-/i, '')
            : '');
        return resolvedMls ? { ...b, mls_number: String(resolvedMls).trim() } : b;
      });
  } catch {
    return [];
  }
}

/**
 * Build a SparkQL / OData StreetNumber + StreetName filter from a human address string
 * (e.g. "5304 Cornell Ave, El Paso, TX 79924" -> "StreetNumber Eq '5304' And StreetName Eq 'Cornell'").
 */
function buildSparkStreetFilter(rawAddress) {
  if (!rawAddress) return '';
  const beforeComma = String(rawAddress)
    .split(',')[0]
    .replace(
      /\s+\b(?:el\s+paso|horizon(?:\s+city)?|socorro|canutillo|clint|san\s+elizario|anthony|tx|nm)\b.*$/i,
      ''
    )
    .replace(/\s+(?:#|unit\b|apt\b|ste\b).*$/i, '')
    .trim();

  const numMatch = beforeComma.match(/^(\d{1,6})\s+(.+)$/);
  if (!numMatch) return '';

  const streetNumber = numMatch[1];
  const streetCore = numMatch[2]
    .replace(/^(?:[NSEW]|NE|NW|SE|SW|North|South|East|West)\.?\s+/i, '')
    .replace(
      /\s+\b(?:street|st|avenue|ave|drive|dr|way|wy|place|pl|court|ct|lane|ln|road|rd|boulevard|blvd|circle|cir|trail|trl|parkway|pkwy|loop|lp|pass|terrace|ter)\.?$/i,
      ''
    )
    .replace(/\s+(?:[NSEW]|NE|NW|SE|SW)\.?$/i, '')
    .replace(/'/g, '')
    .trim();

  if (!streetNumber || !streetCore) return '';
  return `StreetNumber Eq '${streetNumber}' And StreetName Eq '${streetCore}'`;
}

/**
 * Build schema-aware read-only tool arguments from a tool's inputSchema,
 * honoring Spark _limit <= 25 caps, required parameters, and batch SparkQL _filter queries.
 */
function buildSearchToolArgs(
  tool,
  {
    address = '',
    city = '',
    state = 'TX',
    zip = '',
    mlsNumber = '',
    mlsNumbers = [],
    listingKey = '',
    page = null,
    selectFields = '',
    propertyTypeCodes = null,
    preferOpenHouses = false,
    omitDefaultStatusFilter = false
  } = {}
) {
  const schema = tool?.inputSchema || {};
  const props = schema.properties || {};
  const requiredList = Array.isArray(schema.required) ? schema.required : [];
  const propKeys = Object.keys(props);

  if (propKeys.length === 0) {
    return mlsNumber ? { listing_id: mlsNumber } : { status: 'Active', limit: 25 };
  }

  const args = {};

  const coerceForProp = (propDef, value, propName = '') => {
    const expectedType = Array.isArray(propDef?.type) ? propDef.type[0] : propDef?.type;
    if (expectedType === 'array') return Array.isArray(value) ? value : [value];
    if (expectedType === 'boolean') return Boolean(value);
    if (expectedType === 'integer' || expectedType === 'number') {
      let num = Number(value);
      // Spark _limit strictly requires an integer between 0 and 25
      if (propName === '_limit' && num > 25) num = 25;
      if (typeof propDef?.maximum === 'number' && num > propDef.maximum) num = propDef.maximum;
      if (typeof propDef?.minimum === 'number' && num < propDef.minimum) num = propDef.minimum;
      return num;
    }
    if (Array.isArray(propDef?.enum) && propDef.enum.length > 0) {
      const ciMatch = propDef.enum.find(
        (e) => String(e).toLowerCase() === String(value).toLowerCase()
      );
      if (ciMatch !== undefined) return ciMatch;
    }
    return value;
  };

  const setFirstMatchingKey = (candidates, value) => {
    if (value === undefined || value === null || value === '') return false;
    for (const candidate of candidates) {
      const exactKey = propKeys.find((k) => k.toLowerCase() === candidate.toLowerCase());
      if (exactKey) {
        args[exactKey] = coerceForProp(props[exactKey], value, exactKey);
        return true;
      }
    }
    return false;
  };

  const cleanMlsBatch = (Array.isArray(mlsNumbers) ? mlsNumbers : [])
    .map((m) => String(m || '').replace(/'/g, '').trim())
    .filter(Boolean);
  const singleMls = String(mlsNumber || '').replace(/'/g, '').trim();
  const hasTargetedLookup = Boolean(listingKey || singleMls || cleanMlsBatch.length > 0 || address);

  if (!hasTargetedLookup && !omitDefaultStatusFilter) {
    setFirstMatchingKey(
      ['status', 'standard_status', 'mls_status', 'StandardStatus', 'MlsStatus'],
      'Active'
    );
  }
  setFirstMatchingKey(['limit', 'page_size', 'per_page', 'top', '_limit', 'max_results'], 25);
  if (page !== null && page !== undefined) {
    setFirstMatchingKey(['_page', 'page'], page);
  }
  if (selectFields) {
    setFirstMatchingKey(['_select', 'select', 'fields'], selectFields);
  }
  if (propertyTypeCodes) {
    setFirstMatchingKey(['property_type_codes', 'PropertyType'], propertyTypeCodes);
  }

  // Enable photo + open house expansion whenever the tool schema supports it
  setFirstMatchingKey(
    ['include_photos', 'includePhotos', 'with_photos', 'include_media', 'photos'],
    true
  );
  setFirstMatchingKey(
    [
      'include_open_houses',
      'includeOpenHouses',
      'with_open_houses',
      'open_houses',
      'openHouses',
      'public_open_houses',
      'expand_open_houses'
    ],
    true
  );

  const expandKey = propKeys.find((k) => /^(_?expand|include|includes|sections)$/i.test(k));
  if (expandKey) {
    const expDef = props[expandKey] || {};
    const expType = Array.isArray(expDef.type) ? expDef.type[0] : expDef.type;
    if (expType === 'array') {
      const itemEnum = Array.isArray(expDef.items?.enum) ? expDef.items.enum : null;
      if (itemEnum) {
        const picked = itemEnum.filter((v) =>
          /photo|media|image|open[_-]?house|all/i.test(String(v))
        );
        if (picked.length > 0) args[expandKey] = picked;
      } else {
        args[expandKey] = ['Photos', 'OpenHouses'];
      }
    } else if (!Array.isArray(expDef.enum)) {
      args[expandKey] = preferOpenHouses ? 'OpenHouses,Photos' : 'Photos,OpenHouses';
    } else {
      const wantedPatterns = preferOpenHouses
        ? [/open[_-]?house/i, /^all$/i, /photo|media/i]
        : [/all/i, /photo|media/i, /open[_-]?house/i];
      for (const pat of wantedPatterns) {
        const matchEnum = expDef.enum.find((e) => pat.test(String(e)));
        if (matchEnum !== undefined) {
          args[expandKey] = matchEnum;
          break;
        }
      }
    }
  }

  if (listingKey) {
    setFirstMatchingKey(['listing_key', 'ListingKey', 'spark_id'], listingKey);
  }
  if (mlsNumber) {
    setFirstMatchingKey(['mls_number', 'mls_id', 'ListingId', 'listing_number'], mlsNumber);
  }
  // Spark API / FlexMLS detail & photo endpoints typically expect the 26-digit Spark ID (listingKey)
  // in listing_id / id when available, falling back to mlsNumber otherwise.
  const preferredId = listingKey || mlsNumber;
  if (preferredId) {
    setFirstMatchingKey(['listing_id', 'listing_ids', 'id'], preferredId);
  }
  if (address && !preferredId) {
    setFirstMatchingKey(
      ['address', 'street_address', 'unparsed_address', 'location'],
      address
    );
  }
  if (city && !preferredId) {
    setFirstMatchingKey(['city', 'City', 'municipality'], city);
  }
  if (state && !preferredId) {
    setFirstMatchingKey(['state', 'state_or_province', 'StateOrProvince'], state);
  }
  if (zip && !preferredId) {
    setFirstMatchingKey(['postal_code', 'zip', 'zip_code', 'PostalCode'], zip);
  }

  // OData / Spark _filter support if exposed by tool schema (e.g. ListingsListingSearch)
  if (propKeys.some((k) => k === '_filter' || k === 'filter_expression')) {
    const filterKey = propKeys.find((k) => k === '_filter' || k === 'filter_expression');
    if (cleanMlsBatch.length > 0) {
      args[filterKey] = cleanMlsBatch.map((id) => `ListingId Eq '${id}'`).join(' Or ');
    } else if (singleMls) {
      args[filterKey] = `ListingId Eq '${singleMls}'`;
    } else if (address) {
      const streetFilter = buildSparkStreetFilter(address);
      if (streetFilter) {
        args[filterKey] = streetFilter;
      }
    } else if (!args[filterKey] && !preferredId && !omitDefaultStatusFilter) {
      args[filterKey] = "StandardStatus Eq 'Active'";
    }
  }

  const queryStr = mlsNumber
    ? `Active MLS listing #${mlsNumber} including photos and upcoming public open houses`
    : address
      ? `Active MLS listing at ${address}${city ? `, ${city}` : ''} ${state} including photos and open houses`
      : 'My active MLS listings in El Paso TX with photos and upcoming open houses';

  if (Object.keys(args).length <= 1 || requiredList.some((r) => args[r] === undefined)) {
    setFirstMatchingKey(
      ['query', 'search_query', 'q', 'prompt', 'natural_language_query', 'search'],
      queryStr
    );
  }

  // Satisfy any remaining required fields with safe defaults
  for (const reqKey of requiredList) {
    if (args[reqKey] !== undefined) continue;
    const def = props[reqKey] || {};
    const itemEnum = Array.isArray(def.items?.enum) ? def.items.enum : null;
    if (/city/i.test(reqKey)) args[reqKey] = city || 'El Paso';
    else if (/state/i.test(reqKey)) args[reqKey] = state || 'TX';
    else if (/status/i.test(reqKey))
      args[reqKey] = coerceForProp(def, itemEnum?.[0] || def.enum?.[0] || 'Active', reqKey);
    else if (/query|prompt|search/i.test(reqKey)) args[reqKey] = queryStr;
    else if (/property_type_code/i.test(reqKey))
      args[reqKey] = coerceForProp(def, itemEnum?.[0] || def.enum?.[0] || 'A', reqKey);
    else if (/property_type|class/i.test(reqKey))
      args[reqKey] = coerceForProp(def, itemEnum?.[0] || def.enum?.[0] || 'Residential', reqKey);
    else if (def.default !== undefined) args[reqKey] = def.default;
  }

  return args;
}

/**
 * Build schema-aware arguments tailored specifically for Open House MCP tools
 * (avoids listing-only StandardStatus filters on Spark /v1/openhouses endpoints).
 */
function buildOpenHouseToolArgs(
  tool,
  {
    mlsNumber = '',
    listingKey = '',
    address = '',
    city = '',
    state = 'TX',
    startDateIso = '',
    endDateIso = ''
  } = {}
) {
  const schema = tool?.inputSchema || {};
  const props = schema.properties || {};
  const requiredList = Array.isArray(schema.required) ? schema.required : [];
  const propKeys = Object.keys(props);

  if (propKeys.length === 0) {
    if (listingKey || mlsNumber) {
      return { listing_id: listingKey || mlsNumber };
    }
    return startDateIso ? { start_date: startDateIso, limit: 100 } : { limit: 100 };
  }

  const args = {};

  const coerceForProp = (propDef, value) => {
    const expectedType = Array.isArray(propDef?.type) ? propDef.type[0] : propDef?.type;
    if (expectedType === 'array') return Array.isArray(value) ? value : [value];
    if (expectedType === 'boolean') return Boolean(value);
    if (expectedType === 'integer' || expectedType === 'number') {
      let num = Number(value);
      if (typeof propDef?.maximum === 'number' && num > propDef.maximum) num = propDef.maximum;
      if (typeof propDef?.minimum === 'number' && num < propDef.minimum) num = propDef.minimum;
      return num;
    }
    if (Array.isArray(propDef?.enum) && propDef.enum.length > 0) {
      const ciMatch = propDef.enum.find(
        (e) => String(e).toLowerCase() === String(value).toLowerCase()
      );
      if (ciMatch !== undefined) return ciMatch;
    }
    return value;
  };

  const setFirstMatchingKey = (candidates, value) => {
    if (value === undefined || value === null || value === '') return false;
    for (const candidate of candidates) {
      const exactKey = propKeys.find((k) => k.toLowerCase() === candidate.toLowerCase());
      if (exactKey) {
        args[exactKey] = coerceForProp(props[exactKey], value);
        return true;
      }
    }
    return false;
  };

  // Support RESO resource/entity enum tools (e.g. resource: "OpenHouse")
  setFirstMatchingKey(['resource', 'entity', 'resource_type', 'endpoint'], 'OpenHouse');

  if (listingKey) {
    setFirstMatchingKey(['listing_key', 'ListingKey', 'spark_id'], listingKey);
  }
  if (mlsNumber) {
    setFirstMatchingKey(['mls_number', 'mls_id', 'ListingId', 'listing_number'], mlsNumber);
  }
  const preferredId = listingKey || mlsNumber;
  if (preferredId) {
    setFirstMatchingKey(['listing_id', 'listing_ids', 'id'], preferredId);
  }

  // Only pass geographic / date window filters when NOT querying a single specific listing ID
  if (!preferredId) {
    setFirstMatchingKey(['limit', 'page_size', 'per_page', 'top', '_limit', 'max_results'], 25);
    if (address) {
      setFirstMatchingKey(['address', 'street_address', 'unparsed_address', 'location'], address);
    }
    if (city) {
      setFirstMatchingKey(['city', 'City', 'municipality', 'location'], city);
    }
    if (state) {
      setFirstMatchingKey(['state', 'state_or_province', 'StateOrProvince'], state);
    }
    if (startDateIso) {
      setFirstMatchingKey(
        [
          'start_date',
          'from_date',
          'min_date',
          'date_from',
          'date_start',
          'after',
          'startDate',
          'fromDate'
        ],
        startDateIso
      );
    }
    if (endDateIso) {
      setFirstMatchingKey(
        ['end_date', 'to_date', 'max_date', 'date_to', 'date_end', 'before', 'endDate', 'toDate'],
        endDateIso
      );
    }
  }

  // OData / Spark _filter on open house endpoints uses ListingId or Date (never StandardStatus)
  if (propKeys.some((k) => k === '_filter' || k === 'filter_expression')) {
    const filterKey = propKeys.find((k) => k === '_filter' || k === 'filter_expression');
    if (mlsNumber) {
      args[filterKey] = `ListingId Eq '${mlsNumber.replace(/'/g, '')}'`;
    } else if (startDateIso && !preferredId) {
      args[filterKey] = `Date Ge ${startDateIso}`;
    }
  }

  const queryStr = mlsNumber
    ? `Public open houses for MLS #${mlsNumber}`
    : address
      ? `Public open houses for ${address}`
      : 'Upcoming public open houses in El Paso TX';

  if (Object.keys(args).length === 0 || requiredList.some((r) => args[r] === undefined)) {
    setFirstMatchingKey(
      ['query', 'search_query', 'q', 'prompt', 'natural_language_query', 'search'],
      queryStr
    );
  }

  for (const reqKey of requiredList) {
    if (args[reqKey] !== undefined) continue;
    const def = props[reqKey] || {};
    if (/city/i.test(reqKey)) args[reqKey] = city || 'El Paso';
    else if (/state/i.test(reqKey)) args[reqKey] = state || 'TX';
    else if (/start|from|date/i.test(reqKey))
      args[reqKey] = startDateIso || new Date().toISOString().split('T')[0];
    else if (/end|to/i.test(reqKey))
      args[reqKey] =
        endDateIso || new Date(Date.now() + 30 * 86400 * 1000).toISOString().split('T')[0];
    else if (/status/i.test(reqKey)) args[reqKey] = coerceForProp(def, 'Active');
    else if (/query|prompt|search/i.test(reqKey)) args[reqKey] = queryStr;
    else if (def.default !== undefined) args[reqKey] = def.default;
  }

  return args;
}

function mergeOpenHouseLists(listA = [], listB = []) {
  const combined = [...(Array.isArray(listA) ? listA : []), ...(Array.isArray(listB) ? listB : [])];
  if (combined.length <= 1) return combined;
  const byKey = new Map();
  for (const oh of combined) {
    if (!oh || !oh.date) continue;
    const k = `${oh.mls_number || oh.listing_key || normalizeStreetAddress(oh.address)}::${oh.date}::${oh.start_time || ''}::${oh.end_time || ''}`;
    if (!byKey.has(k)) byKey.set(k, oh);
  }
  return Array.from(byKey.values());
}

function samePropertyTarget(a = {}, b = {}) {
  const mlsA = String(a.mls_number || '').replace(/^(?:MLS\s*[-#]?|#)/i, '').trim();
  const mlsB = String(b.mls_number || '').replace(/^(?:MLS\s*[-#]?|#)/i, '').trim();
  if (mlsA && mlsB && mlsA === mlsB) return true;

  const keyA = String(a.listing_key || '').trim();
  const keyB = String(b.listing_key || '').trim();
  if (keyA && keyB && keyA !== 'item' && keyA === keyB) return true;

  const streetA = normalizeStreetAddress((a.address || a.street_address || '').split(',')[0]);
  const streetB = normalizeStreetAddress((b.address || b.street_address || '').split(',')[0]);
  if (!streetA || !streetB) return false;
  if (streetA === streetB) return true;

  const numA = streetA.match(/^\d+/)?.[0];
  const numB = streetB.match(/^\d+/)?.[0];
  if (!numA || !numB || numA !== numB) return false;
  const wordsA = streetA.replace(/^\d+\s*/, '').split(/\s+/).filter((w) => w.length > 2);
  return wordsA.length > 0 && wordsA.some((w) => streetB.includes(w));
}

/**
 * Run an authenticated, strictly read-only MCP session against https://mcp.flexmls.com/mcp.
 */
async function queryLiveFlexmlsMcpSession({
  endpointUrl,
  memberAccessToken,
  activeFubDeals = [],
  upcomingBookings = [],
  bookedMlsNumbers = [],
  fetchImpl = fetch,
  signal
}) {
  let mcpSessionId = null;
  let rpcSeq = 1;

  async function sendRpc(method, params, { isNotification = false } = {}) {
    assertReadOnlyMcpCall(method, params);
    const reqId = isNotification ? undefined : `flexmls-rpc-${rpcSeq++}`;
    const body = {
      jsonrpc: '2.0',
      ...(reqId ? { id: reqId } : {}),
      method,
      ...(params !== undefined ? { params } : {})
    };

    const res = await fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${memberAccessToken}`,
        ...(mcpSessionId ? { 'Mcp-Session-Id': mcpSessionId } : {})
      },
      body: JSON.stringify(body),
      signal
    });

    const returnedSessionId = res.headers?.get?.('mcp-session-id');
    if (returnedSessionId) {
      mcpSessionId = returnedSessionId;
    }

    if (res.status === 401 || res.status === 403) {
      const authErr = new Error('FlexMLS member authorization expired or was revoked.');
      authErr.statusCode = 401;
      authErr.code = 'FLEXMLS_UNAUTHORIZED';
      throw authErr;
    }

    if (!res.ok) {
      const err = new Error(`FlexMLS MCP server returned HTTP ${res.status}.`);
      err.statusCode = 502;
      throw err;
    }

    if (isNotification || res.status === 202 || res.status === 204) {
      return {};
    }

    return parseMcpStreamableHttpResponse(res, reqId);
  }

  // 1. MCP Streamable HTTP handshake (gracefully falls back if stateless MCP server skips initialize)
  let discoveredTools = [];
  const callTraces = [];

  const summarizeMcpOutput = (rpcRes) => {
    const r = rpcRes?.result || {};
    const scKeys =
      r.structuredContent && typeof r.structuredContent === 'object'
        ? Object.keys(r.structuredContent).slice(0, 12)
        : null;
    const firstText = Array.isArray(r.content)
      ? r.content.find((c) => typeof c?.text === 'string')?.text || ''
      : '';
    return {
      hasError: Boolean(rpcRes?.error || r.isError),
      structuredKeys: scKeys,
      contentTypes: Array.isArray(r.content) ? r.content.map((c) => c?.type) : [],
      textSample: redactSensitiveText(firstText.slice(0, 350))
    };
  };

  const summarizeResponseShape = (rpcRes) => {
    const r = rpcRes?.result || {};
    const firstText = Array.isArray(r.content)
      ? r.content.find((c) => typeof c?.text === 'string')?.text || ''
      : '';
    const parsedFromText = firstText ? tryParseJsonFromText(firstText) : null;
    const obj =
      r.structuredContent && typeof r.structuredContent === 'object'
        ? r.structuredContent
        : parsedFromText && typeof parsedFromText === 'object'
          ? parsedFromText
          : null;

    let topKeys = null;
    let sampleItemKeys = null;
    if (obj && !Array.isArray(obj)) {
      topKeys = Object.keys(obj).slice(0, 15);
      const arr =
        obj.D?.Results ||
        obj.open_houses ||
        obj.openHouses ||
        obj.OpenHouses ||
        obj.PublicOpenHouses ||
        obj.listings ||
        obj.results ||
        obj.Results ||
        obj.value ||
        obj.data;
      if (Array.isArray(arr) && arr[0] && typeof arr[0] === 'object') {
        const first = arr[0].StandardFields && typeof arr[0].StandardFields === 'object'
          ? arr[0].StandardFields
          : arr[0];
        sampleItemKeys = Object.keys(first).slice(0, 25);
      }
    } else if (Array.isArray(obj)) {
      topKeys = [`array(${obj.length})`];
      if (obj[0] && typeof obj[0] === 'object') {
        const first = obj[0].StandardFields && typeof obj[0].StandardFields === 'object'
          ? obj[0].StandardFields
          : obj[0];
        sampleItemKeys = Object.keys(first).slice(0, 25);
      }
    }

    const errMsg = rpcRes?.error?.message
      ? redactSensitiveText(rpcRes.error.message).slice(0, 180)
      : r.isError
        ? redactSensitiveText(firstText).slice(0, 180)
        : null;

    return {
      hasError: Boolean(rpcRes?.error || r.isError),
      ...(errMsg ? { errorMessage: errMsg } : {}),
      topKeys,
      sampleItemKeys,
      mentionsOpenHouseInText: Boolean(firstText && /open[\s_-]*house/i.test(firstText))
    };
  };

  let handshakeError = null;
  let explicitEmptyToolsList = false;
  try {
    const initRes = await sendRpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'exp-syndicate-open-house-portal', version: '1.0.0' }
    });
    if (initRes?.error?.message) {
      handshakeError = redactSensitiveText(initRes.error.message).slice(0, 180);
    }
    await sendRpc('notifications/initialized', undefined, { isNotification: true }).catch(() => {});

    const allRawTools = [];
    let sawToolsArray = false;
    let nextCursor = undefined;
    for (let page = 0; page < 4; page++) {
      const toolsRes = await sendRpc('tools/list', nextCursor ? { cursor: nextCursor } : {});
      if (toolsRes?.error?.message && !handshakeError) {
        handshakeError = redactSensitiveText(toolsRes.error.message).slice(0, 180);
      }
      const rawTools = toolsRes?.result?.tools;
      if (Array.isArray(rawTools)) {
        sawToolsArray = true;
        allRawTools.push(...rawTools);
      }
      nextCursor = toolsRes?.result?.nextCursor;
      if (!nextCursor) break;
    }
    if (allRawTools.length > 0) {
      discoveredTools = allRawTools.filter(
        (t) => t?.name && !MUTATING_TOOL_PATTERN.test(String(t.name))
      );
    } else if (sawToolsArray) {
      explicitEmptyToolsList = true;
    }
  } catch (handshakeErr) {
    if (handshakeErr.code === 'FLEXMLS_UNAUTHORIZED') throw handshakeErr;
    handshakeError = redactSensitiveText(handshakeErr?.message || 'Handshake error').slice(0, 180);
    callTraces.push({
      step: 'handshake',
      error: handshakeError
    });
  }

  // If the member signed in via OAuth without toggling MCP Server ON in Flexmls AI Settings, tools/list returns []
  if (explicitEmptyToolsList) {
    return {
      allMapped: [],
      ownActiveListings: [],
      bookedActiveListings: [],
      openHouses: [],
      discoveredToolNames: [],
      openHouseToolNames: [],
      toolSchemas: [],
      handshakeError,
      searchTraces: [],
      resolvedListingKeysCount: 0,
      openHouseTraces: [],
      callTraces
    };
  }

  const dataTools = discoveredTools.filter(
    (t) => !NON_DATA_METADATA_OR_STATS_TOOL_PATTERN.test(String(t.name || ''))
  );

  const myListingsTool = dataTools.find((t) =>
    /my[_-]?listing|own[_-]?listing|agent[_-]?listing|member[_-]?listing/i.test(
      `${t.name} ${t.description || ''}`
    )
  );

  const searchTool =
    dataTools.find(
      (t) =>
        !/open[\s_-]*house/i.test(t.name) &&
        /listing.*search|search.*listing|find.*listing|list.*search|get.*listings|^listings$|search.*propert/i.test(
          t.name
        )
    ) ||
    dataTools.find(
      (t) =>
        !/open[\s_-]*house/i.test(t.name) &&
        !/photo/i.test(t.name) &&
        /listing|propert/i.test(`${t.name} ${t.description || ''}`)
    ) || {
      name: 'search_listings',
      inputSchema: { properties: { status: { type: 'string' }, limit: { type: 'integer' } } }
    };

  const detailByIdTool = dataTools.find(
    (t) =>
      t.name !== searchTool.name &&
      t.name !== myListingsTool?.name &&
      !/open[\s_-]*house/i.test(t.name) &&
      !/photo/i.test(t.name) &&
      /(?:get|fetch|read|lookup|show)[_-]?(?:listing|property)|(?:listing|property)[_-]?(?:detail|details|info|by[_-]?id)/i.test(
        t.name
      )
  );

  const dedicatedPhotoTool = dataTools.find((t) => {
    if (t.name === searchTool.name || /open[\s_-]*house/i.test(t.name)) return false;
    const reqList = Array.isArray(t?.inputSchema?.required) ? t.inputSchema.required : [];
    // Skip single-photo tools that require a specific photo_id (e.g. ListingsShowPhoto)
    if (reqList.some((r) => /^photo[_-]?id$/i.test(String(r)))) return false;
    return /photo|media|image|gallery/i.test(t.name);
  });

  const photoHydrationTools = [dedicatedPhotoTool, detailByIdTool].filter(Boolean);

  const openHouseTools = dataTools.filter((t) => {
    if (
      t.name === searchTool.name ||
      t.name === myListingsTool?.name ||
      t.name === dedicatedPhotoTool?.name ||
      t.name === detailByIdTool?.name
    ) {
      return false;
    }
    if (/open[\s_-]*house/i.test(`${t.name} ${t.description || ''}`)) {
      return true;
    }
    const schemaProps = t?.inputSchema?.properties || {};
    for (const [pk, pv] of Object.entries(schemaProps)) {
      if (/^(resource|entity|resource_type|endpoint)$/i.test(pk) && Array.isArray(pv?.enum)) {
        if (pv.enum.some((e) => /open[\s_-]*house/i.test(String(e)))) return true;
      }
    }
    return false;
  });

  const openHouseTraces = [];
  const searchTraces = [];

  const byKey = new Map();
  const ownActiveListings = [];
  const bookedActiveListings = [];
  const collectedOpenHouses = [];

  const getListingMapKey = (item) =>
    item.mls_number || item.listing_key || normalizeStreetAddress(item.address);

  const mergeInListing = (item, { isOwnListing = false, isBookedListing = false } = {}) => {
    const key = getListingMapKey(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
    } else {
      const mergedOpenHouses = mergeOpenHouseLists(
        existing.mls_open_houses,
        item.mls_open_houses
      );
      const bestKey = existing.listing_key || item.listing_key || '';
      if (!existing.has_mls_photos && item.has_mls_photos) {
        byKey.set(key, {
          ...existing,
          ...item,
          listing_key: bestKey,
          mls_open_houses: mergedOpenHouses
        });
      } else if ((item.photos?.length || 0) > (existing.photos?.length || 0)) {
        byKey.set(key, {
          ...existing,
          listing_key: bestKey,
          photos: item.photos,
          cover_image: item.cover_image,
          has_mls_photos: item.has_mls_photos,
          mls_open_houses: mergedOpenHouses
        });
      } else if (
        mergedOpenHouses.length > (existing.mls_open_houses?.length || 0) ||
        (!existing.listing_key && item.listing_key)
      ) {
        byKey.set(key, {
          ...existing,
          listing_key: bestKey,
          mls_open_houses: mergedOpenHouses
        });
      }
    }
    if (isOwnListing) {
      ownActiveListings.push(byKey.get(key));
    }
    if (isBookedListing) {
      bookedActiveListings.push(byKey.get(key));
    }
  };

  // 2. Pull member's own active listings first (pages 1..2 when 25 returned) + _select ListingKey hydration if omitted
  if (myListingsTool) {
    const mySupportsSelect = Boolean(myListingsTool?.inputSchema?.properties?._select);
    const mySupportsPage = Boolean(myListingsTool?.inputSchema?.properties?._page);
    try {
      for (let pg = 1; pg <= (mySupportsPage ? 2 : 1); pg++) {
        const ownArgs = buildSearchToolArgs(myListingsTool, {
          omitDefaultStatusFilter: true,
          page: mySupportsPage ? pg : null
        });
        const ownRes = await sendRpc('tools/call', {
          name: myListingsTool.name,
          arguments: ownArgs
        });
        const parsedOwn = extractListingsFromMcpResponse(ownRes);
        searchTraces.push({
          step: `my_listings_p${pg}`,
          tool: myListingsTool.name,
          argsKeys: Object.keys(ownArgs),
          extracted: parsedOwn.length,
          withSparkKey: parsedOwn.filter((i) => Boolean(i.listing_key)).length,
          ...summarizeResponseShape(ownRes)
        });
        callTraces.push({
          tool: myListingsTool.name,
          argsKeys: Object.keys(ownArgs),
          extractedCount: parsedOwn.length,
          output: summarizeMcpOutput(ownRes)
        });
        for (const item of parsedOwn) {
          mergeInListing(item, { isOwnListing: true });
        }
        // If default _select omitted ListingKey, explicitly fetch ListingKey,ListingId
        if (mySupportsSelect && parsedOwn.length > 0 && parsedOwn.every((i) => !i.listing_key)) {
          try {
            const keyArgs = buildSearchToolArgs(myListingsTool, {
              omitDefaultStatusFilter: true,
              page: mySupportsPage ? pg : null,
              selectFields: 'ListingKey,ListingId'
            });
            const keyRes = await sendRpc('tools/call', {
              name: myListingsTool.name,
              arguments: keyArgs
            });
            const keyItems = extractListingsFromMcpResponse(keyRes);
            searchTraces.push({
              step: `my_listings_keys_p${pg}`,
              tool: myListingsTool.name,
              extracted: keyItems.length,
              withSparkKey: keyItems.filter((i) => Boolean(i.listing_key)).length,
              ...summarizeResponseShape(keyRes)
            });
            for (const ki of keyItems) {
              mergeInListing(ki, { isOwnListing: true });
            }
          } catch {
            // Non-blocking
          }
        }
        if (parsedOwn.length < 25) break;
      }
    } catch (ownErr) {
      if (ownErr.code === 'FLEXMLS_UNAUTHORIZED') throw ownErr;
      const safeOwnErr = redactSensitiveText(ownErr?.message || 'Tool failed');
      searchTraces.push({ step: 'my_listings', tool: myListingsTool.name, error: safeOwnErr });
      callTraces.push({
        tool: myListingsTool.name,
        error: safeOwnErr
      });
    }
  }

  // Collect all upcoming Syndicate Open House booked targets upfront so we can batch-resolve their 26-digit Spark listing_keys
  const uniqueBookedTargets = [];
  for (const b of upcomingBookings || []) {
    if (!b) continue;
    const mlsFromId = String(b.listing_id || '').startsWith('MLS-')
      ? String(b.listing_id).replace(/^MLS-/i, '')
      : String(b.listing_id || '').startsWith('flexmls-')
        ? String(b.listing_id).replace(/^flexmls-/i, '')
        : '';
    const mlsNum = String(
      b.mls_number ||
        mlsFromId ||
        String(b.notes || '').match(/MLS\s*#?\s*([0-9]{5,10})/i)?.[1] ||
        ''
    ).trim();
    const addr = String(b.listing_address || '').trim();
    if (!mlsNum && !addr) continue;
    const stub = { mls_number: mlsNum, address: addr };
    if (!uniqueBookedTargets.some((u) => samePropertyTarget(u, stub))) {
      uniqueBookedTargets.push(stub);
    }
  }
  for (const rawMls of bookedMlsNumbers || []) {
    const cleanMls = String(rawMls || '').replace(/^(?:MLS\s*[-#]?|#)/i, '').trim();
    if (!cleanMls) continue;
    const stub = { mls_number: cleanMls, address: '' };
    if (!uniqueBookedTargets.some((u) => samePropertyTarget(u, stub))) {
      uniqueBookedTargets.push(stub);
    }
  }

  // 3. Broad active search + batched team/booked MLS# & street-address resolution (_limit <= 25)
  if (activeFubDeals.length === 0 && uniqueBookedTargets.length === 0) {
    try {
      const broadArgs = buildSearchToolArgs(searchTool, {});
      const broadRes = await sendRpc('tools/call', {
        name: searchTool.name,
        arguments: broadArgs
      });
      const parsedBroad = extractListingsFromMcpResponse(broadRes);
      callTraces.push({
        tool: searchTool.name,
        argsKeys: Object.keys(broadArgs),
        extractedCount: parsedBroad.length,
        output: summarizeMcpOutput(broadRes)
      });
      for (const item of parsedBroad) {
        mergeInListing(item, { isOwnListing: true });
      }
    } catch (broadErr) {
      if (broadErr.code === 'FLEXMLS_UNAUTHORIZED') throw broadErr;
      // Retry without default _filter if StandardStatus filter was rejected
      try {
        const fallbackBroadArgs = buildSearchToolArgs(searchTool, {
          omitDefaultStatusFilter: true
        });
        const fallbackBroadRes = await sendRpc('tools/call', {
          name: searchTool.name,
          arguments: fallbackBroadArgs
        });
        for (const item of extractListingsFromMcpResponse(fallbackBroadRes)) {
          mergeInListing(item, { isOwnListing: true });
        }
      } catch {
        callTraces.push({
          tool: searchTool.name,
          error: redactSensitiveText(broadErr?.message || 'Search failed')
        });
        if (byKey.size === 0 && discoveredTools.length === 0) {
          throw broadErr;
        }
      }
    }
  } else {
    // 3a. Batch-lookup all known team FUB + booked MLS numbers in groups of 10 via Spark _filter (or individual tool calls)
    const searchSupportsFilter = Boolean(
      searchTool?.inputSchema?.properties?._filter ||
        searchTool?.inputSchema?.properties?.filter_expression
    );
    const searchSupportsSelect = Boolean(searchTool?.inputSchema?.properties?._select);
    const searchHasPropTypeCodes = Boolean(
      searchTool?.inputSchema?.properties?.property_type_codes
    );

    const needsMlsResolution = (mlsId) => {
      const existing = byKey.get(mlsId);
      return !existing || !existing.listing_key;
    };

    const wantedMlsSet = new Set();
    for (const d of activeFubDeals) {
      const m = String(d?.customMlsNumber || '').trim();
      if (m && needsMlsResolution(m)) wantedMlsSet.add(m);
    }
    for (const stub of uniqueBookedTargets) {
      const m = String(stub?.mls_number || '').trim();
      if (m && needsMlsResolution(m)) wantedMlsSet.add(m);
    }
    const wantedMlsList = Array.from(wantedMlsSet).slice(0, 40);

    if (wantedMlsList.length > 0 && searchSupportsFilter) {
      const mlsChunkSize = 10;
      const chunks = [];
      for (let i = 0; i < wantedMlsList.length; i += mlsChunkSize) {
        chunks.push(wantedMlsList.slice(i, i + mlsChunkSize));
      }

      await Promise.allSettled(
        chunks.map(async (chunk, cIdx) => {
          const runChunkSearch = async ({ propertyTypeCodes = null, selectFields = '' } = {}) => {
            const batchArgs = buildSearchToolArgs(searchTool, {
              mlsNumbers: chunk,
              propertyTypeCodes,
              selectFields
            });
            const batchRes = await sendRpc('tools/call', {
              name: searchTool.name,
              arguments: batchArgs
            });
            const items = extractListingsFromMcpResponse(batchRes);
            if (searchTraces.length < 10) {
              searchTraces.push({
                step: selectFields ? `batch_keys_${cIdx}` : `batch_mls_${cIdx}`,
                tool: searchTool.name,
                argsKeys: Object.keys(batchArgs),
                extracted: items.length,
                withSparkKey: items.filter((i) => Boolean(i.listing_key)).length,
                ...summarizeResponseShape(batchRes)
              });
            }
            for (const item of items) {
              const isBooked = uniqueBookedTargets.some((s) => samePropertyTarget(item, s));
              mergeInListing(item, { isBookedListing: isBooked });
            }
            return items;
          };

          try {
            let items = await runChunkSearch();
            if (items.length === 0 && searchHasPropTypeCodes) {
              items = await runChunkSearch({ propertyTypeCodes: ['A'] });
            }
            if (
              searchSupportsSelect &&
              items.length > 0 &&
              items.every((i) => !i.listing_key)
            ) {
              await runChunkSearch({ selectFields: 'ListingKey,ListingId' });
            }
          } catch (batchErr) {
            if (batchErr.code === 'FLEXMLS_UNAUTHORIZED') throw batchErr;
            if (searchTraces.length < 10) {
              searchTraces.push({
                step: `batch_mls_${cIdx}`,
                tool: searchTool.name,
                error: redactSensitiveText(batchErr?.message || 'Batch search failed')
              });
            }
            // Retry with property_type_codes=['A'] if batch failed due to required property_type_codes
            let retryWorked = false;
            if (searchHasPropTypeCodes) {
              try {
                const retryItems = await runChunkSearch({ propertyTypeCodes: ['A'] });
                retryWorked = retryItems.length > 0;
                if (
                  searchSupportsSelect &&
                  retryItems.length > 0 &&
                  retryItems.every((i) => !i.listing_key)
                ) {
                  await runChunkSearch({
                    propertyTypeCodes: ['A'],
                    selectFields: 'ListingKey,ListingId'
                  });
                }
              } catch (retryErr) {
                if (searchTraces.length < 10) {
                  searchTraces.push({
                    step: `batch_mls_retry_${cIdx}`,
                    tool: searchTool.name,
                    error: redactSensitiveText(retryErr?.message || 'Retry failed')
                  });
                }
              }
            }
            if (!retryWorked) {
              // Fallback to individual single-MLS lookups if Or syntax wasn't accepted
              await Promise.allSettled(
                chunk.map(async (singleId) => {
                  const sArgs = buildSearchToolArgs(detailByIdTool || searchTool, {
                    mlsNumber: singleId,
                    propertyTypeCodes: searchHasPropTypeCodes ? ['A'] : null
                  });
                  const sRes = await sendRpc('tools/call', {
                    name: (detailByIdTool || searchTool).name,
                    arguments: sArgs
                  });
                  for (const item of extractListingsFromMcpResponse(sRes)) {
                    const isBooked = uniqueBookedTargets.some((s) => samePropertyTarget(item, s));
                    mergeInListing(item, { isBookedListing: isBooked });
                  }
                })
              );
            }
          }
        })
      );
    } else if (wantedMlsList.length > 0 && discoveredTools.length > 0) {
      const targetTool = detailByIdTool || searchTool;
      const batchSize = 5;
      for (let i = 0; i < wantedMlsList.length; i += batchSize) {
        const batch = wantedMlsList.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map(async (mlsId) => {
            const sArgs = buildSearchToolArgs(targetTool, { mlsNumber: mlsId });
            const sRes = await sendRpc('tools/call', {
              name: targetTool.name,
              arguments: sArgs
            });
            for (const item of extractListingsFromMcpResponse(sRes)) {
              const isBooked = uniqueBookedTargets.some((s) => samePropertyTarget(item, s));
              mergeInListing(item, { isBookedListing: isBooked });
            }
          })
        );
      }
    }

    // 3b. Address-based lookup for any FUB deal or booked property that still isn't in byKey (e.g. "5304 Cornell Ave")
    const addressCandidates = [];
    const currentMatchedDeals = matchFlexmlsListingsToFubDeals(
      Array.from(byKey.values()),
      activeFubDeals
    );
    const matchedDealIds = new Set(currentMatchedDeals.map((m) => String(m.fub_deal_id)));

    for (const deal of activeFubDeals) {
      if (matchedDealIds.has(String(deal.id))) continue;
      const street = deal.customAddressLine1 || deal.name || '';
      if (street) {
        addressCandidates.push({
          address: street,
          city: deal.customCity || 'El Paso',
          state: deal.customState || 'TX',
          zip: deal.customPostalCode || '',
          mlsNumber: deal.customMlsNumber || '',
          isBooked: false
        });
      }
    }
    for (const stub of uniqueBookedTargets) {
      if (Array.from(byKey.values()).some((l) => samePropertyTarget(l, stub))) continue;
      if (stub.address || stub.mls_number) {
        addressCandidates.push({
          address: stub.address || '',
          city: 'El Paso',
          state: 'TX',
          zip: '',
          mlsNumber: stub.mls_number || '',
          isBooked: true
        });
      }
    }

    const cappedAddressCandidates = addressCandidates.slice(0, 18);
    const addrBatchSize = 5;
    for (let i = 0; i < cappedAddressCandidates.length; i += addrBatchSize) {
      const batch = cappedAddressCandidates.slice(i, i + addrBatchSize);
      await Promise.allSettled(
        batch.map(async (cand) => {
          const chosenTool = cand.mlsNumber && detailByIdTool ? detailByIdTool : searchTool;
          const args = buildSearchToolArgs(chosenTool, {
            address: cand.address,
            city: cand.city,
            state: cand.state,
            zip: cand.zip,
            mlsNumber: cand.mlsNumber
          });
          const rpcRes = await sendRpc('tools/call', {
            name: chosenTool.name,
            arguments: args
          });
          const items = extractListingsFromMcpResponse(rpcRes);
          for (const item of items) {
            const matchesBook =
              cand.isBooked || uniqueBookedTargets.some((s) => samePropertyTarget(item, s));
            mergeInListing(item, { isBookedListing: matchesBook });
          }
          collectedOpenHouses.push(...extractOpenHousesFromMcpResponse(rpcRes, items[0] || cand));
        })
      );
    }

    // Fallback: if byKey is still empty after targeted FUB/booking queries, run one broad search (_limit <= 25)
    if (byKey.size === 0) {
      try {
        const broadArgs = buildSearchToolArgs(searchTool, { omitDefaultStatusFilter: true });
        const broadRes = await sendRpc('tools/call', {
          name: searchTool.name,
          arguments: broadArgs
        });
        for (const item of extractListingsFromMcpResponse(broadRes)) {
          mergeInListing(item);
        }
      } catch {
        // Non-blocking
      }
    }

    // Ensure bookedActiveListings tracks every resolved booked property in byKey
    for (const item of byKey.values()) {
      if (
        uniqueBookedTargets.some((stub) => samePropertyTarget(item, stub)) &&
        !bookedActiveListings.includes(item)
      ) {
        bookedActiveListings.push(item);
      }
    }
  }

  // 4. Hydrate full accurate photo galleries if a separate media or detail tool is exposed and photos were omitted
  if (photoHydrationTools.length > 0) {
    const candidatesNeedingPhotos = Array.from(byKey.values())
      .filter(
        (l) =>
          l.status === 'active' &&
          (!l.has_mls_photos || (l.photos?.length || 0) <= 1) &&
          (l.mls_number || l.listing_key)
      )
      .slice(0, 50);

    const batchSize = 8;
    for (let i = 0; i < candidatesNeedingPhotos.length; i += batchSize) {
      const batch = candidatesNeedingPhotos.slice(i, i + batchSize);
      await Promise.allSettled(
        batch.map(async (listing) => {
          const mapKey = getListingMapKey(listing);

          for (const tool of photoHydrationTools) {
            const toolReq = Array.isArray(tool?.inputSchema?.required)
              ? tool.inputSchema.required
              : [];
            if (
              toolReq.some((r) => /^listing_key$/i.test(String(r))) &&
              !listing.listing_key
            ) {
              continue;
            }
            // Attempt 1: prefer Spark 26-digit listing_key + mls_number
            const primaryArgs = buildSearchToolArgs(tool, {
              mlsNumber: listing.mls_number,
              listingKey: listing.listing_key
            });

            let extractedPhotos = [];
            try {
              const res1 = await sendRpc('tools/call', {
                name: tool.name,
                arguments: primaryArgs
              });
              for (const dItem of extractListingsFromMcpResponse(res1)) {
                mergeInListing(dItem);
              }
              collectedOpenHouses.push(...extractOpenHousesFromMcpResponse(res1, listing));
              extractedPhotos = extractPhotosFromMcpResponse(res1, listing.address);
            } catch {
              // Fall through to alternate ID attempt
            }

            // Attempt 2: if tool took listing_id=listingKey and returned 0 photos, retry with mls_number
            if (
              extractedPhotos.length === 0 &&
              listing.mls_number &&
              listing.listing_key &&
              listing.mls_number !== listing.listing_key
            ) {
              try {
                const altArgs = buildSearchToolArgs(tool, {
                  mlsNumber: listing.mls_number,
                  listingKey: ''
                });
                if (JSON.stringify(altArgs) !== JSON.stringify(primaryArgs)) {
                  const res2 = await sendRpc('tools/call', {
                    name: tool.name,
                    arguments: altArgs
                  });
                  for (const dItem of extractListingsFromMcpResponse(res2)) {
                    mergeInListing(dItem);
                  }
                  collectedOpenHouses.push(...extractOpenHousesFromMcpResponse(res2, listing));
                  extractedPhotos = extractPhotosFromMcpResponse(res2, listing.address);
                }
              } catch {
                // Non-blocking
              }
            }

            if (extractedPhotos.length > 0) {
              const cur = byKey.get(mapKey) || listing;
              byKey.set(mapKey, {
                ...cur,
                cover_image: extractedPhotos[0].url,
                has_mls_photos: true,
                photos: extractedPhotos
              });
              break;
            }
          }
        })
      );
    }
  }

  // 5. Query dedicated FlexMLS Open House MCP tool(s) AND targeted per-booking detail/open-house lookups
  for (const item of byKey.values()) {
    if (Array.isArray(item.mls_open_houses) && item.mls_open_houses.length > 0) {
      collectedOpenHouses.push(...item.mls_open_houses);
    }
  }

  // Use a 36-hour lookback from UTC so US Mountain Time evenings never filter out today's open houses
  const yesterdayIso = new Date(Date.now() - 36 * 3600 * 1000).toISOString().split('T')[0];
  const endWindowIso = new Date(Date.now() + 45 * 86400 * 1000).toISOString().split('T')[0];

  const hasOpenHouseForTarget = (target) =>
    collectedOpenHouses.some((oh) => samePropertyTarget(target, oh));

  // Build prioritized target list: properties with upcoming Syndicate bookings FIRST, then active team listings
  const prioritizedTargets = [];
  for (const stub of uniqueBookedTargets) {
    const matchedListing = Array.from(byKey.values()).find((l) => samePropertyTarget(l, stub));
    const candidate = matchedListing || stub;
    if (!prioritizedTargets.some((t) => samePropertyTarget(t, candidate))) {
      prioritizedTargets.push({ ...candidate, _isBookedTarget: true });
    }
  }
  for (const l of byKey.values()) {
    if (prioritizedTargets.length >= 36) break;
    if (l.status !== 'active' || (!l.mls_number && !l.listing_key)) continue;
    if (!prioritizedTargets.some((t) => samePropertyTarget(t, l))) {
      prioritizedTargets.push(l);
    }
  }

  for (const ohTool of openHouseTools) {
    const ohSchemaProps = ohTool?.inputSchema?.properties || {};
    const ohPropKeys = Object.keys(ohSchemaProps);
    const ohRequired = Array.isArray(ohTool?.inputSchema?.required)
      ? ohTool.inputSchema.required
      : [];
    const requiresListingId = ohRequired.some((r) => /listing|mls|id|key/i.test(r));
    const supportsTargetedLookup =
      ohPropKeys.some((k) =>
        /listing|mls|id|key|address|street|location|filter|query|prompt|search|^q$/i.test(k)
      );

    // 5a. Broad upcoming open house query when tool accepts parameters and does not require a single listing ID
    if (!requiresListingId && ohPropKeys.length > 0) {
      try {
        const broadOhArgs = buildOpenHouseToolArgs(ohTool, {
          city: 'El Paso',
          state: 'TX',
          startDateIso: yesterdayIso,
          endDateIso: endWindowIso
        });
        const ohRes = await sendRpc('tools/call', {
          name: ohTool.name,
          arguments: broadOhArgs
        });
        const ohItems = extractOpenHousesFromMcpResponse(ohRes);
        collectedOpenHouses.push(...ohItems);
        const shape = summarizeResponseShape(ohRes);
        openHouseTraces.push({
          step: 'broad_oh',
          tool: ohTool.name,
          argsKeys: Object.keys(broadOhArgs),
          extractedOpenHouses: ohItems.length,
          ...shape
        });
        callTraces.push({
          tool: ohTool.name,
          argsKeys: Object.keys(broadOhArgs),
          extractedOpenHouses: ohItems.length,
          output: summarizeMcpOutput(ohRes)
        });
      } catch (ohErr) {
        if (ohErr.code === 'FLEXMLS_UNAUTHORIZED') throw ohErr;
        const safeErr = redactSensitiveText(ohErr?.message || 'Open house tool failed');
        openHouseTraces.push({ step: 'broad_oh', tool: ohTool.name, error: safeErr });
        callTraces.push({
          tool: ohTool.name,
          error: safeErr
        });
      }
    }

    // 5b. Targeted per-property open house lookup for booked/active listings still missing open houses
    if (requiresListingId || supportsTargetedLookup) {
      const requiresSparkKeyOnly =
        ohRequired.some((r) => /^(listing_key|spark_id)$/i.test(String(r))) &&
        !ohPropKeys.some((k) => /^(mls_number|mls_id|ListingId)$/i.test(k));

      const targetsNeedingOh = (
        requiresListingId
          ? prioritizedTargets
          : prioritizedTargets.filter((t) => t._isBookedTarget && !hasOpenHouseForTarget(t))
      )
        .filter((t) => {
          if (hasOpenHouseForTarget(t)) return false;
          if (requiresSparkKeyOnly && !t.listing_key) {
            if (openHouseTraces.length < 12) {
              openHouseTraces.push({
                step: 'skipped_no_spark_key',
                tool: ohTool.name,
                mls: t.mls_number || null
              });
            }
            return false;
          }
          return Boolean(t.mls_number || t.listing_key || t.address);
        })
        .slice(0, 36);

      const batchSize = 8;
      for (let i = 0; i < targetsNeedingOh.length; i += batchSize) {
        const batch = targetsNeedingOh.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map(async (target) => {
            const primaryOhArgs = buildOpenHouseToolArgs(ohTool, {
              mlsNumber: target.mls_number || '',
              listingKey: target.listing_key || '',
              address: (target.street_address || target.address || '').split(',')[0]?.trim() || '',
              startDateIso: yesterdayIso,
              endDateIso: endWindowIso
            });

            let foundItems = [];
            try {
              const res1 = await sendRpc('tools/call', {
                name: ohTool.name,
                arguments: primaryOhArgs
              });
              foundItems = extractOpenHousesFromMcpResponse(res1, target);
              collectedOpenHouses.push(...foundItems);
              if (openHouseTraces.length < 10) {
                openHouseTraces.push({
                  step: 'targeted_oh_1',
                  tool: ohTool.name,
                  mls: target.mls_number || null,
                  argsKeys: Object.keys(primaryOhArgs),
                  extractedOpenHouses: foundItems.length,
                  ...summarizeResponseShape(res1)
                });
              }
            } catch (e1) {
              if (openHouseTraces.length < 10) {
                openHouseTraces.push({
                  step: 'targeted_oh_1',
                  tool: ohTool.name,
                  mls: target.mls_number || null,
                  error: redactSensitiveText(e1?.message || 'Failed')
                });
              }
            }

            // Retry with 6-digit mls_number when 26-digit Spark listingKey was tried first and returned 0
            if (
              foundItems.length === 0 &&
              target.mls_number &&
              target.listing_key &&
              target.mls_number !== target.listing_key
            ) {
              try {
                const altOhArgs = buildOpenHouseToolArgs(ohTool, {
                  mlsNumber: target.mls_number,
                  listingKey: '',
                  address:
                    (target.street_address || target.address || '').split(',')[0]?.trim() || '',
                  startDateIso: yesterdayIso,
                  endDateIso: endWindowIso
                });
                if (JSON.stringify(altOhArgs) !== JSON.stringify(primaryOhArgs)) {
                  const res2 = await sendRpc('tools/call', {
                    name: ohTool.name,
                    arguments: altOhArgs
                  });
                  const altItems = extractOpenHousesFromMcpResponse(res2, target);
                  collectedOpenHouses.push(...altItems);
                  if (openHouseTraces.length < 12) {
                    openHouseTraces.push({
                      step: 'targeted_oh_2_mls',
                      tool: ohTool.name,
                      mls: target.mls_number,
                      argsKeys: Object.keys(altOhArgs),
                      extractedOpenHouses: altItems.length,
                      ...summarizeResponseShape(res2)
                    });
                  }
                }
              } catch {
                // Non-blocking
              }
            }
          })
        );
      }
    }
  }

  // 5b-extra: If searchTool itself exposes an explicit open-house filter property (e.g. has_open_house / open_house), query it once
  const searchSchemaProps = searchTool?.inputSchema?.properties || {};
  const searchOhFilterKey = Object.keys(searchSchemaProps).find((k) =>
    /^(has_open_house|has_open_houses|open_house|open_house_only|with_open_house|upcoming_open_houses|open_house_date|open_house_start_date)$/i.test(
      k
    )
  );
  if (searchOhFilterKey) {
    try {
      const fDef = searchSchemaProps[searchOhFilterKey] || {};
      const fType = Array.isArray(fDef.type) ? fDef.type[0] : fDef.type;
      const searchOhArgs = {
        ...buildSearchToolArgs(searchTool, { preferOpenHouses: true }),
        [searchOhFilterKey]: fType === 'string' ? yesterdayIso : true
      };
      const sOhRes = await sendRpc('tools/call', {
        name: searchTool.name,
        arguments: searchOhArgs
      });
      for (const sItem of extractListingsFromMcpResponse(sOhRes)) {
        mergeInListing(sItem);
        if (Array.isArray(sItem.mls_open_houses)) collectedOpenHouses.push(...sItem.mls_open_houses);
      }
      const directSearchOh = extractOpenHousesFromMcpResponse(sOhRes);
      collectedOpenHouses.push(...directSearchOh);
      openHouseTraces.push({
        step: 'search_oh_filter',
        tool: searchTool.name,
        argsKeys: Object.keys(searchOhArgs),
        extractedOpenHouses: directSearchOh.length,
        ...summarizeResponseShape(sOhRes)
      });
    } catch {
      // Non-blocking
    }
  }

  // 5c. Fallback: ONLY when no dedicated openHouseTools exist on the MCP server,
  // hydrate detailByIdTool for booked properties in case open houses are embedded inside listing detail records.
  if (openHouseTools.length === 0 && detailByIdTool) {
    const detailFallbackTool = detailByIdTool;
    const bookedStillMissingOh = prioritizedTargets
      .filter(
        (t) =>
          t._isBookedTarget && !hasOpenHouseForTarget(t) && (t.mls_number || t.listing_key)
      )
      .slice(0, 16);

    const batchSize = 5;
    for (let i = 0; i < bookedStillMissingOh.length; i += batchSize) {
      const batch = bookedStillMissingOh.slice(i, i + batchSize);
      await Promise.allSettled(
        batch.map(async (target) => {
          const primaryDetailArgs = buildSearchToolArgs(detailFallbackTool, {
            mlsNumber: target.mls_number || '',
            listingKey: target.listing_key || '',
            preferOpenHouses: true
          });
          let detailOh = [];
          try {
            const dRes1 = await sendRpc('tools/call', {
              name: detailFallbackTool.name,
              arguments: primaryDetailArgs
            });
            for (const dItem of extractListingsFromMcpResponse(dRes1)) {
              mergeInListing(dItem, { isBookedListing: true });
              if (Array.isArray(dItem.mls_open_houses)) detailOh.push(...dItem.mls_open_houses);
            }
            const directOh1 = extractOpenHousesFromMcpResponse(dRes1, target);
            detailOh.push(...directOh1);
            collectedOpenHouses.push(...detailOh);
            if (openHouseTraces.length < 14) {
              openHouseTraces.push({
                step: 'detail_oh_1',
                tool: detailFallbackTool.name,
                mls: target.mls_number || null,
                argsKeys: Object.keys(primaryDetailArgs),
                extractedOpenHouses: detailOh.length,
                ...summarizeResponseShape(dRes1)
              });
            }
          } catch (dErr1) {
            if (openHouseTraces.length < 14) {
              openHouseTraces.push({
                step: 'detail_oh_1',
                tool: detailFallbackTool.name,
                mls: target.mls_number || null,
                error: redactSensitiveText(dErr1?.message || 'Detail failed')
              });
            }
          }

          if (
            detailOh.length === 0 &&
            target.mls_number &&
            target.listing_key &&
            target.mls_number !== target.listing_key
          ) {
            try {
              const altDetailArgs = buildSearchToolArgs(detailFallbackTool, {
                mlsNumber: target.mls_number,
                listingKey: '',
                preferOpenHouses: true
              });
              if (JSON.stringify(altDetailArgs) !== JSON.stringify(primaryDetailArgs)) {
                const dRes2 = await sendRpc('tools/call', {
                  name: detailFallbackTool.name,
                  arguments: altDetailArgs
                });
                let altDetailOh = [];
                for (const dItem of extractListingsFromMcpResponse(dRes2)) {
                  mergeInListing(dItem, { isBookedListing: true });
                  if (Array.isArray(dItem.mls_open_houses))
                    altDetailOh.push(...dItem.mls_open_houses);
                }
                altDetailOh.push(...extractOpenHousesFromMcpResponse(dRes2, target));
                collectedOpenHouses.push(...altDetailOh);
                if (openHouseTraces.length < 16) {
                  openHouseTraces.push({
                    step: 'detail_oh_2_mls',
                    tool: detailFallbackTool.name,
                    mls: target.mls_number,
                    argsKeys: Object.keys(altDetailArgs),
                    extractedOpenHouses: altDetailOh.length,
                    ...summarizeResponseShape(dRes2)
                  });
                }
              }
            } catch {
              // Non-blocking
            }
          }
        })
      );
    }
  }

  // Final sweep: merge any newly attached listing mls_open_houses and deduplicate
  for (const item of byKey.values()) {
    if (Array.isArray(item.mls_open_houses) && item.mls_open_houses.length > 0) {
      collectedOpenHouses.push(...item.mls_open_houses);
    }
  }
  const dedupedOpenHouses = mergeOpenHouseLists(collectedOpenHouses, []);

  // Save non-secret local schema & call diagnostics to /tmp in local dev to inspect exact FlexMLS MCP tool definitions
  if (
    String(process.env.VERCEL_ENV || '').toLowerCase() !== 'production' &&
    String(process.env.NODE_ENV || '').toLowerCase() !== 'production'
  ) {
    try {
      fs.writeFileSync(
        '/tmp/flexmls-mcp-diag.json',
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            fubDealsCount: activeFubDeals.length,
            totalExtracted: byKey.size,
            discoveredTools: discoveredTools.map((t) => ({
              name: t.name,
              description: t.description || '',
              inputSchema: t.inputSchema || {}
            })),
            callTraces
          },
          null,
          2
        ),
        'utf8'
      );
    } catch {
      // ignore if /tmp write unavailable
    }
  }

  const toolSchemas = discoveredTools.map((t) => ({
    name: t.name,
    params: Object.keys(t.inputSchema?.properties || {}).slice(0, 20),
    required: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : []
  }));

  const resolvedListingKeysCount = Array.from(byKey.values()).filter((l) =>
    Boolean(l.listing_key)
  ).length;

  return {
    allMapped: Array.from(byKey.values()),
    ownActiveListings,
    bookedActiveListings,
    openHouses: dedupedOpenHouses,
    discoveredToolNames: discoveredTools.map((t) => t.name),
    openHouseToolNames: openHouseTools.map((t) => t.name),
    toolSchemas,
    handshakeError,
    searchTraces,
    resolvedListingKeysCount,
    openHouseTraces,
    callTraces
  };
}

/**
 * Execute a read-only MCP tool call against FlexMLS using the caller's own OAuth bearer token,
 * or serve deterministic synthetic fixtures in isolated fixture mode.
 */
export async function fetchFlexmlsActiveListingsForMember({
  env = process.env,
  authenticatedUser,
  memberAccessToken = null,
  fixtureScenario = 'active',
  forceRefresh = false,
  cache = null,
  fetchImpl = fetch,
  fubDealsOverride = null,
  bookingsOverride = null,
  bookedMlsNumbers = [],
  timeoutMs = 28000
} = {}) {
  const config = getFlexmlsRuntimeConfig(env);

  if (!config.enabled || config.mode === 'disabled') {
    return {
      enabled: false,
      mode: 'disabled',
      connected: false,
      listings: [],
      fromCache: false,
      message: 'FlexMLS MCP adapter is disabled by default.'
    };
  }

  if (!authenticatedUser?.id || !authenticatedUser?.email) {
    const err = new Error('Authenticated user session is required to query FlexMLS listings.');
    err.statusCode = 401;
    throw err;
  }

  const cacheScope = `v6:${config.mode}:${fixtureScenario}`;
  if (cache && !forceRefresh) {
    const cached = cache.get(authenticatedUser, cacheScope);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  // Local / CI credential-free fixture mode
  if (config.mode === 'fixture') {
    if (fixtureScenario === 'timeout') {
      const err = new Error('FlexMLS MCP request timed out after 10000ms.');
      err.code = 'MCP_TIMEOUT';
      err.statusCode = 504;
      throw err;
    }

    if (fixtureScenario === 'mcp_error') {
      extractListingsFromMcpResponse({
        jsonrpc: '2.0',
        id: 'fixture-err',
        error: { code: -32000, message: 'Upstream FlexMLS MCP search_listings service unavailable.' }
      });
    }

    if (fixtureScenario === 'auth_boundary') {
      return {
        enabled: true,
        mode: 'fixture',
        connected: false,
        authRequired: true,
        listings: [],
        fromCache: false,
        boundaryReason:
          'Sign in with your personal FlexMLS account to load live MLS listings and photos.'
      };
    }

    if (fixtureScenario === 'empty') {
      const emptyResult = {
        enabled: true,
        mode: 'fixture',
        connected: true,
        listings: [],
        totalMatched: 0,
        viewerEmail: authenticatedUser.email.toLowerCase(),
        fromCache: false,
        syncedAt: new Date().toISOString()
      };
      if (cache) cache.set(authenticatedUser, emptyResult, cacheScope);
      return emptyResult;
    }

    const fakeMcpPayload = buildFakeFlexmlsToolPayload({
      memberLabel: authenticatedUser.email
    });
    const mapped = extractListingsFromMcpResponse(fakeMcpPayload);
    const matched = matchFlexmlsListingsToFubDeals(
      mapped,
      fubDealsOverride || FAKE_FUB_ACTIVE_DEALS
    );
    const fixtureOpenHouses = matched.flatMap((l) => l.mls_open_houses || []);

    const payload = {
      enabled: true,
      mode: 'fixture',
      connected: true,
      listings: matched,
      openHouses: fixtureOpenHouses,
      totalMatched: matched.length,
      unmatchedFilteredOut: mapped.length - matched.length,
      viewerEmail: authenticatedUser.email.toLowerCase(),
      fromCache: false,
      syncedAt: new Date().toISOString()
    };

    if (cache) cache.set(authenticatedUser, payload, cacheScope);
    return payload;
  }

  // Live mode safety & compliance boundaries
  if (!config.mlsDisplayApproved) {
    return {
      enabled: false,
      mode: 'blocked_mls_policy',
      connected: false,
      authRequired: true,
      listings: [],
      fromCache: false,
      boundaryReason:
        'Live FlexMLS display is gated off because FLEXMLS_MLS_DISPLAY_APPROVED is set to false.'
    };
  }

  if (!memberAccessToken) {
    return {
      enabled: true,
      mode: 'live',
      connected: false,
      authRequired: true,
      listings: [],
      viewerEmail: authenticatedUser.email.toLowerCase(),
      fromCache: false,
      boundaryReason:
        'Connect your personal FlexMLS account to stream live MLS Open House listings and high-resolution photos.'
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const [activeFubDeals, upcomingBookings] = await Promise.all([
      Array.isArray(fubDealsOverride)
        ? Promise.resolve(filterActiveFubDeals(fubDealsOverride))
        : fetchActiveFubSellerDeals({ env, fetchImpl }).catch(() => []),
      Array.isArray(bookingsOverride)
        ? Promise.resolve(bookingsOverride)
        : fetchUpcomingSyndicateBookings({ env }).catch(() => [])
    ]);

    const {
      allMapped,
      ownActiveListings,
      bookedActiveListings,
      openHouses,
      discoveredToolNames,
      openHouseToolNames,
      toolSchemas,
      handshakeError,
      searchTraces,
      resolvedListingKeysCount,
      openHouseTraces,
      callTraces
    } = await queryLiveFlexmlsMcpSession({
      endpointUrl: config.endpointUrl,
      memberAccessToken,
      activeFubDeals,
      upcomingBookings,
      bookedMlsNumbers,
      fetchImpl,
      signal: controller.signal
    });

    let listings =
      activeFubDeals.length > 0
        ? matchFlexmlsListingsToFubDeals(allMapped, activeFubDeals, {
            extraOwnActiveListings: [...ownActiveListings, ...bookedActiveListings]
          })
        : allMapped.filter((l) => l.status === 'active');

    // If FUB matching yielded 0 but FlexMLS returned active listings directly, surface those active listings
    if (listings.length === 0 && allMapped.length > 0) {
      listings = allMapped.filter((l) => l.status === 'active');
    }

    const mcpSetupRequired = discoveredToolNames.length === 0 && allMapped.length === 0;
    const firstError = handshakeError || callTraces?.find((c) => c.error)?.error || null;
    const diagnosticHint = mcpSetupRequired
      ? `FlexMLS signed in, but returned 0 MCP tools.${
          firstError ? ` (${firstError})` : ''
        } In Flexmls, open Menu -> Preferences -> AI Settings, toggle MCP Server to ON, accept the Terms of Use, and click Reconnect FlexMLS.`
      : listings.length === 0
        ? `FlexMLS connected (${discoveredToolNames.length} MCP tools discovered: ${
            discoveredToolNames.join(', ') || 'none'
          }), but 0 active listings matched.${firstError ? ` Note: ${firstError}` : ''}`
        : null;

    const safeOpenHouses = Array.isArray(openHouses) ? openHouses : [];

    const payload = {
      enabled: true,
      mode: 'live',
      connected: true,
      authRequired: false,
      mcpSetupRequired,
      boundaryReason: mcpSetupRequired ? diagnosticHint : null,
      listings,
      openHouses: safeOpenHouses,
      openHouseSyncMeta: {
        discoveredTools: discoveredToolNames || [],
        openHouseTools: openHouseToolNames || [],
        toolSchemas: toolSchemas || [],
        handshakeError: handshakeError || null,
        searchTraces: searchTraces || [],
        resolvedListingKeysCount: resolvedListingKeysCount ?? 0,
        openHouseTraces: openHouseTraces || [],
        totalMlsOpenHouses: safeOpenHouses.length,
        upcomingBookingsChecked: upcomingBookings.length + (bookedMlsNumbers?.length || 0)
      },
      totalMatched: listings.length,
      discoveredToolsCount: discoveredToolNames.length,
      diagnosticHint,
      viewerEmail: authenticatedUser.email.toLowerCase(),
      fromCache: false,
      syncedAt: new Date().toISOString()
    };

    // Only cache non-empty live listing payloads so 0-result states never stick in cache
    if (cache && listings.length > 0) {
      cache.set(authenticatedUser, payload, cacheScope);
    }
    return payload;
  } catch (err) {
    if (err?.code === 'FLEXMLS_UNAUTHORIZED' || err?.statusCode === 401) {
      return {
        enabled: true,
        mode: 'live',
        connected: false,
        authRequired: true,
        listings: [],
        viewerEmail: authenticatedUser.email.toLowerCase(),
        fromCache: false,
        boundaryReason:
          'Your FlexMLS session expired or was revoked in Flexmls AI Settings. Please reconnect.'
      };
    }

    const cleanMsg = redactSensitiveText(
      err?.name === 'AbortError'
        ? `FlexMLS MCP request timed out after ${timeoutMs}ms.`
        : err?.message || 'FlexMLS MCP request failed.'
    );
    const wrapped = new Error(cleanMsg);
    wrapped.statusCode = err?.name === 'AbortError' ? 504 : err?.statusCode || 502;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}
