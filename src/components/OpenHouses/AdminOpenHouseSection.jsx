import { useState, useMemo } from 'react';
import {
  AlertTriangle,
  Building,
  Calendar,
  Check,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  Edit2,
  FileText,
  Home,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  X
} from 'lucide-react';
import { useOpenHouse } from '../../context/OpenHouseContext';
import ListingEditModal from './ListingEditModal';
import { formatTime12h, getLocalTodayYmd, normalizeDateYmd } from '../../utils/openHouseReconciliation';

const AdminOpenHouseSection = ({
  approvingBookingId,
  cancellingBookingId,
  isSendingReportPrompt,
  onApproveBooking,
  onRejectBooking,
  onCancelBooking,
  onSisuSync,
  onRefreshRequests,
  onTriggerReportNotification,
  onOpenMasterSchedule
}) => {
  const {
    listings,
    bookings,
    pendingApprovals,
    openHouseReconciliation,
    isSyncing,
    isLoadingListings,
    isRefreshingBookings,
    flexmlsState,
    refreshFlexmlsListings,
    connectFlexmlsAccount,
    lastSyncedAt,
    weeklyReportConfig,
    updateWeeklyReportConfig,
    toggleListingOpenHouseAvailability
  } = useOpenHouse();

  // Collapsed by default so Open Houses don't take over the Community page
  const [isHubExpanded, setIsHubExpanded] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState('roster'); // 'roster' | 'inventory' | 'settings'
  const [isContradictionsCollapsed, setIsContradictionsCollapsed] = useState(false);
  const [showSyncDiagnostics, setShowSyncDiagnostics] = useState(false);
  const [isPendingCollapsed, setIsPendingCollapsed] = useState(false);

  const [showListingEditModal, setShowListingEditModal] = useState(false);
  const [selectedListingForEdit, setSelectedListingForEdit] = useState(null);
  const [inventorySearch, setInventorySearch] = useState('');

  const contradictions = useMemo(
    () => openHouseReconciliation?.contradictions || [],
    [openHouseReconciliation]
  );
  const verifiedSet = useMemo(
    () => new Set(openHouseReconciliation?.verifiedBookingIds || []),
    [openHouseReconciliation]
  );
  const contradictionBookingMap = useMemo(() => {
    const map = new Map();
    for (const c of contradictions) {
      if (c.booking?.id && !map.has(c.booking.id)) {
        map.set(c.booking.id, c);
      }
    }
    return map;
  }, [contradictions]);

  const activeRosterBookings = useMemo(() => {
    return (bookings || [])
      .filter((b) => b.status === 'approved' || b.status === 'pending')
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }, [bookings]);

  const filteredListings = useMemo(() => {
    if (!inventorySearch.trim()) return listings;
    const q = inventorySearch.toLowerCase().trim();
    return listings.filter(
      (l) =>
        (l.address || '').toLowerCase().includes(q) ||
        (l.listing_agent_name || '').toLowerCase().includes(q) ||
        (l.seller_contact_name || '').toLowerCase().includes(q) ||
        (l.sisu_listing_id || '').toLowerCase().includes(q) ||
        (l.mls_number || '').toLowerCase().includes(q)
    );
  }, [listings, inventorySearch]);

  const openSectionTab = (tabKey) => {
    if (isHubExpanded && activeSubTab === tabKey) {
      setIsHubExpanded(false);
    } else {
      setActiveSubTab(tabKey);
      setIsHubExpanded(true);
    }
  };

  const todayYmd = getLocalTodayYmd();

  return (
    <div style={{ marginBottom: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* SETUP NOTICE WHEN LOGGED-IN USER HAS NOT ENABLED MCP SERVER IN FLEXMLS AI SETTINGS */}
      {flexmlsState?.connected && flexmlsState?.mcpSetupRequired && (
        <div
          role="region"
          aria-label="FlexMLS AI Settings Setup Required"
          className="card"
          style={{
            padding: '1rem 1.25rem',
            borderRadius: '14px',
            border: '2px solid #f59e0b',
            background:
              'linear-gradient(135deg, rgba(255, 251, 235, 0.98) 0%, rgba(254, 243, 199, 0.95) 100%)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.85rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.7rem', flex: '1 1 360px' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '10px',
                backgroundColor: '#d97706',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                marginTop: '0.1rem'
              }}
            >
              <AlertTriangle size={19} />
            </div>
            <div>
              <h2
                style={{
                  margin: 0,
                  fontSize: '1.02rem',
                  fontWeight: 800,
                  color: '#78350f'
                }}
              >
                Enable MCP Server in Your FlexMLS AI Settings
              </h2>
              <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.82rem', color: '#92400e', lineHeight: 1.45 }}>
                Your FlexMLS sign-in succeeded, but FlexMLS returned <strong>0 MCP tools</strong> for your account.
                In Flexmls, go to <strong>Menu → Preferences → AI Settings</strong>, toggle{' '}
                <strong>MCP Server</strong> to <strong>On</strong>, accept the Terms of Use, then click{' '}
                <strong>Reconnect FlexMLS</strong>.
                {flexmlsState.openHouseSyncMeta?.handshakeError
                  ? ` (${flexmlsState.openHouseSyncMeta.handshakeError})`
                  : ''}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => refreshFlexmlsListings({ forceRefresh: true })}
              disabled={isLoadingListings}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.42rem 0.78rem',
                borderRadius: '8px',
                border: '1px solid rgba(180, 83, 9, 0.35)',
                backgroundColor: '#ffffff',
                color: '#78350f',
                fontSize: '0.8rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              <RefreshCw size={13} className={isLoadingListings ? 'animate-spin' : ''} />
              {isLoadingListings ? 'Checking...' : 'Re-check FlexMLS'}
            </button>
            <button
              type="button"
              onClick={() => connectFlexmlsAccount(window.location.pathname)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.42rem 0.85rem',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: '#b45309',
                color: '#ffffff',
                fontSize: '0.8rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Reconnect FlexMLS
            </button>
          </div>
        </div>
      )}

      {/* FOCAL POINT 1: MLS vs. Syndicate Open House Contradictions Alert */}
      {flexmlsState?.connected && !flexmlsState?.mcpSetupRequired && contradictions.length > 0 && (
        <div
          role="region"
          aria-label="MLS vs Syndicate Open House Contradictions"
          className="card"
          style={{
            padding: '1.15rem 1.35rem',
            borderRadius: '14px',
            border: '2px solid #dc2626',
            background:
              'linear-gradient(135deg, rgba(254, 242, 242, 0.96) 0%, rgba(255, 251, 235, 0.96) 100%)',
            boxShadow: '0 10px 25px -6px rgba(220, 38, 38, 0.18)'
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
              <div
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '10px',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <AlertTriangle size={20} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: '1.1rem',
                      fontWeight: 800,
                      color: '#7f1d1d'
                    }}
                  >
                    MLS vs. Syndicate Open House Contradictions ({contradictions.length})
                  </h2>
                  <span
                    style={{
                      backgroundColor: '#dc2626',
                      color: '#ffffff',
                      padding: '0.15rem 0.55rem',
                      borderRadius: '999px',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em'
                    }}
                  >
                    Action Needed
                  </span>
                </div>
                <p style={{ margin: '0.15rem 0 0 0', fontSize: '0.82rem', color: '#991b1b' }}>
                  Accepted Syndicate open houses do not match what is currently published on FlexMLS
                  {typeof openHouseReconciliation?.mlsOpenHouseCount === 'number'
                    ? ` (${openHouseReconciliation.mlsOpenHouseCount} upcoming MLS open house${
                        openHouseReconciliation.mlsOpenHouseCount === 1 ? '' : 's'
                      } synced)`
                    : ''}
                  .
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => refreshFlexmlsListings({ forceRefresh: true })}
                disabled={isLoadingListings}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.4rem 0.75rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(220, 38, 38, 0.35)',
                  backgroundColor: '#ffffff',
                  color: '#991b1b',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                <RefreshCw size={13} className={isLoadingListings ? 'animate-spin' : ''} />
                {isLoadingListings ? 'Re-checking MLS...' : 'Re-check FlexMLS'}
              </button>

              {flexmlsState?.openHouseSyncMeta && (
                <button
                  type="button"
                  onClick={() => setShowSyncDiagnostics((prev) => !prev)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.3rem',
                    padding: '0.4rem 0.65rem',
                    borderRadius: '8px',
                    border: '1px solid rgba(127, 29, 29, 0.25)',
                    backgroundColor: showSyncDiagnostics ? '#fee2e2' : '#ffffff',
                    color: '#7f1d1d',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {showSyncDiagnostics ? 'Hide Sync Info' : 'MLS Sync Info'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsContradictionsCollapsed((prev) => !prev)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  padding: '0.4rem 0.7rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(127, 29, 29, 0.25)',
                  backgroundColor: '#ffffff',
                  color: '#7f1d1d',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                {isContradictionsCollapsed ? (
                  <>
                    Show ({contradictions.length}) <ChevronDown size={14} />
                  </>
                ) : (
                  <>
                    Minimize <ChevronUp size={14} />
                  </>
                )}
              </button>
            </div>
          </div>

          {showSyncDiagnostics && flexmlsState?.openHouseSyncMeta && (
            <div
              style={{
                marginTop: '0.75rem',
                padding: '0.7rem 0.9rem',
                borderRadius: '8px',
                backgroundColor: 'rgba(255, 255, 255, 0.92)',
                border: '1px solid rgba(127, 29, 29, 0.2)',
                fontSize: '0.75rem',
                color: '#334155',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                overflowX: 'auto'
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: '0.35rem', color: '#7f1d1d' }}>
                FlexMLS MCP Tool &amp; Open House Sync Diagnostics
              </div>
              <div>
                <strong>Tools Discovered:</strong>{' '}
                {(flexmlsState.openHouseSyncMeta.toolSchemas || [])
                  .map((t) => `${t.name}(${(t.params || []).join(', ')})`)
                  .join(' | ') || 'none'}
              </div>
              <div style={{ marginTop: '0.25rem' }}>
                <strong>Open House Tools Matched:</strong>{' '}
                {(flexmlsState.openHouseSyncMeta.openHouseTools || []).join(', ') || 'none'} ·{' '}
                <strong>Spark Keys Resolved:</strong>{' '}
                {flexmlsState.openHouseSyncMeta.resolvedListingKeysCount ?? 0} ·{' '}
                <strong>MLS Open Houses Extracted:</strong>{' '}
                {flexmlsState.openHouseSyncMeta.totalMlsOpenHouses ?? 0}
              </div>
              {Array.isArray(flexmlsState.openHouseSyncMeta.searchTraces) &&
                flexmlsState.openHouseSyncMeta.searchTraces.length > 0 && (
                  <div style={{ marginTop: '0.35rem' }}>
                    <strong>Listing Search Trace:</strong>
                    <ul style={{ margin: '0.2rem 0 0 1.1rem', padding: 0 }}>
                      {flexmlsState.openHouseSyncMeta.searchTraces.map((st, idx) => (
                        <li key={idx}>
                          {st.step}: {st.tool}
                          {st.argsKeys ? ` args=[${st.argsKeys.join(',')}]` : ''}
                          {' -> '}
                          {st.error
                            ? `ERR: ${st.error}`
                            : st.hasError
                              ? `MCP_ERR: ${st.errorMessage || 'true'}`
                              : `extracted=${st.extracted ?? 0} (withSparkKey=${
                                  st.withSparkKey ?? 0
                                })`}
                          {st.topKeys ? ` topKeys=[${st.topKeys.join(',')}]` : ''}
                          {st.sampleItemKeys ? ` itemKeys=[${st.sampleItemKeys.join(',')}]` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              {Array.isArray(flexmlsState.openHouseSyncMeta.openHouseTraces) &&
                flexmlsState.openHouseSyncMeta.openHouseTraces.length > 0 && (
                  <div style={{ marginTop: '0.35rem' }}>
                    <strong>Call Trace:</strong>
                    <ul style={{ margin: '0.2rem 0 0 1.1rem', padding: 0 }}>
                      {flexmlsState.openHouseSyncMeta.openHouseTraces.map((tr, idx) => (
                        <li key={idx}>
                          {tr.step}: {tr.tool}
                          {tr.mls ? ` [MLS #${tr.mls}]` : ''}
                          {tr.argsKeys ? ` args=[${tr.argsKeys.join(',')}]` : ''}
                          {' -> '}
                          {tr.error
                            ? `ERR: ${tr.error}`
                            : tr.hasError
                              ? `MCP_ERR: ${tr.errorMessage || 'true'}`
                              : `extracted=${tr.extractedOpenHouses ?? 0}`}
                          {tr.topKeys ? ` topKeys=[${tr.topKeys.join(',')}]` : ''}
                          {tr.sampleItemKeys ? ` itemKeys=[${tr.sampleItemKeys.join(',')}]` : ''}
                          {tr.mentionsOpenHouseInText ? ' (text mentions open house)' : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
            </div>
          )}

          {!isContradictionsCollapsed && (
            <div
              style={{
                marginTop: '1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
                maxHeight: '360px',
                overflowY: 'auto',
                paddingRight: '0.25rem'
              }}
            >
              {contradictions.map((item) => (
                <div
                  key={item.id}
                  style={{
                    backgroundColor: '#ffffff',
                    borderRadius: '10px',
                    border: '1px solid rgba(220, 38, 38, 0.28)',
                    borderLeft: `5px solid ${item.severity === 'high' ? '#dc2626' : '#f59e0b'}`,
                    padding: '0.85rem 1rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '1rem',
                    flexWrap: 'wrap'
                  }}
                >
                  <div style={{ flex: '1 1 360px' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                        marginBottom: '0.25rem'
                      }}
                    >
                      <span
                        style={{
                          backgroundColor:
                            item.severity === 'high'
                              ? 'rgba(220, 38, 38, 0.12)'
                              : 'rgba(245, 158, 11, 0.15)',
                          color: item.severity === 'high' ? '#b91c1c' : '#92400e',
                          padding: '0.18rem 0.55rem',
                          borderRadius: '6px',
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          textTransform: 'uppercase'
                        }}
                      >
                        {item.badgeLabel}
                      </span>
                      <strong style={{ color: 'var(--color-dark-navy)', fontSize: '0.95rem' }}>
                        {item.address}
                      </strong>
                      {item.mls_number && (
                        <span
                          style={{
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            color: 'var(--color-slate-blue)',
                            backgroundColor: 'rgba(80, 108, 170, 0.1)',
                            padding: '0.12rem 0.45rem',
                            borderRadius: '4px'
                          }}
                        >
                          MLS #{item.mls_number}
                        </span>
                      )}
                      <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                        • 📅 {item.date}
                      </span>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: '0.5rem',
                        marginTop: '0.45rem',
                        fontSize: '0.8rem'
                      }}
                    >
                      <div
                        style={{
                          backgroundColor: 'rgba(80, 108, 170, 0.06)',
                          border: '1px solid var(--color-border)',
                          borderRadius: '6px',
                          padding: '0.4rem 0.65rem'
                        }}
                      >
                        <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>
                          Syndicate Portal:{' '}
                        </span>
                        <strong style={{ color: 'var(--color-dark-navy)' }}>
                          {item.syndicateSummary}
                        </strong>
                      </div>

                      <div
                        style={{
                          backgroundColor: 'rgba(220, 38, 38, 0.06)',
                          border: '1px solid rgba(220, 38, 38, 0.2)',
                          borderRadius: '6px',
                          padding: '0.4rem 0.65rem'
                        }}
                      >
                        <span style={{ color: '#991b1b', fontWeight: 600 }}>FlexMLS Live: </span>
                        <strong style={{ color: '#7f1d1d' }}>{item.mlsSummary}</strong>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {item.type === 'pending_already_on_mls' && item.booking?.id && (
                      <button
                        type="button"
                        onClick={() => onApproveBooking(item.booking.id)}
                        disabled={approvingBookingId === item.booking.id}
                        className="btn-primary"
                        style={{
                          backgroundColor: 'var(--color-success)',
                          padding: '0.4rem 0.75rem',
                          fontSize: '0.78rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        <Check size={14} />
                        {approvingBookingId === item.booking.id ? 'Approving...' : 'Approve Host'}
                      </button>
                    )}

                    {item.booking?.id && item.booking.status === 'approved' && (
                      <button
                        type="button"
                        onClick={() => onCancelBooking(item.booking.id)}
                        disabled={cancellingBookingId === item.booking.id}
                        style={{
                          padding: '0.4rem 0.7rem',
                          borderRadius: '6px',
                          border: '1px solid rgba(220, 38, 38, 0.3)',
                          backgroundColor: 'rgba(220, 38, 38, 0.06)',
                          color: '#dc2626',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        <Trash2 size={13} /> Cancel Syndicate Slot
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={onOpenMasterSchedule}
                      style={{
                        padding: '0.4rem 0.7rem',
                        borderRadius: '6px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: 'var(--color-background)',
                        color: 'var(--color-dark-navy)',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Schedule
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* FOCAL POINT 2: Pending Open House Requests (Only visible when requests await approval) */}
      {pendingApprovals && pendingApprovals.length > 0 && (
        <div
          className="card"
          style={{
            padding: '1.1rem 1.35rem',
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.05)',
            boxShadow: '0 4px 12px rgba(16, 185, 129, 0.1)'
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Home size={20} style={{ color: 'var(--color-success)' }} />
              <h3 style={{ margin: 0, color: 'var(--color-dark-navy)', fontSize: '1.05rem', fontWeight: 700 }}>
                Pending Open House Approvals ({pendingApprovals.length})
              </h3>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={onRefreshRequests}
                disabled={isRefreshingBookings}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.35rem 0.65rem',
                  borderRadius: '6px',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  backgroundColor: '#ffffff',
                  color: 'var(--color-dark-navy)',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                <RefreshCw size={13} className={isRefreshingBookings ? 'animate-spin' : ''} />
                Refresh
              </button>

              <button
                type="button"
                onClick={() => setIsPendingCollapsed((prev) => !prev)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  padding: '0.35rem 0.65rem',
                  borderRadius: '6px',
                  border: '1px solid var(--color-border)',
                  backgroundColor: '#ffffff',
                  color: 'var(--color-dark-navy)',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                {isPendingCollapsed ? (
                  <>
                    Expand <ChevronDown size={14} />
                  </>
                ) : (
                  <>
                    Collapse <ChevronUp size={14} />
                  </>
                )}
              </button>
            </div>
          </div>

          {!isPendingCollapsed && (
            <div
              style={{
                marginTop: '0.9rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem',
                maxHeight: '320px',
                overflowY: 'auto'
              }}
            >
              {pendingApprovals.map((booking) => {
                const listing = listings.find(
                  (l) => l.id === booking.listing_id || l.sisu_listing_id === booking.listing_id
                );
                const displayAddress = listing?.address || booking.listing_address || 'Listing Address';
                const displayPrice = listing?.price_formatted || booking.listing_price || 'Listing';
                const displayListingAgent =
                  listing?.listing_agent_name || booking.listing_agent_name || 'Syndicate';
                const leadId = listing?.seller_contact_id || booking.seller_contact_id;

                return (
                  <div
                    key={booking.id}
                    style={{
                      backgroundColor: '#ffffff',
                      padding: '0.85rem 1rem',
                      borderRadius: '8px',
                      border: '1px solid rgba(16, 185, 129, 0.28)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '1rem',
                      flexWrap: 'wrap'
                    }}
                  >
                    <div style={{ flex: '1 1 300px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span
                          style={{
                            backgroundColor: 'var(--color-dark-navy)',
                            color: '#ffffff',
                            padding: '0.15rem 0.45rem',
                            borderRadius: '4px',
                            fontSize: '0.72rem',
                            fontWeight: 700
                          }}
                        >
                          {displayPrice}
                        </span>
                        <strong style={{ color: 'var(--color-dark-navy)', fontSize: '0.95rem' }}>
                          {displayAddress}
                        </strong>
                      </div>
                      <div
                        style={{
                          marginTop: '0.3rem',
                          fontSize: '0.82rem',
                          color: 'var(--color-text-muted)',
                          display: 'flex',
                          gap: '0.85rem',
                          flexWrap: 'wrap',
                          alignItems: 'center'
                        }}
                      >
                        <span>
                          📅 <strong>{booking.date}</strong> ({formatTime12h(booking.start_time)} –{' '}
                          {formatTime12h(booking.end_time)})
                        </span>
                        <span>
                          Host: <strong>{booking.agent_name}</strong>
                        </span>
                        <span>Listing Agent: {displayListingAgent}</span>
                        {leadId && (
                          <a
                            href={`https://brianburds.followupboss.com/2/people/view/${leadId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: 'var(--color-primary)', fontWeight: 700, fontSize: '0.78rem' }}
                          >
                            FUB Lead ↗
                          </a>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={() => onApproveBooking(booking.id)}
                        disabled={approvingBookingId === booking.id}
                        className="btn-primary"
                        style={{
                          backgroundColor: 'var(--color-success)',
                          padding: '0.45rem 0.8rem',
                          fontSize: '0.8rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        <Check size={15} />
                        {approvingBookingId === booking.id ? 'Approving...' : 'Approve & Sync FUB'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRejectBooking(booking.id)}
                        className="btn-primary"
                        style={{
                          backgroundColor: 'var(--color-error)',
                          padding: '0.45rem 0.75rem',
                          fontSize: '0.8rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem'
                        }}
                      >
                        <X size={15} /> Reject
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* COMPACT COLLAPSIBLE OPEN HOUSE COMMAND CENTER */}
      <div
        className="card"
        style={{
          padding: '1rem 1.35rem',
          borderColor: 'var(--color-border)',
          backgroundColor: 'var(--color-surface)'
        }}
      >
        {/* Compact Top Bar */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.85rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Building size={19} style={{ color: 'var(--color-primary)' }} />
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-dark-navy)' }}>
                Open House Command Center
              </h3>
            </div>

            {flexmlsState?.connected && contradictions.length === 0 && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  color: '#059669',
                  backgroundColor: 'rgba(16, 185, 129, 0.12)',
                  padding: '0.2rem 0.6rem',
                  borderRadius: '999px'
                }}
              >
                <CheckCircle size={13} /> MLS Verified ({openHouseReconciliation?.matchedCount || 0} Matched)
              </span>
            )}
          </div>

          {/* Section Switcher Pills + Quick Sync Actions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => openSectionTab('roster')}
              style={pillButtonStyle(isHubExpanded && activeSubTab === 'roster')}
            >
              <Calendar size={14} /> Roster ({activeRosterBookings.length})
            </button>

            <button
              type="button"
              onClick={() => openSectionTab('inventory')}
              style={pillButtonStyle(isHubExpanded && activeSubTab === 'inventory')}
            >
              <Building size={14} /> Inventory ({listings.length})
            </button>

            <button
              type="button"
              onClick={() => openSectionTab('settings')}
              style={pillButtonStyle(isHubExpanded && activeSubTab === 'settings')}
            >
              <Settings size={14} /> SMS & Deadline
            </button>

            <button
              type="button"
              onClick={onOpenMasterSchedule}
              style={{
                padding: '0.38rem 0.7rem',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-background)',
                color: 'var(--color-text-main)',
                fontSize: '0.78rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                cursor: 'pointer'
              }}
            >
              <FileText size={13} /> Master Schedule
            </button>

            {flexmlsState?.connected ? (
              <button
                type="button"
                onClick={() => refreshFlexmlsListings({ forceRefresh: true })}
                disabled={isLoadingListings}
                style={{
                  padding: '0.38rem 0.7rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  backgroundColor: 'rgba(16, 185, 129, 0.08)',
                  color: '#059669',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  cursor: 'pointer'
                }}
                title="Refresh live FlexMLS listings and MLS open houses"
              >
                <RefreshCw size={13} className={isLoadingListings ? 'animate-spin' : ''} />
                {isLoadingListings ? 'Syncing MLS...' : 'Sync FlexMLS'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => connectFlexmlsAccount('/admin')}
                disabled={flexmlsState?.isConnecting}
                style={{
                  padding: '0.38rem 0.75rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(0, 161, 224, 0.35)',
                  backgroundColor: 'rgba(0, 161, 224, 0.08)',
                  color: 'var(--color-primary)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                {flexmlsState?.isConnecting ? 'Redirecting...' : '🔗 Connect FlexMLS'}
              </button>
            )}

            <button
              type="button"
              onClick={onSisuSync}
              disabled={isSyncing}
              style={{
                padding: '0.38rem 0.7rem',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-surface)',
                color: 'var(--color-dark-navy)',
                fontSize: '0.78rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                cursor: 'pointer'
              }}
              title={`Last Sisu sync: ${new Date(lastSyncedAt).toLocaleString()}`}
            >
              <RefreshCw size={13} className={isSyncing ? 'animate-spin' : ''} />
              {isSyncing ? 'Syncing...' : 'Sync Sisu'}
            </button>

            <button
              type="button"
              onClick={() => setIsHubExpanded((prev) => !prev)}
              aria-expanded={isHubExpanded}
              style={{
                padding: '0.38rem 0.65rem',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-background)',
                color: 'var(--color-dark-navy)',
                fontSize: '0.78rem',
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                cursor: 'pointer'
              }}
            >
              {isHubExpanded ? (
                <>
                  Collapse <ChevronUp size={15} />
                </>
              ) : (
                <>
                  Manage <ChevronDown size={15} />
                </>
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Drawer Content */}
        {isHubExpanded && (
          <div
            style={{
              marginTop: '1rem',
              paddingTop: '1rem',
              borderTop: '1px solid var(--color-border)'
            }}
          >
            {/* SUB-TAB 1: SCHEDULED ROSTER */}
            {activeSubTab === 'roster' && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '0.85rem',
                    flexWrap: 'wrap',
                    gap: '0.5rem'
                  }}
                >
                  <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                    Showing active & pending open house host assignments ({activeRosterBookings.length}).
                  </div>
                  <button
                    type="button"
                    onClick={onRefreshRequests}
                    disabled={isRefreshingBookings}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.35rem 0.7rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border)',
                      backgroundColor: 'var(--color-background)',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    <RefreshCw size={13} className={isRefreshingBookings ? 'animate-spin' : ''} />
                    Refresh Roster
                  </button>
                </div>

                {activeRosterBookings.length === 0 ? (
                  <div
                    style={{
                      textAlign: 'center',
                      padding: '1.5rem',
                      color: 'var(--color-text-muted)',
                      backgroundColor: 'var(--color-background)',
                      borderRadius: '8px',
                      fontSize: '0.88rem'
                    }}
                  >
                    No active or pending open houses scheduled at this time.
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.6rem',
                      maxHeight: '380px',
                      overflowY: 'auto'
                    }}
                  >
                    {activeRosterBookings.map((booking) => {
                      const listing = listings.find(
                        (l) => l.id === booking.listing_id || l.sisu_listing_id === booking.listing_id
                      );
                      const displayAddress =
                        listing?.address || booking.listing_address || 'Listing Address';
                      const displayPrice = listing?.price_formatted || booking.listing_price || '';
                      const isApproved = booking.status === 'approved';
                      const isUpcoming = normalizeDateYmd(booking.date) >= todayYmd;
                      const isMlsVerified = verifiedSet.has(booking.id);
                      const bookingContra = contradictionBookingMap.get(booking.id);

                      return (
                        <div
                          key={booking.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '0.75rem 0.95rem',
                            borderRadius: '8px',
                            backgroundColor: bookingContra
                              ? 'rgba(254, 242, 242, 0.75)'
                              : isApproved
                                ? 'var(--color-background)'
                                : 'rgba(245, 158, 11, 0.06)',
                            border: `1px solid ${
                              bookingContra
                                ? 'rgba(220, 38, 38, 0.35)'
                                : isApproved
                                  ? 'var(--color-border)'
                                  : 'rgba(245, 158, 11, 0.3)'
                            }`,
                            gap: '0.75rem',
                            flexWrap: 'wrap'
                          }}
                        >
                          <div style={{ flex: '1 1 280px' }}>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.45rem',
                                flexWrap: 'wrap',
                                marginBottom: '0.2rem'
                              }}
                            >
                              <span
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  backgroundColor: isApproved ? '#10b981' : '#f59e0b',
                                  color: '#ffffff',
                                  padding: '0.12rem 0.45rem',
                                  borderRadius: '4px',
                                  textTransform: 'uppercase'
                                }}
                              >
                                {isApproved ? 'Approved' : 'Pending'}
                              </span>

                              {flexmlsState?.connected && isApproved && isUpcoming && (
                                isMlsVerified ? (
                                  <span
                                    style={{
                                      fontSize: '0.68rem',
                                      fontWeight: 700,
                                      backgroundColor: 'rgba(16, 185, 129, 0.14)',
                                      color: '#065f46',
                                      padding: '0.12rem 0.45rem',
                                      borderRadius: '4px'
                                    }}
                                  >
                                    ✓ On FlexMLS
                                  </span>
                                ) : bookingContra ? (
                                  <span
                                    style={{
                                      fontSize: '0.68rem',
                                      fontWeight: 700,
                                      backgroundColor: 'rgba(220, 38, 38, 0.14)',
                                      color: '#991b1b',
                                      padding: '0.12rem 0.45rem',
                                      borderRadius: '4px'
                                    }}
                                  >
                                    ⚠️ {bookingContra.badgeLabel}
                                  </span>
                                ) : null
                              )}

                              <strong style={{ fontSize: '0.9rem', color: 'var(--color-dark-navy)' }}>
                                {displayAddress}
                              </strong>
                              {displayPrice && (
                                <span
                                  style={{
                                    fontSize: '0.76rem',
                                    color: 'var(--color-slate-blue)',
                                    fontWeight: 600
                                  }}
                                >
                                  {displayPrice}
                                </span>
                              )}
                            </div>

                            <div
                              style={{
                                fontSize: '0.8rem',
                                color: 'var(--color-text-muted)',
                                display: 'flex',
                                gap: '0.85rem',
                                flexWrap: 'wrap'
                              }}
                            >
                              <span>
                                📅 <strong>{booking.date}</strong> ({formatTime12h(booking.start_time)} –{' '}
                                {formatTime12h(booking.end_time)})
                              </span>
                              <span>
                                👤 <strong>{booking.agent_name}</strong>
                              </span>
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            {!isApproved && (
                              <button
                                type="button"
                                onClick={() => onApproveBooking(booking.id)}
                                disabled={approvingBookingId === booking.id}
                                style={{
                                  padding: '0.38rem 0.7rem',
                                  borderRadius: '6px',
                                  backgroundColor: 'var(--color-success)',
                                  color: '#ffffff',
                                  fontSize: '0.78rem',
                                  fontWeight: 600,
                                  cursor: 'pointer'
                                }}
                              >
                                {approvingBookingId === booking.id ? 'Approving...' : 'Approve'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onCancelBooking(booking.id)}
                              disabled={cancellingBookingId === booking.id}
                              style={{
                                padding: '0.38rem 0.7rem',
                                borderRadius: '6px',
                                border: '1px solid rgba(239, 68, 68, 0.3)',
                                backgroundColor: 'rgba(239, 68, 68, 0.08)',
                                color: 'var(--color-danger)',
                                fontSize: '0.78rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.3rem'
                              }}
                            >
                              <Trash2 size={13} />
                              {cancellingBookingId === booking.id ? 'Cancelling...' : 'Cancel'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 2: ACTIVE INVENTORY & CRM FEED */}
            {activeSubTab === 'inventory' && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '0.85rem',
                    flexWrap: 'wrap',
                    gap: '0.5rem'
                  }}
                >
                  <input
                    type="text"
                    placeholder="Filter by address, MLS #, agent, or seller..."
                    value={inventorySearch}
                    onChange={(e) => setInventorySearch(e.target.value)}
                    style={{
                      padding: '0.45rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-border)',
                      backgroundColor: 'var(--color-background)',
                      fontSize: '0.84rem',
                      width: '280px',
                      maxWidth: '100%'
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedListingForEdit(null);
                      setShowListingEditModal(true);
                    }}
                    className="btn-outline"
                    style={{
                      padding: '0.42rem 0.8rem',
                      fontSize: '0.8rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Plus size={14} /> Add Property
                  </button>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.55rem',
                    maxHeight: '380px',
                    overflowY: 'auto'
                  }}
                >
                  {filteredListings.map((listing) => {
                    const isAvailable = listing.is_open_house_enabled !== false;
                    const leadId = listing.seller_contact_id;
                    const dealId = listing.fub_deal_id;
                    const hasFub = Boolean(leadId || dealId || listing.fub_link);
                    const fubUrl =
                      listing.fub_link ||
                      (leadId
                        ? `https://brianburds.followupboss.com/2/people/view/${leadId}`
                        : dealId
                          ? `https://brianburds.followupboss.com/2/deals/view/${dealId}`
                          : null);

                    return (
                      <div
                        key={listing.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.65rem 0.85rem',
                          borderRadius: '8px',
                          backgroundColor: isAvailable
                            ? 'var(--color-background)'
                            : 'rgba(239, 68, 68, 0.04)',
                          border: `1px solid ${
                            isAvailable ? 'var(--color-border)' : 'rgba(239, 68, 68, 0.25)'
                          }`,
                          gap: '0.75rem',
                          flexWrap: 'wrap'
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.7rem',
                            flex: '1 1 260px'
                          }}
                        >
                          {listing.cover_image && (
                            <img
                              src={listing.cover_image}
                              alt={listing.address}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              style={{
                                width: '42px',
                                height: '42px',
                                borderRadius: '6px',
                                objectFit: 'cover',
                                border: '1px solid var(--color-border)'
                              }}
                              onError={(e) => {
                                e.target.style.display = 'none';
                              }}
                            />
                          )}
                          <div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.45rem',
                                flexWrap: 'wrap'
                              }}
                            >
                              <strong style={{ fontSize: '0.88rem', color: 'var(--color-dark-navy)' }}>
                                {listing.address}
                              </strong>
                              <span
                                style={{
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                  backgroundColor: 'var(--color-primary)',
                                  color: '#ffffff',
                                  padding: '0.1rem 0.4rem',
                                  borderRadius: '4px'
                                }}
                              >
                                {listing.price_formatted ||
                                  `$${Number(listing.price || 0).toLocaleString()}`}
                              </span>
                              <span
                                style={{
                                  fontSize: '0.7rem',
                                  fontWeight: 600,
                                  color: hasFub ? '#059669' : '#d97706'
                                }}
                              >
                                {hasFub ? '✓ FUB' : 'Unlinked'}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: '0.76rem',
                                color: 'var(--color-text-muted)',
                                display: 'flex',
                                gap: '0.65rem',
                                flexWrap: 'wrap'
                              }}
                            >
                              <span>Agent: {listing.listing_agent_name || 'Syndicate'}</span>
                              {listing.sisu_listing_id && <span>{listing.sisu_listing_id}</span>}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedListingForEdit(listing);
                              setShowListingEditModal(true);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                              padding: '0.32rem 0.65rem',
                              borderRadius: '6px',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-surface)',
                              fontSize: '0.76rem',
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            <Edit2 size={12} /> Edit / CRM
                          </button>

                          {fubUrl && (
                            <a
                              href={fubUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                fontSize: '0.76rem',
                                fontWeight: 600,
                                color: 'var(--color-primary)',
                                padding: '0.3rem 0.55rem',
                                borderRadius: '6px',
                                backgroundColor: 'rgba(0, 161, 224, 0.08)'
                              }}
                            >
                              FUB ↗
                            </a>
                          )}

                          <button
                            type="button"
                            onClick={() => toggleListingOpenHouseAvailability(listing.id)}
                            style={{
                              padding: '0.3rem 0.6rem',
                              borderRadius: '999px',
                              border: `1px solid ${
                                isAvailable
                                  ? 'rgba(16, 185, 129, 0.35)'
                                  : 'rgba(220, 38, 38, 0.35)'
                              }`,
                              backgroundColor: isAvailable
                                ? 'rgba(16, 185, 129, 0.1)'
                                : 'rgba(220, 38, 38, 0.08)',
                              color: isAvailable ? '#059669' : '#dc2626',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              cursor: 'pointer'
                            }}
                          >
                            {isAvailable ? '🟢 Available' : '⏸️ Paused'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SUB-TAB 3: COORDINATOR & SMS DEADLINE SETTINGS */}
            {activeSubTab === 'settings' && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: '1rem'
                }}
              >
                <div
                  style={{
                    backgroundColor: 'var(--color-background)',
                    padding: '0.95rem',
                    borderRadius: '10px'
                  }}
                >
                  <div
                    style={{
                      fontSize: '0.76rem',
                      textTransform: 'uppercase',
                      color: 'var(--color-text-muted)',
                      fontWeight: 700,
                      marginBottom: '0.5rem'
                    }}
                  >
                    Weekly Report Deadline (LinqApp Prompt)
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <select
                      value={weeklyReportConfig.deadline_day_of_week}
                      onChange={(e) =>
                        updateWeeklyReportConfig({ deadline_day_of_week: Number(e.target.value) })
                      }
                      style={compactInputStyle}
                    >
                      <option value={1}>Monday</option>
                      <option value={2}>Tuesday</option>
                      <option value={3}>Wednesday</option>
                      <option value={4}>Thursday</option>
                      <option value={5}>Friday</option>
                      <option value={6}>Saturday</option>
                      <option value={0}>Sunday</option>
                    </select>

                    <input
                      type="time"
                      value={weeklyReportConfig.deadline_time}
                      onChange={(e) => updateWeeklyReportConfig({ deadline_time: e.target.value })}
                      style={compactInputStyle}
                    />

                    <button
                      type="button"
                      onClick={onTriggerReportNotification}
                      disabled={isSendingReportPrompt}
                      className="btn-outline"
                      style={{ padding: '0.38rem 0.7rem', fontSize: '0.78rem' }}
                    >
                      {isSendingReportPrompt ? 'Sending...' : '📱 Test SMS Prompt'}
                    </button>
                  </div>
                  {weeklyReportConfig.last_report_sent_at && (
                    <div
                      style={{
                        fontSize: '0.74rem',
                        color: '#10b981',
                        marginTop: '0.5rem',
                        fontWeight: 600
                      }}
                    >
                      ✓ Last SMS Sent: {new Date(weeklyReportConfig.last_report_sent_at).toLocaleString()}
                    </div>
                  )}
                </div>

                <div
                  style={{
                    backgroundColor: 'var(--color-background)',
                    padding: '0.95rem',
                    borderRadius: '10px',
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '0.65rem'
                  }}
                >
                  <div>
                    <label style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.2rem' }}>
                      Coordinator Mobile Phone
                    </label>
                    <input
                      type="tel"
                      value={weeklyReportConfig.coordinator_phone || ''}
                      placeholder="+1 (915) 256-6989"
                      onChange={(e) =>
                        updateWeeklyReportConfig({ coordinator_phone: e.target.value })
                      }
                      style={{ ...compactInputStyle, width: '100%' }}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', display: 'block', marginBottom: '0.2rem' }}>
                      Coordinator Name
                    </label>
                    <input
                      type="text"
                      value={weeklyReportConfig.coordinator_name || ''}
                      placeholder="Listing Coordinator"
                      onChange={(e) =>
                        updateWeeklyReportConfig({ coordinator_name: e.target.value })
                      }
                      style={{ ...compactInputStyle, width: '100%' }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Listing Edit Modal */}
      <ListingEditModal
        isOpen={showListingEditModal}
        listing={selectedListingForEdit}
        onClose={() => {
          setShowListingEditModal(false);
          setSelectedListingForEdit(null);
        }}
      />
    </div>
  );
};

const pillButtonStyle = (isActive) => ({
  padding: '0.38rem 0.7rem',
  borderRadius: '8px',
  border: isActive ? '1px solid var(--color-primary)' : '1px solid var(--color-border)',
  backgroundColor: isActive ? 'var(--color-primary)' : 'var(--color-background)',
  color: isActive ? '#ffffff' : 'var(--color-dark-navy)',
  fontSize: '0.78rem',
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.3rem',
  cursor: 'pointer'
});

const compactInputStyle = {
  padding: '0.38rem 0.6rem',
  borderRadius: '6px',
  border: '1px solid var(--color-border)',
  backgroundColor: 'var(--color-surface)',
  color: 'var(--color-text-main)',
  fontSize: '0.82rem'
};

export default AdminOpenHouseSection;
