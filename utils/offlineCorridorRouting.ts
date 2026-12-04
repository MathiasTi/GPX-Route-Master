import type { GPXPoint, RouteTurnCue, RouteTurnDirection } from '../types';
import { haversineDistanceKm } from './routePlanner';
import type { ValhallaRouteProfile } from './valhallaRouting';

// Compact integer codes for OSM highway classifications
export const HW_CYCLEWAY = 1;
export const HW_RESIDENTIAL = 2;
export const HW_UNCLASSIFIED = 3;
export const HW_TERTIARY = 4;
export const HW_SECONDARY = 5;
export const HW_PRIMARY = 6;
export const HW_SERVICE = 7;
export const HW_TRACK = 8;
export const HW_PATH = 9;
export const HW_FOOTWAY = 10;
export const HW_STEPS = 11;
export const HW_BRIDLEWAY = 12;

// Compact integer codes for OSM surface classifications
export const SURF_UNKNOWN = 0;
export const SURF_PAVED = 1;
export const SURF_COMPACTED = 2;
export const SURF_GRAVEL = 3;
export const SURF_DIRT = 4;
export const SURF_TRAIL = 5;
export const SURF_COBBLESTONE = 6;

// Edge bitmask flags
export const EDGE_FLAG_ONEWAY_FORWARD = 1;
export const EDGE_FLAG_ONEWAY_REVERSE = 2;
export const EDGE_FLAG_BICYCLE_FORBIDDEN = 4;
export const EDGE_FLAG_FOOT_FORBIDDEN = 8;

/**
 * Compact edge tuple:
 * [fromNodeIdx, toNodeIdx, distanceMeters, highwayCode, surfaceCode, flagsBitmask, streetNameIdx]
 */
export type OfflineCorridorEdgeTuple = [
  number,
  number,
  number,
  number,
  number,
  number,
  number
];

export interface CorridorBoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface OfflineCorridorGraph {
  version: 1;
  createdAt: string;
  bufferMeters: number;
  bounds: CorridorBoundingBox;
  /** Flat array [lat0, lng0, lat1, lng1, ...] quantized to 5 decimal places (~1.1 m) */
  nodeCoords: number[];
  edges: OfflineCorridorEdgeTuple[];
  /** Deduplicated street/trail names; index 0 is always '' (unnamed) */
  streetNames: string[];
  stats: {
    nodeCount: number;
    edgeCount: number;
    wayCount: number;
    estimatedBytes: number;
    truncated: boolean;
  };
}

export interface OfflineTrackRoutingPack {
  trackId: string;
  trackName: string;
  trackDistanceKm: number;
  downloadedAt: string;
  bufferMeters: number;
  graph: OfflineCorridorGraph;
  tilesCachedCount: number;
  tileLayerId?: string;
  tileZoomRange?: [number, number];
  estimatedTotalBytes: number;
}

export interface OfflineTrackPackSummary {
  trackId: string;
  trackName: string;
  downloadedAt: string;
  bufferMeters: number;
  nodeCount: number;
  edgeCount: number;
  tilesCachedCount: number;
  tileLayerId?: string;
  estimatedTotalBytes: number;
}

export interface ValidatedOfflineCorridorRequest {
  points: Array<{ lat: number; lng: number }>;
  bufferMeters: number;
}

export interface OfflineRouteSolution {
  points: GPXPoint[];
  maneuvers: RouteTurnCue[];
  totalDistanceKm: number;
  estimatedDurationSec: number;
  snapStartMeters: number;
  snapEndMeters: number;
  exploredNodes: number;
  source: 'offline-graph';
}

export interface CorridorTileCoord {
  z: number;
  x: number;
  y: number;
}

export interface OverpassWayElement {
  type?: string;
  id?: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

const OVERPASS_MIRRORS: readonly string[] = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter'
];

const MAX_GRAPH_NODES = 42000;
const MAX_GRAPH_EDGES = 95000;
const MAX_REQUEST_POINTS = 120;
const MIN_BUFFER_METERS = 500;
const MAX_BUFFER_METERS = 3000;
const MAX_CORRIDOR_SPAN_LAT_DEG = 2.5;
const MAX_CORRIDOR_SPAN_LNG_DEG = 3.5;
const MAX_CORRIDOR_TRACK_KM = 280;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function fastHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lng2 - lng1) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
}

function signedTurnAngleDeg(prevBearing: number, nextBearing: number): number {
  let diff = (nextBearing - prevBearing + 540) % 360 - 180;
  if (diff === -180) diff = 180;
  return diff;
}

/**
 * Downsamples a GPX track to a compact skeleton (<= maxPoints) preserving start, end, and corners.
 */
export function simplifyTrackForCorridor(
  points: readonly { lat: number; lng: number }[],
  maxPoints = 85
): Array<{ lat: number; lng: number }> {
  const valid = points.filter(
    (p) =>
      p &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      p.lat >= -90 &&
      p.lat <= 90 &&
      p.lng >= -180 &&
      p.lng <= 180
  );
  if (valid.length <= maxPoints) {
    return valid.map((p) => ({
      lat: Number(p.lat.toFixed(5)),
      lng: Number(p.lng.toFixed(5))
    }));
  }

  const sampled: Array<{ lat: number; lng: number }> = [];
  const stride = (valid.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? valid.length - 1 : Math.round(i * stride);
    const p = valid[idx];
    sampled.push({
      lat: Number(p.lat.toFixed(5)),
      lng: Number(p.lng.toFixed(5))
    });
  }
  return sampled;
}

/**
 * Validates incoming POST /api/routing/offline-corridor payloads.
 */
export function validateOfflineCorridorRequest(
  body: unknown
): { ok: true; data: ValidatedOfflineCorridorRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Missing request body.' };
  }
  const raw = body as Record<string, unknown>;
  const rawPoints = raw.points;
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    return { ok: false, error: 'At least 2 track points are required.' };
  }
  if (rawPoints.length > MAX_REQUEST_POINTS) {
    return {
      ok: false,
      error: `Maximum of ${MAX_REQUEST_POINTS} corridor skeleton points allowed.`
    };
  }

  const rawBuffer =
    raw.bufferMeters === undefined ? 1500 : Number(raw.bufferMeters);
  if (
    !Number.isFinite(rawBuffer) ||
    rawBuffer < MIN_BUFFER_METERS ||
    rawBuffer > MAX_BUFFER_METERS
  ) {
    return {
      ok: false,
      error: `bufferMeters must be between ${MIN_BUFFER_METERS} and ${MAX_BUFFER_METERS}.`
    };
  }

  const points: Array<{ lat: number; lng: number }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let totalKm = 0;

  for (let i = 0; i < rawPoints.length; i++) {
    const item = rawPoints[i];
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Invalid coordinate object in points array.' };
    }
    const rawLat = (item as Record<string, unknown>).lat;
    const rawLng = (item as Record<string, unknown>).lng;
    if (
      (typeof rawLat !== 'number' && typeof rawLat !== 'string') ||
      (typeof rawLng !== 'number' && typeof rawLng !== 'string') ||
      (typeof rawLat === 'string' && rawLat.trim() === '') ||
      (typeof rawLng === 'string' && rawLng.trim() === '')
    ) {
      return { ok: false, error: 'Coordinate values must be valid numbers.' };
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
      return { ok: false, error: 'Coordinate out of valid geographic bounds.' };
    }
    const quantized = {
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5))
    };
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (i > 0) {
      totalKm += haversineDistanceKm(points[i - 1], quantized);
    }
    points.push(quantized);
  }

  if (
    maxLat - minLat > MAX_CORRIDOR_SPAN_LAT_DEG ||
    maxLng - minLng > MAX_CORRIDOR_SPAN_LNG_DEG ||
    totalKm > MAX_CORRIDOR_TRACK_KM
  ) {
    return {
      ok: false,
      error: 'Track corridor exceeds maximum supported offline download area (max ~280 km).'
    };
  }

  return {
    ok: true,
    data: {
      points,
      bufferMeters: Math.round(rawBuffer)
    }
  };
}

/**
 * Splits a track into up to 6 compact buffered bounding boxes so Overpass only queries
 * the actual corridor around the GPX track rather than massive empty rectangular corners.
 */
export function buildCorridorBoundingBoxes(
  points: readonly { lat: number; lng: number }[],
  bufferMeters: number,
  maxChunks = 6
): CorridorBoundingBox[] {
  if (points.length === 0) return [];

  const avgLat =
    points.reduce((sum, p) => sum + p.lat, 0) / Math.max(1, points.length);
  const latPad = bufferMeters / 111320;
  const lngPad =
    bufferMeters / (111320 * Math.max(0.18, Math.cos(avgLat * DEG_TO_RAD)));

  let totalKm = 0;
  for (let i = 1; i < points.length; i++) {
    totalKm += haversineDistanceKm(points[i - 1], points[i]);
  }

  const targetChunks = Math.max(
    1,
    Math.min(maxChunks, Math.ceil(totalKm / 18))
  );
  const chunkSize = Math.max(2, Math.ceil(points.length / targetChunks));
  const boxes: CorridorBoundingBox[] = [];

  for (let start = 0; start < points.length; start += chunkSize - 1) {
    const end = Math.min(points.length, start + chunkSize);
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    for (let i = start; i < end; i++) {
      const p = points[i];
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }

    boxes.push({
      minLat: Number(Math.max(-89.9, minLat - latPad).toFixed(5)),
      maxLat: Number(Math.min(89.9, maxLat + latPad).toFixed(5)),
      minLng: Number(Math.max(-179.9, minLng - lngPad).toFixed(5)),
      maxLng: Number(Math.min(179.9, maxLng + lngPad).toFixed(5))
    });

    if (end >= points.length) break;
  }

  return boxes;
}

function classifyHighwayTag(highway: string): number {
  switch (highway) {
    case 'cycleway':
      return HW_CYCLEWAY;
    case 'residential':
    case 'living_street':
      return HW_RESIDENTIAL;
    case 'unclassified':
    case 'road':
      return HW_UNCLASSIFIED;
    case 'tertiary':
    case 'tertiary_link':
      return HW_TERTIARY;
    case 'secondary':
    case 'secondary_link':
      return HW_SECONDARY;
    case 'primary':
    case 'primary_link':
      return HW_PRIMARY;
    case 'service':
      return HW_SERVICE;
    case 'track':
      return HW_TRACK;
    case 'path':
      return HW_PATH;
    case 'footway':
    case 'pedestrian':
      return HW_FOOTWAY;
    case 'steps':
      return HW_STEPS;
    case 'bridleway':
      return HW_BRIDLEWAY;
    default:
      return 0; // non-routable (motorway, trunk, construction, etc.)
  }
}

function classifySurfaceTag(tags: Record<string, string>): number {
  const surface = (tags.surface || '').toLowerCase();
  const tracktype = (tags.tracktype || '').toLowerCase();

  if (
    surface === 'asphalt' ||
    surface === 'paved' ||
    surface === 'concrete' ||
    surface === 'concrete:plates' ||
    surface === 'paving_stones'
  ) {
    return SURF_PAVED;
  }
  if (surface === 'cobblestone' || surface === 'sett' || surface === 'unhewn_cobblestone') {
    return SURF_COBBLESTONE;
  }
  if (surface === 'compacted' || surface === 'fine_gravel' || tracktype === 'grade1' || tracktype === 'grade2') {
    return SURF_COMPACTED;
  }
  if (surface === 'gravel' || surface === 'pebblestone' || surface === 'unpaved' || tracktype === 'grade3') {
    return SURF_GRAVEL;
  }
  if (
    surface === 'dirt' ||
    surface === 'earth' ||
    surface === 'ground' ||
    surface === 'grass' ||
    surface === 'mud' ||
    surface === 'sand' ||
    tracktype === 'grade4' ||
    tracktype === 'grade5'
  ) {
    return SURF_DIRT;
  }
  if (surface === 'rock' || surface === 'woodchips' || tags['mtb:scale']) {
    return SURF_TRAIL;
  }
  return SURF_UNKNOWN;
}

function computeEdgeFlags(tags: Record<string, string>, hwCode: number): number {
  let flags = 0;

  const oneway = (tags.oneway || '').toLowerCase();
  const onewayBike = (tags['oneway:bicycle'] || '').toLowerCase();
  const bikeAllowedCounterflow = onewayBike === 'no';

  if (!bikeAllowedCounterflow) {
    if (oneway === 'yes' || oneway === 'true' || oneway === '1' || tags.junction === 'roundabout') {
      flags |= EDGE_FLAG_ONEWAY_FORWARD;
    } else if (oneway === '-1' || oneway === 'reverse') {
      flags |= EDGE_FLAG_ONEWAY_REVERSE;
    }
  }

  const access = (tags.access || '').toLowerCase();
  const bicycle = (tags.bicycle || '').toLowerCase();
  const foot = (tags.foot || '').toLowerCase();

  const accessRestricted = access === 'private' || access === 'no';

  if (
    bicycle === 'no' ||
    bicycle === 'private' ||
    bicycle === 'prohibited' ||
    hwCode === HW_STEPS ||
    (accessRestricted && bicycle !== 'yes' && bicycle !== 'designated' && bicycle !== 'permissive')
  ) {
    flags |= EDGE_FLAG_BICYCLE_FORBIDDEN;
  }

  if (
    foot === 'no' ||
    foot === 'private' ||
    foot === 'prohibited' ||
    (accessRestricted && foot !== 'yes' && foot !== 'designated' && foot !== 'permissive')
  ) {
    flags |= EDGE_FLAG_FOOT_FORBIDDEN;
  }

  return flags;
}

/**
 * Compiles raw Overpass `way` elements into a compact, zero-dependency offline routing graph.
 */
export function compileOverpassToCorridorGraph(
  elements: readonly OverpassWayElement[],
  bufferMeters: number
): OfflineCorridorGraph {
  const nodeIndexByKey = new Map<string, number>();
  const nodeCoords: number[] = [];
  const edges: OfflineCorridorEdgeTuple[] = [];
  const streetNameMap = new Map<string, number>([['', 0]]);
  const streetNames: string[] = [''];

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let wayCount = 0;
  let truncated = false;

  const getOrCreateNode = (lat: number, lng: number): number => {
    const qLat = Math.round(lat * 1e5) / 1e5;
    const qLng = Math.round(lng * 1e5) / 1e5;
    const key = `${Math.round(qLat * 1e5)}:${Math.round(qLng * 1e5)}`;
    const existing = nodeIndexByKey.get(key);
    if (existing !== undefined) return existing;
    if (nodeIndexByKey.size >= MAX_GRAPH_NODES) {
      truncated = true;
      return -1;
    }
    const idx = nodeIndexByKey.size;
    nodeIndexByKey.set(key, idx);
    nodeCoords.push(qLat, qLng);
    if (qLat < minLat) minLat = qLat;
    if (qLat > maxLat) maxLat = qLat;
    if (qLng < minLng) minLng = qLng;
    if (qLng > maxLng) maxLng = qLng;
    return idx;
  };

  const getOrCreateStreetName = (rawName: string | undefined): number => {
    const cleaned = (rawName || '').trim().slice(0, 80);
    if (!cleaned) return 0;
    const existing = streetNameMap.get(cleaned);
    if (existing !== undefined) return existing;
    const idx = streetNames.length;
    streetNameMap.set(cleaned, idx);
    streetNames.push(cleaned);
    return idx;
  };

  for (const el of elements) {
    if (truncated) break;
    if (el?.type && el.type !== 'way') continue;
    const tags = el?.tags || {};
    const highway = (tags.highway || '').toLowerCase();
    const hwCode = classifyHighwayTag(highway);
    if (hwCode === 0) continue;

    // Skip explicit private service driveways
    if (hwCode === HW_SERVICE && tags.access === 'private' && !tags.bicycle && !tags.foot) {
      continue;
    }

    const geom = Array.isArray(el?.geometry) ? el.geometry : [];
    if (geom.length < 2) continue;

    const surfCode = classifySurfaceTag(tags);
    const flags = computeEdgeFlags(tags, hwCode);
    if (
      (flags & EDGE_FLAG_BICYCLE_FORBIDDEN) !== 0 &&
      (flags & EDGE_FLAG_FOOT_FORBIDDEN) !== 0
    ) {
      continue;
    }

    const nameIdx = getOrCreateStreetName(tags.name || tags.ref);
    wayCount++;

    let prevNodeIdx = -1;
    let prevLat = 0;
    let prevLng = 0;

    for (let i = 0; i < geom.length; i++) {
      const pt = geom[i];
      if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
      const nodeIdx = getOrCreateNode(pt.lat, pt.lon);
      if (nodeIdx < 0) {
        truncated = true;
        break;
      }
      if (prevNodeIdx >= 0 && prevNodeIdx !== nodeIdx) {
        if (edges.length >= MAX_GRAPH_EDGES) {
          truncated = true;
          break;
        }
        const distM = Math.max(
          1,
          Math.round(fastHaversineMeters(prevLat, prevLng, pt.lat, pt.lon))
        );
        edges.push([prevNodeIdx, nodeIdx, distM, hwCode, surfCode, flags, nameIdx]);
      }
      prevNodeIdx = nodeIdx;
      prevLat = pt.lat;
      prevLng = pt.lon;
    }
  }

  const nodeCount = nodeCoords.length / 2;
  const edgeCount = edges.length;
  const estimatedBytes =
    nodeCoords.length * 9 +
    edgeCount * 28 +
    streetNames.reduce((acc, s) => acc + s.length + 4, 0) +
    512;

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    bufferMeters,
    bounds: {
      minLat: Number.isFinite(minLat) ? minLat : 0,
      maxLat: Number.isFinite(maxLat) ? maxLat : 0,
      minLng: Number.isFinite(minLng) ? minLng : 0,
      maxLng: Number.isFinite(maxLng) ? maxLng : 0
    },
    nodeCoords,
    edges,
    streetNames,
    stats: {
      nodeCount,
      edgeCount,
      wayCount,
      estimatedBytes,
      truncated
    }
  };
}

/**
 * Fetches OSM road & trail ways from the hardcoded Overpass mirror pool for a track corridor
 * and compiles them into a compact OfflineCorridorGraph.
 */
export async function fetchOfflineCorridorGraph(
  points: readonly { lat: number; lng: number }[],
  bufferMeters: number
): Promise<OfflineCorridorGraph> {
  const boxes = buildCorridorBoundingBoxes(points, bufferMeters, 6);
  if (boxes.length === 0) {
    throw new Error('Could not derive corridor bounding boxes from track points.');
  }

  const waysById = new Map<number, OverpassWayElement>();
  let fallbackIdCounter = -1;

  for (const box of boxes) {
    const bboxStr = `${box.minLat},${box.minLng},${box.maxLat},${box.maxLng}`;
    const query = `[out:json][timeout:18];(way["highway"~"^(cycleway|residential|living_street|unclassified|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|service|track|path|footway|pedestrian|bridleway|steps|road)$"](${bboxStr}););out tags geom;`;

    let chunkElements: OverpassWayElement[] | null = null;
    let lastError: Error | null = null;

    for (const mirrorUrl of OVERPASS_MIRRORS) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 18000);
      try {
        const res = await fetch(mirrorUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'User-Agent': 'GPX-Route-Master/3.0 (Offline Corridor Builder)'
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal
        });

        if (!res.ok) {
          lastError = new Error(`Overpass mirror responded ${res.status}`);
          continue;
        }
        const json = (await res.json()) as { elements?: OverpassWayElement[] };
        if (Array.isArray(json?.elements)) {
          chunkElements = json.elements;
          break;
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error('Overpass fetch failed');
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (!chunkElements) {
      throw new Error(
        `Unable to download corridor map data from Overpass (${lastError?.message || 'timeout'}).`
      );
    }

    for (const el of chunkElements) {
      const key = typeof el.id === 'number' ? el.id : fallbackIdCounter--;
      if (!waysById.has(key)) {
        waysById.set(key, el);
      }
    }
  }

  return compileOverpassToCorridorGraph(Array.from(waysById.values()), bufferMeters);
}

/**
 * Returns the sport-profile edge cost multiplier, or Infinity if the edge is forbidden.
 */
export function getOfflineEdgeCostMultiplier(
  hwCode: number,
  surfCode: number,
  flags: number,
  profile: ValhallaRouteProfile,
  isForwardDirection: boolean
): number {
  if (profile === 'running') {
    if ((flags & EDGE_FLAG_FOOT_FORBIDDEN) !== 0) return Infinity;
    switch (hwCode) {
      case HW_FOOTWAY:
      case HW_PATH:
        return 0.95;
      case HW_TRACK:
      case HW_CYCLEWAY:
      case HW_BRIDLEWAY:
        return 1.0;
      case HW_RESIDENTIAL:
      case HW_SERVICE:
        return 1.08;
      case HW_STEPS:
        return 1.25;
      case HW_UNCLASSIFIED:
      case HW_TERTIARY:
        return 1.45;
      case HW_SECONDARY:
        return 1.95;
      case HW_PRIMARY:
        return 2.8;
      default:
        return 1.5;
    }
  }

  // Cycling profiles (road, gravel, mtb) respect bicycle access & vehicular one-way rules
  if ((flags & EDGE_FLAG_BICYCLE_FORBIDDEN) !== 0) return Infinity;
  if (isForwardDirection && (flags & EDGE_FLAG_ONEWAY_REVERSE) !== 0) return Infinity;
  if (!isForwardDirection && (flags & EDGE_FLAG_ONEWAY_FORWARD) !== 0) return Infinity;

  if (profile === 'road') {
    let base = 1.2;
    switch (hwCode) {
      case HW_CYCLEWAY:
        base = 0.96;
        break;
      case HW_RESIDENTIAL:
      case HW_UNCLASSIFIED:
      case HW_TERTIARY:
        base = 1.05;
        break;
      case HW_SECONDARY:
        base = 1.18;
        break;
      case HW_PRIMARY:
        base = 1.5;
        break;
      case HW_SERVICE:
        base = 1.35;
        break;
      case HW_FOOTWAY:
        base = 2.4;
        break;
      case HW_TRACK:
        base = surfCode === SURF_PAVED ? 1.15 : 4.8;
        break;
      case HW_PATH:
      case HW_BRIDLEWAY:
        base = surfCode === SURF_PAVED ? 1.35 : 6.5;
        break;
      default:
        base = 3.0;
    }
    if (surfCode === SURF_GRAVEL || surfCode === SURF_DIRT) base *= 2.2;
    if (surfCode === SURF_TRAIL) base *= 3.5;
    if (surfCode === SURF_COBBLESTONE) base *= 1.45;
    return base;
  }

  if (profile === 'gravel') {
    let base = 1.15;
    switch (hwCode) {
      case HW_CYCLEWAY:
      case HW_TRACK:
        base = 0.98;
        break;
      case HW_UNCLASSIFIED:
      case HW_RESIDENTIAL:
        base = 1.08;
        break;
      case HW_SERVICE:
      case HW_TERTIARY:
        base = 1.22;
        break;
      case HW_PATH:
      case HW_BRIDLEWAY:
        base = surfCode === SURF_TRAIL ? 2.3 : 1.35;
        break;
      case HW_SECONDARY:
        base = 1.65;
        break;
      case HW_PRIMARY:
        base = 2.45;
        break;
      case HW_FOOTWAY:
        base = 1.8;
        break;
      default:
        base = 1.6;
    }
    if (surfCode === SURF_COMPACTED || surfCode === SURF_GRAVEL) base *= 0.95;
    if (surfCode === SURF_TRAIL) base *= 1.8;
    return base;
  }

  // MTB profile
  let base = 1.15;
  switch (hwCode) {
    case HW_TRACK:
    case HW_PATH:
    case HW_BRIDLEWAY:
      base = 0.92;
      break;
    case HW_CYCLEWAY:
      base = 1.05;
      break;
    case HW_UNCLASSIFIED:
    case HW_RESIDENTIAL:
    case HW_SERVICE:
      base = 1.22;
      break;
    case HW_TERTIARY:
      base = 1.55;
      break;
    case HW_FOOTWAY:
      base = 1.45;
      break;
    case HW_SECONDARY:
      base = 2.1;
      break;
    case HW_PRIMARY:
      base = 3.1;
      break;
    default:
      base = 1.5;
  }
  if (surfCode === SURF_DIRT || surfCode === SURF_TRAIL || surfCode === SURF_GRAVEL) {
    base *= 0.92;
  }
  return base;
}

interface AdjacencyEntry {
  to: number;
  distM: number;
  cost: number;
  nameIdx: number;
}

class MinHeap {
  private nodes: number[] = [];
  private scores: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, score: number): void {
    this.nodes.push(node);
    this.scores.push(score);
    let idx = this.nodes.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.scores[parent] <= this.scores[idx]) break;
      this.swap(idx, parent);
      idx = parent;
    }
  }

  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes.pop()!;
    const lastScore = this.scores.pop()!;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.scores[0] = lastScore;
      let idx = 0;
      const len = this.nodes.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && this.scores[left] < this.scores[smallest]) {
          smallest = left;
        }
        if (right < len && this.scores[right] < this.scores[smallest]) {
          smallest = right;
        }
        if (smallest === idx) break;
        this.swap(idx, smallest);
        idx = smallest;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const tmpN = this.nodes[a];
    this.nodes[a] = this.nodes[b];
    this.nodes[b] = tmpN;
    const tmpS = this.scores[a];
    this.scores[a] = this.scores[b];
    this.scores[b] = tmpS;
  }
}

function classifyTurnDirection(angleDeg: number): RouteTurnDirection {
  const abs = Math.abs(angleDeg);
  if (abs < 24) return 'straight';
  if (abs > 152) return 'uturn';
  if (angleDeg > 0) {
    if (abs < 55) return 'slight-right';
    if (abs < 120) return 'right';
    return 'sharp-right';
  }
  if (abs < 55) return 'slight-left';
  if (abs < 120) return 'left';
  return 'sharp-left';
}

function formatOfflineTurnInstruction(
  direction: RouteTurnDirection,
  streetName: string,
  language: 'de-DE' | 'en-US'
): string {
  const isEn = language.startsWith('en');
  const onto = streetName
    ? isEn
      ? ` onto ${streetName}`
      : ` auf ${streetName}`
    : '';
  const follow = streetName
    ? isEn
      ? `Follow ${streetName}`
      : `${streetName} folgen`
    : isEn
    ? 'Continue straight'
    : 'Geradeaus weiter';

  switch (direction) {
    case 'start':
      return streetName
        ? isEn
          ? `Head along ${streetName}`
          : `Start auf ${streetName}`
        : isEn
        ? 'Start route to track'
        : 'Anfahrt starten';
    case 'arrive':
      return isEn ? 'Rejoin GPS track' : 'GPS-Track erreicht';
    case 'slight-left':
      return `${isEn ? 'Bear left' : 'Leicht links halten'}${onto}`;
    case 'left':
      return `${isEn ? 'Turn left' : 'Links abbiegen'}${onto}`;
    case 'sharp-left':
      return `${isEn ? 'Sharp left' : 'Scharf links abbiegen'}${onto}`;
    case 'slight-right':
      return `${isEn ? 'Bear right' : 'Leicht rechts halten'}${onto}`;
    case 'right':
      return `${isEn ? 'Turn right' : 'Rechts abbiegen'}${onto}`;
    case 'sharp-right':
      return `${isEn ? 'Sharp right' : 'Scharf rechts abbiegen'}${onto}`;
    case 'uturn':
      return isEn ? 'Make a U-turn' : 'Wenden';
    default:
      return follow;
  }
}

/**
 * Solves a real street/trail route completely offline using weighted A* over a downloaded OfflineCorridorGraph.
 * Returns null if either coordinate is outside the snap radius (> 500 m) or disconnected.
 */
export function routeOnOfflineCorridorGraph(
  graph: OfflineCorridorGraph,
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  profile: ValhallaRouteProfile,
  language: 'de-DE' | 'en-US' = 'de-DE',
  maxSnapMeters = 500
): OfflineRouteSolution | null {
  const nodeCount = Math.floor(graph.nodeCoords.length / 2);
  if (nodeCount < 2 || graph.edges.length === 0) return null;

  // Build profile-specific directed adjacency list
  const adj: AdjacencyEntry[][] = Array.from({ length: nodeCount }, () => []);
  const hasOutgoing = new Uint8Array(nodeCount);
  const hasIncoming = new Uint8Array(nodeCount);

  for (let i = 0; i < graph.edges.length; i++) {
    const [u, v, distM, hwCode, surfCode, flags, nameIdx] = graph.edges[i];
    if (u < 0 || u >= nodeCount || v < 0 || v >= nodeCount) continue;

    const fwdMult = getOfflineEdgeCostMultiplier(hwCode, surfCode, flags, profile, true);
    if (Number.isFinite(fwdMult)) {
      adj[u].push({ to: v, distM, cost: distM * fwdMult, nameIdx });
      hasOutgoing[u] = 1;
      hasIncoming[v] = 1;
    }

    const revMult = getOfflineEdgeCostMultiplier(hwCode, surfCode, flags, profile, false);
    if (Number.isFinite(revMult)) {
      adj[v].push({ to: u, distM, cost: distM * revMult, nameIdx });
      hasOutgoing[v] = 1;
      hasIncoming[u] = 1;
    }
  }

  // Snap origin & target to nearest traversable nodes within maxSnapMeters
  // while guarding against teleporting past a one-way dead-end node onto a distant node
  let startNode = -1;
  let startSnapM = Infinity;
  let nearestStartAnyM = Infinity;
  let endNode = -1;
  let endSnapM = Infinity;
  let nearestEndAnyM = Infinity;

  for (let i = 0; i < nodeCount; i++) {
    const lat = graph.nodeCoords[i * 2];
    const lng = graph.nodeCoords[i * 2 + 1];

    const dStart = fastHaversineMeters(from.lat, from.lng, lat, lng);
    if (dStart < nearestStartAnyM) {
      nearestStartAnyM = dStart;
    }
    if (hasOutgoing[i] && dStart < startSnapM) {
      startSnapM = dStart;
      startNode = i;
    }

    const dEnd = fastHaversineMeters(to.lat, to.lng, lat, lng);
    if (dEnd < nearestEndAnyM) {
      nearestEndAnyM = dEnd;
    }
    if (hasIncoming[i] && dEnd < endSnapM) {
      endSnapM = dEnd;
      endNode = i;
    }
  }

  if (
    startNode < 0 ||
    endNode < 0 ||
    startSnapM > maxSnapMeters ||
    endSnapM > maxSnapMeters ||
    (nearestStartAnyM < 30 && startSnapM > nearestStartAnyM + 80) ||
    (nearestEndAnyM < 30 && endSnapM > nearestEndAnyM + 80)
  ) {
    return null;
  }

  const targetLat = graph.nodeCoords[endNode * 2];
  const targetLng = graph.nodeCoords[endNode * 2 + 1];

  // Weighted A* with admissible heuristic (strictly <= min edge multiplier 0.92 * 0.92 = 0.8464)
  const MIN_HEURISTIC_MULT = 0.84;
  const gScore = new Float64Array(nodeCount).fill(Infinity);
  const cameFrom = new Int32Array(nodeCount).fill(-1);
  const cameEdgeNameIdx = new Int32Array(nodeCount).fill(0);
  const closed = new Uint8Array(nodeCount);
  const heap = new MinHeap();

  gScore[startNode] = 0;
  heap.push(
    startNode,
    fastHaversineMeters(
      graph.nodeCoords[startNode * 2],
      graph.nodeCoords[startNode * 2 + 1],
      targetLat,
      targetLng
    ) * MIN_HEURISTIC_MULT
  );

  let exploredNodes = 0;
  let reached = false;
  const maxIterations = Math.min(nodeCount * 2, 65000);

  while (heap.size > 0 && exploredNodes < maxIterations) {
    const current = heap.pop();
    if (closed[current]) continue;
    closed[current] = 1;
    exploredNodes++;

    if (current === endNode) {
      reached = true;
      break;
    }

    const baseCost = gScore[current];
    const neighbors = adj[current];
    for (let i = 0; i < neighbors.length; i++) {
      const edge = neighbors[i];
      if (closed[edge.to]) continue;
      const tentativeG = baseCost + edge.cost;
      if (tentativeG < gScore[edge.to]) {
        gScore[edge.to] = tentativeG;
        cameFrom[edge.to] = current;
        cameEdgeNameIdx[edge.to] = edge.nameIdx;
        const h =
          fastHaversineMeters(
            graph.nodeCoords[edge.to * 2],
            graph.nodeCoords[edge.to * 2 + 1],
            targetLat,
            targetLng
          ) * MIN_HEURISTIC_MULT;
        heap.push(edge.to, tentativeG + h);
      }
    }
  }

  if (!reached) return null;

  // Reconstruct node sequence from startNode -> endNode
  const nodePath: number[] = [];
  const edgeStreetNames: string[] = [];
  let cursor = endNode;
  while (cursor !== -1) {
    nodePath.push(cursor);
    if (cameFrom[cursor] !== -1) {
      const nameIdx = cameEdgeNameIdx[cursor];
      edgeStreetNames.push(graph.streetNames[nameIdx] || '');
    }
    cursor = cameFrom[cursor];
  }
  nodePath.reverse();
  edgeStreetNames.reverse();

  // Build GPXPoint polyline with exact user start & rejoin endpoints if offset > 8 m
  const rawPoints: GPXPoint[] = [];
  const segmentStreetNames: string[] = [];

  if (startSnapM > 8) {
    rawPoints.push({ lat: from.lat, lng: from.lng, ele: 0 });
    segmentStreetNames.push(edgeStreetNames[0] || '');
  }

  for (let i = 0; i < nodePath.length; i++) {
    const nIdx = nodePath[i];
    rawPoints.push({
      lat: graph.nodeCoords[nIdx * 2],
      lng: graph.nodeCoords[nIdx * 2 + 1],
      ele: 0
    });
    if (i < edgeStreetNames.length) {
      segmentStreetNames.push(edgeStreetNames[i]);
    }
  }

  if (endSnapM > 8) {
    rawPoints.push({ lat: to.lat, lng: to.lng, ele: 0 });
    segmentStreetNames.push(edgeStreetNames[edgeStreetNames.length - 1] || '');
  }

  if (rawPoints.length < 2) {
    rawPoints.push({ lat: to.lat, lng: to.lng, ele: 0 });
  }

  // Compute cumulative distance along polyline
  let cumMeters = 0;
  rawPoints[0].dist = 0;
  for (let i = 1; i < rawPoints.length; i++) {
    cumMeters += fastHaversineMeters(
      rawPoints[i - 1].lat,
      rawPoints[i - 1].lng,
      rawPoints[i].lat,
      rawPoints[i].lng
    );
    rawPoints[i].dist = Math.round(cumMeters);
  }

  // Synthesize street-named turn cues from bearing changes & street name transitions
  const maneuvers: RouteTurnCue[] = [];
  const firstStreet = segmentStreetNames[0] || '';
  maneuvers.push({
    index: 0,
    lat: rawPoints[0].lat,
    lng: rawPoints[0].lng,
    distFromStartKm: 0,
    direction: 'start',
    instruction: formatOfflineTurnInstruction('start', firstStreet, language),
    streetName: firstStreet || undefined
  });

  let lastCueDistM = 0;
  for (let i = 1; i < rawPoints.length - 1; i++) {
    const curDistM = rawPoints[i].dist ?? 0;
    if (curDistM - lastCueDistM < 35) continue;

    // Look back/forward ~25m for stable turn bearing
    let backIdx = i - 1;
    while (backIdx > 0 && curDistM - (rawPoints[backIdx].dist ?? 0) < 22) {
      backIdx--;
    }
    let fwdIdx = i + 1;
    while (
      fwdIdx < rawPoints.length - 1 &&
      (rawPoints[fwdIdx].dist ?? 0) - curDistM < 22
    ) {
      fwdIdx++;
    }

    const inBearing = computeBearingDeg(
      rawPoints[backIdx].lat,
      rawPoints[backIdx].lng,
      rawPoints[i].lat,
      rawPoints[i].lng
    );
    const outBearing = computeBearingDeg(
      rawPoints[i].lat,
      rawPoints[i].lng,
      rawPoints[fwdIdx].lat,
      rawPoints[fwdIdx].lng
    );

    const turnAngle = signedTurnAngleDeg(inBearing, outBearing);
    const dir = classifyTurnDirection(turnAngle);
    const prevName = segmentStreetNames[Math.max(0, i - 1)] || '';
    const nextName = segmentStreetNames[Math.min(segmentStreetNames.length - 1, i)] || '';
    const streetChanged = Boolean(nextName && nextName !== prevName);

    if (dir !== 'straight' || (streetChanged && curDistM - lastCueDistM >= 90)) {
      maneuvers.push({
        index: i,
        lat: rawPoints[i].lat,
        lng: rawPoints[i].lng,
        distFromStartKm: Number((curDistM / 1000).toFixed(3)),
        direction: dir,
        instruction: formatOfflineTurnInstruction(dir, nextName, language),
        streetName: nextName || undefined
      });
      lastCueDistM = curDistM;
    }
  }

  const finalPoint = rawPoints[rawPoints.length - 1];
  const totalDistanceKm = Number((cumMeters / 1000).toFixed(3));
  maneuvers.push({
    index: rawPoints.length - 1,
    lat: finalPoint.lat,
    lng: finalPoint.lng,
    distFromStartKm: totalDistanceKm,
    direction: 'arrive',
    instruction: formatOfflineTurnInstruction('arrive', '', language)
  });

  const avgSpeedKmh =
    profile === 'running'
      ? 9.5
      : profile === 'road'
      ? 24
      : profile === 'gravel'
      ? 19
      : 15;
  const estimatedDurationSec = Math.max(
    10,
    Math.round((totalDistanceKm / avgSpeedKmh) * 3600)
  );

  return {
    points: rawPoints,
    maneuvers,
    totalDistanceKm,
    estimatedDurationSec,
    snapStartMeters: Math.round(startSnapM),
    snapEndMeters: Math.round(endSnapM),
    exploredNodes,
    source: 'offline-graph'
  };
}

/**
 * Web Mercator slippy-tile coordinate conversion matching Leaflet's standard EPSG:3857 scheme.
 */
export function latLngToTileCoord(
  lat: number,
  lng: number,
  zoom: number
): CorridorTileCoord {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = 2 ** zoom;
  const x = Math.max(0, Math.min(n - 1, Math.floor(((lng + 180) / 360) * n)));
  const latRad = clampedLat * DEG_TO_RAD;
  const y = Math.max(
    0,
    Math.min(
      n - 1,
      Math.floor(
        ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
      )
    )
  );
  return { z: zoom, x, y };
}

/**
 * Formats a Leaflet tile URL template identically to Leaflet's `L.TileLayer.getTileUrl`
 * (using subdomains `['a', 'b', 'c']` indexed by `Math.abs(x + y) % 3`) so cached tiles
 * hit `CachedLeafletTileLayer`'s `buildTileCacheKey(layerId, tileUrl)` seamlessly offline.
 */
export function formatTileUrl(
  urlTemplate: string,
  z: number,
  x: number,
  y: number,
  subdomains = 'abc'
): string {
  const s =
    subdomains.length > 0
      ? subdomains[Math.abs(x + y) % subdomains.length]
      : 'a';
  return urlTemplate
    .replace('{s}', s)
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

/**
 * Computes deduplicated map tile coordinates covering a buffered corridor along a GPX track.
 * Lower zoom levels are populated first so tile budget capping always preserves complete overview coverage.
 */
export function computeCorridorTileCoords(
  points: readonly { lat: number; lng: number }[],
  zoomLevels: readonly number[] = [12, 13, 14, 15],
  bufferMeters = 1500,
  maxTiles = 450
): { tiles: CorridorTileCoord[]; truncated: boolean } {
  if (points.length === 0 || zoomLevels.length === 0 || maxTiles <= 0) {
    return { tiles: [], truncated: false };
  }

  const sortedZooms = Array.from(new Set(zoomLevels))
    .filter((z) => Number.isInteger(z) && z >= 8 && z <= 17)
    .sort((a, b) => a - b);

  // Interpolate points so long straight track segments don't skip intermediate tiles
  const stepM = Math.max(400, bufferMeters * 0.55);
  const dense: Array<{ lat: number; lng: number }> = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const segM = fastHaversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    if (segM > stepM) {
      const steps = Math.min(40, Math.ceil(segM / stepM));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        dense.push({
          lat: prev.lat + (curr.lat - prev.lat) * t,
          lng: prev.lng + (curr.lng - prev.lng) * t
        });
      }
    }
    dense.push(curr);
  }

  const seen = new Set<string>();
  const tiles: CorridorTileCoord[] = [];
  let truncated = false;

  for (const z of sortedZooms) {
    const n = 2 ** z;
    // Slightly tighten buffer on the highest detail zoom to stay within mobile storage budgets
    const effectiveBufferM = z >= 15 ? Math.min(bufferMeters, 1100) : bufferMeters;
    const latPad = effectiveBufferM / 111320;

    for (let i = 0; i < dense.length; i++) {
      const p = dense[i];
      const lngPad =
        effectiveBufferM / (111320 * Math.max(0.18, Math.cos(p.lat * DEG_TO_RAD)));
      const nw = latLngToTileCoord(p.lat + latPad, p.lng - lngPad, z);
      const se = latLngToTileCoord(p.lat - latPad, p.lng + lngPad, z);

      const minX = Math.max(0, Math.min(nw.x, se.x));
      const maxX = Math.min(n - 1, Math.max(nw.x, se.x));
      const minY = Math.max(0, Math.min(nw.y, se.y));
      const maxY = Math.min(n - 1, Math.max(nw.y, se.y));

      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          const key = `${z}/${x}/${y}`;
          if (seen.has(key)) continue;
          if (tiles.length >= maxTiles) {
            truncated = true;
            return { tiles, truncated };
          }
          seen.add(key);
          tiles.push({ z, x, y });
        }
      }
    }
  }

  return { tiles, truncated };
}
