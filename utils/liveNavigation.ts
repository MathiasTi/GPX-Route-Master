import type { GPXPoint, GPXTrack, RouteTurnCue, RouteTurnDirection } from '../types';
import { haversineDistanceKm } from './routePlanner';
import type { ValhallaRouteProfile } from './valhallaRouting';

export interface LiveGpsFix {
  lat: number;
  lng: number;
  accuracyM: number;
  speedKmh?: number | null;
  heading?: number | null;
  timestampMs?: number;
}

export interface LiveNextTurn {
  cue: RouteTurnCue;
  distanceToTurnM: number;
}

export interface LiveTrackProgress {
  nearestPointIndex: number;
  nearestLat: number;
  nearestLng: number;
  distanceToTrackM: number;
  bearingBackToTrackDeg: number;
  isOffRoute: boolean;
  distanceCompletedKm: number;
  distanceRemainingKm: number;
  totalDistanceKm: number;
  ascentRemainingM: number;
  progressPct: number;
  nextTurn: LiveNextTurn | null;
}

export type LiveDetourMode = 'approach-start' | 'approach-nearest' | 'auto-reroute';
export type LiveDetourSource = 'valhalla' | 'offline-graph' | 'direct-fallback';

export interface LiveDetourRoute {
  mode: LiveDetourMode;
  profile: ValhallaRouteProfile;
  source: LiveDetourSource;
  points: GPXPoint[];
  maneuvers: RouteTurnCue[];
  targetLat: number;
  targetLng: number;
  targetTrackIndex: number;
  totalDistanceKm: number;
  estimatedDurationSec: number;
  createdAtMs: number;
  originLat: number;
  originLng: number;
}

export interface LiveDetourProgress {
  distanceRemainingM: number;
  distanceOffDetourM: number;
  isOffDetour: boolean;
  nextTurn: LiveNextTurn | null;
}

export const OFF_ROUTE_ENTER_METERS = 45;
export const OFF_ROUTE_EXIT_METERS = 30;
export const AUTO_REROUTE_COOLDOWN_MS = 15000;
export const AUTO_REROUTE_MIN_MOVE_METERS = 35;
export const APPROACH_PROMPT_THRESHOLD_METERS = 120;

/**
 * Pure check enforcing mobile-only live GPS routing and offline pack downloads.
 * Returns true on phone/tablet viewports (< 1024px) or touch-primary devices (< 1280px).
 */
export function isMobileRoutingViewport(
  viewportWidth: number,
  isCoarsePointer: boolean
): boolean {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return false;
  if (viewportWidth < 1024) return true;
  return Boolean(isCoarsePointer && viewportWidth < 1280);
}

/**
 * Automatically selects the best Valhalla / offline A* routing profile for a GPX track
 * based on its activityType, sport metadata, surface breakdown, and title/tags.
 */
export function resolveTrackRoutingProfile(
  track: GPXTrack | null | undefined
): ValhallaRouteProfile {
  if (!track) return 'road';

  const haystack = [
    track.name || '',
    track.description || '',
    track.tourGroup || '',
    track.rawFileDetails?.metadata?.sportName || '',
    ...(Array.isArray(track.tags) ? track.tags : [])
  ]
    .join(' ')
    .toLowerCase();

  if (track.activityType === 'running') {
    return 'running';
  }

  if (
    track.activityType !== 'cycling' &&
    /\b(run|running|lauf|laufen|jog|jogging|marathon|trailrun|trail running|hiking|hike|wander|wandern)\b/.test(
      haystack
    )
  ) {
    return 'running';
  }

  if (
    /\b(mtb|mountain\s?bike|mountainbike|enduro|downhill|singletrail|singletrack|all\s?mountain|xc)\b/.test(
      haystack
    )
  ) {
    return 'mtb';
  }

  if (
    /\b(gravel|bikepacking|cyclocross|cx|allroad|all-road|schotter|trekking|touring)\b/.test(
      haystack
    )
  ) {
    return 'gravel';
  }

  if (
    /\b(road|rennrad|aero|tt|time\s?trial|krit|criterium|asphalt)\b/.test(haystack)
  ) {
    return 'road';
  }

  // Fallback to surface analysis statistics when available
  if (Array.isArray(track.surfaceStats) && track.surfaceStats.length > 0) {
    let totalDist = 0;
    let trailDist = 0;
    let gravelDist = 0;

    for (const seg of track.surfaceStats) {
      const dist = Number(seg?.distance) || 0;
      if (dist <= 0) continue;
      totalDist += dist;
      const t = (seg.type || '').toLowerCase();
      if (
        t.includes('trail') ||
        t.includes('singletrack') ||
        t.includes('dirt') ||
        t.includes('path') ||
        t.includes('wald') ||
        t.includes('pfad')
      ) {
        trailDist += dist;
      } else if (
        t.includes('gravel') ||
        t.includes('schotter') ||
        t.includes('unpaved') ||
        t.includes('compacted') ||
        t.includes('kies') ||
        t.includes('track')
      ) {
        gravelDist += dist;
      }
    }

    if (totalDist > 0) {
      const trailShare = trailDist / totalDist;
      const unpavedShare = (trailDist + gravelDist) / totalDist;
      if (trailShare >= 0.45) return 'mtb';
      if (unpavedShare >= 0.3) return 'gravel';
    }
  }

  return 'road';
}

export function formatCompassDirection(
  bearingDeg: number,
  language: 'de' | 'en' = 'de'
): string {
  const dirsDe = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const normalized = ((bearingDeg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % 8;
  return language === 'en' ? dirsEn[idx] : dirsDe[idx];
}

export function computeBearingDeg(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Signed turn angle in degrees in range (-180, 180].
 * Positive = right turn, Negative = left turn.
 */
export function computeTurnAngleDeg(bearingIn: number, bearingOut: number): number {
  let diff = (bearingOut - bearingIn + 540) % 360 - 180;
  if (diff <= -180) diff += 360;
  return diff;
}

export function classifyTurnDirection(angleDeg: number): RouteTurnDirection | null {
  const abs = Math.abs(angleDeg);
  if (abs < 35) return null;
  if (abs >= 145) return 'uturn';
  if (angleDeg > 0) {
    if (abs >= 115) return 'sharp-right';
    if (abs >= 55) return 'right';
    return 'slight-right';
  }
  if (abs >= 115) return 'sharp-left';
  if (abs >= 55) return 'left';
  return 'slight-left';
}

export function formatTurnInstruction(
  direction: RouteTurnDirection,
  language: 'de' | 'en' = 'de'
): string {
  const isEn = language === 'en';
  switch (direction) {
    case 'left':
      return isEn ? 'Turn left' : 'Links abbiegen';
    case 'slight-left':
      return isEn ? 'Keep slight left' : 'Leicht links halten';
    case 'sharp-left':
      return isEn ? 'Sharp left turn' : 'Scharf links abbiegen';
    case 'right':
      return isEn ? 'Turn right' : 'Rechts abbiegen';
    case 'slight-right':
      return isEn ? 'Keep slight right' : 'Leicht rechts halten';
    case 'sharp-right':
      return isEn ? 'Sharp right turn' : 'Scharf rechts abbiegen';
    case 'uturn':
      return isEn ? 'Make a U-turn' : 'Wenden';
    case 'arrive':
      return isEn ? 'Arrive at finish' : 'Ziel erreicht';
    case 'start':
      return isEn ? 'Start route' : 'Route starten';
    default:
      return isEn ? 'Continue straight' : 'Geradeaus weiter';
  }
}

export function formatTurnDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters < 100) {
    return `${Math.max(5, Math.round(meters / 5) * 5)} m`;
  }
  if (meters < 1000) {
    return `${Math.round(meters / 10) * 10} m`;
  }
  return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
}

const cumulativeKmWeakCache = new WeakMap<readonly GPXPoint[], number[]>();

/**
 * Computes cumulative distance (km) along a list of GPXPoints (WeakMap-cached per points reference).
 */
export function buildCumulativeKmArray(points: readonly GPXPoint[]): number[] {
  if (points.length === 0) return [];
  const cached = cumulativeKmWeakCache.get(points);
  if (cached && cached.length === points.length) {
    return cached;
  }
  const cum = new Array<number>(points.length).fill(0);
  for (let i = 1; i < points.length; i++) {
    cum[i] = cum[i - 1] + haversineDistanceKm(points[i - 1], points[i]);
  }
  cumulativeKmWeakCache.set(points, cum);
  return cum;
}

/**
 * Derives clean geometric turn cues from any GPX track's geometry when Valhalla maneuvers are absent.
 */
export function extractGeometricTurnCues(
  points: readonly GPXPoint[],
  language: 'de' | 'en' = 'de'
): RouteTurnCue[] {
  if (points.length < 3) return [];
  const cumKm = buildCumulativeKmArray(points);
  const cues: RouteTurnCue[] = [];
  const LOOKAHEAD_KM = 0.035; // 35m smoothing window
  const MIN_SPACING_KM = 0.12; // 120m between cues
  let lastCueKm = -1;

  for (let i = 1; i < points.length - 1; i++) {
    if (lastCueKm >= 0 && cumKm[i] - lastCueKm < MIN_SPACING_KM) continue;

    // Find point ~35m before i
    let prevIdx = i - 1;
    while (prevIdx > 0 && cumKm[i] - cumKm[prevIdx] < LOOKAHEAD_KM) {
      prevIdx--;
    }
    // Find point ~35m after i
    let nextIdx = i + 1;
    while (nextIdx < points.length - 1 && cumKm[nextIdx] - cumKm[i] < LOOKAHEAD_KM) {
      nextIdx++;
    }

    if (cumKm[i] - cumKm[prevIdx] < 0.015 || cumKm[nextIdx] - cumKm[i] < 0.015) {
      continue;
    }

    const bIn = computeBearingDeg(points[prevIdx], points[i]);
    const bOut = computeBearingDeg(points[i], points[nextIdx]);
    const angle = computeTurnAngleDeg(bIn, bOut);
    const direction = classifyTurnDirection(angle);

    if (direction) {
      cues.push({
        index: i,
        lat: points[i].lat,
        lng: points[i].lng,
        distFromStartKm: Number(cumKm[i].toFixed(3)),
        direction,
        instruction: formatTurnInstruction(direction, language)
      });
      lastCueKm = cumKm[i];
    }
  }

  const lastIdx = points.length - 1;
  cues.push({
    index: lastIdx,
    lat: points[lastIdx].lat,
    lng: points[lastIdx].lng,
    distFromStartKm: Number(cumKm[lastIdx].toFixed(3)),
    direction: 'arrive',
    instruction: formatTurnInstruction('arrive', language)
  });

  return cues;
}

export function resolveTrackTurnCues(
  track: GPXTrack | null | undefined,
  language: 'de' | 'en' = 'de'
): RouteTurnCue[] {
  if (!track || !track.points || track.points.length < 2) return [];
  if (Array.isArray(track.routeManeuvers) && track.routeManeuvers.length > 0) {
    return track.routeManeuvers;
  }
  return extractGeometricTurnCues(track.points, language);
}

/**
 * Selects a forward rejoin target point along the remaining GPX track (default ~220m ahead)
 * so off-route riders rejoin smoothly in the direction of travel rather than backtracking.
 */
export function selectRejoinTargetPoint(
  track: GPXTrack,
  nearestPointIndex: number,
  distanceCompletedKm: number,
  lookaheadMeters = 220
): { lat: number; lng: number; index: number; distFromStartKm: number } {
  const points = track.points;
  if (!points || points.length === 0) {
    return { lat: 0, lng: 0, index: 0, distFromStartKm: 0 };
  }
  const cumKm = buildCumulativeKmArray(points);
  const clampedStartIdx = Math.max(0, Math.min(points.length - 1, nearestPointIndex));
  const clampedLookaheadKm = Math.max(0.15, Math.min(0.35, lookaheadMeters / 1000));
  const targetKm = Math.min(
    cumKm[cumKm.length - 1],
    Math.max(0, distanceCompletedKm) + clampedLookaheadKm
  );

  for (let i = clampedStartIdx; i < points.length; i++) {
    if (cumKm[i] >= targetKm) {
      return {
        lat: points[i].lat,
        lng: points[i].lng,
        index: i,
        distFromStartKm: Number(cumKm[i].toFixed(3))
      };
    }
  }

  const lastIdx = points.length - 1;
  return {
    lat: points[lastIdx].lat,
    lng: points[lastIdx].lng,
    index: lastIdx,
    distFromStartKm: Number(cumKm[lastIdx].toFixed(3))
  };
}

/**
 * Guard determining whether an automatic off-route reroute should fire now,
 * enforcing cooldown and minimum GPS displacement to prevent request thrashing.
 */
export function shouldTriggerAutoReroute(params: {
  isOffRoute: boolean;
  autoRerouteEnabled: boolean;
  isCalculating: boolean;
  nowMs: number;
  lastAttemptMs: number;
  currentFix: { lat: number; lng: number };
  lastAttemptFix: { lat: number; lng: number } | null;
  activeDetour: LiveDetourRoute | null;
  detourProgress: LiveDetourProgress | null;
  hasJoinedTrack?: boolean;
  cooldownMs?: number;
  minMoveMeters?: number;
}): boolean {
  const {
    isOffRoute,
    autoRerouteEnabled,
    isCalculating,
    nowMs,
    lastAttemptMs,
    currentFix,
    lastAttemptFix,
    activeDetour,
    detourProgress,
    hasJoinedTrack = true,
    cooldownMs = AUTO_REROUTE_COOLDOWN_MS,
    minMoveMeters = AUTO_REROUTE_MIN_MOVE_METERS
  } = params;

  if (!autoRerouteEnabled || !isOffRoute || isCalculating) {
    return false;
  }

  // Before the rider has ever joined the track (and without an active detour),
  // let them explicitly choose "Route to Start" vs "Nearest Point" instead of auto-hijacking.
  if (!hasJoinedTrack && !activeDetour) {
    return false;
  }

  // If the user is already actively following an approach or rejoin detour, don't thrash
  if (activeDetour && (!detourProgress || !detourProgress.isOffDetour)) {
    return false;
  }

  // First off-route event with no previous attempt -> trigger immediately
  if (lastAttemptMs <= 0 || !lastAttemptFix) {
    return true;
  }

  // Respect cooldown window
  if (nowMs - lastAttemptMs < cooldownMs) {
    return false;
  }

  // Respect minimum GPS movement guard so standing still off-track doesn't spam routing calls
  const movedM = haversineDistanceKm(lastAttemptFix, currentFix) * 1000;
  return movedM >= minMoveMeters;
}

/**
 * Projects a live GPS position onto an active approach/rejoin detour polyline to compute
 * remaining distance to rejoin, upcoming turn cue, and whether the rider drifted off the detour.
 */
export function computeLiveDetourProgress(
  fix: LiveGpsFix,
  detour: LiveDetourRoute
): LiveDetourProgress | null {
  const points = detour.points;
  if (!points || points.length < 2) return null;

  const cumKm = buildCumulativeKmArray(points);
  const totalKm = cumKm[cumKm.length - 1];
  const cosLat = Math.cos((fix.lat * Math.PI) / 180);
  const metersPerDegLng = cosLat * 111320;

  let bestDistSq = Infinity;
  let bestCompletedKm = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const bx = (b.lng - a.lng) * metersPerDegLng;
    const by = (b.lat - a.lat) * 111320;
    const px = (fix.lng - a.lng) * metersPerDegLng;
    const py = (fix.lat - a.lat) * 111320;
    const abLenSq = bx * bx + by * by;
    const t = abLenSq > 1e-6 ? Math.max(0, Math.min(1, (px * bx + py * by) / abLenSq)) : 0;
    const dx = px - bx * t;
    const dy = py - by * t;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestCompletedKm = cumKm[i] + (cumKm[i + 1] - cumKm[i]) * t;
    }
  }

  const distanceOffDetourM = Math.round(Math.sqrt(bestDistSq));
  const distanceRemainingM = Math.max(0, Math.round((totalKm - bestCompletedKm) * 1000));

  let nextTurn: LiveNextTurn | null = null;
  for (const cue of detour.maneuvers) {
    if (cue.direction === 'start') continue;
    const distAheadM = (cue.distFromStartKm - bestCompletedKm) * 1000;
    if (distAheadM >= 15) {
      nextTurn = { cue, distanceToTurnM: Math.round(distAheadM) };
      break;
    }
  }
  if (!nextTurn && detour.maneuvers.length > 0) {
    const lastCue = detour.maneuvers[detour.maneuvers.length - 1];
    nextTurn = {
      cue: lastCue,
      distanceToTurnM: Math.max(0, Math.round((lastCue.distFromStartKm - bestCompletedKm) * 1000))
    };
  }

  return {
    distanceRemainingM,
    distanceOffDetourM,
    isOffDetour: distanceOffDetourM > OFF_ROUTE_ENTER_METERS,
    nextTurn
  };
}

/**
 * Builds a clean direct compass-bearing fallback detour when offline without a downloaded
 * corridor pack (or when GPS is outside the downloaded corridor).
 */
export function buildDirectBearingFallbackRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  targetTrackIndex: number,
  mode: LiveDetourMode,
  profile: ValhallaRouteProfile,
  language: 'de' | 'en' = 'de'
): LiveDetourRoute {
  const distKm = Number(haversineDistanceKm(from, to).toFixed(3));
  const distM = Math.round(distKm * 1000);
  const bearing = computeBearingDeg(from, to);
  const compass = formatCompassDirection(bearing, language);
  const speedKmh =
    profile === 'running' ? 9.5 : profile === 'road' ? 24 : profile === 'gravel' ? 19 : 15;
  const estSec = Math.max(10, Math.round((distKm / speedKmh) * 3600));

  const instruction =
    language === 'en'
      ? `Direct bearing ${compass} (${formatTurnDistance(distM)}) to track`
      : `Luftlinie Richtung ${compass} (${formatTurnDistance(distM)}) zum Track`;

  return {
    mode,
    profile,
    source: 'direct-fallback',
    points: [
      { lat: from.lat, lng: from.lng, ele: 0, dist: 0 },
      { lat: to.lat, lng: to.lng, ele: 0, dist: distM }
    ],
    maneuvers: [
      {
        index: 0,
        lat: from.lat,
        lng: from.lng,
        distFromStartKm: 0,
        direction: 'straight',
        instruction
      },
      {
        index: 1,
        lat: to.lat,
        lng: to.lng,
        distFromStartKm: distKm,
        direction: 'arrive',
        instruction: language === 'en' ? 'Rejoin GPS track' : 'GPS-Track erreicht'
      }
    ],
    targetLat: to.lat,
    targetLng: to.lng,
    targetTrackIndex,
    totalDistanceKm: distKm,
    estimatedDurationSec: estSec,
    createdAtMs: Date.now(),
    originLat: from.lat,
    originLng: from.lng
  };
}

/**
 * Projects a live GPS position onto the nearest segment of a track and returns
 * remaining distance, remaining ascent, off-route status (with hysteresis), and next turn cue.
 */
export function computeLiveTrackProgress(
  fix: LiveGpsFix,
  track: GPXTrack,
  cues: readonly RouteTurnCue[],
  previous?: { wasOffRoute?: boolean }
): LiveTrackProgress | null {
  const points = track.points;
  if (!points || points.length < 2) return null;

  const cumKm = buildCumulativeKmArray(points);
  const totalDistanceKm = cumKm[cumKm.length - 1];
  const cosLat = Math.cos((fix.lat * Math.PI) / 180);

  const metersPerDegLng = cosLat * 111320;
  let bestDistSq = Infinity;
  let bestIdx = 0;
  let bestLat = points[0].lat;
  let bestLng = points[0].lng;
  let bestCompletedKm = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];

    // Local equirectangular projection in meters relative to A
    const bx = (b.lng - a.lng) * metersPerDegLng;
    const by = (b.lat - a.lat) * 111320;
    const px = (fix.lng - a.lng) * metersPerDegLng;
    const py = (fix.lat - a.lat) * 111320;

    const abLenSq = bx * bx + by * by;
    let t = 0;
    if (abLenSq > 1e-6) {
      t = Math.max(0, Math.min(1, (px * bx + py * by) / abLenSq));
    }

    const dx = px - bx * t;
    const dy = py - by * t;
    const distSq = dx * dx + dy * dy;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = t >= 0.5 ? i + 1 : i;
      bestLat = a.lat + (b.lat - a.lat) * t;
      bestLng = a.lng + (b.lng - a.lng) * t;
      const segKm = cumKm[i + 1] - cumKm[i];
      bestCompletedKm = cumKm[i] + segKm * t;
    }
  }
  const bestDistM = Math.sqrt(bestDistSq);

  // Off-route hysteresis to avoid jittery toggling at the threshold
  const wasOffRoute = Boolean(previous?.wasOffRoute);
  const isOffRoute = wasOffRoute
    ? bestDistM > OFF_ROUTE_EXIT_METERS
    : bestDistM > OFF_ROUTE_ENTER_METERS;

  const distanceRemainingKm = Math.max(0, totalDistanceKm - bestCompletedKm);
  const progressPct =
    totalDistanceKm > 0
      ? Math.max(0, Math.min(100, (bestCompletedKm / totalDistanceKm) * 100))
      : 0;

  // Remaining elevation gain from nearestPointIndex onward (2.5m hysteresis)
  let ascentRemainingM = 0;
  let eleAnchor =
    typeof points[bestIdx]?.ele === 'number' && Number.isFinite(points[bestIdx].ele)
      ? (points[bestIdx].ele as number)
      : null;
  for (let i = bestIdx + 1; i < points.length; i++) {
    const ele = points[i].ele;
    if (typeof ele !== 'number' || !Number.isFinite(ele)) continue;
    if (eleAnchor === null) {
      eleAnchor = ele;
    } else {
      const diff = ele - eleAnchor;
      if (Math.abs(diff) >= 2.5) {
        if (diff > 0) ascentRemainingM += diff;
        eleAnchor = ele;
      }
    }
  }

  // Next upcoming turn cue at least 15m ahead along the route
  let nextTurn: LiveNextTurn | null = null;
  for (const cue of cues) {
    if (cue.direction === 'start') continue;
    const distAheadM = (cue.distFromStartKm - bestCompletedKm) * 1000;
    if (distAheadM >= 15) {
      nextTurn = {
        cue,
        distanceToTurnM: Math.round(distAheadM)
      };
      break;
    }
  }
  if (!nextTurn && cues.length > 0) {
    const lastCue = cues[cues.length - 1];
    const distAheadM = Math.max(0, Math.round((lastCue.distFromStartKm - bestCompletedKm) * 1000));
    nextTurn = { cue: lastCue, distanceToTurnM: distAheadM };
  }

  const bearingBackToTrackDeg = computeBearingDeg(
    { lat: fix.lat, lng: fix.lng },
    { lat: bestLat, lng: bestLng }
  );

  return {
    nearestPointIndex: bestIdx,
    nearestLat: bestLat,
    nearestLng: bestLng,
    distanceToTrackM: Math.round(bestDistM),
    bearingBackToTrackDeg: Math.round(bearingBackToTrackDeg),
    isOffRoute,
    distanceCompletedKm: Number(bestCompletedKm.toFixed(2)),
    distanceRemainingKm: Number(distanceRemainingKm.toFixed(2)),
    totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
    ascentRemainingM: Math.round(ascentRemainingM),
    progressPct: Number(progressPct.toFixed(1)),
    nextTurn
  };
}

