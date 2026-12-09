import type { GPXPoint, GPXTrack, TrackWaypoint, TrackWaypointCategory } from '../types';
import {
  calculateElevationStats,
  calculatePowerStats,
  calculateSurfaceStatsFromPoints,
  findClimbs,
  sanitizePlainText
} from './gpxUtils';
import { fastHaversineMeters } from './offlineCorridorRouting';

export type CorridorStopKind = 'place' | 'hotel';

export type CorridorStopSubType =
  | 'city'
  | 'town'
  | 'village'
  | 'hotel'
  | 'guest_house'
  | 'hostel'
  | 'alpine_hut'
  | 'camp_site';

export interface RouteCorridorStop {
  id: string;
  kind: CorridorStopKind;
  subType: CorridorStopSubType;
  name: string;
  lat: number;
  lng: number;
  ele?: number;
  nearestPointIndex: number;
  distanceAlongTrackKm: number;
  distanceOffTrackM: number;
  stars?: string;
  subtitle?: string;
}

export interface CutterSplitCut {
  pointIndex: number;
  label?: string;
  stopId?: string;
  stopKind?: CorridorStopKind;
}

export interface CutterStageSegment {
  stageIndex: number;
  stageId: string;
  title: string;
  defaultTitle: string;
  color: string;
  startIndex: number;
  endIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  minEleM: number | null;
  maxEleM: number | null;
  maxSlopePct: number;
  climbCount: number;
  estimatedDurationSec: number;
  startLabel: string;
  endLabel: string;
  waypoints: TrackWaypoint[];
  track: GPXTrack;
}

export interface ValidatedCorridorStopsRequest {
  points: Array<{ lat: number; lng: number }>;
  bufferMeters: number;
}

export interface RawOverpassStopElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export type StopSearchKind = 'all' | 'place' | 'hotel';

export interface ValidatedStopSearchRequest {
  query: string;
  kind: StopSearchKind;
  points: Array<{ lat: number; lng: number }>;
}

export interface RawNominatimPlace {
  place_id?: number | string;
  osm_type?: string;
  osm_id?: number | string;
  lat?: string | number;
  lon?: string | number;
  class?: string;
  category?: string;
  type?: string;
  addresstype?: string;
  name?: string;
  display_name?: string;
  address?: Record<string, string | undefined>;
}

export const STAGE_COLORS: readonly string[] = [
  '#4f46e5', // Indigo
  '#059669', // Emerald
  '#d97706', // Amber
  '#0284c7', // Sky / Cyan
  '#e11d48', // Rose
  '#7c3aed', // Violet
  '#0d9488', // Teal
  '#ea580c' // Orange
];

export const WAYPOINT_CATEGORY_META: Record<
  TrackWaypointCategory,
  { labelDe: string; labelEn: string; sym: string; color: string }
> = {
  hotel: {
    labelDe: 'Hotel / Unterkunft',
    labelEn: 'Hotel / Lodging',
    sym: 'Lodging',
    color: '#d97706'
  },
  place: {
    labelDe: 'Ort / Stadt',
    labelEn: 'Town / Place',
    sym: 'City (Medium)',
    color: '#2563eb'
  },
  food: {
    labelDe: 'Verpflegung / Café',
    labelEn: 'Food / Café',
    sym: 'Restaurant',
    color: '#ea580c'
  },
  water: {
    labelDe: 'Wasserstelle',
    labelEn: 'Water Point',
    sym: 'Drinking Water',
    color: '#0284c7'
  },
  train: {
    labelDe: 'Bahnhof / ÖPNV',
    labelEn: 'Train / Transit',
    sym: 'Transit',
    color: '#7c3aed'
  },
  summit: {
    labelDe: 'Gipfel / Pass',
    labelEn: 'Summit / Pass',
    sym: 'Summit',
    color: '#059669'
  },
  note: {
    labelDe: 'Wegpunkt / Hinweis',
    labelEn: 'Waypoint / Note',
    sym: 'Flag, Blue',
    color: '#475569'
  }
};

export function formatStopSubTypeLabel(
  subType: CorridorStopSubType,
  language: 'de' | 'en' = 'de'
): string {
  const isEn = language === 'en';
  switch (subType) {
    case 'city':
      return isEn ? 'City' : 'Stadt';
    case 'town':
      return isEn ? 'Town' : 'Ort';
    case 'village':
      return isEn ? 'Village' : 'Dorf';
    case 'hotel':
      return 'Hotel';
    case 'guest_house':
      return isEn ? 'Guesthouse' : 'Pension / Gasthof';
    case 'hostel':
      return 'Hostel';
    case 'alpine_hut':
      return isEn ? 'Alpine Hut' : 'Berghütte';
    case 'camp_site':
      return isEn ? 'Campsite' : 'Campingplatz';
  }
}

export function formatStageDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

/**
 * Computes monotonic cumulative distance in kilometers for every point of a track.
 */
export function computeCumulativeDistancesKm(
  points: readonly Pick<GPXPoint, 'lat' | 'lng'>[]
): number[] {
  const n = points.length;
  if (n === 0) return [];
  const cum = new Array<number>(n);
  cum[0] = 0;
  for (let i = 1; i < n; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dM = fastHaversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    cum[i] = cum[i - 1] + (Number.isFinite(dM) ? dM / 1000 : 0);
  }
  return cum;
}

/**
 * Finds the nearest track point index to any coordinate along with off-track distance (m)
 * and cumulative route distance (km).
 */
export function findNearestPointIndexOnTrack(
  points: readonly Pick<GPXPoint, 'lat' | 'lng'>[],
  lat: number,
  lng: number,
  cumulativeKm?: readonly number[]
): { index: number; distanceOffTrackM: number; distanceAlongTrackKm: number } {
  if (points.length === 0) {
    return { index: 0, distanceOffTrackM: Infinity, distanceAlongTrackKm: 0 };
  }
  const cum = cumulativeKm ?? computeCumulativeDistancesKm(points);
  let bestIdx = 0;
  let bestDistM = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = fastHaversineMeters(lat, lng, points[i].lat, points[i].lng);
    if (d < bestDistM) {
      bestDistM = d;
      bestIdx = i;
    }
  }
  return {
    index: bestIdx,
    distanceOffTrackM: Math.round(bestDistM),
    distanceAlongTrackKm: Number((cum[bestIdx] ?? 0).toFixed(2))
  };
}

/**
 * Strict validator for POST /api/cutter/stops payloads (Towns & Hotels along route corridor).
 * Rejects null, empty strings, booleans, NaN, out-of-bounds coordinates, and excessive corridor spans.
 */
export function validateCorridorStopsRequest(
  body: unknown
): { ok: true; data: ValidatedCorridorStopsRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Missing request body.' };
  }
  const raw = body as Record<string, unknown>;
  const rawPoints = raw.points;
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    return { ok: false, error: 'At least 2 route points are required.' };
  }
  if (rawPoints.length > 85) {
    return { ok: false, error: 'Maximum of 85 skeleton points allowed.' };
  }

  let bufferMeters = 1500;
  if (raw.bufferMeters !== undefined) {
    if (
      typeof raw.bufferMeters !== 'number' &&
      (typeof raw.bufferMeters !== 'string' || raw.bufferMeters.trim() === '')
    ) {
      return { ok: false, error: 'Invalid bufferMeters value.' };
    }
    bufferMeters = Number(raw.bufferMeters);
  }
  if (!Number.isFinite(bufferMeters) || bufferMeters < 300 || bufferMeters > 3000) {
    return { ok: false, error: 'bufferMeters must be between 300 and 3000 meters.' };
  }

  const points: Array<{ lat: number; lng: number }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const item of rawPoints) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Invalid coordinate point.' };
    }
    const rawLat = (item as Record<string, unknown>).lat;
    const rawLng = (item as Record<string, unknown>).lng;
    const validLatType =
      typeof rawLat === 'number' || (typeof rawLat === 'string' && rawLat.trim() !== '');
    const validLngType =
      typeof rawLng === 'number' || (typeof rawLng === 'string' && rawLng.trim() !== '');
    if (!validLatType || !validLngType) {
      return { ok: false, error: 'Coordinates must be finite numbers.' };
    }
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return { ok: false, error: 'Coordinates out of valid WGS84 bounds.' };
    }
    points.push({ lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) });
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  if (maxLat - minLat > 4.5 || maxLng - minLng > 6.0) {
    return {
      ok: false,
      error: 'Track bounding span exceeds maximum corridor lookup limit.'
    };
  }

  return {
    ok: true,
    data: {
      points,
      bufferMeters: Math.round(bufferMeters)
    }
  };
}

/**
 * Builds a bounded Overpass QL query for real Towns/Villages & Hotels/Accommodations
 * within `bufferMeters` of a simplified GPX polyline.
 */
export function buildOverpassCorridorStopsQuery(
  points: readonly { lat: number; lng: number }[],
  bufferMeters = 1500
): string {
  const safeBuffer = Math.max(300, Math.min(3000, Math.round(bufferMeters)));
  const maxPolyPts = 45;
  let compactPts: ReadonlyArray<{ lat: number; lng: number }> = points;
  if (points.length > maxPolyPts) {
    const sampled: Array<{ lat: number; lng: number }> = [];
    for (let i = 0; i < maxPolyPts; i++) {
      const idx =
        i === maxPolyPts - 1
          ? points.length - 1
          : Math.round((i / (maxPolyPts - 1)) * (points.length - 1));
      sampled.push(points[idx]);
    }
    compactPts = sampled;
  }
  const polyCoords = compactPts
    .map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)
    .join(',');
  // Slightly wider search for towns (so nearby village centers show up cleanly), tight corridor for hotels
  const placeBuffer = Math.min(3000, Math.round(safeBuffer * 1.35));

  return `[out:json][timeout:15];
(
  node["place"~"^(city|town|village)$"]["name"](around:${placeBuffer},${polyCoords});
  node["tourism"~"^(hotel|guest_house|hostel|alpine_hut|camp_site)$"]["name"](around:${safeBuffer},${polyCoords});
  way["tourism"~"^(hotel|guest_house|hostel|alpine_hut|camp_site)$"]["name"](around:${safeBuffer},${polyCoords});
);
out center tags 450;`;
}

const VALID_PLACE_SUBTYPES = new Set<CorridorStopSubType>(['city', 'town', 'village']);
const VALID_HOTEL_SUBTYPES = new Set<CorridorStopSubType>([
  'hotel',
  'guest_house',
  'hostel',
  'alpine_hut',
  'camp_site'
]);

/**
 * Snaps raw Overpass nodes/ways onto a GPX track, sanitizes text, deduplicates close duplicates,
 * and sorts all discovered Towns & Hotels cleanly along the track from start to finish.
 */
export function compileOverpassStopsForTrack(
  elements: readonly RawOverpassStopElement[],
  trackPoints: readonly Pick<GPXPoint, 'lat' | 'lng' | 'ele'>[],
  maxOffTrackMeters = 3200
): RouteCorridorStop[] {
  if (!Array.isArray(elements) || elements.length === 0 || trackPoints.length < 2) {
    return [];
  }

  const cumulativeKm = computeCumulativeDistancesKm(trackPoints);
  const candidates: RouteCorridorStop[] = [];
  const seenKeys = new Set<string>();

  for (const el of elements) {
    if (!el || !el.tags) continue;
    const rawName = sanitizePlainText(el.tags.name || '', 90).trim();
    if (!rawName) continue;

    const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const lng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      continue;
    }

    const placeTag = (el.tags.place || '').toLowerCase() as CorridorStopSubType;
    const tourismTag = (el.tags.tourism || '').toLowerCase() as CorridorStopSubType;

    let kind: CorridorStopKind | null = null;
    let subType: CorridorStopSubType | null = null;

    if (VALID_HOTEL_SUBTYPES.has(tourismTag)) {
      kind = 'hotel';
      subType = tourismTag;
    } else if (VALID_PLACE_SUBTYPES.has(placeTag)) {
      kind = 'place';
      subType = placeTag;
    }

    if (!kind || !subType) continue;

    const snapped = findNearestPointIndexOnTrack(trackPoints, lat, lng, cumulativeKm);
    if (snapped.distanceOffTrackM > maxOffTrackMeters) continue;

    const normName = rawName.toLowerCase();
    const dedupeKey = `${kind}:${normName}:${Math.round(snapped.distanceAlongTrackKm * 2)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const parsedEle = el.tags.ele ? Number.parseFloat(el.tags.ele) : undefined;
    const snappedEle = trackPoints[snapped.index]?.ele;
    const ele =
      parsedEle !== undefined && Number.isFinite(parsedEle)
        ? Math.round(parsedEle)
        : typeof snappedEle === 'number' && Number.isFinite(snappedEle)
        ? Math.round(snappedEle)
        : undefined;

    const rawStars = el.tags.stars ? sanitizePlainText(el.tags.stars, 8) : undefined;

    candidates.push({
      id: `osm-${el.type}-${el.id}`,
      kind,
      subType,
      name: rawName,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      ele,
      nearestPointIndex: snapped.index,
      distanceAlongTrackKm: snapped.distanceAlongTrackKm,
      distanceOffTrackM: snapped.distanceOffTrackM,
      stars: rawStars || undefined
    });
  }

  candidates.sort((a, b) => {
    if (Math.abs(a.distanceAlongTrackKm - b.distanceAlongTrackKm) > 0.05) {
      return a.distanceAlongTrackKm - b.distanceAlongTrackKm;
    }
    // Prefer places slightly ahead of hotels at identical km, then closer to track
    if (a.kind !== b.kind) return a.kind === 'place' ? -1 : 1;
    return a.distanceOffTrackM - b.distanceOffTrackM;
  });

  return candidates.slice(0, 260);
}

const HOTEL_NAME_HINT_RE =
  /\b(hotel|gasthof|gasthaus|pension|hostel|jugendherberge|berggasthof|bergh[üu]tte|almh[üu]tte|h[üu]tte|camping|chalet|motel|resort|ferienwohnung|unterkunft|g[äa]stehaus|bed\s*&?\s*breakfast|b&b|lodge|inn)\b/i;

/**
 * Validates POST /api/cutter/stops/search payloads strictly before querying Nominatim.
 */
export function validateStopSearchRequest(
  body: unknown
): { ok: true; data: ValidatedStopSearchRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Missing request body.' };
  }
  const raw = body as Record<string, unknown>;
  if (typeof raw.query !== 'string') {
    return { ok: false, error: 'Search query must be a string.' };
  }
  const cleanedQuery = sanitizePlainText(raw.query, 100).trim();
  if (cleanedQuery.length < 2) {
    return { ok: false, error: 'Please enter at least 2 characters to search.' };
  }

  let kind: StopSearchKind = 'all';
  if (raw.kind !== undefined) {
    if (raw.kind === 'all' || raw.kind === 'place' || raw.kind === 'hotel') {
      kind = raw.kind;
    } else {
      return { ok: false, error: 'Invalid search kind filter.' };
    }
  }

  const rawPoints = raw.points;
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    return { ok: false, error: 'At least 2 route points are required.' };
  }
  if (rawPoints.length > 85) {
    return { ok: false, error: 'Maximum of 85 route skeleton points allowed.' };
  }

  const points: Array<{ lat: number; lng: number }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const pt of rawPoints) {
    if (!pt || typeof pt !== 'object') {
      return { ok: false, error: 'Invalid coordinate point.' };
    }
    const p = pt as Record<string, unknown>;
    if (typeof p.lat !== 'number' || typeof p.lng !== 'number') {
      return { ok: false, error: 'Coordinates must be numeric.' };
    }
    const lat = p.lat;
    const lng = p.lng;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -85 ||
      lat > 85 ||
      lng < -180 ||
      lng > 180
    ) {
      return { ok: false, error: 'Coordinate out of valid range.' };
    }
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    points.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
  }

  if (maxLat - minLat > 16 || maxLng - minLng > 18) {
    return { ok: false, error: 'Route bounding box exceeds maximum supported search span.' };
  }

  return {
    ok: true,
    data: {
      query: cleanedQuery,
      kind,
      points
    }
  };
}

/**
 * Computes a Nominatim viewbox string (west,north,east,south) around route points for proximity biasing.
 */
export function computeRouteViewbox(
  points: readonly Pick<GPXPoint, 'lat' | 'lng'>[],
  padDeg = 0.35
): { west: number; north: number; east: number; south: number; viewboxParam: string } {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  const west = Math.max(-180, Number((minLng - padDeg).toFixed(4)));
  const east = Math.min(180, Number((maxLng + padDeg).toFixed(4)));
  const south = Math.max(-85, Number((minLat - padDeg).toFixed(4)));
  const north = Math.min(85, Number((maxLat + padDeg).toFixed(4)));
  return {
    west,
    north,
    east,
    south,
    viewboxParam: `${west},${north},${east},${south}`
  };
}

function classifyNominatimStop(
  item: RawNominatimPlace,
  resolvedName: string
): { kind: CorridorStopKind; subType: CorridorStopSubType } {
  const cls = (item.class || item.category || '').toLowerCase();
  const type = (item.type || item.addresstype || '').toLowerCase();

  if (cls === 'tourism' || VALID_HOTEL_SUBTYPES.has(type as CorridorStopSubType)) {
    if (type === 'guest_house' || type === 'chalet' || type === 'apartment') {
      return { kind: 'hotel', subType: 'guest_house' };
    }
    if (type === 'hostel') return { kind: 'hotel', subType: 'hostel' };
    if (type === 'alpine_hut' || type === 'wilderness_hut') {
      return { kind: 'hotel', subType: 'alpine_hut' };
    }
    if (type === 'camp_site' || type === 'caravan_site') {
      return { kind: 'hotel', subType: 'camp_site' };
    }
    if (type === 'hotel' || type === 'motel' || type === 'resort') {
      return { kind: 'hotel', subType: 'hotel' };
    }
  }

  if (HOTEL_NAME_HINT_RE.test(resolvedName)) {
    if (/camping/i.test(resolvedName)) return { kind: 'hotel', subType: 'camp_site' };
    if (/h[üu]tte/i.test(resolvedName)) return { kind: 'hotel', subType: 'alpine_hut' };
    if (/hostel|jugendherberge/i.test(resolvedName)) return { kind: 'hotel', subType: 'hostel' };
    if (/pension|gasthof|gasthaus|g[äa]stehaus|ferienwohnung/i.test(resolvedName)) {
      return { kind: 'hotel', subType: 'guest_house' };
    }
    return { kind: 'hotel', subType: 'hotel' };
  }

  if (type === 'city' || type === 'borough') return { kind: 'place', subType: 'city' };
  if (type === 'village' || type === 'hamlet' || type === 'suburb' || type === 'quarter') {
    return { kind: 'place', subType: 'village' };
  }
  return { kind: 'place', subType: 'town' };
}

function buildNominatimSubtitle(item: RawNominatimPlace, resolvedName: string): string | undefined {
  const addr = item.address;
  const parts: string[] = [];
  if (addr) {
    const locality = addr.city || addr.town || addr.village || addr.municipality;
    const region = addr.state || addr.county;
    const country = addr.country;
    if (locality && locality.toLowerCase() !== resolvedName.toLowerCase()) {
      parts.push(locality);
    }
    if (region && !parts.some((p) => p.toLowerCase() === region.toLowerCase())) {
      parts.push(region);
    }
    if (country && parts.length < 2) {
      parts.push(country);
    }
  } else if (item.display_name) {
    const rawParts = item.display_name
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of rawParts.slice(1, 3)) {
      if (part.toLowerCase() !== resolvedName.toLowerCase()) {
        parts.push(part);
      }
    }
  }
  const joined = sanitizePlainText(parts.join(', '), 80).trim();
  return joined || undefined;
}

/**
 * Normalizes Nominatim search hits into sanitized RouteCorridorStop records projected onto the route.
 */
export function compileNominatimStopsForTrack(
  results: readonly RawNominatimPlace[],
  trackPoints: readonly Pick<GPXPoint, 'lat' | 'lng' | 'ele'>[],
  kindFilter: StopSearchKind = 'all'
): RouteCorridorStop[] {
  if (!Array.isArray(results) || results.length === 0 || trackPoints.length < 2) {
    return [];
  }

  const cumulativeKm = computeCumulativeDistancesKm(trackPoints);
  const candidates: RouteCorridorStop[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < results.length; i++) {
    const item = results[i];
    if (!item) continue;

    const lat = typeof item.lat === 'number' ? item.lat : Number.parseFloat(String(item.lat ?? ''));
    const lng = typeof item.lon === 'number' ? item.lon : Number.parseFloat(String(item.lon ?? ''));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -85 || lat > 85 || lng < -180 || lng > 180) {
      continue;
    }

    const firstDisplaySegment =
      typeof item.display_name === 'string' ? item.display_name.split(',')[0] || '' : '';
    const resolvedName = sanitizePlainText(item.name || firstDisplaySegment, 90).trim();
    if (!resolvedName) continue;

    const { kind, subType } = classifyNominatimStop(item, resolvedName);
    if (kindFilter !== 'all' && kind !== kindFilter) {
      continue;
    }

    const snapped = findNearestPointIndexOnTrack(trackPoints, lat, lng, cumulativeKm);
    const dedupeKey = `${kind}:${resolvedName.toLowerCase()}:${Math.round(lat * 200)},${Math.round(lng * 200)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const snappedEle = trackPoints[snapped.index]?.ele;
    const ele =
      typeof snappedEle === 'number' && Number.isFinite(snappedEle)
        ? Math.round(snappedEle)
        : undefined;

    const idSuffix =
      item.osm_id !== undefined && item.osm_type
        ? `${sanitizePlainText(String(item.osm_type), 12)}-${sanitizePlainText(String(item.osm_id), 20)}`
        : item.place_id !== undefined
        ? `place-${sanitizePlainText(String(item.place_id), 20)}`
        : `hit-${i}`;

    candidates.push({
      id: `nom-${idSuffix}`,
      kind,
      subType,
      name: resolvedName,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      ele,
      nearestPointIndex: snapped.index,
      distanceAlongTrackKm: snapped.distanceAlongTrackKm,
      distanceOffTrackM: snapped.distanceOffTrackM,
      subtitle: buildNominatimSubtitle(item, resolvedName)
    });
  }

  // Sort closest to the active route first so relevant along-route hotels & towns always top the list
  candidates.sort((a, b) => {
    const aNear = a.distanceOffTrackM <= 15000 ? 0 : 1;
    const bNear = b.distanceOffTrackM <= 15000 ? 0 : 1;
    if (aNear !== bNear) return aNear - bNear;
    return a.distanceOffTrackM - b.distanceOffTrackM;
  });

  return candidates.slice(0, 15);
}

const NON_HOTEL_NOMINATIM_CLASSES = new Set([
  'place',
  'boundary',
  'highway',
  'natural',
  'waterway',
  'railway',
  'landuse',
  'aeroway'
]);

const NON_HOTEL_NOMINATIM_TYPES = new Set([
  'city',
  'town',
  'village',
  'hamlet',
  'municipality',
  'administrative',
  'suburb',
  'quarter',
  'borough',
  'neighbourhood',
  'state',
  'county',
  'country',
  'region',
  'island',
  'peak',
  'river',
  'lake',
  'residential',
  'primary',
  'secondary',
  'tertiary',
  'motorway',
  'trunk',
  'path',
  'track',
  'cycleway',
  'footway'
]);

/**
 * Fallback hotel compiler for branded hotel queries without the literal word "hotel".
 * Preserves true tourism/hospitality POIs while strictly rejecting settlements, roads, and boundaries
 * so cities like "Innsbruck" are never mislabeled as hotels.
 */
export function compileNominatimHotelFallbackForTrack(
  results: readonly RawNominatimPlace[],
  trackPoints: readonly Pick<GPXPoint, 'lat' | 'lng' | 'ele'>[]
): RouteCorridorStop[] {
  const directHotels = compileNominatimStopsForTrack(results, trackPoints, 'hotel');
  if (directHotels.length > 0) return directHotels;

  const hospitalityCandidates = results.filter((item) => {
    if (!item) return false;
    const cls = (item.class || item.category || '').toLowerCase();
    const type = (item.type || item.addresstype || '').toLowerCase();
    if (NON_HOTEL_NOMINATIM_CLASSES.has(cls)) return false;
    if (NON_HOTEL_NOMINATIM_TYPES.has(type)) return false;
    return true;
  });

  return compileNominatimStopsForTrack(hospitalityCandidates, trackPoints, 'all').map((s) =>
    s.kind === 'hotel' ? s : { ...s, kind: 'hotel' as const, subType: 'hotel' as const }
  );
}

export interface RawPhotonFeature {
  type?: string;
  geometry?: {
    type?: string;
    coordinates?: [number, number]; // [lng, lat]
  };
  properties?: {
    osm_type?: string;
    osm_id?: number | string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    city?: string;
    town?: string;
    village?: string;
    locality?: string;
    district?: string;
    county?: string;
    state?: string;
    country?: string;
  };
}

/**
 * Samples evenly spaced anchor coordinates along a route by cumulative distance
 * for lightweight reverse-geocoding and proximity hotel discovery.
 */
export function sampleRouteAnchorPoints(
  points: readonly Pick<GPXPoint, 'lat' | 'lng'>[],
  maxSamples = 6
): Array<{ lat: number; lng: number; pointIndex: number; km: number }> {
  if (!points || points.length < 2) return [];
  const cumKm = computeCumulativeDistancesKm(points);
  const totalKm = cumKm[cumKm.length - 1] ?? 0;
  const clampedMax = Math.max(2, Math.min(10, Math.round(maxSamples)));
  const count =
    totalKm < 8 ? 2 : Math.max(3, Math.min(clampedMax, Math.ceil(totalKm / 12) + 1));

  const anchors: Array<{ lat: number; lng: number; pointIndex: number; km: number }> = [];
  const usedIndices = new Set<number>();

  for (let s = 0; s < count; s++) {
    // Spread across 8%..92% of the route so interior towns & hotels are well-covered
    const frac = count === 1 ? 0.5 : 0.08 + (0.84 * s) / (count - 1);
    const targetKm = totalKm * frac;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < cumKm.length; i++) {
      const diff = Math.abs(cumKm[i] - targetKm);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (usedIndices.has(bestIdx)) continue;
    usedIndices.add(bestIdx);
    anchors.push({
      lat: points[bestIdx].lat,
      lng: points[bestIdx].lng,
      pointIndex: bestIdx,
      km: Number((cumKm[bestIdx] ?? 0).toFixed(2))
    });
  }

  return anchors;
}

/**
 * Compiles resilient fallback Towns & Hotels from Photon reverse/POI features and Nominatim hotels
 * whenever public Overpass mirrors are unavailable or returning 502/504 errors.
 */
export function compileFallbackCorridorStops(params: {
  reverseAnchors: ReadonlyArray<{
    anchorLat: number;
    anchorLng: number;
    features: readonly RawPhotonFeature[];
  }>;
  hotelFeatures: readonly RawPhotonFeature[];
  nominatimHotels?: readonly RawNominatimPlace[];
  trackPoints: readonly Pick<GPXPoint, 'lat' | 'lng' | 'ele'>[];
  maxOffTrackMeters?: number;
}): RouteCorridorStop[] {
  const {
    reverseAnchors,
    hotelFeatures,
    nominatimHotels = [],
    trackPoints,
    maxOffTrackMeters = 3200
  } = params;
  if (!trackPoints || trackPoints.length < 2) return [];

  const cumulativeKm = computeCumulativeDistancesKm(trackPoints);
  const candidates: RouteCorridorStop[] = [];
  const seenKeys = new Set<string>();

  // 1. Extract towns/villages along route from Photon reverse-geocoded anchors
  for (let a = 0; a < reverseAnchors.length; a++) {
    const anchor = reverseAnchors[a];
    if (!anchor || !Array.isArray(anchor.features)) continue;
    for (const feat of anchor.features) {
      const props = feat?.properties;
      if (!props) continue;
      const rawLocality =
        props.city ||
        props.town ||
        props.village ||
        props.locality ||
        (props.osm_key === 'place' ? props.name : undefined);
      const cleanName = sanitizePlainText(rawLocality || '', 90).trim();
      if (!cleanName) continue;

      const dedupeKey = `place:${cleanName.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const coords = feat.geometry?.coordinates;
      const lat =
        Array.isArray(coords) && Number.isFinite(coords[1]) ? coords[1] : anchor.anchorLat;
      const lng =
        Array.isArray(coords) && Number.isFinite(coords[0]) ? coords[0] : anchor.anchorLng;
      const snapped = findNearestPointIndexOnTrack(trackPoints, lat, lng, cumulativeKm);
      if (snapped.distanceOffTrackM > Math.max(maxOffTrackMeters, 4500)) continue;

      const snappedEle = trackPoints[snapped.index]?.ele;
      const subParts = [props.district, props.state || props.county]
        .filter((p): p is string => Boolean(p && p.toLowerCase() !== cleanName.toLowerCase()))
        .slice(0, 2);
      const subtitle = subParts.length > 0 ? sanitizePlainText(subParts.join(', '), 80) : undefined;
      const subType: CorridorStopSubType = props.village
        ? 'village'
        : props.city
        ? 'city'
        : 'town';

      candidates.push({
        id: `fb-place-${a}-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`,
        kind: 'place',
        subType,
        name: cleanName,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        ele: typeof snappedEle === 'number' && Number.isFinite(snappedEle) ? Math.round(snappedEle) : undefined,
        nearestPointIndex: snapped.index,
        distanceAlongTrackKm: snapped.distanceAlongTrackKm,
        distanceOffTrackM: snapped.distanceOffTrackM,
        subtitle
      });
      break;
    }
  }

  // 2. Extract real hotels/accommodations from Photon POI features
  for (let i = 0; i < hotelFeatures.length; i++) {
    const feat = hotelFeatures[i];
    const props = feat?.properties;
    const coords = feat?.geometry?.coordinates;
    if (!props || !Array.isArray(coords) || coords.length < 2) continue;

    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -85 || lat > 85 || lng < -180 || lng > 180) {
      continue;
    }

    const cleanName = sanitizePlainText(props.name || '', 90).trim();
    if (!cleanName) continue;

    const osmKey = (props.osm_key || '').toLowerCase();
    const osmVal = (props.osm_value || '').toLowerCase();
    const isTourismAccommodation =
      osmKey === 'tourism' &&
      (osmVal === 'hotel' ||
        osmVal === 'guest_house' ||
        osmVal === 'hostel' ||
        osmVal === 'alpine_hut' ||
        osmVal === 'camp_site' ||
        osmVal === 'motel' ||
        osmVal === 'chalet' ||
        osmVal === 'apartment');
    if (!isTourismAccommodation && !HOTEL_NAME_HINT_RE.test(cleanName)) continue;

    const snapped = findNearestPointIndexOnTrack(trackPoints, lat, lng, cumulativeKm);
    if (snapped.distanceOffTrackM > maxOffTrackMeters) continue;

    const dedupeKey = `hotel:${cleanName.toLowerCase()}:${Math.round(lat * 200)},${Math.round(lng * 200)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const subType: CorridorStopSubType = VALID_HOTEL_SUBTYPES.has(osmVal as CorridorStopSubType)
      ? (osmVal as CorridorStopSubType)
      : 'hotel';
    const snappedEle = trackPoints[snapped.index]?.ele;
    const locality = props.city || props.town || props.village || props.district;
    const subtitle = locality ? sanitizePlainText(locality, 64) : undefined;
    const idPart =
      props.osm_id !== undefined
        ? `${sanitizePlainText(String(props.osm_type || 'p'), 6)}-${sanitizePlainText(String(props.osm_id), 20)}`
        : `h-${i}`;

    candidates.push({
      id: `fb-hotel-${idPart}`,
      kind: 'hotel',
      subType,
      name: cleanName,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      ele: typeof snappedEle === 'number' && Number.isFinite(snappedEle) ? Math.round(snappedEle) : undefined,
      nearestPointIndex: snapped.index,
      distanceAlongTrackKm: snapped.distanceAlongTrackKm,
      distanceOffTrackM: snapped.distanceOffTrackM,
      subtitle
    });
  }

  // 3. Merge Nominatim bounded hotel hits within corridor buffer
  if (nominatimHotels.length > 0) {
    const compiledNom = compileNominatimStopsForTrack(nominatimHotels, trackPoints, 'hotel');
    for (const stop of compiledNom) {
      if (stop.distanceOffTrackM > maxOffTrackMeters) continue;
      const dedupeKey = `hotel:${stop.name.toLowerCase()}:${Math.round(stop.lat * 200)},${Math.round(stop.lng * 200)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      candidates.push(stop);
    }
  }

  candidates.sort((a, b) => {
    if (a.distanceAlongTrackKm !== b.distanceAlongTrackKm) {
      return a.distanceAlongTrackKm - b.distanceAlongTrackKm;
    }
    if (a.kind !== b.kind) return a.kind === 'place' ? -1 : 1;
    return a.distanceOffTrackM - b.distanceOffTrackM;
  });

  return candidates.slice(0, 90);
}

/**
 * Converts Photon GeoJSON search features into normalized RouteCorridorStop records
 * (used as a live fallback for /api/cutter/stops/search when Nominatim rate-limits or times out).
 */
export function compilePhotonSearchStops(
  features: readonly RawPhotonFeature[],
  trackPoints: readonly Pick<GPXPoint, 'lat' | 'lng' | 'ele'>[],
  kindFilter: StopSearchKind = 'all'
): RouteCorridorStop[] {
  if (!Array.isArray(features) || features.length === 0 || trackPoints.length < 2) return [];

  const asNominatim: RawNominatimPlace[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const props = f?.properties;
    const coords = f?.geometry?.coordinates;
    if (!props || !Array.isArray(coords) || coords.length < 2) continue;
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    asNominatim.push({
      place_id: typeof props.osm_id === 'number' ? props.osm_id : i + 1,
      osm_type: props.osm_type,
      osm_id: typeof props.osm_id === 'number' ? props.osm_id : undefined,
      lat: String(lat),
      lon: String(lng),
      class: props.osm_key,
      type: props.osm_value || props.type,
      name: props.name || props.city || props.town || props.village,
      address: {
        city: props.city,
        town: props.town,
        village: props.village,
        state: props.state,
        county: props.county,
        country: props.country
      }
    });
  }

  return kindFilter === 'hotel'
    ? compileNominatimHotelFallbackForTrack(asNominatim, trackPoints)
    : compileNominatimStopsForTrack(asNominatim, trackPoints, kindFilter);
}

/**
 * Estimates stage moving duration in seconds using distance, sport, speed, and elevation gain penalty.
 */
export function estimateStageDurationSeconds(
  distanceKm: number,
  ascentM: number,
  activityType: 'cycling' | 'running' = 'cycling',
  estimatedSpeedKmh = 25
): number {
  const safeDist = Math.max(0, distanceKm);
  const safeAscent = Math.max(0, ascentM);
  const baseSpeed =
    activityType === 'running'
      ? Math.max(6, Math.min(18, estimatedSpeedKmh > 18 ? 10.5 : estimatedSpeedKmh || 10.5))
      : Math.max(10, Math.min(42, estimatedSpeedKmh || 24));

  // Naismith / cycling climbing penalty: ~1h per 1000m climbing on bike, ~1h per 600m running
  const flatHours = safeDist / baseSpeed;
  const climbHours = activityType === 'running' ? safeAscent / 650 : safeAscent / 1050;
  return Math.max(60, Math.round((flatHours + climbHours) * 3600));
}

function buildMetricsTrackFromPoints(params: {
  baseTrack: GPXTrack;
  id: string;
  name: string;
  points: GPXPoint[];
  color: string;
  waypoints: TrackWaypoint[];
  ftp: number;
  userWeight: number;
  estimatedSpeed: number;
}): {
  track: GPXTrack;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  minEleM: number | null;
  maxEleM: number | null;
  maxSlopePct: number;
  climbCount: number;
  estimatedDurationSec: number;
} {
  const {
    baseTrack,
    id,
    name,
    points,
    color,
    waypoints,
    ftp,
    userWeight,
    estimatedSpeed
  } = params;

  const cumKm = computeCumulativeDistancesKm(points);
  const distanceKm = Number((cumKm[cumKm.length - 1] ?? 0).toFixed(2));
  const normalizedPoints: GPXPoint[] = points.map((p, idx) => ({
    ...p,
    dist: Math.round((cumKm[idx] ?? 0) * 1000)
  }));

  let minEle = Infinity;
  let maxEle = -Infinity;
  for (const p of normalizedPoints) {
    if (typeof p.ele === 'number' && Number.isFinite(p.ele)) {
      if (p.ele < minEle) minEle = p.ele;
      if (p.ele > maxEle) maxEle = p.ele;
    }
  }

  const { ascent, descent, maxSlope } = calculateElevationStats(normalizedPoints);
  const climbs = findClimbs(normalizedPoints);
  const surfaceStats = calculateSurfaceStatsFromPoints(normalizedPoints);
  const powerStats = calculatePowerStats(
    normalizedPoints,
    ftp,
    userWeight,
    estimatedSpeed,
    baseTrack.activityType || 'cycling'
  );
  const estimatedDurationSec = estimateStageDurationSeconds(
    distanceKm,
    ascent,
    baseTrack.activityType || 'cycling',
    estimatedSpeed
  );

  const track: GPXTrack = {
    ...baseTrack,
    id,
    name,
    points: normalizedPoints,
    color,
    distance: distanceKm,
    ascent,
    descent,
    maxSlope,
    climbs,
    surfaceStats: surfaceStats.length > 0 ? surfaceStats : undefined,
    powerStats,
    duration: estimatedDurationSec,
    waypoints: waypoints.length > 0 ? waypoints : undefined,
    visible: true
  };

  return {
    track,
    distanceKm,
    ascentM: ascent,
    descentM: descent,
    minEleM: Number.isFinite(minEle) ? Math.round(minEle) : null,
    maxEleM: Number.isFinite(maxEle) ? Math.round(maxEle) : null,
    maxSlopePct: Number((maxSlope || 0).toFixed(1)),
    climbCount: climbs.length,
    estimatedDurationSec
  };
}

/**
 * Projects a waypoint onto a track to enrich `distanceAlongTrackKm` and fallback elevation.
 */
export function projectWaypointToTrack(
  waypoint: TrackWaypoint,
  trackPoints: readonly GPXPoint[],
  cumulativeKm?: readonly number[]
): TrackWaypoint {
  if (trackPoints.length === 0) return waypoint;
  const snapped = findNearestPointIndexOnTrack(
    trackPoints,
    waypoint.lat,
    waypoint.lng,
    cumulativeKm
  );
  const ptEle = trackPoints[snapped.index]?.ele;
  return {
    ...waypoint,
    ele:
      typeof waypoint.ele === 'number' && Number.isFinite(waypoint.ele)
        ? waypoint.ele
        : typeof ptEle === 'number' && Number.isFinite(ptEle)
        ? Math.round(ptEle)
        : undefined,
    distanceAlongTrackKm: snapped.distanceAlongTrackKm,
    sym: waypoint.sym || WAYPOINT_CATEGORY_META[waypoint.category]?.sym || 'Waypoint'
  };
}

/**
 * Creates a clean TrackWaypoint from any discovered Town or Hotel corridor stop.
 */
export function createWaypointFromCorridorStop(stop: RouteCorridorStop): TrackWaypoint {
  const category: TrackWaypointCategory = stop.kind === 'hotel' ? 'hotel' : 'place';
  const subLabel = formatStopSubTypeLabel(stop.subType, 'de');
  const noteParts = [subLabel];
  if (stop.stars) noteParts.push(`${stop.stars}★`);
  if (stop.distanceOffTrackM > 0) noteParts.push(`${stop.distanceOffTrackM} m abseits`);
  return {
    id: `wpt-${stop.id}-${Date.now().toString(36)}`,
    name: stop.name,
    category,
    lat: stop.lat,
    lng: stop.lng,
    ele: stop.ele,
    distanceAlongTrackKm: stop.distanceAlongTrackKm,
    note: noteParts.join(' · '),
    sym: WAYPOINT_CATEGORY_META[category].sym
  };
}

/**
 * Normalizes and sorts cut points strictly within valid interior indices `(0, pointCount - 1)`.
 */
export function normalizeSplitCuts(
  cuts: readonly CutterSplitCut[],
  pointCount: number
): CutterSplitCut[] {
  if (pointCount < 4) return [];
  const byIdx = new Map<number, CutterSplitCut>();
  for (const c of cuts) {
    const idx = Math.round(c.pointIndex);
    if (idx <= 1 || idx >= pointCount - 2) continue;
    const existing = byIdx.get(idx);
    if (!existing || (!existing.label && c.label)) {
      byIdx.set(idx, {
        pointIndex: idx,
        label: c.label ? sanitizePlainText(c.label, 60) : undefined,
        stopId: c.stopId,
        stopKind: c.stopKind
      });
    }
  }
  return Array.from(byIdx.values()).sort((a, b) => a.pointIndex - b.pointIndex);
}

/**
 * Computes all split stages with complete per-stage statistics, automatic town/hotel stage naming,
 * matched waypoints, and standalone ready-to-save GPXTrack payloads.
 */
export function computeCutterStageSegments(params: {
  track: GPXTrack;
  splitCuts: readonly CutterSplitCut[];
  stageTitleOverrides?: Readonly<Record<number, string>>;
  waypoints?: readonly TrackWaypoint[];
  corridorStops?: readonly RouteCorridorStop[];
  ftp?: number;
  userWeight?: number;
  estimatedSpeed?: number;
  language?: 'de' | 'en';
}): CutterStageSegment[] {
  const {
    track,
    splitCuts,
    stageTitleOverrides = {},
    waypoints = [],
    corridorStops = [],
    ftp = 250,
    userWeight = 75,
    estimatedSpeed = 25,
    language = 'de'
  } = params;

  const points = track.points || [];
  if (points.length < 2) return [];

  const isEn = language === 'en';
  const cumKm = computeCumulativeDistancesKm(points);
  const totalKm = cumKm[cumKm.length - 1] ?? 0;
  const cleanCuts = normalizeSplitCuts(splitCuts, points.length);

  // Determine friendly start/end place labels if stops are available near km 0 or finish
  const nearestStartStop = corridorStops.find((s) => s.distanceAlongTrackKm <= 3.5);
  const nearestEndStop = [...corridorStops]
    .reverse()
    .find((s) => totalKm - s.distanceAlongTrackKm <= 3.5);

  const boundaries: Array<{ pointIndex: number; label: string }> = [
    {
      pointIndex: 0,
      label: nearestStartStop?.name || (isEn ? 'Start' : 'Start')
    },
    ...cleanCuts.map((c) => ({
      pointIndex: c.pointIndex,
      label: c.label || `km ${(cumKm[c.pointIndex] ?? 0).toFixed(1)}`
    })),
    {
      pointIndex: points.length - 1,
      label: nearestEndStop?.name || (isEn ? 'Finish' : 'Ziel')
    }
  ];

  // Project all waypoints once onto full track so each waypoint assigns cleanly to its stage
  const projectedWaypoints = waypoints.map((w) => projectWaypointToTrack(w, points, cumKm));

  const stages: CutterStageSegment[] = [];
  const stageWord = isEn ? 'Stage' : 'Etappe';

  for (let s = 0; s < boundaries.length - 1; s++) {
    const startBound = boundaries[s];
    const endBound = boundaries[s + 1];
    const startIdx = startBound.pointIndex;
    const endIdx = endBound.pointIndex;
    const slicePts = points.slice(startIdx, endIdx + 1);
    if (slicePts.length < 2) continue;

    const startKm = Number((cumKm[startIdx] ?? 0).toFixed(2));
    const endKm = Number((cumKm[endIdx] ?? 0).toFixed(2));
    const color = STAGE_COLORS[s % STAGE_COLORS.length];

    const hasNamedBounds =
      cleanCuts.some((c) => Boolean(c.label)) ||
      Boolean(nearestStartStop) ||
      Boolean(nearestEndStop);

    const defaultTitle =
      boundaries.length === 2
        ? track.name
        : hasNamedBounds
        ? `${stageWord} ${s + 1}: ${startBound.label} → ${endBound.label}`
        : `${track.name} – ${stageWord} ${s + 1}`;

    const override = stageTitleOverrides[s]?.trim();
    const title = override || defaultTitle;

    // Assign waypoints whose projected route km sits inside [startKm - 0.15, endKm + 0.15]
    const stageWaypoints = projectedWaypoints
      .filter((w) => {
        const dKm = w.distanceAlongTrackKm ?? 0;
        const lower = s === 0 ? -Infinity : startKm - 0.05;
        const upper = s === boundaries.length - 2 ? Infinity : endKm + 0.05;
        return dKm >= lower && dKm <= upper;
      })
      .map((w) => ({
        ...w,
        distanceAlongTrackKm: Number(
          Math.max(0, (w.distanceAlongTrackKm ?? startKm) - startKm).toFixed(2)
        )
      }));

    const stageId = `${track.id}-stage-${s + 1}`;
    const built = buildMetricsTrackFromPoints({
      baseTrack: track,
      id: stageId,
      name: title,
      points: slicePts,
      color,
      waypoints: stageWaypoints,
      ftp,
      userWeight,
      estimatedSpeed
    });

    stages.push({
      stageIndex: s,
      stageId,
      title,
      defaultTitle,
      color,
      startIndex: startIdx,
      endIndex: endIdx,
      startKm,
      endKm,
      distanceKm: built.distanceKm,
      ascentM: built.ascentM,
      descentM: built.descentM,
      minEleM: built.minEleM,
      maxEleM: built.maxEleM,
      maxSlopePct: built.maxSlopePct,
      climbCount: built.climbCount,
      estimatedDurationSec: built.estimatedDurationSec,
      startLabel: startBound.label,
      endLabel: endBound.label,
      waypoints: stageWaypoints,
      track: built.track
    });
  }

  return stages;
}

/**
 * Generates evenly spaced split cuts by target km or stage count, optionally snapping each cut
 * to the nearest discovered Town or Hotel within `snapToStopRadiusKm`.
 */
export function computeAutoSplitCuts(params: {
  track: GPXTrack;
  mode: 'by-distance' | 'by-count';
  targetKm?: number;
  stageCount?: number;
  stops?: readonly RouteCorridorStop[];
  snapToStops?: boolean;
  snapToStopRadiusKm?: number;
  preferHotels?: boolean;
}): CutterSplitCut[] {
  const {
    track,
    mode,
    targetKm = 75,
    stageCount = 3,
    stops = [],
    snapToStops = true,
    snapToStopRadiusKm = 12,
    preferHotels = false
  } = params;

  const points = track.points || [];
  if (points.length < 6) return [];

  const cumKm = computeCumulativeDistancesKm(points);
  const totalKm = cumKm[cumKm.length - 1] ?? 0;
  if (totalKm < 2) return [];

  const targetMarkersKm: number[] = [];
  if (mode === 'by-distance') {
    const step = Math.max(5, targetKm);
    const numStages = Math.max(2, Math.round(totalKm / step));
    const balancedStep = totalKm / numStages;
    for (let i = 1; i < numStages; i++) {
      targetMarkersKm.push(balancedStep * i);
    }
  } else {
    const count = Math.max(2, Math.min(20, Math.round(stageCount)));
    for (let i = 1; i < count; i++) {
      targetMarkersKm.push((totalKm * i) / count);
    }
  }

  const cuts: CutterSplitCut[] = [];
  const usedStopIds = new Set<string>();

  for (const target of targetMarkersKm) {
    let chosenStop: RouteCorridorStop | null = null;
    if (snapToStops && stops.length > 0) {
      let bestScore = Infinity;
      for (const stop of stops) {
        if (usedStopIds.has(stop.id)) continue;
        const deltaKm = Math.abs(stop.distanceAlongTrackKm - target);
        if (deltaKm > snapToStopRadiusKm) continue;
        // Favor closer stops along route; lightly bias towards hotels if requested
        const kindBonus = preferHotels && stop.kind === 'hotel' ? -1.5 : 0;
        const score = deltaKm + stop.distanceOffTrackM / 2000 + kindBonus;
        if (score < bestScore) {
          bestScore = score;
          chosenStop = stop;
        }
      }
    }

    if (chosenStop) {
      usedStopIds.add(chosenStop.id);
      cuts.push({
        pointIndex: chosenStop.nearestPointIndex,
        label: chosenStop.name,
        stopId: chosenStop.id,
        stopKind: chosenStop.kind
      });
    } else {
      // Find closest track point index to target km
      let bestIdx = 1;
      let bestDiff = Infinity;
      for (let i = 1; i < cumKm.length - 1; i++) {
        const diff = Math.abs(cumKm[i] - target);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      cuts.push({ pointIndex: bestIdx });
    }
  }

  return normalizeSplitCuts(cuts, points.length);
}

/**
 * Non-destructively trims a GPX track to `[startIndex..endIndex]` and keeps waypoints inside that range.
 */
export function trimTrackToRange(params: {
  track: GPXTrack;
  startIndex: number;
  endIndex: number;
  waypoints?: readonly TrackWaypoint[];
  ftp?: number;
  userWeight?: number;
  estimatedSpeed?: number;
}): { track: GPXTrack; waypoints: TrackWaypoint[]; removedWaypointCount: number } | null {
  const {
    track,
    startIndex,
    endIndex,
    waypoints = track.waypoints || [],
    ftp = 250,
    userWeight = 75,
    estimatedSpeed = 25
  } = params;

  const points = track.points || [];
  if (points.length < 3) return null;

  const lo = Math.max(0, Math.min(points.length - 2, Math.round(Math.min(startIndex, endIndex))));
  const hi = Math.max(lo + 1, Math.min(points.length - 1, Math.round(Math.max(startIndex, endIndex))));
  const slicedPoints = points.slice(lo, hi + 1);
  if (slicedPoints.length < 2) return null;

  const cumKm = computeCumulativeDistancesKm(points);
  const startKm = cumKm[lo] ?? 0;
  const endKm = cumKm[hi] ?? 0;

  const keptWaypoints: TrackWaypoint[] = [];
  let removedWaypointCount = 0;

  for (const w of waypoints) {
    const projected = projectWaypointToTrack(w, points, cumKm);
    const dKm = projected.distanceAlongTrackKm ?? 0;
    if (dKm >= startKm - 0.15 && dKm <= endKm + 0.15) {
      keptWaypoints.push({
        ...projected,
        distanceAlongTrackKm: Number(Math.max(0, dKm - startKm).toFixed(2))
      });
    } else {
      removedWaypointCount++;
    }
  }

  const built = buildMetricsTrackFromPoints({
    baseTrack: track,
    id: track.id,
    name: track.name,
    points: slicedPoints,
    color: track.color,
    waypoints: keptWaypoints,
    ftp,
    userWeight,
    estimatedSpeed
  });

  return {
    track: built.track,
    waypoints: keptWaypoints,
    removedWaypointCount
  };
}

/**
 * Excises an unwanted interior segment `(startIndex..endIndex)` and splices either
 * Valhalla-snapped bridge points or a direct stitch cleanly between `points[startIndex]` and `points[endIndex]`.
 */
export function exciseAndSpliceTrack(params: {
  track: GPXTrack;
  startIndex: number;
  endIndex: number;
  bridgePoints?: readonly GPXPoint[];
  waypoints?: readonly TrackWaypoint[];
  ftp?: number;
  userWeight?: number;
  estimatedSpeed?: number;
}): { track: GPXTrack; waypoints: TrackWaypoint[] } | null {
  const {
    track,
    startIndex,
    endIndex,
    bridgePoints = [],
    waypoints = track.waypoints || [],
    ftp = 250,
    userWeight = 75,
    estimatedSpeed = 25
  } = params;

  const points = track.points || [];
  if (points.length < 4) return null;

  const lo = Math.max(0, Math.min(points.length - 3, Math.round(Math.min(startIndex, endIndex))));
  const hi = Math.max(lo + 2, Math.min(points.length - 1, Math.round(Math.max(startIndex, endIndex))));

  const prefix = points.slice(0, lo + 1);
  const suffix = points.slice(hi);

  // Strip duplicate endpoints from bridgePoints if they overlap prefix tail / suffix head
  const startEle = prefix[prefix.length - 1]?.ele;
  const endEle = suffix[0]?.ele;

  const cleanBridge: GPXPoint[] = [];
  if (bridgePoints.length >= 2) {
    const interior = bridgePoints.slice(1, -1);
    const totalInterior = interior.length;
    interior.forEach((bp, idx) => {
      const frac = (idx + 1) / (totalInterior + 1);
      const interpolatedEle =
        typeof bp.ele === 'number' && Number.isFinite(bp.ele)
          ? bp.ele
          : typeof startEle === 'number' && typeof endEle === 'number'
          ? Number((startEle + (endEle - startEle) * frac).toFixed(1))
          : undefined;
      cleanBridge.push({
        lat: bp.lat,
        lng: bp.lng,
        ele: interpolatedEle
      });
    });
  }

  const stitchedPoints: GPXPoint[] = [...prefix, ...cleanBridge, ...suffix];
  if (stitchedPoints.length < 2) return null;

  const newCumKm = computeCumulativeDistancesKm(stitchedPoints);
  const updatedWaypoints = waypoints.map((w) =>
    projectWaypointToTrack(w, stitchedPoints, newCumKm)
  );

  const built = buildMetricsTrackFromPoints({
    baseTrack: track,
    id: track.id,
    name: track.name,
    points: stitchedPoints,
    color: track.color,
    waypoints: updatedWaypoints,
    ftp,
    userWeight,
    estimatedSpeed
  });

  return {
    track: built.track,
    waypoints: updatedWaypoints
  };
}

export type StopRouteMode = 'smart-rejoin' | 'detour-split' | 'detour-only' | 'extend-end';

function findIndexForTargetKm(cumulativeKm: readonly number[], targetKm: number): number {
  const n = cumulativeKm.length;
  if (n <= 1) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulativeKm[mid] < targetKm) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && Math.abs(cumulativeKm[lo - 1] - targetKm) < Math.abs(cumulativeKm[lo] - targetKm)) {
    return lo - 1;
  }
  return lo;
}

/**
 * Computes optimal upstream departure and downstream rejoin indices for a Smart Rejoin detour
 * to an off-track town/hotel, scaled to its perpendicular off-track distance so riders avoid
 * unnecessary out-and-back doubling.
 */
export function computeSmartRejoinWindow(
  points: readonly GPXPoint[],
  cumulativeKm: readonly number[],
  anchorIdx: number,
  distanceOffTrackM: number
): { departIndex: number; rejoinIndex: number } {
  const n = points.length;
  if (n < 3) {
    return { departIndex: 0, rejoinIndex: Math.max(0, n - 1) };
  }
  const safeAnchor = Math.max(0, Math.min(n - 1, Math.round(anchorIdx)));
  const cum = cumulativeKm.length === n ? cumulativeKm : computeCumulativeDistancesKm(points);
  const totalKm = cum[n - 1] ?? 0;
  const anchorKm = cum[safeAnchor] ?? 0;

  // Proportional half-corridor: at least 0.45 km, up to 3.2 km on each side
  const desiredSpanKm = Math.max(
    0.45,
    Math.min(3.2, Math.max(0.45, (distanceOffTrackM / 1000) * 1.15))
  );
  const maxHalfTrack = Math.max(0.25, totalKm * 0.25);
  const spanKm = Math.min(desiredSpanKm, maxHalfTrack);

  let departIndex = findIndexForTargetKm(cum, Math.max(0, anchorKm - spanKm));
  let rejoinIndex = findIndexForTargetKm(cum, Math.min(totalKm, anchorKm + spanKm));

  if (safeAnchor > 0 && departIndex >= safeAnchor) {
    departIndex = Math.max(0, safeAnchor - 1);
  }
  if (safeAnchor < n - 1 && rejoinIndex <= safeAnchor) {
    rejoinIndex = Math.min(n - 1, safeAnchor + 1);
  }

  return { departIndex, rejoinIndex };
}

/**
 * Computes a clean local reshape window [startIndex, endIndex] around a clicked track point
 * when the user clicks directly on a route segment to reshape it via via-points.
 */
export function computeLocalReshapeWindow(
  points: readonly GPXPoint[],
  cumulativeKm: readonly number[],
  clickIndex: number
): { startIndex: number; endIndex: number } {
  const n = points.length;
  if (n < 4) {
    return { startIndex: 0, endIndex: Math.max(0, n - 1) };
  }
  const cum = cumulativeKm.length === n ? cumulativeKm : computeCumulativeDistancesKm(points);
  const totalKm = cum[n - 1] ?? 0;
  const safeClick = Math.max(1, Math.min(n - 2, Math.round(clickIndex)));
  const clickKm = cum[safeClick] ?? 0;
  const halfSpanKm = Math.max(0.6, Math.min(4.5, totalKm * 0.08));

  let startIndex = findIndexForTargetKm(cum, Math.max(0, clickKm - halfSpanKm));
  let endIndex = findIndexForTargetKm(cum, Math.min(totalKm, clickKm + halfSpanKm));

  if (endIndex - startIndex < 2) {
    startIndex = Math.max(0, safeClick - 1);
    endIndex = Math.min(n - 1, safeClick + 1);
  }

  return { startIndex, endIndex };
}

/**
 * Relocates an existing split cut to a new track point index (from map marker drag or
 * elevation profile scrubber drag), enforcing minimum spacing against neighboring cuts
 * and optionally snapping magnetically to nearby corridor towns/hotels.
 */
export function moveSplitCutToIndex(params: {
  splitCuts: readonly CutterSplitCut[];
  cutIndex: number;
  targetPointIndex: number;
  trackPointCount: number;
  cumulativeKm?: readonly number[];
  corridorStops?: readonly RouteCorridorStop[];
  snapStopRadiusKm?: number;
}): { splitCuts: CutterSplitCut[]; movedToIndex: number; snappedStopName?: string } {
  const {
    splitCuts,
    cutIndex,
    targetPointIndex,
    trackPointCount,
    cumulativeKm,
    corridorStops = [],
    snapStopRadiusKm = 0.4
  } = params;

  if (cutIndex < 0 || cutIndex >= splitCuts.length || trackPointCount < 4) {
    return { splitCuts: splitCuts.slice(), movedToIndex: targetPointIndex };
  }

  const sortedCurrent = normalizeSplitCuts(splitCuts, trackPointCount);
  const existing = splitCuts[cutIndex];
  const orderedIdx = sortedCurrent.findIndex((c) => c.pointIndex === existing.pointIndex);
  const effectiveIdx = orderedIdx >= 0 ? orderedIdx : Math.min(cutIndex, sortedCurrent.length - 1);

  const minGap = Math.max(2, Math.floor(trackPointCount * 0.004));
  const prevNeighbor = effectiveIdx > 0 ? sortedCurrent[effectiveIdx - 1].pointIndex : null;
  const nextNeighbor =
    effectiveIdx < sortedCurrent.length - 1 ? sortedCurrent[effectiveIdx + 1].pointIndex : null;

  let minAllowed = prevNeighbor !== null ? prevNeighbor + minGap : 2;
  let maxAllowed = nextNeighbor !== null ? nextNeighbor - minGap : trackPointCount - 3;

  // Fallback to 1-point clearance on very dense/short gaps before giving up
  if (minAllowed > maxAllowed) {
    minAllowed = prevNeighbor !== null ? prevNeighbor + 1 : 2;
    maxAllowed = nextNeighbor !== null ? nextNeighbor - 1 : trackPointCount - 3;
  }
  if (minAllowed > maxAllowed) {
    return { splitCuts: sortedCurrent, movedToIndex: existing.pointIndex };
  }

  let clampedIdx = Math.max(minAllowed, Math.min(maxAllowed, Math.round(targetPointIndex)));
  const others = sortedCurrent.filter((_, i) => i !== effectiveIdx);

  let updatedCut: CutterSplitCut = {
    pointIndex: clampedIdx
  };
  let snappedStopName: string | undefined;

  // Magnetic snap to nearby corridor town or hotel strictly within [minAllowed..maxAllowed]
  if (corridorStops.length > 0 && cumulativeKm && cumulativeKm.length === trackPointCount) {
    const targetKm = cumulativeKm[clampedIdx] ?? 0;
    let bestStop: RouteCorridorStop | null = null;
    let bestDeltaKm = snapStopRadiusKm;
    for (const stop of corridorStops) {
      const stopIdx = Math.round(stop.nearestPointIndex);
      if (stopIdx < minAllowed || stopIdx > maxAllowed) continue;
      const deltaKm = Math.abs((cumulativeKm[stopIdx] ?? stop.distanceAlongTrackKm) - targetKm);
      if (deltaKm <= bestDeltaKm) {
        bestDeltaKm = deltaKm;
        bestStop = stop;
      }
    }
    if (bestStop) {
      clampedIdx = Math.round(bestStop.nearestPointIndex);
      updatedCut = {
        pointIndex: clampedIdx,
        label: bestStop.name,
        stopId: bestStop.id,
        stopKind: bestStop.kind
      };
      snappedStopName = bestStop.name;
    }
  }

  const next = normalizeSplitCuts([...others, updatedCut], trackPointCount);
  return { splitCuts: next, movedToIndex: clampedIdx, snappedStopName };
}

/**
 * Splits a Valhalla detour polyline (depart/anchor -> stop -> rejoin/anchor)
 * at the vertex closest to the target stop so Stage N ends at the hotel/town and Stage N+1 starts there.
 */
export function splitDetourPolylineAtStop(
  points: readonly GPXPoint[],
  stop: Pick<RouteCorridorStop, 'lat' | 'lng'>
): { outbound: GPXPoint[]; returnLeg: GPXPoint[] } {
  if (points.length < 2) {
    return { outbound: points.slice(), returnLeg: [] };
  }
  if (points.length === 2) {
    return {
      outbound: [points[0], points[1]],
      returnLeg: [points[1], points[0]]
    };
  }

  let bestIdx = Math.floor(points.length / 2);
  let bestDistM = Infinity;
  // Search interior vertices [1 .. length - 2] so both legs stay non-empty
  for (let i = 1; i < points.length - 1; i++) {
    const dM = fastHaversineMeters(points[i].lat, points[i].lng, stop.lat, stop.lng);
    if (dM < bestDistM) {
      bestDistM = dM;
      bestIdx = i;
    }
  }

  return {
    outbound: points.slice(0, bestIdx + 1),
    returnLeg: points.slice(bestIdx)
  };
}

function normalizeRouteLegElevation(
  leg: readonly GPXPoint[],
  fallbackStartEle?: number,
  fallbackEndEle?: number
): GPXPoint[] {
  const n = leg.length;
  if (n === 0) return [];
  return leg.map((pt, idx) => {
    const hasEle = typeof pt.ele === 'number' && Number.isFinite(pt.ele);
    let ele: number | undefined = hasEle ? pt.ele : undefined;
    if (ele === undefined) {
      if (typeof fallbackStartEle === 'number' && typeof fallbackEndEle === 'number') {
        const frac = n > 1 ? idx / (n - 1) : 1;
        ele = Number((fallbackStartEle + (fallbackEndEle - fallbackStartEle) * frac).toFixed(1));
      } else if (typeof fallbackStartEle === 'number') {
        ele = fallbackStartEle;
      } else if (typeof fallbackEndEle === 'number') {
        ele = fallbackEndEle;
      }
    }
    return {
      lat: Number(pt.lat),
      lng: Number(pt.lng),
      ele
    };
  });
}

function appendDeduplicatedPoints(target: GPXPoint[], incoming: readonly GPXPoint[]): void {
  for (const pt of incoming) {
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;
    const prev = target[target.length - 1];
    if (prev && fastHaversineMeters(prev.lat, prev.lng, pt.lat, pt.lng) < 2) {
      continue;
    }
    target.push(pt);
  }
}

/**
 * Splices a real road/trail (or direct fallback) route from the working track to a discovered
 * or searched Town/Hotel stop:
 * - 'smart-rejoin': exits upstream at departIndex -> routes via Stop -> rejoins cleanly ahead at rejoinIndex
 *                   (excising the bypassed corridor to prevent out-and-back doubling), optionally splits at Stop.
 * - 'detour-split': routes Track -> Stop -> Track, adds a split cut at the Stop vertex (so stages end & start there),
 *                   shifts downstream cuts accurately, and ensures a GPX waypoint at the Stop.
 * - 'detour-only':  routes Track -> Stop -> Track without creating a stage split, shifts downstream cuts, adds waypoint.
 * - 'extend-end':   extends the route from the final track point to the Stop and adds a waypoint.
 */
export function spliceRouteToStop(params: {
  track: GPXTrack;
  stop: RouteCorridorStop;
  mode: StopRouteMode;
  outboundPoints: readonly GPXPoint[];
  returnPoints?: readonly GPXPoint[];
  departIndex?: number;
  rejoinIndex?: number;
  splitAtStop?: boolean;
  existingSplitCuts?: readonly CutterSplitCut[];
  waypoints?: readonly TrackWaypoint[];
  ftp?: number;
  userWeight?: number;
  estimatedSpeed?: number;
}): {
  track: GPXTrack;
  splitCuts: CutterSplitCut[];
  waypoints: TrackWaypoint[];
  stopPointIndex: number;
  addedDistanceKm: number;
  deltaDistanceKm: number;
} | null {
  const {
    track,
    stop,
    mode,
    outboundPoints,
    returnPoints,
    departIndex,
    rejoinIndex,
    splitAtStop,
    existingSplitCuts = [],
    waypoints = track.waypoints || [],
    ftp = 250,
    userWeight = 75,
    estimatedSpeed = 25
  } = params;

  const basePoints = track.points || [];
  if (basePoints.length < 2) return null;

  const stopCoord: GPXPoint = {
    lat: Number(stop.lat),
    lng: Number(stop.lng)
  };

  let stitched: GPXPoint[] = [];
  let stopPointIndex = 0;
  let updatedCuts: CutterSplitCut[] = [...existingSplitCuts];

  if (mode === 'extend-end') {
    const endPt = basePoints[basePoints.length - 1];
    const rawOutbound =
      outboundPoints.length >= 2 ? outboundPoints : [endPt, stopCoord];
    const normOutbound = normalizeRouteLegElevation(rawOutbound, endPt.ele, endPt.ele);

    stitched = basePoints.slice();
    appendDeduplicatedPoints(stitched, normOutbound);
    // Ensure final vertex reaches stop if last point is > 25m away
    const lastPt = stitched[stitched.length - 1];
    if (!lastPt || fastHaversineMeters(lastPt.lat, lastPt.lng, stopCoord.lat, stopCoord.lng) > 25) {
      stitched.push({ ...stopCoord, ele: lastPt?.ele ?? endPt.ele });
    }
    stopPointIndex = stitched.length - 1;
  } else if (mode === 'smart-rejoin') {
    const anchorIdx = Math.max(
      0,
      Math.min(basePoints.length - 1, Math.round(stop.nearestPointIndex))
    );
    const defaultWindow = computeSmartRejoinWindow(
      basePoints,
      computeCumulativeDistancesKm(basePoints),
      anchorIdx,
      stop.distanceOffTrackM
    );
    const safeDepartIdx = Math.max(
      0,
      Math.min(basePoints.length - 2, Math.round(departIndex ?? defaultWindow.departIndex))
    );
    const safeRejoinIdx = Math.max(
      safeDepartIdx + 1,
      Math.min(basePoints.length - 1, Math.round(rejoinIndex ?? defaultWindow.rejoinIndex))
    );

    const departPt = basePoints[safeDepartIdx];
    const rejoinPt = basePoints[safeRejoinIdx];

    const rawOutbound =
      outboundPoints.length >= 2 ? outboundPoints : [departPt, stopCoord];
    const normOutbound = normalizeRouteLegElevation(rawOutbound, departPt.ele, departPt.ele);

    const rawReturn =
      returnPoints && returnPoints.length >= 2 ? returnPoints : [stopCoord, rejoinPt];
    const normReturn = normalizeRouteLegElevation(
      rawReturn,
      normOutbound[normOutbound.length - 1]?.ele ?? departPt.ele,
      rejoinPt.ele
    );

    const prefix = basePoints.slice(0, safeDepartIdx + 1);
    const suffix = basePoints.slice(safeRejoinIdx);

    stitched = prefix.slice();
    appendDeduplicatedPoints(stitched, normOutbound);
    stopPointIndex = stitched.length - 1;
    appendDeduplicatedPoints(stitched, normReturn);

    // Deduplicate only the seam point at rejoin so untouched suffix pause points never drift downstream cut indices
    let rejoinStitchedIdx = stitched.length;
    if (suffix.length > 0) {
      const tail = stitched[stitched.length - 1];
      const seamClose = tail && fastHaversineMeters(tail.lat, tail.lng, suffix[0].lat, suffix[0].lng) < 2;
      if (seamClose) {
        rejoinStitchedIdx = stitched.length - 1;
        for (let i = 1; i < suffix.length; i++) {
          stitched.push(suffix[i]);
        }
      } else {
        rejoinStitchedIdx = stitched.length;
        for (let i = 0; i < suffix.length; i++) {
          stitched.push(suffix[i]);
        }
      }
    }

    const actualSuffixShift = rejoinStitchedIdx - safeRejoinIdx;
    updatedCuts = existingSplitCuts
      .filter((c) => c.stopId !== stop.id)
      // Drop cuts inside the bypassed (safeDepartIdx, safeRejoinIdx) corridor
      .filter((c) => c.pointIndex <= safeDepartIdx || c.pointIndex >= safeRejoinIdx)
      .map((c) =>
        c.pointIndex >= safeRejoinIdx
          ? { ...c, pointIndex: Math.max(2, c.pointIndex + actualSuffixShift) }
          : c
      );

    if (splitAtStop !== false && stopPointIndex > 1 && stopPointIndex < stitched.length - 2) {
      updatedCuts.push({
        pointIndex: stopPointIndex,
        label: stop.name,
        stopId: stop.id,
        stopKind: stop.kind
      });
    }
  } else {
    // 'detour-split' or 'detour-only'
    const anchorIdx = Math.max(
      0,
      Math.min(basePoints.length - 1, Math.round(stop.nearestPointIndex))
    );
    const anchorPt = basePoints[anchorIdx];
    const isAtVeryEnd = anchorIdx >= basePoints.length - 1;

    const rawOutbound =
      outboundPoints.length >= 2 ? outboundPoints : [anchorPt, stopCoord];
    const normOutbound = normalizeRouteLegElevation(rawOutbound, anchorPt.ele, anchorPt.ele);

    const rawReturn =
      returnPoints && returnPoints.length >= 2
        ? returnPoints
        : normOutbound.slice().reverse();
    const normReturn = normalizeRouteLegElevation(
      rawReturn,
      normOutbound[normOutbound.length - 1]?.ele ?? anchorPt.ele,
      anchorPt.ele
    );

    const prefix = basePoints.slice(0, anchorIdx + 1);
    const suffix = basePoints.slice(anchorIdx + 1);

    stitched = prefix.slice();
    appendDeduplicatedPoints(stitched, normOutbound);
    // Exact vertex index where the rider arrives at the Hotel / Town
    stopPointIndex = stitched.length - 1;

    if (!isAtVeryEnd) {
      appendDeduplicatedPoints(stitched, normReturn);

      // Deduplicate only the seam point so untouched suffix points keep exact constant index offset
      let suffixFirstStitchedIdx = stitched.length;
      if (suffix.length > 0) {
        const tail = stitched[stitched.length - 1];
        const seamClose = tail && fastHaversineMeters(tail.lat, tail.lng, suffix[0].lat, suffix[0].lng) < 2;
        if (seamClose) {
          suffixFirstStitchedIdx = stitched.length - 1;
          for (let i = 1; i < suffix.length; i++) {
            stitched.push(suffix[i]);
          }
        } else {
          suffixFirstStitchedIdx = stitched.length;
          for (let i = 0; i < suffix.length; i++) {
            stitched.push(suffix[i]);
          }
        }
      }

      // Shift any existing downstream split cuts by exact number of inserted detour vertices
      const actualSuffixShift = suffixFirstStitchedIdx - (anchorIdx + 1);
      updatedCuts = existingSplitCuts
        .filter((c) => c.stopId !== stop.id)
        .map((c) =>
          c.pointIndex > anchorIdx
            ? { ...c, pointIndex: c.pointIndex + Math.max(0, actualSuffixShift) }
            : c
        );
    } else {
      updatedCuts = existingSplitCuts.filter((c) => c.stopId !== stop.id);
    }

    if (mode === 'detour-split' && stopPointIndex > 1 && stopPointIndex < stitched.length - 2) {
      updatedCuts.push({
        pointIndex: stopPointIndex,
        label: stop.name,
        stopId: stop.id,
        stopKind: stop.kind
      });
    }
  }

  if (stitched.length < 2) return null;

  const newCumKm = computeCumulativeDistancesKm(stitched);
  const stopKm = newCumKm[stopPointIndex] ?? 0;

  // Ensure the routed town/hotel is also saved as a GPX waypoint (without duplicating)
  const hasStopWaypoint = waypoints.some(
    (w) =>
      w.name.toLowerCase() === stop.name.toLowerCase() &&
      Math.abs(w.lat - stop.lat) < 0.002 &&
      Math.abs(w.lng - stop.lng) < 0.002
  );
  const mergedWaypoints = hasStopWaypoint
    ? waypoints.slice()
    : [
        ...waypoints,
        createWaypointFromCorridorStop({
          ...stop,
          nearestPointIndex: stopPointIndex,
          distanceAlongTrackKm: Number(stopKm.toFixed(2)),
          distanceOffTrackM: 0
        })
      ];

  const projectedWaypoints = mergedWaypoints
    .map((w) => projectWaypointToTrack(w, stitched, newCumKm))
    .sort((a, b) => (a.distanceAlongTrackKm ?? 0) - (b.distanceAlongTrackKm ?? 0));

  const normalizedCuts = normalizeSplitCuts(updatedCuts, stitched.length);

  const built = buildMetricsTrackFromPoints({
    baseTrack: track,
    id: track.id,
    name: track.name,
    points: stitched,
    color: track.color,
    waypoints: projectedWaypoints,
    ftp,
    userWeight,
    estimatedSpeed
  });

  const deltaDistanceKm = Number((built.distanceKm - track.distance).toFixed(2));
  const addedDistanceKm = Number(Math.max(0, deltaDistanceKm).toFixed(2));

  return {
    track: built.track,
    splitCuts: normalizedCuts,
    waypoints: projectedWaypoints,
    stopPointIndex,
    addedDistanceKm,
    deltaDistanceKm
  };
}


