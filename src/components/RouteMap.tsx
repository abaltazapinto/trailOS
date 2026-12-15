import {
  Camera, GeoJSONSource, type InitialViewState, Layer, type LngLatBounds, Map, NativeUserLocation,
} from '@maplibre/maplibre-react-native';
import { useMemo, useRef } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { GpsTrackPoint } from '../domain/activity';
import { colors } from '../ui/theme';

/**
 * OpenFreeMap "dark": OpenStreetMap vector tiles with no API key or account.
 * This is the only place that names the tile provider.
 */
export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';

const DEFAULT_ZOOM = 15;
const ROUTE_PADDING = { top: 36, right: 36, bottom: 36, left: 36 };
/** Spans narrower than this (about 1 m) are treated as a single position. */
const MIN_BOUNDS_SPAN_DEGREES = 1e-5;

/** The Recorder's original camera: fixed zoom, positioned by user tracking. */
const RECORDER_VIEW_STATE: InitialViewState = { zoom: DEFAULT_ZOOM };

/** Bounds of the finite coordinates in one pass; null when there are none. */
function trackBounds(track: readonly GpsTrackPoint[]): LngLatBounds | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const { longitude, latitude } of track) {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    if (longitude < west) west = longitude;
    if (longitude > east) east = longitude;
    if (latitude < south) south = latitude;
    if (latitude > north) north = latitude;
  }
  return west <= east ? [west, south, east, north] : null;
}

/** Fits the whole route, or centres on it when it collapses to one position. */
function routeViewState(track: readonly GpsTrackPoint[]): InitialViewState {
  const bounds = trackBounds(track);
  if (!bounds) return RECORDER_VIEW_STATE;
  const [west, south, east, north] = bounds;
  if (east - west < MIN_BOUNDS_SPAN_DEGREES && north - south < MIN_BOUNDS_SPAN_DEGREES) {
    return { center: [(west + east) / 2, (south + north) / 2], zoom: DEFAULT_ZOOM };
  }
  return { bounds, padding: ROUTE_PADDING };
}

interface RouteMapProps {
  /** Route to draw, in traversal order. Fewer than two points draws nothing. */
  track: readonly GpsTrackPoint[];
  /** Shows the device position puck. Requires granted location permission. */
  showUserLocation: boolean;
  /** Keeps the camera centred on the device position until manual exploration. */
  followUser: boolean;
  onMapGesture?: () => void;
  fitRoute?: boolean;
  showRouteMarkers?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Dark outdoor map with an optional route line and the user's position. */
export default function RouteMap({
  track, showUserLocation, followUser, onMapGesture, fitRoute = false, showRouteMarkers = false, style,
}: RouteMapProps) {
  const touchingMap = useRef(false);
  const route = useMemo<GeoJSON.Feature<GeoJSON.LineString> | null>(() => (
    track.length < 2 ? null : {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: track.map((point) => [point.longitude, point.latitude]),
      },
    }
  ), [track]);
  const markers = useMemo<GeoJSON.FeatureCollection<GeoJSON.Point> | null>(() => {
    if (!showRouteMarkers || track.length === 0) return null;
    const start = track[0];
    const finish = track[track.length - 1];
    const samePosition = start.latitude === finish.latitude && start.longitude === finish.longitude;
    const endpoints = samePosition ? [{ point: start, label: 'S/F' }] : [
      { point: start, label: 'S' }, { point: finish, label: 'F' },
    ];
    return {
      type: 'FeatureCollection',
      features: endpoints.map(({ point, label }) => ({
        type: 'Feature',
        properties: { label },
        geometry: { type: 'Point', coordinates: [point.longitude, point.latitude] },
      })),
    };
  }, [showRouteMarkers, track]);
  const initialViewState = useMemo(
    () => (fitRoute ? routeViewState(track) : RECORDER_VIEW_STATE),
    [fitRoute, track],
  );

  return (
    <Map
      style={style}
      mapStyle={MAP_STYLE_URL}
      attribution
      logo={false}
      compass={false}
      scaleBar={false}
      tintColor={colors.accent}
      dragPan
      touchZoom
      onTouchStart={onMapGesture && (() => { touchingMap.current = true; })}
      onTouchEnd={onMapGesture && ((event) => { touchingMap.current = event.nativeEvent.touches.length > 0; })}
      onTouchCancel={onMapGesture && (() => { touchingMap.current = false; })}
      onRegionWillChange={onMapGesture && ((event) => {
        // Android can mark camera animations as userInteraction too. Observe touches
        // without taking the responder away from MapLibre's pan and pinch gestures.
        if (touchingMap.current && event.nativeEvent.userInteraction) onMapGesture();
      })}
      touchRotate={false}
      touchPitch={false}
    >
      <Camera
        initialViewState={initialViewState}
        trackUserLocation={followUser && showUserLocation ? 'default' : undefined}
      />
      {showUserLocation && <NativeUserLocation />}
      {route && (
        <GeoJSONSource id="route" data={route}>
          <Layer
            id="route-line"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': colors.accent, 'line-width': 5 }}
          />
        </GeoJSONSource>
      )}
      {markers && (
        <GeoJSONSource id="route-markers" data={markers}>
          <Layer id="route-marker-dots" type="circle" paint={{
            'circle-color': ['match', ['get', 'label'], 'F', colors.warning, colors.accent],
            'circle-radius': 14, 'circle-stroke-color': colors.bg, 'circle-stroke-width': 2,
          }} />
          <Layer id="route-marker-labels" type="symbol" layout={{
            'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 14,
            'text-allow-overlap': true, 'text-ignore-placement': true,
          }} paint={{ 'text-color': colors.bg }} />
        </GeoJSONSource>
      )}
    </Map>
  );
}
