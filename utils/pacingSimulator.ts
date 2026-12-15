import { GPXTrack } from '../types';
import {
  airDensityAtElevation,
  calculateDistance,
  computeActiveTrackStats,
  computeDistanceSmoothedElevations,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap,
  resolveSurfaceCrr,
} from './gpxUtils';
import { minettiGapFactor, formatPaceSeconds } from './runningMetricsEngine';

export type PacingStrategyMode = 'even' | 'variable_climb' | 'negative_split';

export interface PacingSimulationOptions {
  ftpWatts: number;
  cpWatts?: number;
  wPrimeKj?: number;
  riderWeightKg: number;
  bikeWeightKg: number;
  strategy: PacingStrategyMode;
  targetIfPct: number; // e.g., 75 means 0.75 IF
  windSpeedKmh: number; // positive = headwind, negative = tailwind
  cda: number; // e.g., 0.30 (aero), 0.33 (hoods), 0.38 (upright)
  crr: number; // e.g., 0.0040 (road), 0.0065 (gravel), 0.0095 (mtb)
  segmentLengthKm?: number;
}

export interface JeukendrupFuelingPlan {
  carbsPerHour: number;
  totalCarbsGrams: number;
  cueIntervalSec: number;
  cueGrams: number;
  cueWaterMl: number;
  transportNote: string;
}

/**
 * Duration- and intensity-gated carbohydrate fueling model following Jeukendrup (2014):
 * - < 45 min: 0 g/h (hydration only)
 * - 45–75 min: 30 g/h only at high intensity (IF >= 0.85), else 0 g/h
 * - 75–150 min: 30–60 g/h (single-source glucose, capped 55 g/h for running)
 * - >= 150 min: 60–90 g/h cycling (multiple-transportable 2:1) / 50–75 g/h running
 */
export function computeJeukendrupFueling(
  durationSec: number,
  targetIf: number,
  sport: 'cycling' | 'running' = 'cycling'
): JeukendrupFuelingPlan {
  const safeSec = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const safeIf = Math.max(0.4, Math.min(1.25, Number.isFinite(targetIf) ? targetIf : 0.75));
  const intensityFrac = Math.max(0, Math.min(1, (safeIf - 0.65) / 0.30));

  if (safeSec < 2700) {
    return {
      carbsPerHour: 0,
      totalCarbsGrams: 0,
      cueIntervalSec: 0,
      cueGrams: 0,
      cueWaterMl: 0,
      transportNote: 'Nur Flüssigkeit / Elektrolyte (< 45 min)',
    };
  }

  let carbsPerHour = 0;
  let transportNote = 'Single-Source (Glukose / Maltodextrin)';

  if (safeSec < 4500) {
    carbsPerHour = safeIf >= 0.85 ? 30 : 0;
    transportNote =
      carbsPerHour > 0
        ? 'Kurze hohe Intensität (30 g/h / Carb-Spülung)'
        : 'Lockere 45–75 min Einheit (Flüssigkeit ausreichend)';
  } else if (safeSec < 9000) {
    const maxMid = sport === 'running' ? 55 : 60;
    carbsPerHour = Math.round((30 + (maxMid - 30) * intensityFrac) / 5) * 5;
    transportNote = 'Single-Source (30–60 g/h)';
  } else {
    const minLong = sport === 'running' ? 50 : 60;
    const maxLong = sport === 'running' ? 75 : 90;
    carbsPerHour = Math.round((minLong + (maxLong - minLong) * intensityFrac) / 5) * 5;
    transportNote =
      sport === 'running'
        ? 'Multi-Transporter 2:1 (50–75 g/h Lauf-GI-Limit)'
        : 'Multi-Transporter 2:1 Glukose:Fruktose (60–90 g/h)';
  }

  const totalCarbsGrams = Math.round((safeSec / 3600) * carbsPerHour);
  const cueIntervalSec = carbsPerHour > 0 ? (sport === 'running' ? 1800 : 1500) : 0;
  const cueGrams =
    carbsPerHour > 0
      ? Math.max(15, Math.round((carbsPerHour * (cueIntervalSec / 3600)) / 5) * 5)
      : 0;
  const cueWaterMl = sport === 'running' ? 150 : 200;

  return {
    carbsPerHour,
    totalCarbsGrams,
    cueIntervalSec,
    cueGrams,
    cueWaterMl,
    transportNote,
  };
}

export interface PacingSegmentSplit {
  segmentIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  startEleM: number;
  endEleM: number;
  ascentM: number;
  descentM: number;
  avgGradePct: number;
  terrainType: 'climb' | 'flat' | 'descent';
  targetPowerW: number;
  targetWkg: number;
  targetPctFtp: number;
  simulatedSpeedKmh: number;
  segmentTimeSec: number;
  cumulativeTimeSec: number;
  actualCumulativeTimeSec: number | null;
  timeDeltaSec: number | null; // negative = faster than actual
  endWbalPct: number;
  nutritionCue: string | null;
  lat: number;
  lng: number;
}

export interface PacingSimulationResult {
  totalDistanceKm: number;
  simulatedTotalTimeSec: number;
  actualTotalTimeSec: number | null;
  totalTimeSavedSec: number | null;
  avgTargetPowerW: number;
  normalizedTargetPowerW: number;
  targetIf: number;
  estimatedTss: number;
  estimatedWorkKj: number;
  estimatedCarbsGrams: number;
  minWbalPct: number;
  splits: PacingSegmentSplit[];
}

/**
 * Solves for steady-state velocity v (m/s) given mechanical power P (Watts),
 * road gradient, mass, rolling resistance, aero drag, headwind, and elevation-adjusted
 * barometric air density using binary search iteration.
 */
function solveVelocityMs(
  wheelPowerW: number,
  grade: number,
  totalMassKg: number,
  cda: number,
  crr: number,
  headwindMs: number,
  elevationM = 0
): number {
  const g = 9.81;
  const rho = airDensityAtElevation(elevationM);
  const fGravity = totalMassKg * g * Math.sin(Math.atan(grade));
  const fRoll = totalMassKg * g * crr * Math.cos(Math.atan(grade));

  let low = 1.2; // 4.3 km/h min climbing speed
  let high = 23.5; // 84.6 km/h max descent speed

  for (let iter = 0; iter < 22; iter++) {
    const mid = 0.5 * (low + high);
    const vAir = mid + headwindMs;
    const fAero = 0.5 * rho * cda * vAir * Math.abs(vAir);
    const requiredWheelPower = (fGravity + fRoll + fAero) * mid;

    if (requiredWheelPower < wheelPowerW) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return 0.5 * (low + high);
}

/**
 * BestBikeSplit-inspired route pacing & target-time physics simulator.
 */
export function runPacingSimulation(
  track: GPXTrack,
  options: PacingSimulationOptions
): PacingSimulationResult {
  const points = track.points || [];
  const ftp = Math.max(80, options.ftpWatts || 250);
  const riderWeight = Math.max(35, options.riderWeightKg || 75);
  const bikeWeight = Math.max(0, options.bikeWeightKg ?? 8.5);
  const totalMassKg = riderWeight + bikeWeight;
  const baseTargetPower = ftp * (Math.max(40, Math.min(115, options.targetIfPct)) / 100);
  const headwindMs = (options.windSpeedKmh || 0) / 3.6;
  const cda = Math.max(0.18, Math.min(0.65, options.cda || 0.32));
  const crr = Math.max(0.002, Math.min(0.02, options.crr || 0.0045));

  const totalTrackKm = Math.max(0.1, track.distance || 1);
  const segLenKm =
    options.segmentLengthKm ||
    (totalTrackKm <= 25 ? 1 : totalTrackKm <= 80 ? 2.5 : totalTrackKm <= 160 ? 5 : 10);

  if (points.length < 2) {
    return {
      totalDistanceKm: 0,
      simulatedTotalTimeSec: 0,
      actualTotalTimeSec: null,
      totalTimeSavedSec: null,
      avgTargetPowerW: Math.round(baseTargetPower),
      normalizedTargetPowerW: Math.round(baseTargetPower),
      targetIf: Number((baseTargetPower / ftp).toFixed(2)),
      estimatedTss: 0,
      estimatedWorkKj: 0,
      estimatedCarbsGrams: 0,
      minWbalPct: 100,
      splits: []
    };
  }

  const cpWatts =
    typeof options.cpWatts === 'number' && Number.isFinite(options.cpWatts) && options.cpWatts > 50
      ? Math.max(70, Math.round(options.cpWatts))
      : Math.round(ftp * 0.96);
  const wPrimeKj =
    typeof options.wPrimeKj === 'number' && Number.isFinite(options.wPrimeKj)
      ? Math.max(5, Math.min(45, options.wPrimeKj))
      : 20;
  const wPrimeJ = wPrimeKj * 1000;
  let currentWbalJ = wPrimeJ;
  let minWbalPct = 100;

  // Precompute cumulative distance & spike-clamped distance-smoothed elevations
  const cumDistM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const stepKm = calculateDistance(points[i - 1], points[i]);
    cumDistM[i] = cumDistM[i - 1] + (Number.isFinite(stepKm) && stepKm > 0 ? stepKm * 1000 : 0);
  }
  const smoothedEle = computeDistanceSmoothedElevations(points, cumDistM, 60);
  const DEADBAND_M = 1.5;

  const firstTimeMs =
    points[0].time instanceof Date
      ? points[0].time.getTime()
      : points[0].time
      ? new Date(points[0].time).getTime()
      : null;
  const lastPt = points[points.length - 1];
  const lastTimeMs =
    lastPt.time instanceof Date
      ? lastPt.time.getTime()
      : lastPt.time
      ? new Date(lastPt.time).getTime()
      : null;
  const hasRealTimestamps =
    firstTimeMs !== null &&
    lastTimeMs !== null &&
    Number.isFinite(firstTimeMs) &&
    Number.isFinite(lastTimeMs) &&
    lastTimeMs > firstTimeMs + 60000;

  const medianDtSec = estimateMedianSamplingIntervalSec(points);
  const splits: PacingSegmentSplit[] = [];
  let segStartKm = 0;
  let segStartEle = smoothedEle[0];
  let deadbandRefEle = smoothedEle[0];
  let segAscent = 0;
  let segDescent = 0;
  let cumDistKm = 0;
  let actualActiveSec = 0;
  let cumulativeSimSec = 0;
  let totalWorkJoules = 0;
  let sumFourthPowerSec = 0;
  let microBuffer: Array<{ distKm: number; grade: number; eleM: number; surface?: string }> = [];
  let microDistKm = 0;
  let microStartEle = smoothedEle[0];
  let microSurface: string | undefined = points[0].surface;

  const flushSplit = (endEle: number, endLat: number, endLng: number) => {
    const currentSegKm = cumDistKm - segStartKm;
    if (currentSegKm <= 0.05) return;
    if (microDistKm > 0) {
      const mGrade = Math.max(-0.28, Math.min(0.28, (endEle - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({
        distKm: microDistKm,
        grade: mGrade,
        eleM: 0.5 * (microStartEle + endEle),
        surface: microSurface,
      });
      microDistKm = 0;
      microStartEle = endEle;
      microSurface = undefined;
    }

    const avgGrade = (endEle - segStartEle) / (currentSegKm * 1000);
    const avgGradePct = Number((avgGrade * 100).toFixed(1));
    const progressRatio = cumDistKm / Math.max(0.1, totalTrackKm);

    let terrainType: PacingSegmentSplit['terrainType'] = 'flat';
    if (avgGradePct >= 2.2) terrainType = 'climb';
    else if (avgGradePct <= -2.0) terrainType = 'descent';

    const chooseMultiplier = (gPct: number): number => {
      if (options.strategy === 'variable_climb') {
        if (gPct >= 7) return 1.13;
        if (gPct >= 4) return 1.09;
        if (gPct >= 2) return 1.05;
        if (gPct <= -4.5) return 0.25;
        if (gPct <= -2) return 0.62;
        return 0.96;
      }
      if (options.strategy === 'negative_split') {
        const ramp = 0.94 + 0.12 * progressRatio;
        if (gPct <= -4.5) return 0.3;
        if (gPct <= -2) return 0.68 * ramp;
        return ramp * (gPct >= 2.2 ? 1.04 : 1.0);
      }
      if (gPct <= -4.5) return 0.3;
      if (gPct <= -2) return 0.72;
      return 1.0;
    };

    const bins =
      microBuffer.length > 0
        ? microBuffer
        : [{ distKm: currentSegKm, grade: avgGrade, eleM: 0.5 * (segStartEle + endEle), surface: undefined }];
    let segSimSec = 0;
    let segWorkJ = 0;
    let segFourthSec = 0;

    for (const mb of bins) {
      const mbGradePct = mb.grade * 100;
      let pW = Math.round(baseTargetPower * chooseMultiplier(mbGradePct));
      if (pW > cpWatts) {
        const maxSustainableOverCp = Math.max(cpWatts, cpWatts + (currentWbalJ * 0.65) / 300);
        pW = Math.round(Math.min(pW, maxSustainableOverCp));
      }
      const binCrr = mb.surface ? resolveSurfaceCrr(mb.surface, crr) : crr;
      const vMs = solveVelocityMs(pW * 0.972, mb.grade, totalMassKg, cda, binCrr, headwindMs, mb.eleM);
      const mbSec = Math.max(1, (mb.distKm * 1000) / vMs);
      segSimSec += mbSec;
      segWorkJ += pW * mbSec;
      segFourthSec += Math.pow(pW, 4) * mbSec;
      if (pW > cpWatts) {
        currentWbalJ = Math.max(0, currentWbalJ - (pW - cpWatts) * mbSec);
      } else {
        const tauW = 546 * Math.exp(-0.01 * Math.max(0, cpWatts - pW)) + 316;
        currentWbalJ = wPrimeJ - (wPrimeJ - currentWbalJ) * Math.exp(-mbSec / tauW);
      }
    }

    const segmentTimeSec = Math.max(1, Math.round(segSimSec));
    const targetPowerW = Math.round(segWorkJ / Math.max(1, segSimSec));
    const simulatedSpeedKmh = Number((((currentSegKm * 1000) / segmentTimeSec) * 3.6).toFixed(1));
    cumulativeSimSec += segmentTimeSec;

    const endWbalPct = Math.max(0, Math.min(100, Math.round((currentWbalJ / wPrimeJ) * 100)));
    if (endWbalPct < minWbalPct) minWbalPct = endWbalPct;

    totalWorkJoules += segWorkJ;
    sumFourthPowerSec += segFourthSec;

    const actualCumulativeTimeSec = hasRealTimestamps ? Math.round(actualActiveSec) : null;
    const timeDeltaSec =
      actualCumulativeTimeSec !== null ? cumulativeSimSec - actualCumulativeTimeSec : null;

    splits.push({
      segmentIndex: splits.length + 1,
      startKm: Number(segStartKm.toFixed(1)),
      endKm: Number(cumDistKm.toFixed(1)),
      distanceKm: Number(currentSegKm.toFixed(2)),
      startEleM: Math.round(segStartEle),
      endEleM: Math.round(endEle),
      ascentM: Math.round(segAscent),
      descentM: Math.round(segDescent),
      avgGradePct,
      terrainType,
      targetPowerW,
      targetWkg: Number((targetPowerW / riderWeight).toFixed(2)),
      targetPctFtp: Math.round((targetPowerW / ftp) * 100),
      simulatedSpeedKmh,
      segmentTimeSec,
      cumulativeTimeSec: cumulativeSimSec,
      actualCumulativeTimeSec,
      timeDeltaSec,
      endWbalPct,
      nutritionCue: null,
      lat: endLat,
      lng: endLng,
    });

    segStartKm = cumDistKm;
    segStartEle = endEle;
    segAscent = 0;
    segDescent = 0;
    microBuffer = [];
  };

  let lastValidPt = points[0];
  let lastValidEle = smoothedEle[0];
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const dKm = calculateDistance(p1, p2);
    if (!Number.isFinite(dKm) || dKm <= 0) continue;

    if (hasRealTimestamps && p1.time && p2.time) {
      const t2 = p2.time instanceof Date ? p2.time.getTime() : new Date(p2.time).getTime();
      const t1 = p1.time instanceof Date ? p1.time.getTime() : new Date(p1.time).getTime();
      const dt = (t2 - t1) / 1000;
      if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianDtSec)) {
        actualActiveSec += dt;
      }
    }

    cumDistKm += dKm;
    microDistKm += dKm;
    lastValidPt = p2;
    const ele2 = smoothedEle[i];
    lastValidEle = ele2;
    if (p2.surface) microSurface = p2.surface;

    const deadbandDiff = ele2 - deadbandRefEle;
    if (deadbandDiff >= DEADBAND_M) {
      segAscent += deadbandDiff;
      deadbandRefEle = ele2;
    } else if (deadbandDiff <= -DEADBAND_M) {
      segDescent += Math.abs(deadbandDiff);
      deadbandRefEle = ele2;
    }

    if (microDistKm >= 0.25) {
      const mGrade = Math.max(-0.28, Math.min(0.28, (ele2 - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({
        distKm: microDistKm,
        grade: mGrade,
        eleM: 0.5 * (microStartEle + ele2),
        surface: microSurface,
      });
      microDistKm = 0;
      microStartEle = ele2;
      microSurface = p2.surface;
    }

    if (cumDistKm - segStartKm >= segLenKm) {
      flushSplit(ele2, p2.lat, p2.lng);
    }
  }

  // Flush final partial split even if track ended with stationary duplicate GPS points
  flushSplit(lastValidEle, lastValidPt.lat, lastValidPt.lng);

  const avgTargetPowerW =
    cumulativeSimSec > 0 ? Math.round(totalWorkJoules / cumulativeSimSec) : Math.round(baseTargetPower);
  const normalizedTargetPowerW =
    cumulativeSimSec > 0
      ? Math.max(avgTargetPowerW, Math.round(Math.pow(sumFourthPowerSec / cumulativeSimSec, 0.25)))
      : avgTargetPowerW;
  const targetIf = Number((normalizedTargetPowerW / ftp).toFixed(2));
  const estimatedTss = Math.round(((cumulativeSimSec * normalizedTargetPowerW * targetIf) / (ftp * 3600)) * 100);
  const estimatedWorkKj = Math.round(totalWorkJoules / 1000);

  const fueling = computeJeukendrupFueling(cumulativeSimSec, targetIf, 'cycling');
  const estimatedCarbsGrams = fueling.totalCarbsGrams;
  if (fueling.cueIntervalSec > 0 && fueling.cueGrams > 0) {
    let lastCueSec = 0;
    for (const sp of splits) {
      if (sp.cumulativeTimeSec - lastCueSec >= fueling.cueIntervalSec) {
        sp.nutritionCue = `${fueling.cueGrams}g KH (Gel / Drink) + ${fueling.cueWaterMl}ml Wasser`;
        lastCueSec = sp.cumulativeTimeSec;
      }
    }
  }

  const activeStats = hasRealTimestamps ? computeActiveTrackStats(points) : null;
  const actualTotalTimeSec =
    activeStats && activeStats.activeDurationSeconds > 0
      ? Math.round(activeStats.activeDurationSeconds)
      : hasRealTimestamps && firstTimeMs !== null && lastTimeMs !== null
      ? Math.round((lastTimeMs - firstTimeMs) / 1000)
      : track.duration && track.duration > 60
      ? Math.round(track.duration)
      : null;

  const totalTimeSavedSec =
    actualTotalTimeSec !== null ? actualTotalTimeSec - cumulativeSimSec : null;

  return {
    totalDistanceKm: Number(cumDistKm.toFixed(1)),
    simulatedTotalTimeSec: cumulativeSimSec,
    actualTotalTimeSec,
    totalTimeSavedSec,
    avgTargetPowerW,
    normalizedTargetPowerW,
    targetIf,
    estimatedTss,
    estimatedWorkKj,
    estimatedCarbsGrams,
    minWbalPct,
    splits
  };
}

export interface RunningPacingSimulationOptions {
  criticalPaceSecKm: number; // e.g., 270 = 4:30 min/km
  dPrimeMeters?: number; // default 200m
  strategy: PacingStrategyMode;
  targetEffortPct: number; // e.g., 88 means 88% of Critical Speed
  subType?: 'road' | 'trail';
  segmentLengthKm?: number;
}

export interface RunningPacingSegmentSplit {
  segmentIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  startEleM: number;
  endEleM: number;
  ascentM: number;
  descentM: number;
  avgGradePct: number;
  terrainType: 'climb' | 'flat' | 'descent';
  targetGapPaceFormatted: string;
  targetFlatPaceFormatted: string;
  targetEffortPctCs: number;
  simulatedSpeedKmh: number;
  segmentTimeSec: number;
  cumulativeTimeSec: number;
  actualCumulativeTimeSec: number | null;
  timeDeltaSec: number | null;
  endDbalPct: number;
  nutritionCue: string | null;
  lat: number;
  lng: number;
}

export interface RunningPacingSimulationResult {
  totalDistanceKm: number;
  simulatedTotalTimeSec: number;
  actualTotalTimeSec: number | null;
  totalTimeSavedSec: number | null;
  avgTargetPaceFormatted: string;
  avgGapPaceFormatted: string;
  targetIf: number;
  estimatedRtss: number;
  estimatedCarbsGrams: number;
  minDbalPct: number;
  splits: RunningPacingSegmentSplit[];
}

export function runRunningPacingSimulation(
  track: GPXTrack,
  options: RunningPacingSimulationOptions
): RunningPacingSimulationResult {
  const points = track.points || [];
  const csPaceSec = Math.max(150, Math.min(600, options.criticalPaceSecKm || 270));
  const csMs = 1000 / csPaceSec;
  const dPrimeM = Math.max(60, Math.min(600, options.dPrimeMeters || 200));
  const targetRatio = Math.max(0.6, Math.min(1.12, (options.targetEffortPct || 88) / 100));
  const baseTargetGapMs = csMs * targetRatio;
  const trailPenalty = options.subType === 'trail' ? 0.90 : 1.0;

  const totalTrackKm = Math.max(0.1, track.distance || 1);
  const segLenKm =
    options.segmentLengthKm ||
    (totalTrackKm <= 15 ? 1 : totalTrackKm <= 45 ? 2.5 : 5);

  if (points.length < 2) {
    return {
      totalDistanceKm: 0,
      simulatedTotalTimeSec: 0,
      actualTotalTimeSec: null,
      totalTimeSavedSec: null,
      avgTargetPaceFormatted: formatPaceSeconds(1000 / baseTargetGapMs),
      avgGapPaceFormatted: formatPaceSeconds(1000 / baseTargetGapMs),
      targetIf: Number(targetRatio.toFixed(2)),
      estimatedRtss: 0,
      estimatedCarbsGrams: 0,
      minDbalPct: 100,
      splits: [],
    };
  }

  let currentDbalM = dPrimeM;
  let minDbalPct = 100;

  // Precompute cumulative distance & spike-clamped distance-smoothed elevations
  const cumDistM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const stepKm = calculateDistance(points[i - 1], points[i]);
    cumDistM[i] = cumDistM[i - 1] + (Number.isFinite(stepKm) && stepKm > 0 ? stepKm * 1000 : 0);
  }
  const smoothedEle = computeDistanceSmoothedElevations(points, cumDistM, 60);
  const DEADBAND_M = 1.5;

  const firstTimeMs =
    points[0].time instanceof Date
      ? points[0].time.getTime()
      : points[0].time
      ? new Date(points[0].time).getTime()
      : null;
  const lastPt = points[points.length - 1];
  const lastTimeMs =
    lastPt.time instanceof Date
      ? lastPt.time.getTime()
      : lastPt.time
      ? new Date(lastPt.time).getTime()
      : null;
  const hasRealTimestamps =
    firstTimeMs !== null &&
    lastTimeMs !== null &&
    Number.isFinite(firstTimeMs) &&
    Number.isFinite(lastTimeMs) &&
    lastTimeMs > firstTimeMs + 60000;

  const medianDtSec = estimateMedianSamplingIntervalSec(points);
  const splits: RunningPacingSegmentSplit[] = [];
  let segStartKm = 0;
  let segStartEle = smoothedEle[0];
  let deadbandRefEle = smoothedEle[0];
  let segAscent = 0;
  let segDescent = 0;
  let cumDistKm = 0;
  let actualActiveSec = 0;
  let cumulativeSimSec = 0;
  let gapEquivDistM = 0;
  let sumFourthMsSec = 0;
  let microBuffer: Array<{ distKm: number; grade: number }> = [];
  let microDistKm = 0;
  let microStartEle = smoothedEle[0];

  const flushRunSplit = (endEle: number, endLat: number, endLng: number) => {
    const currentSegKm = cumDistKm - segStartKm;
    if (currentSegKm <= 0.05) return;
    if (microDistKm > 0) {
      const mGrade = Math.max(-0.30, Math.min(0.30, (endEle - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = endEle;
    }

    const avgGrade = (endEle - segStartEle) / (currentSegKm * 1000);
    const avgGradePct = Number((avgGrade * 100).toFixed(1));
    const progressRatio = cumDistKm / Math.max(0.1, totalTrackKm);

    let terrainType: RunningPacingSegmentSplit['terrainType'] = 'flat';
    if (avgGradePct >= 2.2) terrainType = 'climb';
    else if (avgGradePct <= -2.0) terrainType = 'descent';

    const chooseEffortMult = (gPct: number): number => {
      if (options.strategy === 'variable_climb') {
        if (gPct >= 7) return 1.08;
        if (gPct >= 3) return 1.04;
        if (gPct <= -4) return 0.88;
        if (gPct <= -2) return 0.94;
        return 1.0;
      }
      if (options.strategy === 'negative_split') {
        const ramp = 0.95 + 0.10 * progressRatio;
        return ramp * (gPct >= 2.2 ? 1.02 : 1.0);
      }
      return 1.0;
    };

    const bins = microBuffer.length > 0 ? microBuffer : [{ distKm: currentSegKm, grade: avgGrade }];
    let segSimSec = 0;
    let segGapEquivM = 0;
    let segGapMsSum = 0;

    for (const mb of bins) {
      let targetGapMs = baseTargetGapMs * chooseEffortMult(mb.grade * 100);
      if (targetGapMs > csMs) {
        const maxSustainableMs = csMs + (currentDbalM * 0.65) / 240;
        targetGapMs = Math.min(targetGapMs, maxSustainableMs);
      }
      const gFactor = minettiGapFactor(mb.grade);
      const actualSpeedMs = Math.max(0.85, (targetGapMs / gFactor) * trailPenalty);
      const mbSec = Math.max(1, (mb.distKm * 1000) / actualSpeedMs);
      const effectiveGapMs = actualSpeedMs * gFactor;

      segSimSec += mbSec;
      segGapEquivM += mb.distKm * 1000 * gFactor;
      segGapMsSum += effectiveGapMs * mbSec;
      sumFourthMsSec += Math.pow(effectiveGapMs, 4) * mbSec;

      if (effectiveGapMs > csMs) {
        currentDbalM = Math.max(0, currentDbalM - (effectiveGapMs - csMs) * mbSec);
      } else {
        const dV = Math.max(0, csMs - effectiveGapMs);
        const tauD = 546 * Math.exp(-0.45 * dV) + 316;
        currentDbalM = dPrimeM - (dPrimeM - currentDbalM) * Math.exp(-mbSec / tauD);
      }
    }

    const segmentTimeSec = Math.max(1, Math.round(segSimSec));
    cumulativeSimSec += segmentTimeSec;
    gapEquivDistM += segGapEquivM;
    const avgSegActualMs = (currentSegKm * 1000) / segmentTimeSec;
    const avgSegGapMs = segGapMsSum / Math.max(1, segSimSec);
    const simulatedSpeedKmh = Number((avgSegActualMs * 3.6).toFixed(1));

    const endDbalPct = Math.max(0, Math.min(100, Math.round((currentDbalM / dPrimeM) * 100)));
    if (endDbalPct < minDbalPct) minDbalPct = endDbalPct;

    const actualCumulativeTimeSec = hasRealTimestamps ? Math.round(actualActiveSec) : null;
    const timeDeltaSec =
      actualCumulativeTimeSec !== null ? cumulativeSimSec - actualCumulativeTimeSec : null;

    splits.push({
      segmentIndex: splits.length + 1,
      startKm: Number(segStartKm.toFixed(1)),
      endKm: Number(cumDistKm.toFixed(1)),
      distanceKm: Number(currentSegKm.toFixed(2)),
      startEleM: Math.round(segStartEle),
      endEleM: Math.round(endEle),
      ascentM: Math.round(segAscent),
      descentM: Math.round(segDescent),
      avgGradePct,
      terrainType,
      targetGapPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgSegGapMs)),
      targetFlatPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgSegActualMs)),
      targetEffortPctCs: Math.round((avgSegGapMs / csMs) * 100),
      simulatedSpeedKmh,
      segmentTimeSec,
      cumulativeTimeSec: cumulativeSimSec,
      actualCumulativeTimeSec,
      timeDeltaSec,
      endDbalPct,
      nutritionCue: null,
      lat: endLat,
      lng: endLng,
    });

    segStartKm = cumDistKm;
    segStartEle = endEle;
    segAscent = 0;
    segDescent = 0;
    microBuffer = [];
  };

  let lastValidPt = points[0];
  let lastValidEle = smoothedEle[0];
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const dKm = calculateDistance(p1, p2);
    if (!Number.isFinite(dKm) || dKm <= 0) continue;

    if (hasRealTimestamps && p1.time && p2.time) {
      const t2 = p2.time instanceof Date ? p2.time.getTime() : new Date(p2.time).getTime();
      const t1 = p1.time instanceof Date ? p1.time.getTime() : new Date(p1.time).getTime();
      const dt = (t2 - t1) / 1000;
      if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianDtSec)) {
        actualActiveSec += dt;
      }
    }

    cumDistKm += dKm;
    microDistKm += dKm;
    lastValidPt = p2;
    const ele2 = smoothedEle[i];
    lastValidEle = ele2;

    const deadbandDiff = ele2 - deadbandRefEle;
    if (deadbandDiff >= DEADBAND_M) {
      segAscent += deadbandDiff;
      deadbandRefEle = ele2;
    } else if (deadbandDiff <= -DEADBAND_M) {
      segDescent += Math.abs(deadbandDiff);
      deadbandRefEle = ele2;
    }

    if (microDistKm >= 0.25) {
      const mGrade = Math.max(-0.30, Math.min(0.30, (ele2 - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = ele2;
    }

    if (cumDistKm - segStartKm >= segLenKm) {
      flushRunSplit(ele2, p2.lat, p2.lng);
    }
  }

  flushRunSplit(lastValidEle, lastValidPt.lat, lastValidPt.lng);

  const avgFlatMs = cumulativeSimSec > 0 ? (cumDistKm * 1000) / cumulativeSimSec : baseTargetGapMs;
  const avgGapMs = cumulativeSimSec > 0 ? gapEquivDistM / cumulativeSimSec : baseTargetGapMs;
  const ngpMs = cumulativeSimSec > 0 ? Math.pow(sumFourthMsSec / cumulativeSimSec, 0.25) : avgGapMs;
  const targetIf = Number((ngpMs / csMs).toFixed(2));
  const estimatedRtss = Math.round(((cumulativeSimSec * ngpMs * targetIf) / (csMs * 3600)) * 100);

  const fueling = computeJeukendrupFueling(cumulativeSimSec, targetIf, 'running');
  const estimatedCarbsGrams = fueling.totalCarbsGrams;
  if (fueling.cueIntervalSec > 0 && fueling.cueGrams > 0) {
    let lastCueSec = 0;
    for (const sp of splits) {
      if (sp.cumulativeTimeSec - lastCueSec >= fueling.cueIntervalSec) {
        sp.nutritionCue = `${fueling.cueGrams}g Gel / KH + ${fueling.cueWaterMl}ml Wasser`;
        lastCueSec = sp.cumulativeTimeSec;
      }
    }
  }

  const activeStats = hasRealTimestamps ? computeActiveTrackStats(points) : null;
  const actualTotalTimeSec =
    activeStats && activeStats.activeDurationSeconds > 0
      ? Math.round(activeStats.activeDurationSeconds)
      : hasRealTimestamps && firstTimeMs !== null && lastTimeMs !== null
      ? Math.round((lastTimeMs - firstTimeMs) / 1000)
      : track.duration && track.duration > 60
      ? Math.round(track.duration)
      : null;

  return {
    totalDistanceKm: Number(cumDistKm.toFixed(1)),
    simulatedTotalTimeSec: cumulativeSimSec,
    actualTotalTimeSec,
    totalTimeSavedSec: actualTotalTimeSec !== null ? actualTotalTimeSec - cumulativeSimSec : null,
    avgTargetPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgFlatMs)),
    avgGapPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgGapMs)),
    targetIf,
    estimatedRtss,
    estimatedCarbsGrams,
    minDbalPct,
    splits,
  };
}

