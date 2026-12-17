/**
 * Pure Open House reconciliation helpers shared by the FlexMLS MCP server adapter,
 * React OpenHouseContext / AdminDashboard, and automated unit tests.
 */

export function normalizeStreetForMatch(addr) {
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

export function getLocalTodayYmd(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const MONTH_NAME_TO_NUM = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12'
};

/**
 * Convert a UTC ISO timestamp (ending in Z or +00:00, e.g. RESO Edm.DateTimeOffset)
 * into El Paso / Mountain Time (America/Denver) wall-clock date and 24h time.
 */
function convertUtcIsoToMlsLocal(rawIso, timeZone = 'America/Denver') {
  const d = new Date(rawIso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = get('hour') === '24' ? '00' : get('hour');
    const minute = get('minute');
    if (year && month && day && hour && minute) {
      return {
        date: `${year}-${month}-${day}`,
        time: `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
      };
    }
  } catch {
    // Fallback if Intl timeZone unavailable
  }
  return null;
}

function isUtcZeroOffsetIso(str) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]00:?00)$/i.test(str);
}

export function normalizeDateYmd(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate).trim();
  if (!str) return '';

  // RESO UTC timestamp e.g. "2026-12-17T00:30:00Z" -> convert to America/Denver date ("2026-12-16")
  if (isUtcZeroOffsetIso(str)) {
    const mlsLocal = convertUtcIsoToMlsLocal(str);
    if (mlsLocal?.date) return mlsLocal.date;
  }

  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const usMatch = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (usMatch) {
    return `${usMatch[3]}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`;
  }
  // Written month e.g. "December 16, 2026" or "Wed, Dec 16, 2026"
  const namedMonthMatch = str.match(
    /(?:[A-Za-z]+,?\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/
  );
  if (namedMonthMatch) {
    const mNum = MONTH_NAME_TO_NUM[namedMonthMatch[1].toLowerCase()];
    if (mNum) {
      return `${namedMonthMatch[3]}-${mNum}-${namedMonthMatch[2].padStart(2, '0')}`;
    }
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return getLocalTodayYmd(parsed);
  }
  return '';
}

export function normalizeTime24(rawTime) {
  if (!rawTime) return '';
  const str = String(rawTime).trim();
  if (!str) return '';

  // RESO UTC timestamp e.g. "2026-12-16T20:00:00Z" -> "13:00" in America/Denver
  if (isUtcZeroOffsetIso(str)) {
    const mlsLocal = convertUtcIsoToMlsLocal(str);
    if (mlsLocal?.time) return mlsLocal.time;
  }

  // ISO datetime string with local or explicit non-UTC offset: extract embedded HH:MM
  const isoTimeMatch = str.match(/T(\d{2}):(\d{2})/);
  if (isoTimeMatch) {
    return `${isoTimeMatch[1]}:${isoTimeMatch[2]}`;
  }

  // Strip leading date prefix when separated by space/comma, e.g. "2026-12-16 13:00:00" or "12/16/2026 1:00 PM"
  const strippedDatePrefix = str
    .replace(/^\d{4}-\d{2}-\d{2}[,\s]+/, '')
    .replace(/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}[,\s]+/, '')
    .replace(/^(?:[A-Za-z]+,?\s+)?[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}[,\s]+/, '')
    .trim();

  // 12-hour format e.g. "1:00 PM", "1pm", "12:30 p.m."
  const ampmMatch = strippedDatePrefix.match(
    /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([AaPp])\.?[Mm]\.?$/
  );
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = ampmMatch[2] ? parseInt(ampmMatch[2], 10) : 0;
    const mer = ampmMatch[3].toUpperCase();
    if (mer === 'P' && h < 12) h += 12;
    if (mer === 'A' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // 24-hour format e.g. "13:00" or "13:00:00"
  const h24Match = strippedDatePrefix.match(/^(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (h24Match) {
    return `${h24Match[1].padStart(2, '0')}:${h24Match[2]}`;
  }

  return '';
}

export function time24ToMinutes(time24) {
  const norm = normalizeTime24(time24);
  if (!norm || !norm.includes(':')) return null;
  const [h, m] = norm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export function formatTime12h(timeStr) {
  const norm = normalizeTime24(timeStr);
  if (!norm) return timeStr || 'TBD';
  const [h, m] = norm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

/**
 * Normalize a single RESO / Spark / FlexMLS OpenHouse object.
 */
export function mapRawMlsOpenHouse(raw = {}, parentListing = null) {
  const nestedFields =
    (raw.StandardFields && typeof raw.StandardFields === 'object' ? raw.StandardFields : null) ||
    (raw.standard_fields && typeof raw.standard_fields === 'object' ? raw.standard_fields : null) ||
    (raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : null);
  const fields = nestedFields ? { ...raw, ...nestedFields } : raw;

  const rawStatus = String(
    fields.OpenHouseStatus || fields.Status || fields.status || 'Active'
  ).trim();
  const lowerStatus = rawStatus.toLowerCase();
  const isInactive =
    lowerStatus.includes('cancel') ||
    lowerStatus.includes('ended') ||
    lowerStatus.includes('expired') ||
    lowerStatus.includes('inactive') ||
    lowerStatus.includes('deleted');

  const rawListingId = String(
    fields.ListingId ||
      fields.MlsNumber ||
      fields.MLSNumber ||
      fields.mls_number ||
      fields.mls_id ||
      fields.listing_number ||
      fields.ListingNumber ||
      ''
  ).trim();

  const rawGenericListingId = String(fields.listing_id || '').trim();
  const isSpark26Id = /^\d{20,30}$/.test(rawGenericListingId);

  const mlsNumber = String(
    rawListingId ||
      (!isSpark26Id ? rawGenericListingId : '') ||
      parentListing?.mls_number ||
      ''
  )
    .replace(/^(?:MLS\s*#?|#)/i, '')
    .trim();

  const uriListingKey =
    String(fields.ResourceUri || fields.resource_uri || '').match(
      /\/listings\/(\d{20,30})\b/i
    )?.[1] || '';

  const listingKey = String(
    fields.ListingKey ||
      fields.listing_key ||
      (isSpark26Id ? rawGenericListingId : '') ||
      uriListingKey ||
      parentListing?.listing_key ||
      ''
  ).trim();

  const date = normalizeDateYmd(
    fields.OpenHouseDate ||
      fields.PublicOpenHouseDate ||
      fields.Date ||
      fields.EventDate ||
      fields.open_house_date ||
      fields.public_open_house_date ||
      fields.event_date ||
      fields.date ||
      fields.day ||
      fields.OpenHouseStartTimestamp ||
      fields.OpenHouseStart ||
      fields.open_house_start ||
      fields.StartDateTime ||
      fields.start_datetime ||
      fields.StartTimestamp ||
      fields.start_timestamp ||
      fields.starts_at ||
      fields.start_at ||
      fields.OpenHouseStartTime ||
      fields.StartTime ||
      fields.start_time ||
      fields.startTime ||
      fields.start
  );

  let startTime = normalizeTime24(
    fields.OpenHouseStartTime ||
      fields.OpenHouseStartTimestamp ||
      fields.OpenHouseStart ||
      fields.open_house_start ||
      fields.PublicOpenHouseStartTime ||
      fields.StartDateTime ||
      fields.start_datetime ||
      fields.StartTimestamp ||
      fields.StartTime ||
      fields.start_time ||
      fields.startTime ||
      fields.start_timestamp ||
      fields.starts_at ||
      fields.start_at ||
      fields.from_time ||
      fields.from ||
      fields.start ||
      ''
  );
  let endTime = normalizeTime24(
    fields.OpenHouseEndTime ||
      fields.OpenHouseEndTimestamp ||
      fields.OpenHouseEnd ||
      fields.open_house_end ||
      fields.PublicOpenHouseEndTime ||
      fields.EndDateTime ||
      fields.end_datetime ||
      fields.EndTimestamp ||
      fields.EndTime ||
      fields.end_time ||
      fields.endTime ||
      fields.end_timestamp ||
      fields.ends_at ||
      fields.end_at ||
      fields.to_time ||
      fields.to ||
      fields.end ||
      ''
  );

  // Support combined time range strings like "1:00 PM - 3:00 PM" or "1:00 PM to 3:00 PM"
  const timeRangeStr = String(
    fields.TimeRange ||
      fields.PublicOpenHouseTime ||
      fields.OpenHouseTime ||
      fields.FormattedTime ||
      fields.formatted_time ||
      fields.time_window ||
      fields.time_range ||
      fields.open_house_time ||
      fields.window ||
      fields.schedule ||
      fields.Time ||
      fields.time ||
      fields.hours ||
      ''
  ).trim();
  if ((!startTime || !endTime) && /(?:-|–|—|\bto\b)/i.test(timeRangeStr)) {
    const parts = timeRangeStr.split(/\s*(?:-|–|—|\bto\b)\s*/i);
    if (parts.length >= 2) {
      let sRaw = parts[0].trim();
      const eRaw = parts[1].trim();
      // Handle "1:00 - 3:00 PM" where meridiem is only on end time
      if (!/[ap]\.?m\.?$/i.test(sRaw) && /([ap]\.?m\.?)$/i.test(eRaw)) {
        const endMer = eRaw.match(/([ap]\.?m\.?)$/i)[1];
        const sHour = parseInt(sRaw.split(':')[0], 10);
        const eHour = parseInt(eRaw.split(':')[0], 10);
        if (Number.isFinite(sHour) && Number.isFinite(eHour) && sHour <= eHour && sHour !== 12) {
          sRaw = `${sRaw} ${endMer}`;
        }
      }
      if (!startTime) startTime = normalizeTime24(sRaw);
      if (!endTime) endTime = normalizeTime24(eRaw);
    }
  }

  const address = String(
    fields.UnparsedAddress ||
      fields.Address ||
      fields.address ||
      parentListing?.address ||
      [fields.StreetNumber, fields.StreetName, fields.StreetSuffix, fields.City]
        .filter(Boolean)
        .join(' ') ||
      ''
  ).trim();

  const hostName =
    String(
      fields.ShowingAgentFullName ||
        fields.HostAgentName ||
        fields.host_name ||
        [fields.ShowingAgentFirstName, fields.ShowingAgentLastName].filter(Boolean).join(' ') ||
        parentListing?.listing_agent_name ||
        ''
    ).trim() || null;

  const ohId = String(
    fields.OpenHouseKey ||
      fields.Id ||
      fields.id ||
      `mls-oh-${mlsNumber || normalizeStreetForMatch(address)}-${date}-${startTime}`
  ).trim();

  return {
    id: ohId,
    mls_number: mlsNumber,
    listing_key: listingKey,
    address,
    date,
    start_time: startTime,
    end_time: endTime,
    host_name: hostName,
    remarks: String(fields.OpenHouseRemarks || fields.Comments || fields.remarks || '').trim() || null,
    status: isInactive ? 'inactive' : 'active',
    raw_status: rawStatus || 'Active'
  };
}

function propertiesMatch(itemA = {}, itemB = {}) {
  const mlsA = String(itemA.mls_number || '').replace(/^(?:MLS\s*[-#]?|#)/i, '').trim();
  const mlsB = String(itemB.mls_number || '').replace(/^(?:MLS\s*[-#]?|#)/i, '').trim();
  if (mlsA && mlsB && mlsA === mlsB) return true;

  const keyA = String(itemA.listing_key || '').trim();
  const keyB = String(itemB.listing_key || '').trim();
  if (keyA && keyB && keyA !== 'item' && keyA === keyB) return true;

  const addrA = normalizeStreetForMatch((itemA.address || '').split(',')[0]);
  const addrB = normalizeStreetForMatch((itemB.address || '').split(',')[0]);
  if (!addrA || !addrB) return false;
  if (addrA === addrB) return true;

  const numA = addrA.match(/^\d+/)?.[0];
  const numB = addrB.match(/^\d+/)?.[0];
  if (!numA || !numB || numA !== numB) return false;

  const wordsA = addrA.replace(/^\d+\s*/, '').split(/\s+/).filter((w) => w.length > 2);
  return wordsA.length > 0 && wordsA.some((w) => addrB.includes(w));
}

/**
 * Reconcile accepted Syndicate Open House bookings against live FlexMLS Open Houses.
 */
export function reconcileOpenHousesWithMls({
  bookings = [],
  mlsOpenHouses = [],
  listings = [],
  referenceDateYmd = null,
  isMlsConnected = false
} = {}) {
  if (!isMlsConnected) {
    return {
      connected: false,
      contradictions: [],
      verifiedBookingIds: [],
      matchedCount: 0,
      upcomingApprovedCount: 0,
      mlsOpenHouseCount: 0
    };
  }

  const todayYmd = referenceDateYmd || getLocalTodayYmd();

  const resolveBookingTarget = (booking) => {
    const linked = listings.find(
      (l) =>
        l.id === booking.listing_id ||
        l.sisu_listing_id === booking.listing_id ||
        (booking.listing_address && propertiesMatch({ address: booking.listing_address }, l))
    );
    const mlsFromSisu = String(booking.listing_id || '').startsWith('MLS-')
      ? String(booking.listing_id).replace(/^MLS-/i, '')
      : String(booking.listing_id || '').startsWith('flexmls-')
        ? String(booking.listing_id).replace(/^flexmls-/i, '')
        : '';
    const mlsFromBooking =
      String(booking.mls_number || '').trim() ||
      String(booking.notes || '').match(/MLS\s*#?\s*([0-9]{5,10})/i)?.[1] ||
      '';
    return {
      listing: linked || null,
      address: linked?.address || booking.listing_address || 'Unknown Property',
      listing_key: linked?.listing_key || '',
      mls_number:
        linked?.mls_number ||
        (linked?.sisu_listing_id?.startsWith('MLS-')
          ? linked.sisu_listing_id.replace('MLS-', '')
          : mlsFromBooking || mlsFromSisu)
    };
  };

  const upcomingApproved = (bookings || []).filter(
    (b) => b && b.status === 'approved' && normalizeDateYmd(b.date) >= todayYmd
  );

  // Deduplicate active upcoming MLS open houses
  const mlsMap = new Map();
  for (const rawOh of mlsOpenHouses || []) {
    const oh = rawOh.date !== undefined && rawOh.start_time !== undefined ? rawOh : mapRawMlsOpenHouse(rawOh);
    if (oh.status !== 'active' || !oh.date || oh.date < todayYmd) continue;
    const dedupeKey = `${oh.mls_number || normalizeStreetForMatch(oh.address)}::${oh.date}::${oh.start_time}::${oh.end_time}`;
    if (!mlsMap.has(dedupeKey)) {
      mlsMap.set(dedupeKey, oh);
    }
  }
  const activeUpcomingMlsOh = Array.from(mlsMap.values());

  const matchedMlsIds = new Set();
  const verifiedBookingIds = [];
  const contradictions = [];

  // 1. Check every approved upcoming Syndicate Open House against FlexMLS
  for (const booking of upcomingApproved) {
    const target = resolveBookingTarget(booking);
    const bookingDate = normalizeDateYmd(booking.date);
    const bStartMin = time24ToMinutes(booking.start_time);
    const bEndMin = time24ToMinutes(booking.end_time);

    // Check if listing was paused or went Pending/Sold
    if (
      target.listing &&
      (target.listing.is_open_house_enabled === false ||
        (target.listing.status && target.listing.status !== 'active'))
    ) {
      contradictions.push({
        id: `contra-status-${booking.id}`,
        type: 'listing_inactive_or_paused',
        severity: 'high',
        badgeLabel:
          target.listing.is_open_house_enabled === false
            ? 'Listing Paused'
            : `MLS ${target.listing.status_badge || target.listing.status}`,
        title: 'Approved Open House on Paused or Non-Active Listing',
        description: `${booking.agent_name} is approved for ${bookingDate} (${formatTime12h(
          booking.start_time
        )} - ${formatTime12h(booking.end_time)}), but this property is ${
          target.listing.is_open_house_enabled === false
            ? 'paused for open houses'
            : `marked ${target.listing.status_badge || target.listing.status} on FlexMLS`
        }.`,
        address: target.address,
        mls_number: target.mls_number,
        date: bookingDate,
        syndicateSummary: `${formatTime12h(booking.start_time)} – ${formatTime12h(
          booking.end_time
        )} (Host: ${booking.agent_name})`,
        mlsSummary:
          target.listing.is_open_house_enabled === false
            ? 'Paused by Coordinator'
            : `Listing Status: ${target.listing.status_badge || target.listing.status}`,
        booking,
        mlsOpenHouse: null
      });
    }

    const sameDayMlsCandidates = activeUpcomingMlsOh.filter(
      (oh) => oh.date === bookingDate && propertiesMatch(target, oh)
    );

    if (sameDayMlsCandidates.length === 0) {
      contradictions.push({
        id: `contra-missing-mls-${booking.id}`,
        type: 'missing_on_mls',
        severity: 'high',
        badgeLabel: 'Missing on FlexMLS',
        title: 'Approved in Syndicate — Not Listed on FlexMLS',
        description: `${booking.agent_name} is approved to host on ${bookingDate} (${formatTime12h(
          booking.start_time
        )} - ${formatTime12h(booking.end_time)}), but no Open House is published on FlexMLS.`,
        address: target.address,
        mls_number: target.mls_number,
        date: bookingDate,
        syndicateSummary: `Approved: ${formatTime12h(booking.start_time)} – ${formatTime12h(
          booking.end_time
        )} (${booking.agent_name})`,
        mlsSummary: 'Not entered on FlexMLS',
        booking,
        mlsOpenHouse: null
      });
      continue;
    }

    // Check for exact time window match (within 5 minutes tolerance)
    const exactMatch = sameDayMlsCandidates.find((oh) => {
      const mStart = time24ToMinutes(oh.start_time);
      const mEnd = time24ToMinutes(oh.end_time);
      if (bStartMin === null || bEndMin === null || mStart === null || mEnd === null) {
        return oh.start_time === normalizeTime24(booking.start_time);
      }
      return Math.abs(bStartMin - mStart) <= 5 && Math.abs(bEndMin - mEnd) <= 5;
    });

    if (exactMatch) {
      matchedMlsIds.add(exactMatch.id);
      verifiedBookingIds.push(booking.id);
    } else {
      const closestMls = sameDayMlsCandidates[0];
      matchedMlsIds.add(closestMls.id);
      contradictions.push({
        id: `contra-time-${booking.id}`,
        type: 'time_mismatch',
        severity: 'high',
        badgeLabel: 'Time Mismatch',
        title: 'Open House Time Window Contradicts FlexMLS',
        description: `Syndicate approved ${formatTime12h(booking.start_time)} – ${formatTime12h(
          booking.end_time
        )} (${booking.agent_name}), but FlexMLS lists ${formatTime12h(
          closestMls.start_time
        )} – ${formatTime12h(closestMls.end_time)}.`,
        address: target.address,
        mls_number: target.mls_number || closestMls.mls_number,
        date: bookingDate,
        syndicateSummary: `${formatTime12h(booking.start_time)} – ${formatTime12h(
          booking.end_time
        )} (${booking.agent_name})`,
        mlsSummary: `${formatTime12h(closestMls.start_time)} – ${formatTime12h(
          closestMls.end_time
        )} on FlexMLS`,
        booking,
        mlsOpenHouse: closestMls
      });
    }
  }

  // 2. Check for live FlexMLS Open Houses on team listings that have NO approved Syndicate host
  for (const oh of activeUpcomingMlsOh) {
    if (matchedMlsIds.has(oh.id)) continue;

    // Only flag MLS open houses belonging to our active team inventory (if listings present)
    const teamListing = listings.find((l) => propertiesMatch(l, oh));
    if (listings.length > 0 && !teamListing) continue;

    // Check if there was a cancelled or pending Syndicate booking on that property & date
    const relatedBooking = (bookings || []).find((b) => {
      if (!b || normalizeDateYmd(b.date) !== oh.date) return false;
      const t = resolveBookingTarget(b);
      return propertiesMatch(t, oh);
    });

    const isCancelledInSyndicate = relatedBooking?.status === 'cancelled';
    const isPendingInSyndicate = relatedBooking?.status === 'pending';

    contradictions.push({
      id: `contra-untracked-mls-${oh.id}`,
      type: isCancelledInSyndicate
        ? 'cancelled_still_on_mls'
        : isPendingInSyndicate
          ? 'pending_already_on_mls'
          : 'untracked_on_mls',
      severity: isCancelledInSyndicate ? 'high' : 'medium',
      badgeLabel: isCancelledInSyndicate
        ? 'Cancelled — Still on MLS!'
        : isPendingInSyndicate
          ? 'Unapproved — Live on MLS'
          : 'No Syndicate Host',
      title: isCancelledInSyndicate
        ? 'Cancelled in Syndicate — Still Published Live on FlexMLS!'
        : isPendingInSyndicate
          ? 'Live on FlexMLS While Still Pending Approval in Syndicate'
          : 'Published on FlexMLS — Missing from Accepted Syndicate Roster',
      description: isCancelledInSyndicate
        ? `Open house was cancelled in Syndicate (${relatedBooking.agent_name}), but is still publicly listed on FlexMLS for ${oh.date} (${formatTime12h(
            oh.start_time
          )} – ${formatTime12h(oh.end_time)}).`
        : isPendingInSyndicate
          ? `FlexMLS already lists ${oh.date} (${formatTime12h(oh.start_time)} – ${formatTime12h(
              oh.end_time
            )}), while ${relatedBooking.agent_name}'s request is still pending approval.`
          : `FlexMLS lists an open house on ${oh.date} (${formatTime12h(
              oh.start_time
            )} – ${formatTime12h(oh.end_time)}), with no accepted Syndicate host assigned.`,
      address: teamListing?.address || oh.address || 'Team Listing',
      mls_number: oh.mls_number || teamListing?.mls_number || '',
      date: oh.date,
      syndicateSummary: isCancelledInSyndicate
        ? `Cancelled (${relatedBooking.agent_name})`
        : isPendingInSyndicate
          ? `Pending Approval (${relatedBooking.agent_name})`
          : 'No Approved Booking',
      mlsSummary: `Live on FlexMLS: ${formatTime12h(oh.start_time)} – ${formatTime12h(
        oh.end_time
      )}${oh.host_name ? ` (${oh.host_name})` : ''}`,
      booking: relatedBooking || null,
      mlsOpenHouse: oh
    });
  }

  contradictions.sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  return {
    connected: true,
    contradictions,
    verifiedBookingIds,
    matchedCount: verifiedBookingIds.length,
    upcomingApprovedCount: upcomingApproved.length,
    mlsOpenHouseCount: activeUpcomingMlsOh.length
  };
}
