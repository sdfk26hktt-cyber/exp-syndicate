import { createClient } from '@supabase/supabase-js';
import { FALLBACK_LISTING_PLACEHOLDER_SVG } from '../_lib/flexmlsFixtures.js';
import { filterActiveFubDeals, normalizeStreetAddress } from '../_lib/flexmlsAdapter.js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY;

function resolveFubKey(env = process.env) {
  const candidates = [env.FUB_API_KEY, env.VITE_FUB_API_KEY]
    .map((k) => String(k || '').trim())
    .filter((k) => k && !k.toLowerCase().includes('your-'));
  return candidates[0] || '';
}

function stripLegacySierraCover(url) {
  if (!url || typeof url !== 'string') return null;
  if (url.includes('sierrastatic.com') || url.includes('ephomesonline.com')) {
    return null;
  }
  return url;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const supabase =
    supabaseUrl && supabaseKey && !supabaseUrl.includes('your-project')
      ? createClient(supabaseUrl, supabaseKey)
      : null;

  try {
    let syncedListings = [];
    let source = 'sisu_fub_live';
    const debug = {};

    // Load existing Sisu/manual rows from Supabase so coordinator settings & MLS numbers are preserved
    let existingStoredListings = [];
    if (supabase) {
      try {
        const { data: configRow } = await supabase
          .from('agents')
          .select('profile')
          .eq('id', '__SYSTEM_CONFIG_LISTINGS__')
          .maybeSingle();
        if (Array.isArray(configRow?.profile?.listings)) {
          existingStoredListings = configRow.profile.listings.filter(
            (item) => item && !String(item.id || '').startsWith('sierra-')
          );
        }
      } catch {
        // Non-blocking
      }
    }

    const fubApiKey = resolveFubKey(process.env);

    // 1. Pull live Sisu listings via Follow Up Boss Sisu Sellers & Sellers Pipelines (no Sierra scraping)
    if (fubApiKey) {
      try {
        const fubAuth = Buffer.from(`${fubApiKey}:`).toString('base64');
        const allDeals = [];
        const targetPipelines = [4, 2];

        for (const pipeId of targetPipelines) {
          let nextUrl = `https://api.followupboss.com/v1/deals?pipelineId=${pipeId}&status=Active&limit=100`;
          let pageCount = 0;
          while (nextUrl && pageCount < 5) {
            pageCount++;
            const fubRes = await fetch(nextUrl, {
              headers: {
                Authorization: `Basic ${fubAuth}`,
                Accept: 'application/json'
              }
            });
            if (!fubRes.ok) break;
            const data = await fubRes.json();
            const deals = data.deals || [];
            allDeals.push(...deals);
            nextUrl = data._metadata?.nextLink;
            if (!deals.length) break;
          }
        }

        debug.fubTotalDeals = allDeals.length;
        const activeDeals = filterActiveFubDeals(allDeals);
        debug.fubActiveDeals = activeDeals.length;

        for (const d of activeDeals) {
          let address = d.customAddressLine1 || '';
          if (!/\d+/.test(address) && /\d+/.test(d.name || '')) {
            address = d.name;
          } else if (!address) {
            address = d.name || 'Listing';
          }

          const city = d.customCity || 'El Paso';
          const state = d.customState || 'TX';
          const zip = d.customPostalCode || '';
          const fullAddress = `${address}, ${city}, ${state} ${zip}`
            .replace(/,\s*,/g, ',')
            .trim();
          const priceNum =
            typeof d.price === 'number'
              ? d.price
              : Number(String(d.price || '').replace(/[^0-9.-]+/g, '')) || 0;

          const dealListingId = `fub-sisu-${d.id}`;
          const normAddr = normalizeStreetAddress(address);

          const priorMatch = existingStoredListings.find(
            (existing) =>
              existing.id === dealListingId ||
              String(existing.fub_deal_id || '') === String(d.id) ||
              (normAddr && normalizeStreetAddress(existing.address || '').includes(normAddr))
          );

          const mlsNumber = String(
            d.customMlsNumber ||
              priorMatch?.mls_number ||
              (String(priorMatch?.sisu_listing_id || '').startsWith('MLS-')
                ? String(priorMatch.sisu_listing_id).replace('MLS-', '')
                : '')
          ).trim();

          const sisuListingId = mlsNumber
            ? `MLS-${mlsNumber}`
            : priorMatch?.sisu_listing_id || `SISU-${d.id}`;

          const sellerId = d.people?.[0]?.id
            ? String(d.people[0].id)
            : priorMatch?.seller_contact_id || null;
          const sellerName =
            d.people?.[0]?.name || priorMatch?.seller_contact_name || 'Seller on File';

          const cleanCover =
            stripLegacySierraCover(priorMatch?.cover_image) || FALLBACK_LISTING_PLACEHOLDER_SVG;

          const isEnabled = priorMatch?.is_open_house_enabled !== false;
          const priceFormatted =
            priceNum > 0
              ? `$${priceNum.toLocaleString()}`
              : priorMatch?.price_formatted || 'Contact Team';

          syncedListings.push({
            id: dealListingId,
            fub_deal_id: String(d.id),
            fub_status: 'connected',
            fub_link: sellerId
              ? `https://brianburds.followupboss.com/2/people/view/${sellerId}`
              : `https://brianburds.followupboss.com/2/deals/view/${d.id}`,
            sisu_listing_id: sisuListingId,
            mls_number: mlsNumber,
            address: priorMatch?.address || fullAddress,
            price: priceNum || priorMatch?.price || 0,
            price_formatted: priceFormatted,
            stage: d.stageName || 'MLS Live Listings',
            listing_agent_id: d.users?.[0]?.email || priorMatch?.listing_agent_id || 'brian@brianburds.com',
            listing_agent_name: d.users?.[0]?.name || priorMatch?.listing_agent_name || 'Brian Burds',
            seller_contact_name: sellerName,
            seller_contact_id: sellerId,
            seller_phone: priorMatch?.seller_phone || '(915) 555-0100',
            status: 'active',
            is_available_for_open_house: isEnabled,
            is_open_house_enabled: isEnabled,
            bedrooms: priorMatch?.bedrooms ?? null,
            bathrooms: priorMatch?.bathrooms ?? null,
            sqft: priorMatch?.sqft ?? null,
            cover_image: cleanCover,
            notes: d.customLockboxSerialNumber
              ? `Lockbox Serial: ${d.customLockboxSerialNumber}${mlsNumber ? ` | MLS #${mlsNumber}` : ''}`
              : mlsNumber
                ? `MLS #${mlsNumber}`
                : priorMatch?.notes || '',
            last_synced_at: new Date().toISOString()
          });
        }
      } catch (fubErr) {
        console.warn('Error fetching live Sisu deals from FUB:', fubErr.message);
      }
    }

    // 2. Fallback: If FUB network call was unavailable, clean and return stored Sisu listings from Supabase
    if (syncedListings.length === 0 && existingStoredListings.length > 0) {
      syncedListings = existingStoredListings.map((item) => {
        const rest = { ...item };
        delete rest.sierra_url;
        return {
          ...rest,
          cover_image: stripLegacySierraCover(item.cover_image) || FALLBACK_LISTING_PLACEHOLDER_SVG
        };
      });
      source = 'supabase_sisu_cache';
    }

    // Persist clean Sisu-only active listings into Supabase cloud config
    if (supabase && syncedListings.length > 0) {
      try {
        await supabase.from('agents').upsert([
          {
            id: '__SYSTEM_CONFIG_LISTINGS__',
            name: 'Listings & Sisu/FUB Inventory Config',
            status: 'system',
            profile: {
              listings: syncedListings,
              last_synced_at: new Date().toISOString(),
              total_count: syncedListings.length,
              sisu_count: syncedListings.length
            }
          }
        ]);
      } catch (dbErr) {
        console.warn('Database save warning:', dbErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      source,
      count: syncedListings.length,
      sisuCount: syncedListings.length,
      syncedAt: new Date().toISOString(),
      debug,
      listings: syncedListings
    });
  } catch (err) {
    console.error('Failed to sync Sisu listings:', err);
    return res
      .status(500)
      .json({ error: 'Internal Server Error during Sisu listing sync', message: err.message });
  }
}
