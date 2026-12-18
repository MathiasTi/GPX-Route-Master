import type { ClimbSegment, GPXPoint, GPXTrack, RouteTurnCue, RouteTurnDirection } from '../types';
import { findClimbs } from './gpxUtils';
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
  secondTurn?: LiveNextTurn | null;
  upcomingTurns?: LiveNextTurn[];
  isWrongWay?: boolean;
  trackTangentBearingDeg?: number;
  effectiveOffRouteEnterM?: number;
  smoothedSpeedKmh?: number | null;
  etaSeconds?: number | null;
  estimatedArrivalMs?: number | null;
  currentGradientPct?: number;
}

export type LiveDetourMode = 'approach-start' | 'approach-nearest' | 'auto-reroute';
export type LiveDetourSource = 'valhalla' | 'osrm' | 'offline-graph' | 'direct-fallback';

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
  secondTurn?: LiveNextTurn | null;
}

export interface LiveGpsFilterState {
  lat: number;
  lng: number;
  accuracyM: number;
  speedKmh: number | null;
  headingDeg: number | null;
  timestampMs: number;
  rejectedSpikeCount: number;
}

export const OFF_ROUTE_ENTER_METERS = 45;
export const OFF_ROUTE_EXIT_METERS = 30;
export const AUTO_REROUTE_COOLDOWN_MS = 15000;
export const AUTO_REROUTE_MIN_MOVE_METERS = 35;
export const APPROACH_PROMPT_THRESHOLD_METERS = 120;
export const SECOND_TURN_MAX_GAP_METERS = 320;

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
  language: 'de' | 'en' = 'de',
  roundaboutExitCount?: number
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
    case 'roundabout': {
      const exit =
        typeof roundaboutExitCount === 'number' &&
        Number.isFinite(roundaboutExitCount) &&
        roundaboutExitCount >= 1
          ? Math.round(roundaboutExitCount)
          : null;
      if (exit) {
        if (isEn) {
          const suffix =
            exit === 1 ? 'st' : exit === 2 ? 'nd' : exit === 3 ? 'rd' : 'th';
          return `Roundabout: take ${exit}${suffix} exit`;
        }
        return `Kreisverkehr: ${exit}. Ausfahrt`;
      }
      return isEn ? 'Enter roundabout' : 'In den Kreisverkehr';
    }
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

export function formatLiveEta(seconds: number | null | undefined, language: 'de' | 'en' = 'de'): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const totalMin = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours <= 0) {
    return `${mins} min`;
  }
  return language === 'en'
    ? `${hours}h ${String(mins).padStart(2, '0')}m`
    : `${hours}h ${String(mins).padStart(2, '0')}m`;
}

export function formatArrivalClock(arrivalMs: number | null | undefined): string {
  if (typeof arrivalMs !== 'number' || !Number.isFinite(arrivalMs)) {
    return '--:--';
  }
  const d = new Date(arrivalMs);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Circular EMA smoothing for compass bearings (0..360 deg) without 359° -> 1° wrap glitches.
 */
export function smoothHeadingDeg(
  prevDeg: number | null | undefined,
  nextDeg: number,
  alpha = 0.4
): number {
  const normNext = ((nextDeg % 360) + 360) % 360;
  if (typeof prevDeg !== 'number' || !Number.isFinite(prevDeg)) {
    return normNext;
  }
  const clampedAlpha = Math.max(0.05, Math.min(1, alpha));
  const diff = computeTurnAngleDeg(prevDeg, normNext);
  return ((prevDeg + diff * clampedAlpha) % 360 + 360) % 360;
}

/**
 * Filters raw GPS fixes against impossible teleport spikes and extreme accuracy dropouts,
 * applying accuracy-weighted EMA smoothing to coordinates, speed, and heading.
 */
export function filterAndSmoothGpsFix(
  rawFix: LiveGpsFix,
  prevState: LiveGpsFilterState | null
): { fix: LiveGpsFix; state: LiveGpsFilterState; wasRejected: boolean } {
  const nowMs =
    typeof rawFix.timestampMs === 'number' && Number.isFinite(rawFix.timestampMs)
      ? rawFix.timestampMs
      : Date.now();
  const accuracyM =
    Number.isFinite(rawFix.accuracyM) && rawFix.accuracyM > 0 ? rawFix.accuracyM : 15;
  const rawSpeed =
    typeof rawFix.speedKmh === 'number' && Number.isFinite(rawFix.speedKmh) && rawFix.speedKmh >= 0
      ? Math.min(115, rawFix.speedKmh)
      : null;
  const rawHeading =
    typeof rawFix.heading === 'number' && Number.isFinite(rawFix.heading)
      ? ((rawFix.heading % 360) + 360) % 360
      : null;

  if (!prevState) {
    const initState: LiveGpsFilterState = {
      lat: rawFix.lat,
      lng: rawFix.lng,
      accuracyM,
      speedKmh: rawSpeed,
      headingDeg: rawHeading,
      timestampMs: nowMs,
      rejectedSpikeCount: 0
    };
    return {
      fix: {
        lat: initState.lat,
        lng: initState.lng,
        accuracyM: initState.accuracyM,
        speedKmh: initState.speedKmh,
        heading: initState.headingDeg,
        timestampMs: nowMs
      },
      state: initState,
      wasRejected: false
    };
  }

  const dtSec = Math.max(0.1, (nowMs - prevState.timestampMs) / 1000);
  const jumpM = haversineDistanceKm(prevState, rawFix) * 1000;
  const impliedSpeedKmh = (jumpM / dtSec) * 3.6;

  // Guard 1: Reject very poor accuracy fixes (> 75m) while we have a recent accurate lock (< 8s)
  if (accuracyM > 75 && prevState.accuracyM <= 35 && dtSec < 8) {
    return {
      fix: {
        lat: prevState.lat,
        lng: prevState.lng,
        accuracyM: prevState.accuracyM,
        speedKmh: prevState.speedKmh,
        heading: prevState.headingDeg,
        timestampMs: prevState.timestampMs
      },
      state: { ...prevState, rejectedSpikeCount: prevState.rejectedSpikeCount + 1 },
      wasRejected: true
    };
  }

  // Guard 2: Reject impossible GPS teleport spikes (> 130 km/h implied jump over > 35m)
  // Allow recovery if 3 consecutive spikes occur (e.g., tunnel exit or manual simulation jump)
  if (
    jumpM > 35 &&
    impliedSpeedKmh > 130 &&
    dtSec < 12 &&
    prevState.rejectedSpikeCount < 2
  ) {
    return {
      fix: {
        lat: prevState.lat,
        lng: prevState.lng,
        accuracyM: prevState.accuracyM,
        speedKmh: prevState.speedKmh,
        heading: prevState.headingDeg,
        timestampMs: prevState.timestampMs
      },
      state: { ...prevState, rejectedSpikeCount: prevState.rejectedSpikeCount + 1 },
      wasRejected: true
    };
  }

  // Accuracy-weighted coordinate EMA (snappy when accurate, steadier under tree cover)
  const posAlpha =
    accuracyM <= 10 ? 0.82 : accuracyM <= 25 ? 0.65 : accuracyM <= 45 ? 0.45 : 0.3;
  const nextLat = prevState.lat + (rawFix.lat - prevState.lat) * posAlpha;
  const nextLng = prevState.lng + (rawFix.lng - prevState.lng) * posAlpha;

  // Derived speed fallback when device omits coords.speed
  const derivedSpeedKmh = dtSec >= 0.4 && jumpM >= 1.5 ? Math.min(95, impliedSpeedKmh) : 0;
  const measuredSpeed = rawSpeed !== null ? rawSpeed : derivedSpeedKmh;
  const nextSpeedKmh =
    prevState.speedKmh === null
      ? measuredSpeed
      : prevState.speedKmh + (measuredSpeed - prevState.speedKmh) * 0.35;

  // Heading: prefer sensor heading when moving, else derive from displacement >= 3m
  let candidateHeading: number | null = rawHeading;
  if (candidateHeading === null && jumpM >= 3) {
    candidateHeading = computeBearingDeg(prevState, { lat: nextLat, lng: nextLng });
  }
  const nextHeading =
    candidateHeading !== null && (nextSpeedKmh >= 2.5 || jumpM >= 3)
      ? smoothHeadingDeg(prevState.headingDeg, candidateHeading, 0.45)
      : prevState.headingDeg;

  const nextState: LiveGpsFilterState = {
    lat: nextLat,
    lng: nextLng,
    accuracyM,
    speedKmh: Number(nextSpeedKmh.toFixed(1)),
    headingDeg: nextHeading !== null ? Math.round(nextHeading) : null,
    timestampMs: nowMs,
    rejectedSpikeCount: 0
  };

  return {
    fix: {
      lat: nextState.lat,
      lng: nextState.lng,
      accuracyM: nextState.accuracyM,
      speedKmh: nextState.speedKmh,
      heading: nextState.headingDeg,
      timestampMs: nowMs
    },
    state: nextState,
    wasRejected: false
  };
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
 * Selects a forward rejoin target point along the remaining GPX track (default ~220m ahead,
 * or speed/distance-adaptive 150m..600m when options are supplied) so off-route riders rejoin
 * smoothly in the direction of travel rather than backtracking.
 */
export function selectRejoinTargetPoint(
  track: GPXTrack,
  nearestPointIndex: number,
  distanceCompletedKm: number,
  lookaheadMeters = 220,
  options?: { speedKmh?: number | null; distanceToTrackM?: number }
): { lat: number; lng: number; index: number; distFromStartKm: number } {
  const points = track.points;
  if (!points || points.length === 0) {
    return { lat: 0, lng: 0, index: 0, distFromStartKm: 0 };
  }
  const cumKm = buildCumulativeKmArray(points);
  const clampedStartIdx = Math.max(0, Math.min(points.length - 1, nearestPointIndex));

  let effectiveLookaheadM = lookaheadMeters;
  let maxLookaheadKm = 0.35;
  if (options) {
    const speedMps =
      typeof options.speedKmh === 'number' && Number.isFinite(options.speedKmh) && options.speedKmh > 2
        ? options.speedKmh / 3.6
        : 5.5;
    const speedLookaheadM = speedMps * 22; // ~22 seconds forward travel
    const offTrackLookaheadM =
      typeof options.distanceToTrackM === 'number' && Number.isFinite(options.distanceToTrackM)
        ? options.distanceToTrackM * 1.4
        : 0;
    effectiveLookaheadM = Math.max(lookaheadMeters, speedLookaheadM, offTrackLookaheadM);
    maxLookaheadKm = 0.6;
  }

  const clampedLookaheadKm = Math.max(0.15, Math.min(maxLookaheadKm, effectiveLookaheadM / 1000));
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

  const upcomingDetourTurns: LiveNextTurn[] = [];
  for (const cue of detour.maneuvers) {
    if (cue.direction === 'start') continue;
    const distAheadM = (cue.distFromStartKm - bestCompletedKm) * 1000;
    if (distAheadM >= 15) {
      upcomingDetourTurns.push({ cue, distanceToTurnM: Math.round(distAheadM) });
      if (upcomingDetourTurns.length >= 2) break;
    }
  }
  let nextTurn: LiveNextTurn | null = upcomingDetourTurns[0] ?? null;
  let secondTurn: LiveNextTurn | null = null;
  if (
    upcomingDetourTurns.length >= 2 &&
    upcomingDetourTurns[1].cue.direction !== 'straight' &&
    upcomingDetourTurns[1].distanceToTurnM - upcomingDetourTurns[0].distanceToTurnM <=
      SECOND_TURN_MAX_GAP_METERS
  ) {
    secondTurn = upcomingDetourTurns[1];
  }
  if (!nextTurn && detour.maneuvers.length > 0) {
    const lastCue = detour.maneuvers[detour.maneuvers.length - 1];
    nextTurn = {
      cue: lastCue,
      distanceToTurnM: Math.max(0, Math.round((lastCue.distFromStartKm - bestCompletedKm) * 1000))
    };
  }

  const effectiveDetourThresholdM =
    fix.accuracyM > 35 ? Math.min(85, Math.round(fix.accuracyM * 1.15)) : OFF_ROUTE_ENTER_METERS;

  return {
    distanceRemainingM,
    distanceOffDetourM,
    isOffDetour: distanceOffDetourM > effectiveDetourThresholdM,
    nextTurn,
    secondTurn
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

function computeSegmentTangentBearing(
  points: readonly GPXPoint[],
  cumKm: readonly number[],
  segIndex: number
): number {
  const n = points.length;
  const clamped = Math.max(0, Math.min(n - 2, segIndex));
  let lo = clamped;
  while (lo > 0 && cumKm[clamped] - cumKm[lo] < 0.012) {
    lo--;
  }
  let hi = clamped + 1;
  while (hi < n - 1 && cumKm[hi] - cumKm[clamped] < 0.015) {
    hi++;
  }
  return computeBearingDeg(points[lo], points[hi]);
}

function estimateLocalGradientPct(
  points: readonly GPXPoint[],
  cumKm: readonly number[],
  nearestIdx: number
): number {
  const n = points.length;
  if (n < 2) return 0;
  let lo = nearestIdx;
  while (lo > 0 && cumKm[nearestIdx] - cumKm[lo] < 0.03) lo--;
  let hi = nearestIdx;
  while (hi < n - 1 && cumKm[hi] - cumKm[nearestIdx] < 0.03) hi++;
  const spanM = (cumKm[hi] - cumKm[lo]) * 1000;
  const eLo = points[lo]?.ele;
  const eHi = points[hi]?.ele;
  if (
    spanM < 10 ||
    typeof eLo !== 'number' ||
    !Number.isFinite(eLo) ||
    typeof eHi !== 'number' ||
    !Number.isFinite(eHi)
  ) {
    return 0;
  }
  const grad = ((eHi - eLo) / spanM) * 100;
  return Number(Math.max(-25, Math.min(25, grad)).toFixed(1));
}

/**
 * Projects a live GPS position onto a track using a loop-safe progress continuity window
 * and heading-weighted segment scoring, returning remaining distance, ascent, live ETA,
 * wrong-way status, accuracy-adaptive off-route hysteresis, primary + secondary ("Then…") turns.
 */
export function computeLiveTrackProgress(
  fix: LiveGpsFix,
  track: GPXTrack,
  cues: readonly RouteTurnCue[],
  previous?: {
    wasOffRoute?: boolean;
    lastCompletedKm?: number;
    lastNearestIndex?: number;
    smoothedSpeedKmh?: number | null;
    defaultSpeedKmh?: number;
    nowMs?: number;
  }
): LiveTrackProgress | null {
  const points = track.points;
  if (!points || points.length < 2) return null;

  const cumKm = buildCumulativeKmArray(points);
  const totalDistanceKm = cumKm[cumKm.length - 1];
  const cosLat = Math.cos((fix.lat * Math.PI) / 180);
  const metersPerDegLng = cosLat * 111320;

  const hasValidHeading =
    typeof fix.heading === 'number' && Number.isFinite(fix.heading);
  const riderSpeedKmh =
    typeof previous?.smoothedSpeedKmh === 'number' && Number.isFinite(previous.smoothedSpeedKmh)
      ? previous.smoothedSpeedKmh
      : typeof fix.speedKmh === 'number' && Number.isFinite(fix.speedKmh)
      ? fix.speedKmh
      : null;
  const isMovingWithHeading =
    hasValidHeading && (riderSpeedKmh === null || riderSpeedKmh >= 3.5);

  interface CandidateMatch {
    segIndex: number;
    nearestIdx: number;
    lat: number;
    lng: number;
    completedKm: number;
    distM: number;
    scoreM: number;
    tangentBearingDeg: number;
  }

  const evaluateSegmentRange = (
    minKm: number | null,
    maxKm: number | null
  ): CandidateMatch | null => {
    let best: CandidateMatch | null = null;

    for (let i = 0; i < points.length - 1; i++) {
      if (minKm !== null && cumKm[i + 1] < minKm) continue;
      if (maxKm !== null && cumKm[i] > maxKm) continue;

      const a = points[i];
      const b = points[i + 1];

      const bx = (b.lng - a.lng) * metersPerDegLng;
      const by = (b.lat - a.lat) * 111320;
      const px = (fix.lng - a.lng) * metersPerDegLng;
      const py = (fix.lat - a.lat) * 111320;

      const abLenSq = bx * bx + by * by;
      const t =
        abLenSq > 1e-6 ? Math.max(0, Math.min(1, (px * bx + py * by) / abLenSq)) : 0;

      const dx = px - bx * t;
      const dy = py - by * t;
      const distM = Math.sqrt(dx * dx + dy * dy);

      let headingPenaltyM = 0;
      let segBearing = 0;
      if (isMovingWithHeading && distM < 90) {
        segBearing = computeBearingDeg(a, b);
        const angleDiff = Math.abs(computeTurnAngleDeg(fix.heading as number, segBearing));
        if (angleDiff > 115) {
          headingPenaltyM = 28; // Strongly prefer matching travel leg on out-and-back / overlapping loops
        } else if (angleDiff > 70) {
          headingPenaltyM = 8;
        }
      }

      // Slight continuity preference inside window to avoid jumping across self-intersections
      let progressPenaltyM = 0;
      const candidateCompletedKm = cumKm[i] + (cumKm[i + 1] - cumKm[i]) * t;
      if (
        typeof previous?.lastCompletedKm === 'number' &&
        Number.isFinite(previous.lastCompletedKm)
      ) {
        const deltaKm = candidateCompletedKm - previous.lastCompletedKm;
        if (deltaKm < -0.025) {
          progressPenaltyM = Math.min(18, Math.abs(deltaKm) * 80);
        }
      }

      const scoreM = distM + headingPenaltyM + progressPenaltyM;
      if (!best || scoreM < best.scoreM) {
        best = {
          segIndex: i,
          nearestIdx: t >= 0.5 ? i + 1 : i,
          lat: a.lat + (b.lat - a.lat) * t,
          lng: a.lng + (b.lng - a.lng) * t,
          completedKm: candidateCompletedKm,
          distM,
          scoreM,
          tangentBearingDeg: segBearing
        };
      }
    }
    return best;
  };

  let chosen: CandidateMatch | null = null;
  const hasProgressAnchor =
    typeof previous?.lastCompletedKm === 'number' &&
    Number.isFinite(previous.lastCompletedKm) &&
    previous.lastCompletedKm >= 0;

  if (hasProgressAnchor) {
    const anchorKm = previous!.lastCompletedKm!;
    const backwardKm = 0.12;
    const forwardKm = previous?.wasOffRoute ? 0.85 : 0.45;
    const windowed = evaluateSegmentRange(
      Math.max(0, anchorKm - backwardKm),
      Math.min(totalDistanceKm, anchorKm + forwardKm)
    );
    chosen = windowed;

    // Guarded global fallback when diverged far from continuity window (e.g. intentional shortcut across loop)
    if (!windowed || windowed.distM > 75) {
      const globalMatch = evaluateSegmentRange(null, null);
      if (globalMatch && (!windowed || globalMatch.distM + 35 < windowed.distM)) {
        chosen = globalMatch;
      }
    }
  } else {
    chosen = evaluateSegmentRange(null, null);
  }

  if (!chosen) return null;

  const bestIdx = chosen.nearestIdx;
  const bestLat = chosen.lat;
  const bestLng = chosen.lng;
  const bestCompletedKm = chosen.completedKm;
  const bestDistM = chosen.distM;
  const trackTangentBearingDeg = Math.round(
    computeSegmentTangentBearing(points, cumKm, chosen.segIndex)
  );

  // Accuracy-adaptive off-route hysteresis: exact 45m/30m for normal GPS, scales up gracefully under tree cover
  const accuracyM = Number.isFinite(fix.accuracyM) ? fix.accuracyM : 15;
  const effectiveOffRouteEnterM =
    accuracyM > 35 ? Math.min(85, Math.round(accuracyM * 1.15)) : OFF_ROUTE_ENTER_METERS;
  const effectiveOffRouteExitM = Math.max(
    OFF_ROUTE_EXIT_METERS,
    effectiveOffRouteEnterM - 15
  );

  const wasOffRoute = Boolean(previous?.wasOffRoute);
  const isOffRoute = wasOffRoute
    ? bestDistM > effectiveOffRouteExitM
    : bestDistM > effectiveOffRouteEnterM;

  // Wrong-way detection: on-route, moving, and travelling opposite (> 125°) to track tangent
  const isWrongWay = Boolean(
    !isOffRoute &&
      bestDistM <= 35 &&
      hasValidHeading &&
      riderSpeedKmh !== null &&
      riderSpeedKmh >= 4 &&
      Math.abs(computeTurnAngleDeg(fix.heading as number, trackTangentBearingDeg)) >= 125
  );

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

  // Upcoming turn cues (>= 15m ahead along route) + Turn-after-Next ("Then…") within 320m gap
  const upcomingTurns: LiveNextTurn[] = [];
  for (const cue of cues) {
    if (cue.direction === 'start') continue;
    const distAheadM = (cue.distFromStartKm - bestCompletedKm) * 1000;
    if (distAheadM >= 15) {
      upcomingTurns.push({
        cue,
        distanceToTurnM: Math.round(distAheadM)
      });
      if (upcomingTurns.length >= 8) break;
    }
  }

  let nextTurn: LiveNextTurn | null = upcomingTurns[0] ?? null;
  let secondTurn: LiveNextTurn | null = null;
  if (
    upcomingTurns.length >= 2 &&
    upcomingTurns[1].cue.direction !== 'straight' &&
    upcomingTurns[1].distanceToTurnM - upcomingTurns[0].distanceToTurnM <=
      SECOND_TURN_MAX_GAP_METERS
  ) {
    secondTurn = upcomingTurns[1];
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

  // Live moving ETA with realistic climbing effort factor
  const profile = resolveTrackRoutingProfile(track);
  const fallbackSpeedKmh =
    previous?.defaultSpeedKmh ??
    (profile === 'running' ? 10 : profile === 'road' ? 24 : profile === 'gravel' ? 19 : 15);
  const effectiveSpeedKmh =
    riderSpeedKmh !== null && riderSpeedKmh >= 4
      ? riderSpeedKmh * 0.65 + fallbackSpeedKmh * 0.35
      : fallbackSpeedKmh;
  const climbEquivKm = (ascentRemainingM / 100) * (profile === 'running' ? 0.75 : 1.0);
  const etaSeconds =
    distanceRemainingKm <= 0.015
      ? 0
      : Math.max(10, Math.round(((distanceRemainingKm + climbEquivKm) / Math.max(3, effectiveSpeedKmh)) * 3600));
  const refNowMs = previous?.nowMs ?? fix.timestampMs ?? Date.now();
  const estimatedArrivalMs = refNowMs + etaSeconds * 1000;
  const currentGradientPct = estimateLocalGradientPct(points, cumKm, bestIdx);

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
    nextTurn,
    secondTurn,
    upcomingTurns,
    isWrongWay,
    trackTangentBearingDeg,
    effectiveOffRouteEnterM,
    smoothedSpeedKmh: riderSpeedKmh !== null ? Number(riderSpeedKmh.toFixed(1)) : null,
    etaSeconds,
    estimatedArrivalMs,
    currentGradientPct
  };
}

/**
 * Computes an adaptive target Leaflet zoom level based on upcoming turn proximity and speed.
 */
export function computeAutoZoomTarget(params: {
  nextTurnDistanceM: number | null;
  speedKmh: number | null;
  isOffRoute?: boolean;
  isRoundabout?: boolean;
}): number {
  const { nextTurnDistanceM, speedKmh, isOffRoute = false, isRoundabout = false } = params;
  if (isOffRoute) {
    return 16;
  }
  if (nextTurnDistanceM !== null && Number.isFinite(nextTurnDistanceM)) {
    if (nextTurnDistanceM <= 75) return isRoundabout ? 18 : 17.5;
    if (nextTurnDistanceM <= 180) return 17;
    if (nextTurnDistanceM <= 350) return 16.5;
  }
  if (typeof speedKmh === 'number' && Number.isFinite(speedKmh)) {
    if (speedKmh >= 34) return 15.25;
    if (speedKmh >= 22) return 15.75;
    if (speedKmh <= 10) return 16.5;
  }
  return 16;
}

/**
 * Synthesizes an interpolated LiveGpsFix at an exact distance (km) along a GPX track for
 * desktop & mobile Live Simulation Preview, including optional lateral off-route offset testing.
 */
export function createSimulationFixAtDistance(
  track: GPXTrack,
  distanceKm: number,
  options?: {
    speedKmh?: number;
    offRouteOffsetM?: number;
    timestampMs?: number;
    reverseHeading?: boolean;
  }
): LiveGpsFix | null {
  const points = track.points;
  if (!points || points.length < 2) return null;

  const cumKm = buildCumulativeKmArray(points);
  const totalKm = cumKm[cumKm.length - 1];
  const clampedKm = Math.max(0, Math.min(totalKm, distanceKm));

  let segIdx = 0;
  for (let i = 0; i < points.length - 1; i++) {
    if (cumKm[i + 1] >= clampedKm || i === points.length - 2) {
      segIdx = i;
      break;
    }
  }

  const a = points[segIdx];
  const b = points[segIdx + 1];
  const segSpan = cumKm[segIdx + 1] - cumKm[segIdx];
  const frac = segSpan > 1e-6 ? Math.max(0, Math.min(1, (clampedKm - cumKm[segIdx]) / segSpan)) : 0;

  let lat = a.lat + (b.lat - a.lat) * frac;
  let lng = a.lng + (b.lng - a.lng) * frac;
  const baseHeading = computeSegmentTangentBearing(points, cumKm, segIdx);
  const heading = options?.reverseHeading ? (baseHeading + 180) % 360 : baseHeading;

  const offsetM = options?.offRouteOffsetM ?? 0;
  if (Math.abs(offsetM) > 0.5) {
    // Displace perpendicular (90 deg right of travel direction) in meters
    const perpRad = (((baseHeading + 90) % 360) * Math.PI) / 180;
    const dNorthM = Math.cos(perpRad) * offsetM;
    const dEastM = Math.sin(perpRad) * offsetM;
    const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
    lat += dNorthM / 111320;
    lng += dEastM / (111320 * cosLat);
  }

  const profile = resolveTrackRoutingProfile(track);
  const defaultSpeed =
    profile === 'running' ? 11 : profile === 'road' ? 28 : profile === 'gravel' ? 22 : 17;

  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracyM: 6,
    speedKmh: options?.speedKmh ?? defaultSpeed,
    heading: Math.round(heading),
    timestampMs: options?.timestampMs ?? Date.now()
  };
}

export type LiveClimbProCategory = 'HC' | '1' | '2' | '3' | '4' | 'Ramp';

export interface LiveClimbProBin {
  startFrac: number;
  endFrac: number;
  eleStartNorm: number;
  eleEndNorm: number;
  gradientPct: number;
  color: string;
}

export interface LiveClimbProState {
  status: 'approaching' | 'climbing';
  climbIndex: number; // 0-based index among detected climbs
  totalClimbs: number;
  category: LiveClimbProCategory;
  startKm: number;
  endKm: number;
  totalDistanceM: number;
  totalAscentM: number;
  distanceToStartM: number;
  distanceRemainingM: number;
  elevationRemainingM: number;
  avgGradientPct: number;
  maxGradientPct: number;
  currentGradientPct: number;
  progressPct: number;
  profileBins: LiveClimbProBin[];
}

export const CLIMB_PRO_APPROACH_METERS = 350;

export function classifyClimbProCategory(
  distanceM: number,
  avgGradientPct: number
): LiveClimbProCategory {
  const score = Math.max(0, distanceM) * Math.max(0, avgGradientPct);
  if (score >= 80000) return 'HC';
  if (score >= 64000) return '1';
  if (score >= 32000) return '2';
  if (score >= 16000) return '3';
  if (score >= 8000) return '4';
  return 'Ramp';
}

export function getClimbGradientColor(gradientPct: number): string {
  if (gradientPct >= 11) return '#9333ea'; // Purple — extreme steepness
  if (gradientPct >= 8.5) return '#e11d48'; // Rose/Red — very steep
  if (gradientPct >= 6) return '#f97316'; // Orange — steady steep
  if (gradientPct >= 3.5) return '#eab308'; // Amber — moderate climb
  return '#10b981'; // Emerald — gentle/flat
}

const trackClimbsWeakCache = new WeakMap<readonly GPXPoint[], ClimbSegment[]>();

function resolveTrackClimbsForLiveNav(track: GPXTrack): ClimbSegment[] {
  if (!track.points || track.points.length < 5) return [];
  const cached = trackClimbsWeakCache.get(track.points);
  if (cached) return cached;
  const computed = findClimbs(track.points);
  trackClimbsWeakCache.set(track.points, computed);
  return computed;
}

function findNearestFiniteElevation(
  points: readonly GPXPoint[],
  idx: number,
  minIdx: number,
  maxIdx: number
): number {
  const direct = points[idx]?.ele;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  let leftEle: number | null = null;
  let leftDist = Infinity;
  for (let l = idx - 1; l >= minIdx; l--) {
    const ele = points[l]?.ele;
    if (typeof ele === 'number' && Number.isFinite(ele)) {
      leftEle = ele;
      leftDist = idx - l;
      break;
    }
  }
  let rightEle: number | null = null;
  let rightDist = Infinity;
  for (let r = idx + 1; r <= maxIdx; r++) {
    const ele = points[r]?.ele;
    if (typeof ele === 'number' && Number.isFinite(ele)) {
      rightEle = ele;
      rightDist = r - idx;
      break;
    }
  }
  if (leftEle !== null && rightEle !== null) {
    const total = leftDist + rightDist;
    return leftEle + ((rightEle - leftEle) * leftDist) / total;
  }
  if (leftEle !== null) return leftEle;
  if (rightEle !== null) return rightEle;
  return 0;
}

function interpolateElevationAtKm(
  points: readonly GPXPoint[],
  cumKm: readonly number[],
  targetKm: number,
  startIdx: number,
  endIdx: number
): number {
  const clampedStart = Math.max(0, Math.min(points.length - 1, startIdx));
  const clampedEnd = Math.max(clampedStart, Math.min(points.length - 1, endIdx));
  if (targetKm <= cumKm[clampedStart]) {
    return findNearestFiniteElevation(points, clampedStart, clampedStart, clampedEnd);
  }
  if (targetKm >= cumKm[clampedEnd]) {
    return findNearestFiniteElevation(points, clampedEnd, clampedStart, clampedEnd);
  }
  for (let i = clampedStart; i < clampedEnd; i++) {
    if (cumKm[i + 1] >= targetKm) {
      const span = cumKm[i + 1] - cumKm[i];
      const frac = span > 1e-6 ? (targetKm - cumKm[i]) / span : 0;
      const e0 = findNearestFiniteElevation(points, i, clampedStart, clampedEnd);
      const e1 = findNearestFiniteElevation(points, i + 1, clampedStart, clampedEnd);
      return e0 + (e1 - e0) * frac;
    }
  }
  return findNearestFiniteElevation(points, clampedEnd, clampedStart, clampedEnd);
}

/**
 * Computes Live ClimbPro HUD state for the rider's current distance along a GPX track.
 * Automatically activates 350 m before a climb starts and stays active until the summit.
 */
export function computeLiveClimbProState(
  track: GPXTrack | null | undefined,
  distanceCompletedKm: number,
  options?: { approachMeters?: number; binCount?: number; climbsOverride?: ClimbSegment[] }
): LiveClimbProState | null {
  if (!track || !track.points || track.points.length < 5 || !Number.isFinite(distanceCompletedKm)) {
    return null;
  }

  const climbs = options?.climbsOverride ?? resolveTrackClimbsForLiveNav(track);
  if (!climbs || climbs.length === 0) return null;

  const cumKm = buildCumulativeKmArray(track.points);
  const approachKm = (options?.approachMeters ?? CLIMB_PRO_APPROACH_METERS) / 1000;
  const binCount = Math.max(8, Math.min(36, options?.binCount ?? 22));

  let matchedIdx = -1;
  let status: 'approaching' | 'climbing' | null = null;

  for (let i = 0; i < climbs.length; i++) {
    const c = climbs[i];
    const sIdx = Math.max(0, Math.min(track.points.length - 1, c.startIndex));
    const eIdx = Math.max(sIdx, Math.min(track.points.length - 1, c.endIndex));
    const startKm = cumKm[sIdx];
    const endKm = cumKm[eIdx];
    if (endKm <= startKm) continue;

    if (distanceCompletedKm >= startKm && distanceCompletedKm <= endKm) {
      matchedIdx = i;
      status = 'climbing';
      break;
    }
    if (distanceCompletedKm < startKm && startKm - distanceCompletedKm <= approachKm) {
      matchedIdx = i;
      status = 'approaching';
      break;
    }
  }

  if (matchedIdx < 0 || !status) return null;

  const climb = climbs[matchedIdx];
  const sIdx = Math.max(0, Math.min(track.points.length - 1, climb.startIndex));
  const eIdx = Math.max(sIdx, Math.min(track.points.length - 1, climb.endIndex));
  const startKm = cumKm[sIdx];
  const endKm = cumKm[eIdx];
  const spanKm = Math.max(0.05, endKm - startKm);

  // Sample elevation points evenly across the climb to build gradient-colored SVG profile bins
  const binEles: number[] = [];
  let minEle = Infinity;
  let maxEle = -Infinity;
  for (let b = 0; b <= binCount; b++) {
    const km = startKm + (spanKm * b) / binCount;
    const ele = interpolateElevationAtKm(track.points, cumKm, km, sIdx, eIdx);
    binEles.push(ele);
    if (ele < minEle) minEle = ele;
    if (ele > maxEle) maxEle = ele;
  }

  const eleRange = Math.max(5, maxEle - minEle);
  const binSpanMeters = (spanKm * 1000) / binCount;
  const profileBins: LiveClimbProBin[] = [];
  for (let b = 0; b < binCount; b++) {
    const deltaEle = binEles[b + 1] - binEles[b];
    const grad = binSpanMeters > 1 ? (deltaEle / binSpanMeters) * 100 : 0;
    const clampedGrad = Math.max(-15, Math.min(30, grad));
    profileBins.push({
      startFrac: b / binCount,
      endFrac: (b + 1) / binCount,
      eleStartNorm: (binEles[b] - minEle) / eleRange,
      eleEndNorm: (binEles[b + 1] - minEle) / eleRange,
      gradientPct: Number(clampedGrad.toFixed(1)),
      color: getClimbGradientColor(clampedGrad)
    });
  }

  const clampedCurrentKm = Math.max(startKm, Math.min(endKm, distanceCompletedKm));
  const progressPct =
    status === 'approaching'
      ? 0
      : Math.max(0, Math.min(100, ((clampedCurrentKm - startKm) / spanKm) * 100));

  const distanceToStartM =
    status === 'approaching' ? Math.max(0, Math.round((startKm - distanceCompletedKm) * 1000)) : 0;
  const distanceRemainingM =
    status === 'approaching'
      ? Math.round(spanKm * 1000)
      : Math.max(0, Math.round((endKm - clampedCurrentKm) * 1000));

  const currentEle = interpolateElevationAtKm(track.points, cumKm, clampedCurrentKm, sIdx, eIdx);
  const summitEle = binEles[binEles.length - 1];
  const elevationRemainingM =
    status === 'approaching'
      ? Math.max(0, Math.round(climb.ascent))
      : Math.max(0, Math.round(summitEle - currentEle));

  // Local gradient over a 90m window around current position (or first 90m when approaching)
  const sampleCenterKm = status === 'approaching' ? startKm + Math.min(0.05, spanKm * 0.25) : clampedCurrentKm;
  const gradLoKm = Math.max(startKm, sampleCenterKm - 0.045);
  const gradHiKm = Math.min(endKm, sampleCenterKm + 0.045);
  const gradSpanM = Math.max(15, (gradHiKm - gradLoKm) * 1000);
  const gradEleLo = interpolateElevationAtKm(track.points, cumKm, gradLoKm, sIdx, eIdx);
  const gradEleHi = interpolateElevationAtKm(track.points, cumKm, gradHiKm, sIdx, eIdx);
  const currentGradientPct = Number(
    Math.max(-15, Math.min(30, ((gradEleHi - gradEleLo) / gradSpanM) * 100)).toFixed(1)
  );

  const totalDistanceM = Math.round(climb.distance || spanKm * 1000);
  const avgGradientPct = Number((climb.avgGradient || 0).toFixed(1));
  const maxGradientPct = Number((climb.maxGradient || avgGradientPct).toFixed(1));

  return {
    status,
    climbIndex: matchedIdx,
    totalClimbs: climbs.length,
    category: classifyClimbProCategory(totalDistanceM, avgGradientPct),
    startKm: Number(startKm.toFixed(3)),
    endKm: Number(endKm.toFixed(3)),
    totalDistanceM,
    totalAscentM: Math.round(climb.ascent),
    distanceToStartM,
    distanceRemainingM,
    elevationRemainingM,
    avgGradientPct,
    maxGradientPct,
    currentGradientPct,
    progressPct: Number(progressPct.toFixed(1)),
    profileBins
  };
}


