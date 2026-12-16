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

export function normalizeDateYmd(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate).trim();
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const usMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (usMatch) {
    return `${usMatch[3]}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`;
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

  // ISO datetime string: extract local/embedded HH:MM
  const isoTimeMatch = str.match(/T(\d{2}):(\d{2})/);
  if (isoTimeMatch) {
    return `${isoTimeMatch[1]}:${isoTimeMatch[2]}`;
  }

  // 12-hour format e.g. "1:00 PM", "1pm", "12:30 am"
  const ampmMatch = str.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = ampmMatch[2] ? parseInt(ampmMatch[2], 10) : 0;
    const mer = ampmMatch[3].toUpperCase();
    if (mer === 'PM' && h < 12) h += 12;
    if (mer === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // 24-hour format e.g. "13:00" or "13:00:00"
  const h24Match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?/);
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
  const fields =
    raw.StandardFields && typeof raw.StandardFields === 'object'
      ? { ...raw, ...raw.StandardFields }
      : raw;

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

  const mlsNumber = String(
    fields.ListingId ||
      fields.mls_number ||
      fields.mls_id ||
      fields.listing_id ||
      parentListing?.mls_number ||
      ''
  ).trim();

  const listingKey = String(
    fields.ListingKey || fields.listing_key || parentListing?.listing_key || ''
  ).trim();

  const date = normalizeDateYmd(
    fields.OpenHouseDate ||
      fields.Date ||
      fields.EventDate ||
      fields.date ||
      fields.OpenHouseStartTime ||
      fields.StartTime
  );

  let startTime = normalizeTime24(
    fields.OpenHouseStartTime || fields.StartTime || fields.start_time || ''
  );
  let endTime = normalizeTime24(
    fields.OpenHouseEndTime || fields.EndTime || fields.end_time || ''
  );

  // Support combined time range strings like "1:00 PM - 3:00 PM"
  const timeRangeStr = String(fields.TimeRange || fields.time_window || fields.hours || '').trim();
  if ((!startTime || !endTime) && timeRangeStr.includes('-')) {
    const [sPart, ePart] = timeRangeStr.split('-');
    if (!startTime) startTime = normalizeTime24(sPart);
    if (!endTime) endTime = normalizeTime24(ePart);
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
  const mlsA = String(itemA.mls_number || '').replace(/^MLS-/i, '').trim();
  const mlsB = String(itemB.mls_number || '').replace(/^MLS-/i, '').trim();
  if (mlsA && mlsB && mlsA === mlsB) return true;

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
      : '';
    return {
      listing: linked || null,
      address: linked?.address || booking.listing_address || 'Unknown Property',
      mls_number:
        linked?.mls_number ||
        (linked?.sisu_listing_id?.startsWith('MLS-')
          ? linked.sisu_listing_id.replace('MLS-', '')
          : mlsFromSisu)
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
