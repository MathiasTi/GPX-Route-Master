import { calculateDistance, estimateMedianSamplingIntervalSec, isRecordingPauseGap } from './gpxUtils';
import { formatPaceSeconds, minettiGapFactor } from './runningMetricsEngine';

export interface RouteClusterActivityInput {
  id: string;
  name: string;
  date: string;
  sport: 'cycling' | 'running';
  distanceKm: number;
  durationSec: number;
  ascentM: number;
  avgHr: number | null;
  avgPowerW: number | null;
  np?: number | null;
  points?: Array<{
    lat?: number;
    lng?: number;
    lon?: number;
    ele?: number;
    time?: string | number | Date;
    hr?: number;
    power?: number;
    cadence?: number;
    speed?: number;
  }>;
}

export interface RouteClusterAttempt {
  activityId: string;
  name: string;
  date: string;
  distanceKm: number;
  durationSec: number;
  ascentM: number;
  avgSpeedKmh: number;
  paceSecKm: number | null;
  avgHr: number | null;
  avgPowerW: number | null;
  efficiencyFactor: number | null; // W/bpm or (m/min)/bpm
  efUnit: 'W/bpm' | 'm/min/bpm' | null;
  isPr: boolean;
  isBestEf: boolean;
}

export interface RepeatedRouteCluster {
  clusterId: string;
  label: string;
  sport: 'cycling' | 'running';
  avgDistanceKm: number;
  avgAscentM: number;
  attemptCount: number;
  latestDate: string;
  attempts: RouteClusterAttempt[]; // chronological (oldest -> newest)
  prAttempt: RouteClusterAttempt;
  bestEfAttempt: RouteClusterAttempt | null;
  speedTrendPct: number | null; // latest vs earliest attempt
  efTrendPct: number | null;
  trendLabel: 'improving' | 'stable' | 'declining';
}

export interface ActivityComparisonSeriesPoint {
  progressPct: number; // 0, 5, ..., 100
  distKmA: number;
  distKmB: number;
  timeDeltaSec: number; // elapsedA - elapsedB (negative = A is faster/ahead)
  speedKmhA: number | null;
  speedKmhB: number | null;
  paceSecKmA: number | null;
  paceSecKmB: number | null;
  hrA: number | null;
  hrB: number | null;
  powerA: number | null;
  powerB: number | null;
  eleA: number | null;
}

export interface ActivitySummaryMetrics {
  id: string;
  name: string;
  date: string;
  sport: 'cycling' | 'running';
  distanceKm: number;
  durationSec: number;
  ascentM: number;
  avgSpeedKmh: number;
  avgPaceSecKm: number | null;
  avgGapPaceSecKm: number | null;
  avgPowerW: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgCadence: number | null;
  efficiencyFactor: number | null;
  efUnit: 'W/bpm' | 'm/min/bpm' | null;
}

export interface ActivityDirectComparison {
  activityA: ActivitySummaryMetrics;
  activityB: ActivitySummaryMetrics;
  deltas: {
    distanceKm: number; // A - B
    durationSec: number; // A - B (negative = A faster)
    ascentM: number;
    avgSpeedKmh: number;
    paceSecKm: number | null; // negative = A faster
    avgPowerW: number | null;
    avgHr: number | null;
    efficiencyFactor: number | null;
  };
  headline: string;
  series: ActivityComparisonSeriesPoint[];
  hasPointSeries: boolean;
}

interface GeoSignature {
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  checkpoints: Array<{ lat: number; lng: number }>; // 25%, 50%, 75%
}

function extractPointCoords(p: any): { lat: number; lng: number } | null {
  if (!p) return null;
  if (Array.isArray(p)) {
    const lng = Number(p[0]);
    const lat = Number(p[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (Math.abs(lat) > 0.001 || Math.abs(lng) > 0.001)) {
      return { lat, lng };
    }
    return null;
  }
  const lat = Number(p.lat ?? p.latitude);
  const lng = Number(p.lng ?? p.lon ?? p.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (Math.abs(lat) > 0.001 || Math.abs(lng) > 0.001)) {
    return { lat, lng };
  }
  return null;
}

function extractGeoSignature(points: unknown[] | undefined): GeoSignature | null {
  if (!Array.isArray(points) || points.length < 6) return null;
  const coords: Array<{ lat: number; lng: number }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const c = extractPointCoords(points[i]);
    if (!c) continue;
    coords.push(c);
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lng < minLng) minLng = c.lng;
    if (c.lng > maxLng) maxLng = c.lng;
  }

  if (coords.length < 6) return null;

  const n = coords.length;
  return {
    startLat: coords[0].lat,
    startLng: coords[0].lng,
    endLat: coords[n - 1].lat,
    endLng: coords[n - 1].lng,
    minLat,
    maxLat,
    minLng,
    maxLng,
    checkpoints: [
      coords[Math.floor(n * 0.25)],
      coords[Math.floor(n * 0.5)],
      coords[Math.floor(n * 0.75)]
    ]
  };
}

function boundingBoxIoU(a: GeoSignature, b: GeoSignature): number {
  const interMinLat = Math.max(a.minLat, b.minLat);
  const interMaxLat = Math.min(a.maxLat, b.maxLat);
  const interMinLng = Math.max(a.minLng, b.minLng);
  const interMaxLng = Math.min(a.maxLng, b.maxLng);

  if (interMaxLat <= interMinLat || interMaxLng <= interMinLng) return 0;

  const interArea = (interMaxLat - interMinLat) * (interMaxLng - interMinLng);
  const areaA = Math.max(1e-9, (a.maxLat - a.minLat) * (a.maxLng - a.minLng));
  const areaB = Math.max(1e-9, (b.maxLat - b.minLat) * (b.maxLng - b.minLng));
  const unionArea = areaA + areaB - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function routesMatch(
  a: RouteClusterActivityInput,
  sigA: GeoSignature,
  b: RouteClusterActivityInput,
  sigB: GeoSignature
): boolean {
  if (a.sport !== b.sport) return false;
  const distA = Number(a.distanceKm) || 0;
  const distB = Number(b.distanceKm) || 0;
  if (distA < 1.5 || distB < 1.5) return false;

  const distRatioDiff = Math.abs(distA - distB) / Math.max(distA, distB);
  if (distRatioDiff > 0.14) return false;

  const startDistM =
    calculateDistance(
      { lat: sigA.startLat, lng: sigA.startLng },
      { lat: sigB.startLat, lng: sigB.startLng }
    ) * 1000;
  const endDistM =
    calculateDistance(
      { lat: sigA.endLat, lng: sigA.endLng },
      { lat: sigB.endLat, lng: sigB.endLng }
    ) * 1000;
  if (startDistM > 650 || endDistM > 650) return false;

  const iou = boundingBoxIoU(sigA, sigB);
  if (iou < 0.52) return false;

  // Check intermediate checkpoints (allowing forward or reverse loop order)
  const forwardDists = sigA.checkpoints.map(
    (cp, i) => calculateDistance(cp, sigB.checkpoints[i]) * 1000
  );
  const reverseDists = sigA.checkpoints.map(
    (cp, i) =>
      calculateDistance(cp, sigB.checkpoints[sigB.checkpoints.length - 1 - i]) * 1000
  );

  const avgForward = forwardDists.reduce((s, v) => s + v, 0) / forwardDists.length;
  const avgReverse = reverseDists.reduce((s, v) => s + v, 0) / reverseDists.length;
  const bestAvgCpDistM = Math.min(avgForward, avgReverse);

  return bestAvgCpDistM <= Math.max(750, Math.min(2000, distA * 85));
}

function computeEfficiencyFactor(act: RouteClusterActivityInput): {
  ef: number | null;
  unit: 'W/bpm' | 'm/min/bpm' | null;
} {
  if (!act.avgHr || act.avgHr < 50) return { ef: null, unit: null };
  if (act.sport === 'cycling' && (act.np || act.avgPowerW)) {
    const pwr = act.np && act.np > 30 ? act.np : act.avgPowerW!;
    return { ef: Number((pwr / act.avgHr).toFixed(2)), unit: 'W/bpm' };
  }
  if (act.distanceKm > 0.5 && act.durationSec > 180) {
    const mPerMin = (act.distanceKm * 1000) / (act.durationSec / 60);
    return { ef: Number((mPerMin / act.avgHr).toFixed(2)), unit: 'm/min/bpm' };
  }
  return { ef: null, unit: null };
}

/**
 * Automatically groups repeated runs and rides on the same route ("Hausrunden")
 * using start/end proximity, bounding-box overlap, distance similarity, and route checkpoints.
 */
export function clusterRepeatedRoutes(
  activities: RouteClusterActivityInput[],
  options: { sportFilter?: 'all' | 'running' | 'cycling' } = {}
): RepeatedRouteCluster[] {
  const sportFilter = options.sportFilter || 'all';

  const candidates: Array<{ act: RouteClusterActivityInput; sig: GeoSignature }> = [];
  for (const act of activities) {
    if (sportFilter !== 'all' && act.sport !== sportFilter) continue;
    if (!act.date || (Number(act.distanceKm) || 0) < 1.5 || (Number(act.durationSec) || 0) < 180) {
      continue;
    }
    const sig = extractGeoSignature(act.points);
    if (sig) {
      candidates.push({ act, sig });
    }
  }

  // Sort newest first so cluster anchor names reflect recent familiar titles
  candidates.sort((a, b) => new Date(b.act.date).getTime() - new Date(a.act.date).getTime());

  const clusters: Array<{
    anchor: RouteClusterActivityInput;
    anchorSig: GeoSignature;
    members: RouteClusterActivityInput[];
  }> = [];

  for (const cand of candidates) {
    let matched = false;
    for (const cluster of clusters) {
      if (routesMatch(cluster.anchor, cluster.anchorSig, cand.act, cand.sig)) {
        cluster.members.push(cand.act);
        matched = true;
        break;
      }
    }
    if (!matched) {
      clusters.push({
        anchor: cand.act,
        anchorSig: cand.sig,
        members: [cand.act]
      });
    }
  }

  return clusters
    .filter((c) => c.members.length >= 2)
    .map((c, idx) => {
      const chronological = [...c.members].sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
      );

      let fastestSpeedRaw = -Infinity;
      let fastestId = chronological[0].id;

      const rawAttempts = chronological.map((m) => {
        const rawSpeedKmh = m.durationSec > 0 ? (m.distanceKm / m.durationSec) * 3600 : 0;
        const speedKmh = Number(rawSpeedKmh.toFixed(1));
        const paceSecKm =
          m.sport === 'running' && speedKmh > 2 ? Math.round(3600 / speedKmh) : null;
        const { ef, unit } = computeEfficiencyFactor(m);
        if (rawSpeedKmh > fastestSpeedRaw) {
          fastestSpeedRaw = rawSpeedKmh;
          fastestId = m.id;
        }
        return {
          activityId: m.id,
          name: m.name,
          date: m.date,
          distanceKm: Number(m.distanceKm.toFixed(2)),
          durationSec: Math.round(m.durationSec),
          ascentM: Math.round(m.ascentM || 0),
          avgSpeedKmh: speedKmh,
          paceSecKm,
          avgHr: m.avgHr ? Math.round(m.avgHr) : null,
          avgPowerW: m.avgPowerW ? Math.round(m.avgPowerW) : null,
          efficiencyFactor: ef,
          efUnit: unit
        };
      });

      // Compare Efficiency Factor strictly within the dominant/latest unit so W/bpm & m/min/bpm never mix
      const efWithUnit = rawAttempts.filter((a) => a.efficiencyFactor !== null && a.efUnit);
      const unitCounts = new Map<string, number>();
      for (const a of efWithUnit) {
        unitCounts.set(a.efUnit!, (unitCounts.get(a.efUnit!) || 0) + 1);
      }
      let dominantEfUnit: string | null = null;
      let maxUnitCount = 0;
      for (const [unit, cnt] of unitCounts.entries()) {
        if (cnt > maxUnitCount || (cnt === maxUnitCount && efWithUnit[efWithUnit.length - 1]?.efUnit === unit)) {
          maxUnitCount = cnt;
          dominantEfUnit = unit;
        }
      }
      const consistentEfAttempts = dominantEfUnit
        ? efWithUnit.filter((a) => a.efUnit === dominantEfUnit)
        : [];
      let bestEfVal = -Infinity;
      let bestEfId: string | null = null;
      for (const a of consistentEfAttempts) {
        if (a.efficiencyFactor! > bestEfVal) {
          bestEfVal = a.efficiencyFactor!;
          bestEfId = a.activityId;
        }
      }

      const attempts: RouteClusterAttempt[] = rawAttempts.map((a) => ({
        ...a,
        isPr: a.activityId === fastestId,
        isBestEf: bestEfId !== null && a.activityId === bestEfId
      }));

      const prAttempt = attempts.find((a) => a.isPr) || attempts[0];
      const bestEfAttempt = attempts.find((a) => a.isBestEf) || null;
      const first = attempts[0];
      const last = attempts[attempts.length - 1];

      const speedTrendPct =
        first.avgSpeedKmh > 0
          ? Number((((last.avgSpeedKmh - first.avgSpeedKmh) / first.avgSpeedKmh) * 100).toFixed(1))
          : null;

      const efAttempts = consistentEfAttempts;
      const efTrendPct =
        efAttempts.length >= 2 && efAttempts[0].efficiencyFactor! > 0
          ? Number(
              (
                ((efAttempts[efAttempts.length - 1].efficiencyFactor! - efAttempts[0].efficiencyFactor!) /
                  efAttempts[0].efficiencyFactor!) *
                100
              ).toFixed(1)
            )
          : null;

      let trendLabel: 'improving' | 'stable' | 'declining' = 'stable';
      const primaryTrend = efTrendPct !== null ? efTrendPct : speedTrendPct ?? 0;
      if (primaryTrend >= 2.5) trendLabel = 'improving';
      else if (primaryTrend <= -2.5) trendLabel = 'declining';

      const avgDistanceKm = Number(
        (attempts.reduce((s, a) => s + a.distanceKm, 0) / attempts.length).toFixed(1)
      );
      const avgAscentM = Math.round(
        attempts.reduce((s, a) => s + a.ascentM, 0) / attempts.length
      );

      // Pick shortest clean name among members as cluster title
      const cleanName =
        c.anchor.name?.trim() ||
        `${c.anchor.sport === 'running' ? 'Laufrunde' : 'Radrunde'} ${avgDistanceKm} km`;

      return {
        clusterId: `route-${idx + 1}-${c.anchor.id}`,
        label: cleanName,
        sport: c.anchor.sport,
        avgDistanceKm,
        avgAscentM,
        attemptCount: attempts.length,
        latestDate: last.date,
        attempts,
        prAttempt,
        bestEfAttempt,
        speedTrendPct,
        efTrendPct,
        trendLabel
      };
    })
    .sort((a, b) => b.attemptCount - a.attemptCount || b.latestDate.localeCompare(a.latestDate));
}

interface NormalizedProfileSample {
  progressPct: number;
  distKm: number;
  elapsedSec: number;
  speedKmh: number | null;
  hr: number | null;
  power: number | null;
  ele: number | null;
  cadence: number | null;
  gapSpeedKmh: number | null;
}

function buildNormalizedProgressProfile(
  act: RouteClusterActivityInput
): {
  samples: NormalizedProfileSample[];
  maxHr: number | null;
  avgCadence: number | null;
  avgGapPaceSecKm: number | null;
} {
  const rawPts = act.points || [];
  if (rawPts.length < 4) {
    return { samples: [], maxHr: null, avgCadence: null, avgGapPaceSecKm: null };
  }

  const parsed: Array<{
    lat: number;
    lng: number;
    ele: number;
    timeMs: number | null;
    hr: number | null;
    power: number | null;
    cadence: number | null;
  }> = [];

  for (const p of rawPts) {
    const c = extractPointCoords(p);
    if (!c) continue;
    const obj = p as any;
    const rawTime = Array.isArray(p) ? p[3] : obj.time;
    const timeMs =
      rawTime instanceof Date
        ? rawTime.getTime()
        : typeof rawTime === 'number'
        ? rawTime > 1e11
          ? rawTime
          : rawTime > 1e8
          ? rawTime * 1000
          : null
        : typeof rawTime === 'string' && rawTime
        ? new Date(rawTime).getTime()
        : null;
    const ele = Array.isArray(p) ? Number(p[2] ?? 0) : Number(obj.ele ?? 0);
    const hr = !Array.isArray(p) && Number.isFinite(Number(obj.hr)) && Number(obj.hr) > 35 ? Number(obj.hr) : null;
    const power = !Array.isArray(p) && Number.isFinite(Number(obj.power)) && Number(obj.power) >= 0 ? Number(obj.power) : null;
    let cadence = !Array.isArray(p) && Number.isFinite(Number(obj.cadence)) && Number(obj.cadence) > 20 ? Number(obj.cadence) : null;
    if (act.sport === 'running' && cadence !== null && cadence < 120) {
      cadence *= 2;
    }

    parsed.push({
      lat: c.lat,
      lng: c.lng,
      ele: Number.isFinite(ele) ? ele : 0,
      timeMs: timeMs && Number.isFinite(timeMs) ? timeMs : null,
      hr,
      power,
      cadence
    });
  }

  if (parsed.length < 4) {
    return { samples: [], maxHr: null, avgCadence: null, avgGapPaceSecKm: null };
  }

  const medianDt = estimateMedianSamplingIntervalSec(
    parsed.map((p) => ({
      lat: p.lat,
      lng: p.lng,
      ele: p.ele,
      time: p.timeMs ? new Date(p.timeMs) : undefined
    }))
  );

  let cumDistKm = 0;
  let elapsedSec = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadCnt = 0;
  let gapDistWeighted = 0;
  let gapTimeWeighted = 0;

  const trackPoints: Array<{
    distKm: number;
    elapsedSec: number;
    speedKmh: number | null;
    hr: number | null;
    power: number | null;
    ele: number;
    cadence: number | null;
    gapSpeedKmh: number | null;
  }> = [];

  const totalDistFallback = Math.max(0.1, act.distanceKm || 1);
  const totalDurFallback = Math.max(1, act.durationSec || 600);

  for (let i = 0; i < parsed.length; i++) {
    const curr = parsed[i];
    let stepKm = 0;
    let dtSec = 0;

    if (i > 0) {
      const prev = parsed[i - 1];
      stepKm = calculateDistance(prev, curr);
      if (curr.timeMs !== null && prev.timeMs !== null) {
        dtSec = Math.max(0, (curr.timeMs - prev.timeMs) / 1000);
        if (isRecordingPauseGap(dtSec, stepKm, medianDt)) continue;
      } else {
        dtSec = (stepKm / totalDistFallback) * totalDurFallback;
      }
    }

    cumDistKm += stepKm;
    elapsedSec += dtSec;

    const speedKmh = dtSec > 0 && stepKm > 0 ? Math.min(act.sport === 'running' ? 30 : 85, (stepKm / dtSec) * 3600) : null;
    let gapSpeedKmh = speedKmh;
    if (act.sport === 'running' && speedKmh !== null && i > 0 && stepKm >= 0.002) {
      const grade = (curr.ele - parsed[i - 1].ele) / (stepKm * 1000);
      gapSpeedKmh = Math.min(32, speedKmh * minettiGapFactor(grade));
      gapDistWeighted += gapSpeedKmh * dtSec;
      gapTimeWeighted += dtSec;
    }

    if (curr.hr && curr.hr > maxHr) maxHr = curr.hr;
    if (curr.cadence) {
      cadSum += curr.cadence;
      cadCnt++;
    }

    trackPoints.push({
      distKm: cumDistKm,
      elapsedSec,
      speedKmh,
      hr: curr.hr,
      power: curr.power,
      ele: curr.ele,
      cadence: curr.cadence,
      gapSpeedKmh
    });
  }

  const finalDistKm = Math.max(0.01, trackPoints[trackPoints.length - 1]?.distKm || act.distanceKm || 1);
  // Resample into 21 evenly spaced buckets (0%, 5%, ..., 100%)
  const samples: NormalizedProfileSample[] = [];
  for (let step = 0; step <= 20; step++) {
    const pct = step * 5;
    const lowDist = Math.max(0, ((pct - 2.5) / 100) * finalDistKm);
    const highDist = Math.min(finalDistKm, ((pct + 2.5) / 100) * finalDistKm);
    const targetDist = (pct / 100) * finalDistKm;

    // Nearest point for cumulative time & elevation
    let nearest = trackPoints[0];
    let bestDiff = Infinity;
    let speedSum = 0;
    let speedCnt = 0;
    let hrSum = 0;
    let hrCnt = 0;
    let pwrSum = 0;
    let pwrCnt = 0;

    for (const tp of trackPoints) {
      const diff = Math.abs(tp.distKm - targetDist);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearest = tp;
      }
      if (tp.distKm >= lowDist && tp.distKm <= highDist) {
        if (tp.speedKmh !== null && tp.speedKmh > 1) {
          speedSum += tp.speedKmh;
          speedCnt++;
        }
        if (tp.hr !== null) {
          hrSum += tp.hr;
          hrCnt++;
        }
        if (tp.power !== null) {
          pwrSum += tp.power;
          pwrCnt++;
        }
      }
    }

    samples.push({
      progressPct: pct,
      distKm: Number(nearest.distKm.toFixed(2)),
      elapsedSec: Math.round(nearest.elapsedSec),
      speedKmh: speedCnt > 0 ? Number((speedSum / speedCnt).toFixed(1)) : nearest.speedKmh,
      hr: hrCnt > 0 ? Math.round(hrSum / hrCnt) : nearest.hr,
      power: pwrCnt > 0 ? Math.round(pwrSum / pwrCnt) : nearest.power,
      ele: Math.round(nearest.ele),
      cadence: nearest.cadence,
      gapSpeedKmh: nearest.gapSpeedKmh
    });
  }

  const avgGapSpeed = gapTimeWeighted > 0 ? gapDistWeighted / gapTimeWeighted : null;
  const avgGapPaceSecKm =
    act.sport === 'running' && avgGapSpeed && avgGapSpeed > 2 ? Math.round(3600 / avgGapSpeed) : null;

  return {
    samples,
    maxHr: maxHr > 0 ? Math.round(maxHr) : null,
    avgCadence: cadCnt > 0 ? Math.round(cadSum / cadCnt) : null,
    avgGapPaceSecKm
  };
}

/**
 * Performs a direct side-by-side comparison between Activity A and Activity B,
 * including metric deltas and a 0–100% progress-normalized time-delta / HR / pace series.
 */
export function compareTwoActivities(
  actA: RouteClusterActivityInput,
  actB: RouteClusterActivityInput
): ActivityDirectComparison {
  const profileA = buildNormalizedProgressProfile(actA);
  const profileB = buildNormalizedProgressProfile(actB);

  const summarize = (
    act: RouteClusterActivityInput,
    prof: ReturnType<typeof buildNormalizedProgressProfile>
  ): ActivitySummaryMetrics => {
    const avgSpeedKmh =
      act.durationSec > 0 ? Number(((act.distanceKm / act.durationSec) * 3600).toFixed(1)) : 0;
    const avgPaceSecKm =
      act.sport === 'running' && avgSpeedKmh > 2 ? Math.round(3600 / avgSpeedKmh) : null;
    const { ef, unit } = computeEfficiencyFactor(act);
    return {
      id: act.id,
      name: act.name,
      date: act.date,
      sport: act.sport,
      distanceKm: Number(act.distanceKm.toFixed(2)),
      durationSec: Math.round(act.durationSec),
      ascentM: Math.round(act.ascentM || 0),
      avgSpeedKmh,
      avgPaceSecKm,
      avgGapPaceSecKm: prof.avgGapPaceSecKm,
      avgPowerW: act.avgPowerW ? Math.round(act.avgPowerW) : null,
      avgHr: act.avgHr ? Math.round(act.avgHr) : null,
      maxHr: prof.maxHr,
      avgCadence: prof.avgCadence,
      efficiencyFactor: ef,
      efUnit: unit
    };
  };

  const sumA = summarize(actA, profileA);
  const sumB = summarize(actB, profileB);

  const deltas = {
    distanceKm: Number((sumA.distanceKm - sumB.distanceKm).toFixed(2)),
    durationSec: sumA.durationSec - sumB.durationSec,
    ascentM: sumA.ascentM - sumB.ascentM,
    avgSpeedKmh: Number((sumA.avgSpeedKmh - sumB.avgSpeedKmh).toFixed(1)),
    paceSecKm:
      sumA.avgPaceSecKm !== null && sumB.avgPaceSecKm !== null
        ? sumA.avgPaceSecKm - sumB.avgPaceSecKm
        : null,
    avgPowerW:
      sumA.avgPowerW !== null && sumB.avgPowerW !== null
        ? sumA.avgPowerW - sumB.avgPowerW
        : null,
    avgHr:
      sumA.avgHr !== null && sumB.avgHr !== null ? sumA.avgHr - sumB.avgHr : null,
    efficiencyFactor:
      sumA.efficiencyFactor !== null &&
      sumB.efficiencyFactor !== null &&
      sumA.efUnit === sumB.efUnit
        ? Number((sumA.efficiencyFactor - sumB.efficiencyFactor).toFixed(2))
        : null
  };

  const hasPointSeries = profileA.samples.length === 21 && profileB.samples.length === 21;
  const series: ActivityComparisonSeriesPoint[] = hasPointSeries
    ? profileA.samples.map((sA, i) => {
        const sB = profileB.samples[i];
        return {
          progressPct: sA.progressPct,
          distKmA: sA.distKm,
          distKmB: sB.distKm,
          timeDeltaSec: sA.elapsedSec - sB.elapsedSec,
          speedKmhA: sA.speedKmh,
          speedKmhB: sB.speedKmh,
          paceSecKmA:
            actA.sport === 'running' && sA.speedKmh && sA.speedKmh > 2
              ? Math.round(3600 / sA.speedKmh)
              : null,
          paceSecKmB:
            actB.sport === 'running' && sB.speedKmh && sB.speedKmh > 2
              ? Math.round(3600 / sB.speedKmh)
              : null,
          hrA: sA.hr,
          hrB: sB.hr,
          powerA: sA.power,
          powerB: sB.power,
          eleA: sA.ele
        };
      })
    : [];

  let headline = '';
  if (sumA.sport === 'running' && deltas.paceSecKm !== null) {
    const absSec = Math.abs(deltas.paceSecKm);
    const faster = deltas.paceSecKm < 0;
    headline =
      absSec <= 2
        ? `Nahezu identisches Tempo (${formatPaceSeconds(sumA.avgPaceSecKm)} vs. ${formatPaceSeconds(sumB.avgPaceSecKm)} /km)`
        : `Aktivität A war ${absSec} s/km ${faster ? 'schneller' : 'langsamer'} als B${
            deltas.avgHr !== null ? ` bei ${deltas.avgHr > 0 ? `+${deltas.avgHr}` : deltas.avgHr} bpm HF-Differenz` : ''
          }.`;
  } else {
    const faster = deltas.avgSpeedKmh > 0;
    headline =
      Math.abs(deltas.avgSpeedKmh) < 0.3
        ? `Nahezu gleiches Tempo (${sumA.avgSpeedKmh} vs. ${sumB.avgSpeedKmh} km/h)`
        : `Aktivität A war ${Math.abs(deltas.avgSpeedKmh).toFixed(1)} km/h ${faster ? 'schneller' : 'langsamer'} als B${
            deltas.avgPowerW !== null ? ` (${deltas.avgPowerW > 0 ? `+${deltas.avgPowerW}` : deltas.avgPowerW} W)` : ''
          }.`;
  }

  return {
    activityA: sumA,
    activityB: sumB,
    deltas,
    headline,
    series,
    hasPointSeries
  };
}
