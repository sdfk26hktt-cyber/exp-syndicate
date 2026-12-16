import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  ChevronLeft,
  ChevronRight,
  MapPin,
  ExternalLink,
  Plus
} from 'lucide-react';
import { FALLBACK_LISTING_IMAGE } from '../../utils/listingMedia';

const ListingDetailModal = ({
  isOpen,
  onClose,
  listing,
  isLoading = false,
  onBookOpenHouse
}) => {
  const [photoSelection, setPhotoSelection] = useState({ listingId: null, index: 0 });
  const currentListingId = listing?.id || null;
  const activePhotoIndex =
    photoSelection.listingId === currentListingId ? photoSelection.index : 0;

  const setActivePhotoIndex = (updater) => {
    setPhotoSelection((prev) => {
      const baseIndex = prev.listingId === currentListingId ? prev.index : 0;
      const nextIndex = typeof updater === 'function' ? updater(baseIndex) : updater;
      return { listingId: currentListingId, index: nextIndex };
    });
  };

  const photos = useMemo(() => {
    if (!listing) return [];
    if (Array.isArray(listing.photos) && listing.photos.length > 0) {
      return listing.photos.map((p, idx) =>
        typeof p === 'string'
          ? { url: p, caption: '', alt: `${listing.address || 'Property'} - Photo ${idx + 1}` }
          : {
              url: p.url || FALLBACK_LISTING_IMAGE,
              caption: p.caption || '',
              alt: p.alt || p.caption || `${listing.address || 'Property'} - Photo ${idx + 1}`
            }
      );
    }
    return [
      {
        url: listing.cover_image || FALLBACK_LISTING_IMAGE,
        caption: '',
        alt: listing.address || 'Property listing photo'
      }
    ];
  }, [listing]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && photos.length > 1) {
        setPhotoSelection((prev) => {
          const baseIndex = prev.listingId === currentListingId ? prev.index : 0;
          return { listingId: currentListingId, index: (baseIndex + 1) % photos.length };
        });
      } else if (e.key === 'ArrowLeft' && photos.length > 1) {
        setPhotoSelection((prev) => {
          const baseIndex = prev.listingId === currentListingId ? prev.index : 0;
          return {
            listingId: currentListingId,
            index: (baseIndex - 1 + photos.length) % photos.length
          };
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, photos.length, currentListingId]);

  if (!isOpen) return null;

  const currentPhoto = photos[activePhotoIndex] || {
    url: FALLBACK_LISTING_IMAGE,
    caption: '',
    alt: 'Property'
  };

  const mlsDisplay =
    listing?.mls_number ||
    (listing?.sisu_listing_id?.startsWith('MLS-')
      ? listing.sisu_listing_id.replace('MLS-', '')
      : listing?.sisu_listing_id || 'N/A');

  const bathsLabel = (() => {
    if (!listing) return 'N/A';
    if (listing.bathrooms_full !== null && listing.bathrooms_full !== undefined) {
      const full = listing.bathrooms_full;
      const half = listing.bathrooms_half || 0;
      return half > 0 ? `${full} Full / ${half} Half` : `${full} Full`;
    }
    return listing.bathrooms !== undefined && listing.bathrooms !== null
      ? `${listing.bathrooms} Baths`
      : 'N/A';
  })();

  const statusBadgeText = listing?.status_badge || (listing?.status === 'pending' ? 'Pending' : 'Active');
  const isPending = String(statusBadgeText).toLowerCase().includes('pending');

  const mapQueryUrl =
    listing?.latitude !== null &&
    listing?.latitude !== undefined &&
    listing?.longitude !== null &&
    listing?.longitude !== undefined
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${listing.latitude},${listing.longitude}`)}`
      : listing?.address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(listing.address)}`
        : null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={listing?.address ? `Property details for ${listing.address}` : 'Property details'}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        backgroundColor: 'rgba(12, 15, 36, 0.72)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 99998,
        padding: '1.25rem',
        boxSizing: 'border-box'
      }}
      onClick={onClose}
    >
      <div
        className="card animate-scale-up"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: '860px',
          width: '100%',
          maxHeight: '92vh',
          overflowY: 'auto',
          borderRadius: '16px',
          padding: 0,
          backgroundColor: 'var(--color-surface, #ffffff)',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.45)',
          border: '1px solid var(--color-border)'
        }}
      >
        {isLoading || !listing ? (
          <div style={{ padding: '1.75rem' }}>
            <div className="skeleton-shimmer" style={{ height: '320px', width: '100%', marginBottom: '1.25rem', borderRadius: '12px' }} />
            <div className="skeleton-shimmer" style={{ height: '28px', width: '60%', marginBottom: '0.75rem' }} />
            <div className="skeleton-shimmer" style={{ height: '20px', width: '40%', marginBottom: '1.25rem' }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem', marginBottom: '1.25rem' }}>
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="skeleton-shimmer" style={{ height: '64px' }} />
              ))}
            </div>
            <div className="skeleton-shimmer" style={{ height: '90px', width: '100%' }} />
          </div>
        ) : (
          <>
            {/* Photo Gallery Header */}
            <div style={{ position: 'relative', height: '360px', width: '100%', backgroundColor: '#0C0F24' }}>
              <img
                src={currentPhoto.url || FALLBACK_LISTING_IMAGE}
                alt={currentPhoto.alt}
                referrerPolicy="no-referrer"
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = FALLBACK_LISTING_IMAGE;
                }}
              />

              {/* Top Badges & Close Button */}
              <div
                style={{
                  position: 'absolute',
                  top: '1rem',
                  left: '1rem',
                  right: '1rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '0.75rem'
                }}
              >
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span
                    style={{
                      backgroundColor: isPending ? 'rgba(245, 158, 11, 0.92)' : 'rgba(16, 185, 129, 0.92)',
                      color: '#ffffff',
                      padding: '0.35rem 0.75rem',
                      borderRadius: '999px',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em'
                    }}
                  >
                    {statusBadgeText}
                  </span>

                  <span
                    style={{
                      backgroundColor: 'rgba(12, 15, 36, 0.8)',
                      backdropFilter: 'blur(4px)',
                      color: '#ffffff',
                      padding: '0.35rem 0.75rem',
                      borderRadius: '999px',
                      fontSize: '0.75rem',
                      fontWeight: 700
                    }}
                  >
                    MLS #{mlsDisplay}
                  </span>

                  {listing.property_type && (
                    <span
                      style={{
                        backgroundColor: 'rgba(80, 108, 170, 0.88)',
                        color: '#ffffff',
                        padding: '0.35rem 0.75rem',
                        borderRadius: '999px',
                        fontSize: '0.75rem',
                        fontWeight: 600
                      }}
                    >
                      {listing.property_type}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close property details"
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '999px',
                    backgroundColor: 'rgba(12, 15, 36, 0.78)',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '1px solid rgba(255,255,255,0.2)',
                    cursor: 'pointer'
                  }}
                >
                  <X size={18} />
                </button>
              </div>

              {/* Gallery Prev / Next Controls */}
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous photo"
                    onClick={() =>
                      setActivePhotoIndex((prev) => (prev - 1 + photos.length) % photos.length)
                    }
                    style={{
                      position: 'absolute',
                      left: '0.85rem',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      width: '40px',
                      height: '40px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(12, 15, 36, 0.75)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: '1px solid rgba(255,255,255,0.2)'
                    }}
                  >
                    <ChevronLeft size={20} />
                  </button>

                  <button
                    type="button"
                    aria-label="Next photo"
                    onClick={() => setActivePhotoIndex((prev) => (prev + 1) % photos.length)}
                    style={{
                      position: 'absolute',
                      right: '0.85rem',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      width: '40px',
                      height: '40px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(12, 15, 36, 0.75)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: '1px solid rgba(255,255,255,0.2)'
                    }}
                  >
                    <ChevronRight size={20} />
                  </button>
                </>
              )}

              {/* Bottom Overlay: Caption + Photo Counter + Price */}
              <div
                style={{
                  position: 'absolute',
                  bottom: 0,
                  left: 0,
                  right: 0,
                  padding: '1.5rem 1.25rem 0.9rem',
                  background: 'linear-gradient(transparent, rgba(12, 15, 36, 0.88))',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-end',
                  gap: '1rem',
                  flexWrap: 'wrap'
                }}
              >
                <div style={{ color: '#ffffff', maxWidth: '65%' }}>
                  {currentPhoto.caption && (
                    <div style={{ fontSize: '0.82rem', color: 'rgba(255,255,255,0.9)', marginBottom: '0.2rem' }}>
                      {currentPhoto.caption}
                    </div>
                  )}
                  {photos.length > 1 && (
                    <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.72)' }}>
                      Photo {activePhotoIndex + 1} of {photos.length}
                    </div>
                  )}
                </div>

                <div
                  style={{
                    backgroundColor: 'var(--color-primary)',
                    color: '#ffffff',
                    padding: '0.4rem 0.9rem',
                    borderRadius: '8px',
                    fontSize: '1.35rem',
                    fontWeight: 800
                  }}
                >
                  {listing.price_formatted || `$${Number(listing.price || 0).toLocaleString()}`}
                </div>
              </div>
            </div>

            {/* Thumbnail Strip */}
            {photos.length > 1 && (
              <div
                style={{
                  display: 'flex',
                  gap: '0.5rem',
                  padding: '0.75rem 1.5rem',
                  overflowX: 'auto',
                  backgroundColor: 'var(--color-background)',
                  borderBottom: '1px solid var(--color-border)'
                }}
              >
                {photos.map((photo, idx) => (
                  <button
                    key={`${photo.url}-${idx}`}
                    type="button"
                    onClick={() => setActivePhotoIndex(idx)}
                    style={{
                      padding: 0,
                      width: '68px',
                      height: '48px',
                      borderRadius: '6px',
                      overflow: 'hidden',
                      flexShrink: 0,
                      border:
                        idx === activePhotoIndex
                          ? '2px solid var(--color-primary)'
                          : '1px solid var(--color-border)',
                      opacity: idx === activePhotoIndex ? 1 : 0.7
                    }}
                  >
                    <img
                      src={photo.url || FALLBACK_LISTING_IMAGE}
                      alt={photo.alt}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      onError={(e) => {
                        e.target.onerror = null;
                        e.target.src = FALLBACK_LISTING_IMAGE;
                      }}
                    />
                  </button>
                ))}
              </div>
            )}

            {/* Main Property Specs Body */}
            <div style={{ padding: '1.5rem' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '1rem',
                  flexWrap: 'wrap',
                  marginBottom: '1.25rem'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <MapPin size={18} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                    <h2 style={{ margin: 0, fontSize: '1.35rem', color: 'var(--color-dark-navy)' }}>
                      {listing.address}
                    </h2>
                  </div>
                  {(listing.subdivision || (listing.latitude && listing.longitude)) && (
                    <div
                      style={{
                        marginTop: '0.35rem',
                        fontSize: '0.85rem',
                        color: 'var(--color-text-muted)',
                        display: 'flex',
                        gap: '0.85rem',
                        flexWrap: 'wrap',
                        alignItems: 'center'
                      }}
                    >
                      {listing.subdivision && (
                        <span>
                          Subdivision: <strong>{listing.subdivision}</strong>
                        </span>
                      )}
                      {listing.latitude !== null &&
                        listing.latitude !== undefined &&
                        listing.longitude !== null &&
                        listing.longitude !== undefined && (
                          <span>
                            Coords: {Number(listing.latitude).toFixed(4)}, {Number(listing.longitude).toFixed(4)}
                          </span>
                        )}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {mapQueryUrl && (
                    <a
                      href={mapQueryUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-outline"
                      style={{
                        padding: '0.45rem 0.85rem',
                        fontSize: '0.8rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <MapPin size={14} /> View Map <ExternalLink size={12} />
                    </a>
                  )}
                </div>
              </div>

              {/* Core Metrics Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                  gap: '0.75rem',
                  marginBottom: '1.25rem'
                }}
              >
                <div style={metricTileStyle}>
                  <div style={metricLabelStyle}>Bedrooms</div>
                  <div style={metricValueStyle}>{listing.bedrooms ?? 'N/A'}</div>
                </div>
                <div style={metricTileStyle}>
                  <div style={metricLabelStyle}>Bathrooms</div>
                  <div style={metricValueStyle}>{bathsLabel}</div>
                </div>
                <div style={metricTileStyle}>
                  <div style={metricLabelStyle}>Living Area</div>
                  <div style={metricValueStyle}>
                    {listing.sqft ? `${Number(listing.sqft).toLocaleString()} sqft` : 'N/A'}
                  </div>
                </div>
                <div style={metricTileStyle}>
                  <div style={metricLabelStyle}>Lot Size</div>
                  <div style={metricValueStyle}>{listing.lot_size || 'Standard'}</div>
                </div>
                {listing.year_built && (
                  <div style={metricTileStyle}>
                    <div style={metricLabelStyle}>Year Built</div>
                    <div style={metricValueStyle}>{listing.year_built}</div>
                  </div>
                )}
                {listing.days_on_market !== null && listing.days_on_market !== undefined && (
                  <div style={metricTileStyle}>
                    <div style={metricLabelStyle}>Days on Market</div>
                    <div style={metricValueStyle}>{listing.days_on_market} DOM</div>
                  </div>
                )}
                {listing.hoa_fee ? (
                  <div style={metricTileStyle}>
                    <div style={metricLabelStyle}>HOA Fee</div>
                    <div style={metricValueStyle}>
                      ${Number(listing.hoa_fee).toLocaleString()}
                      {listing.hoa_frequency ? ` / ${listing.hoa_frequency}` : ''}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Public Remarks */}
              {listing.public_remarks && (
                <div style={{ marginBottom: '1.25rem' }}>
                  <h4 style={{ fontSize: '0.9rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>
                    Property Description
                  </h4>
                  <p style={{ margin: 0, fontSize: '0.92rem', color: 'var(--color-text-main)', lineHeight: 1.6 }}>
                    {listing.public_remarks}
                  </p>
                </div>
              )}

              {/* Interior & Exterior Features */}
              {((Array.isArray(listing.interior_features) && listing.interior_features.length > 0) ||
                (Array.isArray(listing.exterior_features) && listing.exterior_features.length > 0)) && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                    gap: '1rem',
                    marginBottom: '1.25rem'
                  }}
                >
                  {Array.isArray(listing.interior_features) && listing.interior_features.length > 0 && (
                    <div style={{ backgroundColor: 'var(--color-background)', padding: '0.9rem', borderRadius: '10px' }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-dark-navy)', marginBottom: '0.5rem' }}>
                        Interior Features
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                        {listing.interior_features.map((feat) => (
                          <span key={feat} style={featureChipStyle}>
                            {feat}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {Array.isArray(listing.exterior_features) && listing.exterior_features.length > 0 && (
                    <div style={{ backgroundColor: 'var(--color-background)', padding: '0.9rem', borderRadius: '10px' }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-dark-navy)', marginBottom: '0.5rem' }}>
                        Exterior Features
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                        {listing.exterior_features.map((feat) => (
                          <span key={feat} style={featureChipStyle}>
                            {feat}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Listing Attribution & Compliance Box */}
              <div
                style={{
                  backgroundColor: 'rgba(80, 108, 170, 0.06)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '10px',
                  padding: '0.9rem 1rem',
                  marginBottom: '1.25rem',
                  fontSize: '0.82rem',
                  color: 'var(--color-text-main)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span>
                    <strong style={{ color: 'var(--color-dark-navy)' }}>Listing Agent:</strong>{' '}
                    {listing.listing_agent_name || 'Syndicate Team'}
                    {listing.listing_office_name ? ` • ${listing.listing_office_name}` : ''}
                  </span>
                  <span>
                    <strong style={{ color: 'var(--color-dark-navy)' }}>MLS #:</strong> {mlsDisplay}
                  </span>
                </div>
                {listing.idx_disclaimer && (
                  <div style={{ marginTop: '0.45rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                    {listing.idx_disclaimer}
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-outline"
                  style={{ padding: '0.65rem 1.25rem', fontSize: '0.9rem' }}
                >
                  Close
                </button>

                {onBookOpenHouse && listing.is_open_house_enabled !== false && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onBookOpenHouse(listing);
                    }}
                    className="btn-primary"
                    style={{ padding: '0.65rem 1.35rem', fontSize: '0.9rem', fontWeight: 700 }}
                  >
                    <Plus size={16} /> Book Open House
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
};

const metricTileStyle = {
  backgroundColor: 'var(--color-background)',
  border: '1px solid var(--color-border)',
  borderRadius: '10px',
  padding: '0.7rem 0.85rem'
};

const metricLabelStyle = {
  fontSize: '0.72rem',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: 'var(--color-text-muted)',
  marginBottom: '0.2rem'
};

const metricValueStyle = {
  fontSize: '0.98rem',
  fontWeight: 700,
  color: 'var(--color-dark-navy)'
};

const featureChipStyle = {
  fontSize: '0.76rem',
  fontWeight: 600,
  backgroundColor: 'var(--color-surface, #ffffff)',
  border: '1px solid var(--color-border)',
  borderRadius: '999px',
  padding: '0.2rem 0.6rem',
  color: 'var(--color-text-main)'
};

export default ListingDetailModal;
