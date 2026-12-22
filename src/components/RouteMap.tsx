import {
  Camera, GeoJSONSource, type InitialViewState, Layer, Map, NativeUserLocation, type StyleSpecification,
} from '@maplibre/maplibre-react-native';
import { useMemo, useRef } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { GpsTrackPoint } from '../domain/activity';
import type { RouteCoordinate } from '../domain/plannedRoute';
import { trackBounds } from '../domain/trackBounds';
import { colors } from '../ui/theme';

// Recorder, Activity Detail and new route previews always start on Dark.
export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';

const GEOMETRY_ONLY: StyleSpecification = {
  version: 8, sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': colors.surface } }],
};

const DEFAULT_ZOOM = 15;
const ROUTE_PADDING = { top: 36, right: 36, bottom: 36, left: 36 };
/** Spans narrower than this (about 1 m) are treated as a single position. */
const MIN_BOUNDS_SPAN_DEGREES = 1e-5;

/** The Recorder's original camera: fixed zoom, positioned by user tracking. */
const RECORDER_VIEW_STATE: InitialViewState = { zoom: DEFAULT_ZOOM };

/** Fits the whole route, or centres on it when it collapses to one position. */
function routeViewState(segments: RouteCoordinate[][]): InitialViewState {
  const bounds = trackBounds(segments);
  if (!bounds) return RECORDER_VIEW_STATE;
  const [west, south, east, north] = bounds;
  if (east - west < MIN_BOUNDS_SPAN_DEGREES && north - south < MIN_BOUNDS_SPAN_DEGREES) {
    return { center: [(west + east) / 2, (south + north) / 2], zoom: DEFAULT_ZOOM };
  }
  return { bounds, padding: ROUTE_PADDING };
}

type RouteGeometry = { track: readonly GpsTrackPoint[]; segments?: never }
  | { segments: RouteCoordinate[][]; track?: never };

type RouteMapProps = RouteGeometry & {
  /** Shows the device position puck. Requires granted location permission. */
  showUserLocation: boolean;
  /** Keeps the camera centred on the device position until manual exploration. */
  followUser: boolean;
  onMapGesture?: () => void;
  fitRoute?: boolean;
  showRouteMarkers?: boolean;
  style?: StyleProp<ViewStyle>;
  basemap?: 'dark' | 'geometry' | StyleSpecification;
  onMapError?: () => void;
};

/** Native map with an optional route line and the user's position. */
export default function RouteMap({
  track, segments, showUserLocation, followUser, onMapGesture, fitRoute = false, showRouteMarkers = false, style,
  basemap = 'dark', onMapError,
}: RouteMapProps) {
  const routeColor = typeof basemap === 'object' ? '#005547' : colors.accent;
  const touchingMap = useRef(false);
  const paths = useMemo(() => {
    if (segments) return segments.filter((segment) => segment.length > 0);
    if (!track?.length) return [];
    return [track.map(({ longitude, latitude }): RouteCoordinate => [longitude, latitude])];
  }, [segments, track]);
  const route = useMemo<GeoJSON.Feature<GeoJSON.LineString | GeoJSON.MultiLineString> | null>(() => {
    const lines = paths.filter((path) => path.length >= 2);
    if (!lines.length) return null;
    return {
      type: 'Feature', properties: {},
      geometry: lines.length === 1 ? { type: 'LineString', coordinates: lines[0] }
        : { type: 'MultiLineString', coordinates: lines },
    };
  }, [paths]);
  const isolated = useMemo(() => segments?.filter((segment) => segment.length === 1).map(([point]) => point), [segments]);
  const markers = useMemo<GeoJSON.FeatureCollection<GeoJSON.Point> | null>(() => {
    if (!showRouteMarkers || !paths.length) return null;
    const start = paths[0][0];
    const finish = paths[paths.length - 1].at(-1)!;
    const samePosition = start[0] === finish[0] && start[1] === finish[1];
    const endpoints = samePosition ? [{ point: start, label: 'S/F' }] : [
      { point: start, label: 'S' }, { point: finish, label: 'F' },
    ];
    return {
      type: 'FeatureCollection',
      features: endpoints.map(({ point, label }) => ({
        type: 'Feature',
        properties: { label },
        geometry: { type: 'Point', coordinates: point },
      })),
    };
  }, [showRouteMarkers, paths]);
  const initialViewState = useMemo(
    () => (fitRoute ? routeViewState(paths) : RECORDER_VIEW_STATE),
    [fitRoute, paths],
  );

  return (
    <Map
      style={style}
      mapStyle={basemap === 'dark' ? MAP_STYLE_URL : basemap === 'geometry' ? GEOMETRY_ONLY : basemap}
      onDidFailLoadingMap={onMapError}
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
            paint={{ 'line-color': routeColor, 'line-width': 5 }}
          />
        </GeoJSONSource>
      )}
      {isolated && isolated.length > 0 && (
        <GeoJSONSource id="isolated-points" data={{
          type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: isolated },
        }}>
          <Layer id="isolated-dots" type="circle" paint={{ 'circle-radius': 4, 'circle-color': routeColor }} />
        </GeoJSONSource>
      )}
      {markers && (
        <GeoJSONSource id="route-markers" data={markers}>
          <Layer id="route-marker-dots" type="circle" paint={{
            'circle-color': ['match', ['get', 'label'], 'F', colors.warning, colors.accent],
            'circle-radius': 14, 'circle-stroke-color': colors.bg, 'circle-stroke-width': 2,
          }} />
          {/* The geometry-only style has no remote glyphs. */}
          {basemap !== 'geometry' && <Layer id="route-marker-labels" type="symbol" layout={{
            'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 14,
            'text-allow-overlap': true, 'text-ignore-placement': true,
          }} paint={{ 'text-color': colors.bg }} />}
        </GeoJSONSource>
      )}
    </Map>
  );
}
