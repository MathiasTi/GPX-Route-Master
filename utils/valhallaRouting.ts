import type { GPXPoint, RouteTurnCue, RouteTurnDirection } from '../types';
import { haversineDistanceKm } from './routePlanner';

export type ValhallaRouteProfile = 'road' | 'gravel' | 'mtb' | 'running';

export const VALID_VALHALLA_PROFILES: readonly ValhallaRouteProfile[] = [
  'road',
  'gravel',
  'mtb',
  'running'
] as const;

export interface ValhallaWaypointInput {
  lat: number;
  lng: number;
}

export interface ValidatedValhallaRequest {
  waypoints: ValhallaWaypointInput[];
  profile: ValhallaRouteProfile;
  language: 'de-DE' | 'en-US';
  heading?: number;
}

export interface ValhallaSnappedRouteResult {
  points: GPXPoint[];
  maneuvers: RouteTurnCue[];
  totalDistanceKm: number;
  ascentM: number;
  descentM: number;
  maxSlope: number;
  estimatedDurationSec: number;
  elevationAvailable: boolean;
  source: 'valhalla' | 'osrm';
}

// Fixed, hardcoded OpenStreetMap Valhalla & OSRM fallback endpoints (never user-supplied)
const VALHALLA_ROUTE_URL = 'https://valhalla1.openstreetmap.de/route';
const VALHALLA_HEIGHT_URL = 'https://valhalla1.openstreetmap.de/height';
const OSRM_BIKE_BASE_URL = 'https://router.project-osrm.org/route/v1/bike';
const OSRM_FOOT_BASE_URL = 'https://router.project-osrm.org/route/v1/foot';

export function validateValhallaRouteRequest(
  body: unknown
): { ok: true; data: ValidatedValhallaRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Missing request body.' };
  }
  const raw = body as Record<string, unknown>;
  const rawWaypoints = raw.waypoints;
  if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2) {
    return { ok: false, error: 'At least 2 waypoints are required.' };
  }
  if (rawWaypoints.length > 25) {
    return { ok: false, error: 'Maximum of 25 waypoints allowed per request.' };
  }

  const waypoints: ValhallaWaypointInput[] = [];
  for (const item of rawWaypoints) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Invalid waypoint format.' };
    }
    const lat = Number((item as Record<string, unknown>).lat);
    const lng = Number((item as Record<string, unknown>).lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return { ok: false, error: 'Waypoint coordinates are out of valid geographic bounds.' };
    }
    waypoints.push({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6))
    });
  }

  const rawProfile = typeof raw.profile === 'string' ? raw.profile.trim().toLowerCase() : 'road';
  if (!VALID_VALHALLA_PROFILES.includes(rawProfile as ValhallaRouteProfile)) {
    return {
      ok: false,
      error: `Invalid profile "${rawProfile}". Allowed: road, gravel, mtb, running.`
    };
  }

  const rawLang = typeof raw.language === 'string' ? raw.language.trim() : 'de-DE';
  const language: 'de-DE' | 'en-US' = rawLang.toLowerCase().startsWith('en') ? 'en-US' : 'de-DE';

  let heading: number | undefined;
  if (raw.heading !== undefined && raw.heading !== null && raw.heading !== '') {
    const parsedHeading = Number(raw.heading);
    if (Number.isFinite(parsedHeading)) {
      heading = Math.round(((parsedHeading % 360) + 360) % 360);
    }
  }

  return {
    ok: true,
    data: {
      waypoints,
      profile: rawProfile as ValhallaRouteProfile,
      language,
      ...(heading !== undefined ? { heading } : {})
    }
  };
}

/**
 * Builds the exact Valhalla /route JSON payload for Road, Gravel, MTB, or Running.
 * Optionally biases the starting leg with rider heading to prevent unnecessary U-turns.
 */
export function buildValhallaRoutePayload(
  waypoints: readonly ValhallaWaypointInput[],
  profile: ValhallaRouteProfile,
  language: 'de-DE' | 'en-US' = 'de-DE',
  heading?: number
): Record<string, unknown> {
  const validHeading =
    typeof heading === 'number' && Number.isFinite(heading)
      ? Math.round(((heading % 360) + 360) % 360)
      : undefined;

  const locations = waypoints.map((wp, idx) => ({
    lat: wp.lat,
    lon: wp.lng,
    type: idx === 0 || idx === waypoints.length - 1 ? 'break' : 'through',
    ...(idx === 0 && validHeading !== undefined
      ? { heading: validHeading, heading_tolerance: 55 }
      : {})
  }));

  if (profile === 'running') {
    return {
      locations,
      costing: 'pedestrian',
      costing_options: {
        pedestrian: {
          walking_speed: 9.5,
          use_tracks: 0.85,
          walkway_factor: 0.8,
          sidewalk_factor: 0.9,
          use_hills: 0.5
        }
      },
      units: 'kilometers',
      directions_options: {
        language
      }
    };
  }

  const bicycleOptions =
    profile === 'road'
      ? {
          bicycle_type: 'Road',
          cycling_speed: 26.0,
          use_roads: 0.75,
          use_hills: 0.5,
          avoid_bad_surfaces: 0.85
        }
      : profile === 'gravel'
      ? {
          bicycle_type: 'Cross',
          cycling_speed: 20.0,
          use_roads: 0.35,
          use_hills: 0.5,
          avoid_bad_surfaces: 0.2
        }
      : {
          // mtb
          bicycle_type: 'Mountain',
          cycling_speed: 16.0,
          use_roads: 0.1,
          use_hills: 0.6,
          avoid_bad_surfaces: 0.0
        };

  return {
    locations,
    costing: 'bicycle',
    costing_options: {
      bicycle: bicycleOptions
    },
    units: 'kilometers',
    directions_options: {
      language
    }
  };
}

/**
 * Decodes a Valhalla precision-6 (1e-6) encoded polyline string into lat/lng coordinates.
 */
export function decodePolyline6(encoded: string): Array<{ lat: number; lng: number }> {
  if (!encoded || typeof encoded !== 'string') return [];
  const coordinates: Array<{ lat: number; lng: number }> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const len = encoded.length;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      if (index >= len) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      if (index >= len) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    coordinates.push({
      lat: Number((lat / 1e6).toFixed(6)),
      lng: Number((lng / 1e6).toFixed(6))
    });
  }

  return coordinates;
}

/**
 * Maps Valhalla maneuver type enum codes to clean semantic turn directions.
 * Reference: Valhalla Turn-by-Turn API maneuver types (1..37).
 */
export function mapValhallaManeuverType(type: number): RouteTurnDirection {
  switch (type) {
    case 1:
    case 2:
    case 3:
      return 'start';
    case 4:
    case 5:
    case 6:
      return 'arrive';
    case 9:
    case 18:
    case 20:
      return 'slight-right';
    case 10:
      return 'right';
    case 11:
      return 'sharp-right';
    case 12:
    case 13:
      return 'uturn';
    case 14:
      return 'sharp-left';
    case 15:
      return 'left';
    case 16:
    case 19:
    case 21:
      return 'slight-left';
    case 26:
    case 27:
      return 'roundabout';
    default:
      return 'straight';
  }
}

export function mapOsrmManeuverDirection(
  type?: string,
  modifier?: string
): RouteTurnDirection {
  const t = (type || '').toLowerCase();
  const m = (modifier || '').toLowerCase();
  if (t === 'depart') return 'start';
  if (t === 'arrive') return 'arrive';
  if (t === 'roundabout' || t === 'rotary' || t === 'roundabout turn' || t === 'exit roundabout' || t === 'exit rotary') {
    return 'roundabout';
  }
  switch (m) {
    case 'uturn':
      return 'uturn';
    case 'sharp left':
      return 'sharp-left';
    case 'left':
      return 'left';
    case 'slight left':
      return 'slight-left';
    case 'sharp right':
      return 'sharp-right';
    case 'right':
      return 'right';
    case 'slight right':
      return 'slight-right';
    default:
      return 'straight';
  }
}

function formatOsrmStepInstruction(
  direction: RouteTurnDirection,
  streetName: string | undefined,
  language: 'de-DE' | 'en-US',
  roundaboutExit?: number
): string {
  const isEn = language === 'en-US';
  const street = streetName?.trim() || '';
  const onto = street ? (isEn ? ` onto ${street}` : ` auf ${street}`) : '';
  switch (direction) {
    case 'start':
      return isEn ? `Start${onto}` : `Starten${onto}`;
    case 'arrive':
      return isEn ? 'Arrive at track' : 'Track erreicht';
    case 'roundabout': {
      const exit =
        typeof roundaboutExit === 'number' && Number.isFinite(roundaboutExit) && roundaboutExit >= 1
          ? Math.round(roundaboutExit)
          : null;
      if (exit) {
        if (isEn) {
          const suffix = exit === 1 ? 'st' : exit === 2 ? 'nd' : exit === 3 ? 'rd' : 'th';
          return `Roundabout: take ${exit}${suffix} exit${onto}`;
        }
        return `Kreisverkehr: ${exit}. Ausfahrt${onto}`;
      }
      return isEn ? `Enter roundabout${onto}` : `In den Kreisverkehr${onto}`;
    }
    case 'left':
      return isEn ? `Turn left${onto}` : `Links abbiegen${onto}`;
    case 'slight-left':
      return isEn ? `Keep slight left${onto}` : `Leicht links halten${onto}`;
    case 'sharp-left':
      return isEn ? `Sharp left turn${onto}` : `Scharf links abbiegen${onto}`;
    case 'right':
      return isEn ? `Turn right${onto}` : `Rechts abbiegen${onto}`;
    case 'slight-right':
      return isEn ? `Keep slight right${onto}` : `Leicht rechts halten${onto}`;
    case 'sharp-right':
      return isEn ? `Sharp right turn${onto}` : `Scharf rechts abbiegen${onto}`;
    case 'uturn':
      return isEn ? 'Make a U-turn' : 'Wenden';
    default:
      return isEn ? `Continue straight${onto}` : `Geradeaus weiter${onto}`;
  }
}

/**
 * Pure converter that transforms an OSRM GeoJSON route response (with steps=true)
 * into the unified ValhallaSnappedRouteResult shape with turn cues and street names.
 */
export function convertOsrmRouteToSnappedResult(
  osrmJson: any,
  profile: ValhallaRouteProfile,
  language: 'de-DE' | 'en-US' = 'de-DE'
): ValhallaSnappedRouteResult {
  const route = Array.isArray(osrmJson?.routes) ? osrmJson.routes[0] : null;
  const rawCoords: unknown[] = Array.isArray(route?.geometry?.coordinates)
    ? route.geometry.coordinates
    : [];
  if (rawCoords.length < 2) {
    throw new Error('OSRM returned empty route geometry.');
  }

  const combinedCoords: Array<{ lat: number; lng: number }> = [];
  for (const pair of rawCoords) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const lng = Number(pair[0]);
    const lat = Number(pair[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      combinedCoords.push({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6))
      });
    }
  }
  if (combinedCoords.length < 2) {
    throw new Error('OSRM returned insufficient valid coordinates.');
  }

  const rawPoints: GPXPoint[] = combinedCoords.map((c) => ({
    lat: c.lat,
    lng: c.lng,
    ele: 0
  }));
  const metrics = computeRouteElevationMetrics(rawPoints);

  const maneuvers: RouteTurnCue[] = [];
  const legs = Array.isArray(route?.legs) ? route.legs : [];
  let runningDistM = 0;

  const findNearestPointIdx = (lat: number, lng: number): number => {
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < combinedCoords.length; i++) {
      const dLat = combinedCoords[i].lat - lat;
      const dLng = combinedCoords[i].lng - lng;
      const d = dLat * dLat + dLng * dLng;
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  for (const leg of legs) {
    const steps = Array.isArray(leg?.steps) ? leg.steps : [];
    for (const step of steps) {
      const man = step?.maneuver;
      const loc = Array.isArray(man?.location) ? man.location : null;
      const lat = loc ? Number(loc[1]) : combinedCoords[0].lat;
      const lng = loc ? Number(loc[0]) : combinedCoords[0].lng;
      const direction = mapOsrmManeuverDirection(man?.type, man?.modifier);
      const streetName =
        typeof step?.name === 'string' && step.name.trim() ? step.name.trim() : undefined;
      const exitNum =
        typeof man?.exit === 'number' && Number.isFinite(man.exit) && man.exit >= 1
          ? Math.round(man.exit)
          : undefined;
      const idx = findNearestPointIdx(lat, lng);
      maneuvers.push({
        index: idx,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        distFromStartKm: Number((runningDistM / 1000).toFixed(3)),
        direction,
        instruction: formatOsrmStepInstruction(direction, streetName, language, exitNum),
        ...(streetName ? { streetName } : {}),
        ...(exitNum ? { roundaboutExitCount: exitNum } : {})
      });
      const stepDistM = Number(step?.distance ?? 0);
      if (Number.isFinite(stepDistM) && stepDistM > 0) {
        runningDistM += stepDistM;
      }
    }
  }

  const routeDistKm =
    typeof route?.distance === 'number' && Number.isFinite(route.distance) && route.distance > 0
      ? route.distance / 1000
      : metrics.totalDistanceKm;
  const routeDurSec =
    typeof route?.duration === 'number' && Number.isFinite(route.duration) && route.duration > 0
      ? Math.round(route.duration)
      : Math.round((routeDistKm / (profile === 'running' ? 9.5 : 20)) * 3600);

  return {
    points: metrics.points,
    maneuvers,
    totalDistanceKm: Number(routeDistKm.toFixed(3)),
    ascentM: metrics.ascentM,
    descentM: metrics.descentM,
    maxSlope: metrics.maxSlope,
    estimatedDurationSec: routeDurSec,
    elevationAvailable: false,
    source: 'osrm'
  };
}

async function fetchOsrmFallbackRoute(
  waypoints: readonly ValhallaWaypointInput[],
  profile: ValhallaRouteProfile,
  language: 'de-DE' | 'en-US' = 'de-DE',
  heading?: number
): Promise<ValhallaSnappedRouteResult> {
  const baseUrl = profile === 'running' ? OSRM_FOOT_BASE_URL : OSRM_BIKE_BASE_URL;
  const coordStr = waypoints.map((wp) => `${wp.lng},${wp.lat}`).join(';');
  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'true'
  });
  if (typeof heading === 'number' && Number.isFinite(heading)) {
    const normalizedHeading = Math.round(((heading % 360) + 360) % 360);
    const bearings = waypoints.map((_, idx) => (idx === 0 ? `${normalizedHeading},55` : '')).join(';');
    params.set('bearings', bearings);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`${baseUrl}/${coordStr}?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'GPX-Route-Master/2.9 (OSRM Fallback Routing Proxy)'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`OSRM fallback error (${res.status})`);
    }
    const osrmJson = await res.json();
    if (osrmJson?.code !== 'Ok') {
      throw new Error(`OSRM returned status ${String(osrmJson?.code || 'unknown')}`);
    }
    return convertOsrmRouteToSnappedResult(osrmJson, profile, language);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Computes cumulative distance (meters), point-wise smoothed slope (%), ascent, descent, and max slope.
 */
export function computeRouteElevationMetrics(points: GPXPoint[]): {
  points: GPXPoint[];
  totalDistanceKm: number;
  ascentM: number;
  descentM: number;
  maxSlope: number;
} {
  if (points.length === 0) {
    return { points: [], totalDistanceKm: 0, ascentM: 0, descentM: 0, maxSlope: 0 };
  }

  const enriched: GPXPoint[] = points.map((p) => ({ ...p }));
  let cumMeters = 0;
  let ascentM = 0;
  let descentM = 0;
  let maxSlope = 0;

  enriched[0].dist = 0;
  enriched[0].slope = 0;

  // Hysteresis accumulator for realistic elevation gain/loss (prevents tiny DEM jitter inflation)
  let lastEleAnchor = Number.isFinite(enriched[0].ele) ? (enriched[0].ele as number) : null;

  for (let i = 1; i < enriched.length; i++) {
    const segM = haversineDistanceKm(enriched[i - 1], enriched[i]) * 1000;
    cumMeters += segM;
    enriched[i].dist = Math.round(cumMeters);

    const prevEle = enriched[i - 1].ele;
    const currEle = enriched[i].ele;
    if (
      typeof prevEle === 'number' &&
      Number.isFinite(prevEle) &&
      typeof currEle === 'number' &&
      Number.isFinite(currEle)
    ) {
      if (lastEleAnchor === null) {
        lastEleAnchor = currEle;
      } else {
        const diff = currEle - lastEleAnchor;
        if (Math.abs(diff) >= 2.5) {
          if (diff > 0) ascentM += diff;
          else descentM += Math.abs(diff);
          lastEleAnchor = currEle;
        }
      }

      if (segM >= 8) {
        const rawSlope = ((currEle - prevEle) / segM) * 100;
        const clamped = Math.max(-30, Math.min(30, rawSlope));
        enriched[i].slope = Number(clamped.toFixed(1));
        if (Math.abs(clamped) > maxSlope) {
          maxSlope = Math.abs(clamped);
        }
      } else {
        enriched[i].slope = enriched[i - 1].slope ?? 0;
      }
    } else {
      enriched[i].slope = 0;
    }
  }

  return {
    points: enriched,
    totalDistanceKm: Number((cumMeters / 1000).toFixed(3)),
    ascentM: Math.round(ascentM),
    descentM: Math.round(descentM),
    maxSlope: Number(maxSlope.toFixed(1))
  };
}

/**
 * Fetches elevation samples from fixed Valhalla /height endpoint and linearly interpolates across all shape points.
 */
async function enrichPointsWithValhallaHeight(
  coords: Array<{ lat: number; lng: number }>
): Promise<{ elevations: number[] | null }> {
  if (coords.length < 2) return { elevations: null };

  const MAX_SAMPLES = 180;
  const sampleIndices: number[] = [];
  if (coords.length <= MAX_SAMPLES) {
    for (let i = 0; i < coords.length; i++) sampleIndices.push(i);
  } else {
    const stride = (coords.length - 1) / (MAX_SAMPLES - 1);
    for (let s = 0; s < MAX_SAMPLES; s++) {
      const idx = Math.min(coords.length - 1, Math.round(s * stride));
      if (sampleIndices[sampleIndices.length - 1] !== idx) {
        sampleIndices.push(idx);
      }
    }
    if (sampleIndices[sampleIndices.length - 1] !== coords.length - 1) {
      sampleIndices.push(coords.length - 1);
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(VALHALLA_HEIGHT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'GPX-Route-Master/2.9 (OSM Valhalla Height Client)'
      },
      body: JSON.stringify({
        range: false,
        shape: sampleIndices.map((idx) => ({
          lat: coords[idx].lat,
          lon: coords[idx].lng
        }))
      }),
      signal: controller.signal
    });
    if (!res.ok) return { elevations: null };
    const data = (await res.json()) as { height?: Array<number | null> };
    const heights = data?.height;
    if (!Array.isArray(heights) || heights.length !== sampleIndices.length) {
      return { elevations: null };
    }

    const validCount = heights.filter((h) => typeof h === 'number' && Number.isFinite(h)).length;
    if (validCount < 2) return { elevations: null };

    // Fill any single null height from nearest valid neighbor
    const filledSamples = heights.map((h, idx) => {
      if (typeof h === 'number' && Number.isFinite(h)) return h;
      for (let d = 1; d < heights.length; d++) {
        const left = heights[idx - d];
        if (typeof left === 'number' && Number.isFinite(left)) return left;
        const right = heights[idx + d];
        if (typeof right === 'number' && Number.isFinite(right)) return right;
      }
      return 0;
    });

    // Interpolate back onto full coordinate list
    const fullElevations = new Array<number>(coords.length).fill(0);
    for (let s = 0; s < sampleIndices.length - 1; s++) {
      const startIdx = sampleIndices[s];
      const endIdx = sampleIndices[s + 1];
      const startEle = filledSamples[s];
      const endEle = filledSamples[s + 1];
      const span = Math.max(1, endIdx - startIdx);
      for (let idx = startIdx; idx <= endIdx; idx++) {
        const t = (idx - startIdx) / span;
        fullElevations[idx] = Number((startEle + (endEle - startEle) * t).toFixed(1));
      }
    }
    return { elevations: fullElevations };
  } catch {
    return { elevations: null };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Calls the public OSM Valhalla /route and /height endpoints server-side to snap waypoints to real roads/trails.
 * Automatically fails over to OSRM (with turn maneuvers & street names) if Valhalla is unavailable.
 */
export async function fetchValhallaSnappedRoute(
  waypoints: readonly ValhallaWaypointInput[],
  profile: ValhallaRouteProfile,
  language: 'de-DE' | 'en-US' = 'de-DE',
  heading?: number
): Promise<ValhallaSnappedRouteResult> {
  const payload = buildValhallaRoutePayload(waypoints, profile, language, heading);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  let routeJson: any;
  try {
    const res = await fetch(VALHALLA_ROUTE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'GPX-Route-Master/2.9 (OSM Valhalla Routing Proxy)'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Valhalla routing error (${res.status}): ${errText.slice(0, 160)}`);
    }
    routeJson = await res.json();
  } catch (valhallaErr) {
    clearTimeout(timeout);
    try {
      return await fetchOsrmFallbackRoute(waypoints, profile, language, heading);
    } catch {
      throw valhallaErr;
    }
  } finally {
    clearTimeout(timeout);
  }

  const trip = routeJson?.trip;
  const legs = Array.isArray(trip?.legs) ? trip.legs : [];
  if (legs.length === 0) {
    return await fetchOsrmFallbackRoute(waypoints, profile, language, heading);
  }

  const combinedCoords: Array<{ lat: number; lng: number }> = [];
  const rawManeuvers: RouteTurnCue[] = [];
  let legDistancePrefixKm = 0;

  for (const leg of legs) {
    const legCoords = decodePolyline6(String(leg?.shape || ''));
    const shapeOffset = combinedCoords.length > 0 ? combinedCoords.length - 1 : 0;

    for (let i = 0; i < legCoords.length; i++) {
      if (combinedCoords.length > 0 && i === 0) continue; // join shared leg boundary point cleanly
      combinedCoords.push(legCoords[i]);
    }

    const maneuvers = Array.isArray(leg?.maneuvers) ? leg.maneuvers : [];
    let runningDistKm = legDistancePrefixKm;

    for (const m of maneuvers) {
      const localShapeIdx = Number(m?.begin_shape_index ?? 0);
      const globalIdx = Math.max(
        0,
        Math.min(combinedCoords.length - 1, shapeOffset + localShapeIdx)
      );
      const coord = combinedCoords[globalIdx];
      if (coord) {
        const streetNames = Array.isArray(m?.street_names) ? m.street_names : [];
        const instruction =
          typeof m?.instruction === 'string' && m.instruction.trim()
            ? m.instruction.trim()
            : '';
        const roundaboutExitCount =
          typeof m?.roundabout_exit_count === 'number' &&
          Number.isFinite(m.roundabout_exit_count) &&
          m.roundabout_exit_count >= 1
            ? Math.round(m.roundabout_exit_count)
            : undefined;
        if (instruction) {
          rawManeuvers.push({
            index: globalIdx,
            lat: coord.lat,
            lng: coord.lng,
            distFromStartKm: Number(runningDistKm.toFixed(3)),
            direction: mapValhallaManeuverType(Number(m?.type ?? 8)),
            instruction,
            streetName: typeof streetNames[0] === 'string' ? streetNames[0] : undefined,
            ...(roundaboutExitCount ? { roundaboutExitCount } : {})
          });
        }
      }
      const mLenKm = Number(m?.length ?? 0);
      if (Number.isFinite(mLenKm) && mLenKm > 0) {
        runningDistKm += mLenKm;
      }
    }

    const legLen = Number(leg?.summary?.length ?? 0);
    if (Number.isFinite(legLen) && legLen > 0) {
      legDistancePrefixKm += legLen;
    }
  }

  if (combinedCoords.length < 2) {
    return await fetchOsrmFallbackRoute(waypoints, profile, language, heading);
  }

  const { elevations } = await enrichPointsWithValhallaHeight(combinedCoords);
  const rawPoints: GPXPoint[] = combinedCoords.map((c, idx) => ({
    lat: c.lat,
    lng: c.lng,
    ele: elevations ? elevations[idx] : 0
  }));

  const metrics = computeRouteElevationMetrics(rawPoints);
  const summaryTimeSec = Number(trip?.summary?.time ?? 0);
  const summaryDistKm = Number(trip?.summary?.length ?? metrics.totalDistanceKm);

  return {
    points: metrics.points,
    maneuvers: rawManeuvers,
    totalDistanceKm: Number(
      (Number.isFinite(summaryDistKm) && summaryDistKm > 0 ? summaryDistKm : metrics.totalDistanceKm).toFixed(3)
    ),
    ascentM: metrics.ascentM,
    descentM: metrics.descentM,
    maxSlope: metrics.maxSlope,
    estimatedDurationSec:
      Number.isFinite(summaryTimeSec) && summaryTimeSec > 0
        ? Math.round(summaryTimeSec)
        : Math.round((metrics.totalDistanceKm / (profile === 'running' ? 9.5 : 20)) * 3600),
    elevationAvailable: Boolean(elevations),
    source: 'valhalla'
  };
}
