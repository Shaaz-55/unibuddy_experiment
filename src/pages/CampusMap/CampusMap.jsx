import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Tooltip,
  useMap,
  ZoomControl,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Utensils,
  BookOpen,
  Home as HomeIcon,
  Activity,
  Navigation,
  Clock,
  RotateCcw,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  MapPin,
  ArrowUpRight,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { resolveCollegeLocation } from '../../lib/geocode';

import { api } from '../../lib/api';
import StarRating from '../../components/StarRating';
import './CampusMap.css';

// Category color mappings
const CATEGORY_COLORS = {
  food: '#9b7352',
  study: '#52724c',
  stay: '#8c6d5c',
  fitness: '#567c66',
};

// Create custom L.divIcon for College Pin
function createCollegeIcon() {
  return L.divIcon({
    className: 'custom-college-pin-wrapper',
    html: `
      <div class="college-pin-pulse" aria-hidden="true"></div>
      <div class="college-pin-center" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 10v6M2 10l10-5 10 5-10 5z"/>
          <path d="M6 12v5c3 3 9 3 12 0v-5"/>
        </svg>
      </div>
    `,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18],
  });
}

// Create custom L.divIcon for Place Pins
function createPlaceIcon(category, isSelected) {
  const color = CATEGORY_COLORS[category] || 'var(--primary)';
  const glyphMap = {
    food: '🍜',
    study: '📚',
    stay: '🏠',
    fitness: '⚡',
  };
  const glyph = glyphMap[category] || '📍';

  return L.divIcon({
    className: `custom-place-pin-wrapper ${isSelected ? 'selected' : ''}`,
    html: `
      <div class="place-pin-marker" style="background-color: ${color};" aria-hidden="true">
        <span class="place-pin-glyph">${glyph}</span>
      </div>
    `,
    iconSize: isSelected ? [38, 38] : [30, 30],
    iconAnchor: isSelected ? [19, 19] : [15, 15],
    popupAnchor: [0, -16],
  });
}

// Subcomponent to handle programmatic map actions
function MapController({
  center,
  selectedCoords,
  triggerRecenter,
  reducedMotion,
}) {
  const map = useMap();

  useEffect(() => {
    if (selectedCoords) {
      if (reducedMotion) {
        map.setView([selectedCoords.lat, selectedCoords.lng], 16, {
          animate: false,
        });
      } else {
        map.panTo([selectedCoords.lat, selectedCoords.lng], {
          animate: true,
          duration: 0.8,
        });
      }
    }
  }, [selectedCoords, map, reducedMotion]);

  useEffect(() => {
    if (triggerRecenter && center) {
      if (reducedMotion) {
        map.setView([center.lat, center.lng], 16, { animate: false });
      } else {
        map.flyTo([center.lat, center.lng], 16, { duration: 1 });
      }
    }
  }, [triggerRecenter, center, map, reducedMotion]);

  return null;
}

export default function CampusMap() {
  const { user } = useAuth();
  const collegeName = user?.college || 'IIT Bombay';

  // Resolved College Location
  const [resolvedLocation, setResolvedLocation] = useState(null);
  const [isResolving, setIsResolving] = useState(true);

  // Filter & Selection State
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [sortBy, setSortBy] = useState('rating'); // 'rating' | 'walk'
  const [selectedPlaceId, setSelectedPlaceId] = useState(null);
  const [recenterCounter, setRecenterCounter] = useState(0);

  // Map Tile Error Handling
  const [tileErrorCount, setTileErrorCount] = useState(0);
  const [tileLayerKey, setTileLayerKey] = useState(0);

  const mapContainerRef = useRef(null);
  const cardRefs = useRef({});

  // Reduced motion preference
  const prefersReducedMotion = useMemo(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  }, []);

  // Resolve College Coordinates on mount or when college changes
  useEffect(() => {
    let isMounted = true;
    setIsResolving(true);
    setSelectedPlaceId(null);
    setRecenterCounter(0);
    setTileErrorCount(0);

    resolveCollegeLocation(collegeName).then((result) => {
      if (isMounted) {
        setResolvedLocation(result);
        setIsResolving(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [collegeName]);

  const [calculatedPlaces, setPlaces] = useState([]);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    api('places')
      .then(setPlaces)
      .catch(() => setNotice('Unable to load places.'));
  }, [collegeName]);
  async function review(event, id) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      setPlaces(
        await api('review', {
          id,
          rating: Number(form.elements.rating.value),
          text: form.elements.review.value,
        }),
      );
      setNotice('Review saved.');
      form.reset();
    } catch (error) {
      setNotice(error.message);
    }
  }
  // Filtered & Sorted Places
  const visiblePlaces = useMemo(() => {
    return calculatedPlaces
      .filter((p) => {
        if (selectedCategory === 'all') return true;
        return p.category === selectedCategory;
      })
      .sort((a, b) => {
        if (sortBy === 'rating') return b.rating - a.rating;
        if (sortBy === 'walk') return a.walkMinutes - b.walkMinutes;
        return 0;
      });
  }, [calculatedPlaces, selectedCategory, sortBy]);

  // Selected Place object
  const selectedPlace = useMemo(() => {
    return calculatedPlaces.find((p) => p.id === selectedPlaceId) || null;
  }, [calculatedPlaces, selectedPlaceId]);

  // Handle marker selection and scroll matching card into view
  const handleSelectPlace = useCallback((placeId) => {
    setSelectedPlaceId((prev) => (prev === placeId ? null : placeId));

    if (cardRefs.current[placeId]) {
      cardRefs.current[placeId].scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, []);

  // Invalidate map size on window/container resize
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const ro = new ResizeObserver(() => {
      // Map instance invalidation triggered through event
      window.dispatchEvent(new Event('resize'));
    });

    ro.observe(container);
    return () => ro.disconnect();
  }, [resolvedLocation]);

  const tileUrl =
    import.meta.env.VITE_MAP_TILE_URL ||
    'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  const tileAttribution =
    import.meta.env.VITE_MAP_ATTRIBUTION ||
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  return (
    <div className="campus-map-screen wrap">
      <header className="map-page-heading">
        <div>
          <p className="eyebrow">
            <span>03</span> TAKE THE SCENIC ROUTE
          </p>
          <h1>Find your kind of corner.</h1>
          <p>
            The coffee spot. The quiet library. A little more of your campus.
          </p>
        </div>
        <Link to="/profile" className="map-campus-link">
          <MapPin size={15} />
          <span>
            {collegeName}
            <small>Change your campus</small>
          </span>
          <ArrowUpRight size={17} />
        </Link>
      </header>
      <div className="campus-map-page">
        {/* 1. MAP VIEWPORT AREA */}
        <div className="map-view-column" ref={mapContainerRef}>
          {isResolving ? (
            <div className="map-loading-skeleton">
              <div className="map-skeleton-spinner" />
              <p>Locating {collegeName} campus...</p>
            </div>
          ) : (
            <div className="map-container-relative">
              {/* Fallback Notice if college was not found and defaulted */}
              {resolvedLocation?.isFallback && (
                <div className="college-fallback-banner" role="status">
                  <AlertTriangle size={15} />
                  <span>
                    Couldn&apos;t find your college on the map, so we&apos;re
                    showing a sample campus.
                  </span>
                </div>
              )}

              {/* Tile Error Warning & Retry Button */}
              {tileErrorCount >= 4 && (
                <div className="tile-error-banner" role="alert">
                  <span>
                    Map tiles couldn&apos;t load. Check your connection.
                  </span>
                  <button
                    type="button"
                    className="tile-retry-btn"
                    onClick={() => {
                      setTileErrorCount(0);
                      setTileLayerKey((k) => k + 1);
                    }}
                  >
                    <RotateCcw size={14} />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              <MapContainer
                key={`${resolvedLocation.lat},${resolvedLocation.lng}`}
                center={[resolvedLocation.lat, resolvedLocation.lng]}
                zoom={16}
                scrollWheelZoom={true}
                zoomControl={false}
                className="leaflet-map-element"
              >
                <ZoomControl position="topright" />

                <TileLayer
                  key={tileLayerKey}
                  url={tileUrl}
                  attribution={tileAttribution}
                  maxZoom={19}
                  eventHandlers={{
                    tileerror: () => {
                      setTileErrorCount((prev) => prev + 1);
                    },
                  }}
                />

                <MapController
                  center={resolvedLocation}
                  selectedCoords={
                    selectedPlace
                      ? { lat: selectedPlace.lat, lng: selectedPlace.lng }
                      : null
                  }
                  triggerRecenter={recenterCounter}
                  reducedMotion={prefersReducedMotion}
                />

                {/* College Center Pin */}
                <Marker
                  position={[resolvedLocation.lat, resolvedLocation.lng]}
                  icon={createCollegeIcon()}
                  title={`Your campus · ${resolvedLocation.isFallback ? 'IIT Bombay' : resolvedLocation.collegeName}`}
                  keyboard={true}
                >
                  <Tooltip
                    permanent={true}
                    direction="top"
                    offset={[0, -20]}
                    className="college-tooltip"
                  >
                    Your campus ·{' '}
                    {resolvedLocation.isFallback
                      ? 'IIT Bombay'
                      : resolvedLocation.collegeName}
                  </Tooltip>
                </Marker>

                {/* Place Pins */}
                {visiblePlaces.map((place) => {
                  const isSelected = place.id === selectedPlaceId;
                  return (
                    <Marker
                      key={place.id}
                      position={[place.lat, place.lng]}
                      icon={createPlaceIcon(place.category, isSelected)}
                      title={place.name}
                      zIndexOffset={isSelected ? 1000 : 0}
                      keyboard={true}
                      eventHandlers={{
                        click: () => handleSelectPlace(place.id),
                        keydown: (e) => {
                          if (e.originalEvent.key === 'Enter') {
                            handleSelectPlace(place.id);
                          }
                        },
                      }}
                    >
                      {isSelected && (
                        <Popup
                          offset={[0, -14]}
                          closeButton={false}
                          autoPan={false}
                        >
                          <div className="map-pin-popup">
                            <h4 className="popup-place-name">{place.name}</h4>
                            <div className="popup-meta-row">
                              <span
                                className="popup-cat-badge"
                                style={{
                                  color: CATEGORY_COLORS[place.category],
                                }}
                              >
                                {place.category}
                              </span>
                              <span className="popup-walk">
                                <Clock size={11} /> {place.walkMinutes} min walk
                              </span>
                            </div>
                            <StarRating
                              rating={place.rating}
                              count={place.reviewCount}
                              size="compact"
                            />
                          </div>
                        </Popup>
                      )}
                    </Marker>
                  );
                })}
              </MapContainer>

              {/* Recenter Button styled like zoom buttons */}
              <button
                type="button"
                className="map-recenter-control"
                onClick={() => {
                  setSelectedPlaceId(null);
                  setRecenterCounter((c) => c + 1);
                }}
                title="Recenter map to college campus"
                aria-label="Recenter map to college campus"
              >
                <Navigation size={18} />
              </button>
            </div>
          )}
        </div>

        {/* 2. SIDE COLUMN / BOTTOM SHEET OF PLACES */}
        <aside className="places-sidebar" aria-label="Campus spots directory">
          <div className="sidebar-header">
            <h2 className="sidebar-title">Around your campus.</h2>
            <p className="sidebar-caption">
              {notice ||
                (calculatedPlaces.length
                  ? 'Explore places on your campus.'
                  : 'No places listed yet.')}
            </p>

            {/* Category Filter Pills */}
            <div
              className="category-filter-bar"
              role="group"
              aria-label="Filter places by category"
            >
              <button
                type="button"
                className={`cat-pill ${selectedCategory === 'all' ? 'active' : ''}`}
                aria-pressed={selectedCategory === 'all'}
                onClick={() => {
                  setSelectedCategory('all');
                  setSelectedPlaceId(null);
                }}
              >
                All
              </button>
              <button
                type="button"
                className={`cat-pill ${selectedCategory === 'food' ? 'active' : ''}`}
                aria-pressed={selectedCategory === 'food'}
                onClick={() => {
                  setSelectedCategory('food');
                  setSelectedPlaceId(null);
                }}
              >
                <Utensils size={13} />
                <span>Food</span>
              </button>
              <button
                type="button"
                className={`cat-pill ${selectedCategory === 'study' ? 'active' : ''}`}
                aria-pressed={selectedCategory === 'study'}
                onClick={() => {
                  setSelectedCategory('study');
                  setSelectedPlaceId(null);
                }}
              >
                <BookOpen size={13} />
                <span>Study</span>
              </button>
              <button
                type="button"
                className={`cat-pill ${selectedCategory === 'stay' ? 'active' : ''}`}
                aria-pressed={selectedCategory === 'stay'}
                onClick={() => {
                  setSelectedCategory('stay');
                  setSelectedPlaceId(null);
                }}
              >
                <HomeIcon size={13} />
                <span>Stay</span>
              </button>
              <button
                type="button"
                className={`cat-pill ${selectedCategory === 'fitness' ? 'active' : ''}`}
                aria-pressed={selectedCategory === 'fitness'}
                onClick={() => {
                  setSelectedCategory('fitness');
                  setSelectedPlaceId(null);
                }}
              >
                <Activity size={13} />
                <span>Fitness</span>
              </button>
            </div>

            {/* Sort Row */}
            <div className="sidebar-sort-row">
              <span className="places-count-label">
                {visiblePlaces.length} spot
                {visiblePlaces.length === 1 ? '' : 's'}
              </span>
              <div className="sort-toggle-wrap">
                <button
                  type="button"
                  className={`sort-btn ${sortBy === 'rating' ? 'active' : ''}`}
                  aria-pressed={sortBy === 'rating'}
                  onClick={() => setSortBy('rating')}
                >
                  Top rated
                </button>
                <button
                  type="button"
                  className={`sort-btn ${sortBy === 'walk' ? 'active' : ''}`}
                  aria-pressed={sortBy === 'walk'}
                  onClick={() => setSortBy('walk')}
                >
                  Nearest walk
                </button>
              </div>
            </div>
          </div>

          {/* Places List */}
          <div className="places-list">
            {visiblePlaces.map((place) => {
              const isSelected = place.id === selectedPlaceId;
              const categoryColor = CATEGORY_COLORS[place.category];

              return (
                <div
                  key={place.id}
                  ref={(el) => (cardRefs.current[place.id] = el)}
                  className={`place-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => handleSelectPlace(place.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectPlace(place.id);
                    }
                  }}
                  aria-expanded={isSelected}
                >
                  {/* Header: Dot + Name + Walk time */}
                  <div className="place-card-top">
                    <div className="place-name-cluster">
                      <span
                        className="category-dot"
                        style={{ backgroundColor: categoryColor }}
                        aria-hidden="true"
                      />
                      <h3 className="place-name">{place.name}</h3>
                    </div>
                    <div className="place-walk-time">
                      <Clock size={12} />
                      <span>{place.walkMinutes} min walk</span>
                    </div>
                  </div>

                  <p className="place-desc">{place.description}</p>

                  {/* Rating & Tag Chips */}
                  <div className="place-meta-row">
                    <StarRating
                      rating={place.rating}
                      count={place.reviewCount}
                      countLabel="students"
                      size="compact"
                    />
                    <div className="place-tags">
                      {place.tags.map((t) => (
                        <span key={t} className="place-tag-pill">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Expanded Student Reviews */}
                  {isSelected && (
                    <div className="place-expanded-reviews">
                      <div className="expanded-divider" />
                      <div className="expanded-header">
                        <span>Student reviews</span>
                        <ChevronUp size={16} />
                      </div>
                      <form
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                        onSubmit={(e) => review(e, place.id)}
                      >
                        <select aria-label="Rating" name="rating">
                          {[5, 4, 3, 2, 1].map((n) => (
                            <option key={n} value={n}>
                              {n} / 5
                            </option>
                          ))}
                        </select>
                        <input
                          className="auth-input"
                          name="review"
                          placeholder="Write your review"
                          required
                          maxLength={500}
                        />
                        <button className="btn-primary">Save review</button>
                      </form>
                      <div className="place-reviews-feed">
                        {place.reviews.map((rev, idx) => (
                          <div key={idx} className="place-review-bubble">
                            <div className="review-bubble-top">
                              <span className="reviewer-tag">
                                {rev.reviewer} ({rev.year})
                              </span>
                              <StarRating
                                rating={rev.rating}
                                showNumber={false}
                                size="compact"
                              />
                            </div>
                            <p className="review-bubble-text">
                              &ldquo;{rev.text}&rdquo;
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {!isSelected && (
                    <div className="expand-hint">
                      <span>Discover this spot</span>
                      <ChevronDown size={14} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      </div>
      <p className="map-sample-note">
        <MapPin size={13} /> OpenStreetMap basemap · Campus places and student
        reviews.
      </p>
    </div>
  );
}
