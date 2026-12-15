import { GPXTrack, GPXPoint, TextMarker } from '../types';
import {
  calculateDistance,
  findClimbs,
  getActiveClimbCriteria,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap,
  computeActiveTrackStats,
  detectTrackPauses
} from './gpxUtils';
import { minettiGapFactor, formatPaceSeconds } from './runningMetricsEngine';
import { checkHasRealElevation } from './trackTelemetryCapabilities';

export interface IntensiveClimb {
  index: number;
  startIndex: number;
  endIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  ascentMeters: number;
  startElevationM: number;
  endElevationM: number;
  avgGradePercent: number;
  maxGradePercent: number;
  estimatedTimeSeconds: number;
  estimatedPowerWatts?: number;
  categoryLabel: string;
  categoryColor: string;
  hexColor: string;
  categoryDescription: string;
  vam: number; // Vertical Ascent in m/h
  startPoint: { lat: number; lng: number };
  peakPoint: { lat: number; lng: number };
  points: GPXPoint[];
}

export function getClimbHexColor(categoryLabel: string): string {
  if (!categoryLabel) return '#10b981';
  if (categoryLabel.includes('HC')) return '#9333ea'; // Purple / HC
  if (categoryLabel.includes('Kategorie 1') || categoryLabel.includes('Kat 1')) return '#e11d48'; // Rose
  if (categoryLabel.includes('Kategorie 2') || categoryLabel.includes('Kat 2')) return '#f97316'; // Orange
  if (categoryLabel.includes('Kategorie 3') || categoryLabel.includes('Kat 3')) return '#f59e0b'; // Amber
  if (categoryLabel.includes('Kategorie 4') || categoryLabel.includes('Kat 4')) return '#3b82f6'; // Blue
  return '#10b981'; // Emerald
}

export interface IntensiveAnalysisOptions {
  date?: string;
  activityType?: 'cycling' | 'running';
  subType?: 'road' | 'gravel' | 'mtb' | 'trail' | 'track';
  fitnessLevel?: 'beginner' | 'moderate' | 'advanced' | 'elite';
  userWeightKg?: number;
  equipmentWeightKg?: number;
  targetFtp?: number;
  targetPaceMinPerKm?: number;
  temperatureC?: number;
  headwindKmh?: number;
}

export interface IntensiveAnalysisResult {
  trackId: string;
  trackName: string;
  totalDistanceKm: number;
  totalAscentMeters: number;
  totalDescentMeters: number;
  minElevation: number;
  maxElevation: number;
  maxGradePercent: number;
  avgGradePercent: number;
  activityType: 'cycling' | 'running';
  subType: string;
  
  // Physical & Performance Estimates
  estimatedMovingTimeSeconds: number;
  estimatedElapsedTimeSeconds: number;
  estimatedAverageSpeedKmh: number;
  estimatedNormalizedPowerWatts?: number;
  estimatedAveragePowerWatts?: number;
  estimatedAverageHeartRateBpm: number;
  
  // Energy & Nutrition
  totalCaloriesKcal: number;
  carbsBurnedGrams: number;
  fatBurnedGrams: number;
  hourlyCarbIntakeRecommendedGrams: number;
  totalFluidRecommendedLiters: number;
  sodiumRecommendedMg: number;

  // Grade & Terrain Distribution
  flatDistanceKm: number;
  climbingDistanceKm: number;
  steepClimbDistanceKm: number;
  descentDistanceKm: number;
  difficultyScore: number; // 1 - 10

  // Climbs & Categorized Ascents
  climbs: IntensiveClimb[];
  totalClimbAscentMeters: number;
  totalClimbDistanceKm: number;
  
  // Tactical recommendations & insights
  tacticalTips: {
    category: 'pacing' | 'nutrition' | 'gear' | 'safety' | 'climbing';
    title: string;
    description: string;
    urgency: 'info' | 'warning' | 'critical';
  }[];

  // Splits / Mile markers
  splits: {
    kmMarker: number;
    splitDistanceKm: number;
    splitAscentMeters: number;
    splitAvgGradePercent: number;
    estimatedSplitTimeSeconds: number;
    cumulativeTimeSeconds: number;
    terrainType: string;
  }[];

  // Potential Road/Event Closures or Caution Zones
  cautionZones: {
    kmStart: number;
    kmEnd: number;
    reason: string;
    severity: 'low' | 'medium' | 'high';
    advice: string;
  }[];

  // Discovered or nearby POIs (Water, Rest, Peak, Viewpoint)
  poiRecommendations: {
    kmLocation: number;
    type: 'water' | 'summit' | 'caution_descent' | 'photo_spot' | 'refuel';
    title: string;
    description: string;
    lat: number;
    lng: number;
  }[];

  // Optional Geolocation & Enrichment fields
  locationStart?: string;
  locationSummit?: string;
  locationEnd?: string;
  maxSlopePercent?: number;
  fitnessLevel?: string;
  foodAndWaterPOIs?: any[];
  dateEventsAndAlerts?: any[];
  aiSummary?: string;
  isAiEnhanced?: boolean;
}

/**
 * Calculates cumulative distance array for GPX points
 */
export function calculateCumulativeDistances(points: GPXPoint[]): number[] {
  let accum = 0;
  return points.map((p, i) => {
    if (i > 0) {
      const d = calculateDistance(points[i - 1], p);
      if (Number.isFinite(d) && d > 0) accum += d;
    }
    return accum;
  });
}

/**
 * Formats seconds into HH:MM or MM:SS
 */
export function formatSecondsToTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) {
    return `${h}h ${m < 10 ? '0' : ''}${m}m`;
  }
  return `${m}m ${Math.floor(seconds % 60)}s`;
}

/**
 * Formats seconds into HH:MM:SS
 */
export function formatSecondsToDigital(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  if (h > 0) {
    return `${h}:${pad(m)}:${pad(s)}`;
  }
  return `${m}:${pad(s)}`;
}

/**
 * Solves steady-state cycling speed (km/h) from wheel power, total mass, grade %, surface type, and headwind
 * without discontinuities (smooth across flat, rolling, steep climbs, and descents).
 */
function solveCyclingSpeedKmh(params: {
  powerWatts: number;
  totalWeightKg: number;
  gradePercent: number;
  subType: string;
  headwindKmh?: number;
}): number {
  const grade = Math.max(-25, Math.min(30, params.gradePercent));
  const surface =
    params.subType === 'mtb'
      ? { crr: 0.011, cda: 0.44, descentCap: 46 }
      : params.subType === 'gravel'
      ? { crr: 0.007, cda: 0.37, descentCap: 54 }
      : { crr: 0.0045, cda: 0.32, descentCap: 64 };

  // Technical steep descents are governed by cornering/braking safety rather than pedaling equilibrium
  if (grade <= -6) {
    const baseDesc = 36 + Math.min(24, (Math.abs(grade) - 4) * 2.4);
    const surfaceFactor = params.subType === 'mtb' ? 0.78 : params.subType === 'gravel' ? 0.88 : 1.0;
    return Math.min(surface.descentCap, Math.max(22, baseDesc * surfaceFactor));
  }

  const theta = Math.atan(grade / 100);
  const g = 9.81;
  const rho = 1.225;
  const drivetrainEff = 0.97;
  const pWheel = Math.max(40, params.powerWatts * drivetrainEff);
  const fGravRoll = params.totalWeightKg * g * (Math.sin(theta) + surface.crr * Math.cos(theta));
  const vWind = (params.headwindKmh || 0) / 3.6;

  // Bisection on ground speed v in [1.0, 22.0] m/s solving v*(fGravRoll + 0.5*rho*CdA*(v+vWind)*|v+vWind|) = pWheel
  let lo = 1.0;
  let hi = 22.0;
  for (let iter = 0; iter < 16; iter++) {
    const mid = (lo + hi) * 0.5;
    const vAir = mid + vWind;
    const fAero = 0.5 * rho * surface.cda * vAir * Math.abs(vAir);
    const pReq = mid * (fGravRoll + fAero);
    if (pReq > pWheel) hi = mid;
    else lo = mid;
  }

  const solvedKmh = ((lo + hi) * 0.5) * 3.6;
  return Math.max(4.5, Math.min(surface.descentCap, solvedKmh));
}

/**
 * Deterministic physics-based track analysis algorithm
 */
export function performLocalIntensiveAnalysis(
  track: GPXTrack,
  options: IntensiveAnalysisOptions = {},
  existingMarkers: TextMarker[] = []
): IntensiveAnalysisResult {
  const points = track.points || [];
  const isCycling = (options.activityType || track.activityType || 'cycling') !== 'running';
  const subType = options.subType || (isCycling ? 'road' : 'trail');
  const userWeight = options.userWeightKg || 75;
  const bikeWeight = options.equipmentWeightKg || (isCycling ? 9.5 : 0.8);
  const totalWeight = userWeight + bikeWeight;
  const ftp = options.targetFtp || 220;
  const fitnessLevel = options.fitnessLevel || 'moderate';
  const temperature =
    typeof options.temperatureC === 'number' && Number.isFinite(options.temperatureC)
      ? options.temperatureC
      : 20;
  const headwindKmh =
    typeof options.headwindKmh === 'number' && Number.isFinite(options.headwindKmh)
      ? options.headwindKmh
      : 0;

  // Calculate cumulative distances
  const cumDists = calculateCumulativeDistances(points);
  const rawTotalDist = cumDists.length > 0 ? cumDists[cumDists.length - 1] : track.distance || 0;
  const activeStats = computeActiveTrackStats(points);
  const pauseStats = detectTrackPauses(track);
  const totalDist =
    activeStats.hasTimestamps &&
    activeStats.pauseDurationSeconds > 0 &&
    activeStats.activeDistanceKm > 0.05
      ? (track.distance && track.distance > 0 && track.distance <= activeStats.activeDistanceKm + 0.05
          ? track.distance
          : activeStats.activeDistanceKm)
      : (track.distance && track.distance > 0 ? track.distance : rawTotalDist);

  let totalAscent = 0;
  let totalDescent = 0;
  let minEle = points.length > 0 && points[0].ele !== undefined ? points[0].ele : 0;
  let maxEle = minEle;

  let flatDist = 0;
  let climbingDist = 0;
  let steepClimbDist = 0;
  let descentDist = 0;
  let maxGrade = 0;
  let gradeSum = 0;
  let segmentCount = 0;

  let steepestSpanStartKm = 0;
  let steepestSpanEndKm = 0;
  let steepestSpanAbsGrade = 0;

  // Hysteresis-filtered elevation accumulation (prevents 0.1m GPS vertical jitter inflating ascent)
  let eleAnchor = points.length > 0 && points[0].ele !== undefined ? points[0].ele : 0;
  const ELE_HYSTERESIS_M = 1.5;
  const segmentGrades = new Float64Array(points.length);

  for (let i = 1; i < points.length; i++) {
    const p2 = points[i];
    const segDist = cumDists[i] - cumDists[i - 1];
    if (segDist <= 0) continue;

    const ele2 = p2.ele ?? eleAnchor;
    if (ele2 > maxEle) maxEle = ele2;
    if (ele2 < minEle) minEle = ele2;

    const deltaFromAnchor = ele2 - eleAnchor;
    if (Math.abs(deltaFromAnchor) >= ELE_HYSTERESIS_M) {
      if (deltaFromAnchor > 0) totalAscent += deltaFromAnchor;
      else totalDescent += Math.abs(deltaFromAnchor);
      eleAnchor = ele2;
    }

    // Compute grade across >= 15m window to avoid GPS micro-step spike > 100%
    let lo = i - 1;
    let hi = i;
    while (lo > 0 && cumDists[hi] - cumDists[lo] < 0.015) lo--;
    const spanM = (cumDists[hi] - cumDists[lo]) * 1000;
    const rawGrade = spanM >= 4 ? (((points[hi].ele || 0) - (points[lo].ele || 0)) / spanM) * 100 : 0;
    const grade = Math.max(-35, Math.min(35, rawGrade));
    segmentGrades[i] = grade;
    if (grade > maxGrade) maxGrade = grade;
    if (Math.abs(grade) > steepestSpanAbsGrade && spanM >= 15) {
      steepestSpanAbsGrade = Math.abs(grade);
      steepestSpanStartKm = Math.max(0, cumDists[lo] - 0.15);
      steepestSpanEndKm = cumDists[hi] + 0.15;
    }
    gradeSum += Math.abs(grade);
    segmentCount++;

    if (grade > 8) steepClimbDist += segDist;
    else if (grade > 2.5) climbingDist += segDist;
    else if (grade < -2.5) descentDist += segDist;
    else flatDist += segDist;
  }

  const finalAscent = Math.round(track.ascent && track.ascent > 0 ? track.ascent : totalAscent);
  const finalDescent = Math.round(track.descent && track.descent > 0 ? track.descent : totalDescent);
  const avgGrade = segmentCount > 0 ? Number((gradeSum / segmentCount).toFixed(1)) : 2.0;

  // Physics-based speed model using smoothed >=15m grades
  let modeledMovingSeconds = 0;
  let totalWorkJoules = 0;
  const segmentModelTimes = new Float64Array(points.length);

  const fitnessPowerMultiplier = {
    beginner: 0.65,
    moderate: 0.80,
    advanced: 0.95,
    elite: 1.15
  }[fitnessLevel];

  const targetPower = isCycling ? ftp * fitnessPowerMultiplier : 0;
  const defaultRunBasePace =
    options.targetPaceMinPerKm && options.targetPaceMinPerKm > 2.5 && options.targetPaceMinPerKm < 12
      ? options.targetPaceMinPerKm
      : fitnessLevel === 'beginner'
      ? 6.5
      : fitnessLevel === 'advanced'
      ? 4.3
      : fitnessLevel === 'elite'
      ? 3.6
      : 5.2;

  for (let i = 1; i < points.length; i++) {
    const segDistKm = cumDists[i] - cumDists[i - 1];
    if (segDistKm <= 0) continue;
    const grade = segmentGrades[i];

    let speedKmh = 25;
    if (isCycling) {
      speedKmh = solveCyclingSpeedKmh({
        powerWatts: targetPower,
        totalWeightKg: totalWeight,
        gradePercent: grade,
        subType,
        headwindKmh
      });
    } else {
      // Minetti et al. (2002) energetic cost of running on inclines/declines
      const gapMultiplier = minettiGapFactor(grade / 100);
      const segmentPace = defaultRunBasePace * gapMultiplier;
      speedKmh = Math.max(2.8, Math.min(24, 60 / segmentPace));
      if (subType === 'trail') speedKmh *= 0.88;
    }

    const segTimeSec = (segDistKm / speedKmh) * 3600;
    segmentModelTimes[i] = segTimeSec;
    modeledMovingSeconds += segTimeSec;

    if (isCycling && grade >= -6) {
      totalWorkJoules += targetPower * segTimeSec;
    }
  }

  let totalMovingSeconds = modeledMovingSeconds;
  if (totalMovingSeconds <= 0) {
    totalMovingSeconds = Math.round((totalDist / (isCycling ? 24 : 10)) * 3600);
  }

  // Prefer authentic recorded moving time & distance over physics estimates when telemetry timestamps exist
  const hasRecordedTiming = pauseStats.hasTimestamps && (pauseStats.netMovingSeconds > 0 || (track.duration !== undefined && track.duration > 0));
  let totalElapsedSeconds: number;
  if (hasRecordedTiming) {
    const useActiveOverGross =
      pauseStats.totalPauseSeconds > 0 &&
      pauseStats.netMovingSeconds > 0 &&
      (!track.duration || track.duration >= pauseStats.grossElapsedSeconds - 2);
    totalMovingSeconds = useActiveOverGross
      ? pauseStats.netMovingSeconds
      : (track.duration && track.duration > 0 ? track.duration : pauseStats.netMovingSeconds);
    totalElapsedSeconds = Math.max(Math.round(totalMovingSeconds), pauseStats.grossElapsedSeconds || Math.round(totalMovingSeconds));
  } else if (track.duration && track.duration > 0) {
    totalMovingSeconds = track.duration;
    totalElapsedSeconds = Math.round(track.duration);
  } else {
    // Elapsed time with rest factor for planned routes without recorded timestamps
    const restFactor = totalDist > 80 ? 1.15 : totalDist > 40 ? 1.08 : 1.04;
    totalElapsedSeconds = Math.round(totalMovingSeconds * restFactor);
  }
  const avgSpeedKmh = totalMovingSeconds > 0
    ? Number((totalDist / (totalMovingSeconds / 3600)).toFixed(1))
    : 0;

  // Energy & Nutrition Calculations
  let totalCalories = 0;
  if (isCycling) {
    if (totalWorkJoules > 0) {
      totalCalories = Math.round(totalWorkJoules / (1000 * 0.22 * 4.184));
    } else {
      totalCalories = Math.round(totalDist * 28 + finalAscent * 0.8);
    }
    if (totalCalories < totalDist * 22) totalCalories = Math.round(totalDist * 28 + finalAscent * 0.8);
  } else {
    totalCalories = Math.round(totalDist * userWeight * 1.036 * (1 + finalAscent / 1000 * 0.35));
  }

  const carbRatio = fitnessLevel === 'elite' ? 0.65 : 0.72;
  const carbsBurned = Math.round((totalCalories * carbRatio) / 4);
  const fatBurned = Math.round((totalCalories * (1 - carbRatio)) / 9);

  // Hydration & Electrolytes (supports cold temperatures down to <=0°C smoothly)
  const tempAdjustment = temperature > 24 ? (temperature - 24) * 0.04 : temperature < 10 ? Math.max(-0.15, (temperature - 10) * 0.01) : 0;
  const sweatRatePerHourL = Math.max(0.38, 0.55 + tempAdjustment);
  const totalFluidLiters = Number(((totalMovingSeconds / 3600) * sweatRatePerHourL).toFixed(1));
  const hourlyCarbIntake = totalDist > 50 || totalMovingSeconds > 5400 ? (isCycling ? 60 : 45) : 30;
  const totalSodiumMg = Math.round((totalMovingSeconds / 3600) * (temperature > 24 ? 700 : temperature < 8 ? 400 : 550));

  // Difficulty calculation (Score 1-10)
  const distFactor = isCycling ? totalDist / 20 : totalDist / 5;
  const climbFactor = finalAscent / 250;
  const rawDifficulty = 1 + (distFactor * 0.4 + climbFactor * 0.6);
  const difficultyScore = Math.min(10, Math.max(1, Math.round(rawDifficulty)));

  // Generate Stage Splits using real pause-free timestamps when available, or slope-aware modeled times
  const splitIntervalKm = totalDist > 70 ? 10 : totalDist > 25 ? 5 : 2;
  const splits: IntensiveAnalysisResult['splits'] = [];
  const medianDtSec = hasRecordedTiming ? estimateMedianSamplingIntervalSec(points) : 0;
  const modelTimeScale = modeledMovingSeconds > 0 ? totalMovingSeconds / modeledMovingSeconds : 1;

  let curSplitDist = 0;
  let curSplitAscent = 0;
  let curSplitTime = 0;
  let cumulativeSplitTime = 0;
  let splitStartIdx = 0;
  let splitEleAnchor = points.length > 0 && points[0].ele !== undefined ? points[0].ele : 0;

  for (let i = 1; i < points.length; i++) {
    const segDist = cumDists[i] - cumDists[i - 1];
    const pEle = points[i].ele ?? splitEleAnchor;
    const eleDelta = pEle - splitEleAnchor;
    if (Math.abs(eleDelta) >= ELE_HYSTERESIS_M) {
      if (eleDelta > 0) curSplitAscent += eleDelta;
      splitEleAnchor = pEle;
    }

    let segTime = 0;
    if (hasRecordedTiming && points[i].time && points[i - 1].time) {
      const tA = new Date(points[i - 1].time!).getTime();
      const tB = new Date(points[i].time!).getTime();
      if (Number.isFinite(tA) && Number.isFinite(tB) && tB > tA) {
        const dtSec = (tB - tA) / 1000;
        if (!isRecordingPauseGap(dtSec, segDist, medianDtSec)) {
          segTime = dtSec;
        }
      }
    } else if (segmentModelTimes[i] > 0) {
      segTime = segmentModelTimes[i] * modelTimeScale;
    } else if (avgSpeedKmh > 0) {
      segTime = (segDist / avgSpeedKmh) * 3600;
    }

    curSplitDist += segDist;
    curSplitTime += segTime;

    if (curSplitDist >= splitIntervalKm || i === points.length - 1) {
      const netEleDiff = (points[i].ele || 0) - (points[splitStartIdx].ele || 0);
      const splitAvgGrade = curSplitDist > 0 ? Number(((netEleDiff / (curSplitDist * 1000)) * 100).toFixed(1)) : 0;
      let terrain = isCycling ? 'Flach / Rolleur' : 'Flach / Asphalt/Trail';
      if (splitAvgGrade > 6) terrain = 'Steiler Anstieg';
      else if (splitAvgGrade > 2) terrain = 'Wellig / Ansteigend';
      else if (splitAvgGrade < -2) terrain = isCycling ? 'Abfahrt / Flow' : 'Bergab / Gefälle';

      const roundedSplitTime = Math.max(1, Math.round(curSplitTime));
      cumulativeSplitTime += roundedSplitTime;

      splits.push({
        kmMarker: Number(cumDists[i].toFixed(1)),
        splitDistanceKm: Number(curSplitDist.toFixed(1)),
        splitAscentMeters: Math.round(curSplitAscent),
        splitAvgGradePercent: splitAvgGrade,
        estimatedSplitTimeSeconds: roundedSplitTime,
        cumulativeTimeSeconds: cumulativeSplitTime,
        terrainType: terrain
      });

      curSplitDist = 0;
      curSplitAscent = 0;
      curSplitTime = 0;
      splitStartIdx = i;
    }
  }

  // Tactical recommendations
  const tacticalTips: IntensiveAnalysisResult['tacticalTips'] = [];

  if (steepClimbDist > 3 || finalAscent > 800) {
    tacticalTips.push({
      category: 'climbing',
      title: isCycling ? 'Bergauf-Pacing & Trittfrequenz' : 'Berglauf-Pacing & Schrittfrequenz',
      description: isCycling
        ? `Es stehen ${Math.round(finalAscent)} Hm und ${steepClimbDist.toFixed(1)} km Steigungen über 8% an. Fahre die ersten Anstiege strikt unterhalb deiner anaeroben Schwelle (Zone 3/untere Z4), um spätere Einbrüche zu vermeiden.`
        : `Es stehen ${Math.round(finalAscent)} Hm und ${steepClimbDist.toFixed(1)} km Steigungen über 8% an. Gehe die ersten Anstiege kontrolliert im aeroben Berglauftempo (Zone 3/untere Z4) an, um spätere Einbrüche zu vermeiden.`,
      urgency: 'critical'
    });
  } else if (finalAscent > 200) {
    tacticalTips.push({
      category: 'climbing',
      title: isCycling ? 'Rhythmisches Bergauf-Pacing' : 'Gleichmäßiges Berglauf-Pacing',
      description: isCycling
        ? `Mit ${Math.round(finalAscent)} Hm bietet die Strecke spürbare Höhenmeter. Halte an den Wellen eine gleichmäßige Trittfrequenz (85–95 U/min) und dosiere deinen Krafteinsatz.`
        : `Mit ${Math.round(finalAscent)} Hm bietet die Strecke spürbare Höhenmeter. Halte an den Steigungen eine hohe, kompakte Schrittfrequenz (165–175 spm) und dosiere deinen Krafteinsatz.`,
      urgency: 'info'
    });
  } else {
    tacticalTips.push({
      category: 'pacing',
      title: isCycling ? 'Aerodynamik & Tempoführung' : 'Laufökonomie & Tempoführung',
      description: isCycling
        ? `Flaches Streckenprofil: Achte auf eine aerodynamische Haltung und kontinuierliches Pacing, um den Windwiderstand zu minimieren.`
        : `Flaches Streckenprofil: Achte auf eine ökonomische Laufhaltung mit aufrechtem Oberkörper und kontinuierliches Pacing.`,
      urgency: 'info'
    });
  }

  if (totalFluidLiters >= 1.2) {
    tacticalTips.push({
      category: 'nutrition',
      title: 'Hydrations- & Elektrolyt-Strategie',
      description: `Gesamtbedarf ca. ${totalFluidLiters} Liter Flüssigkeit und ~${totalSodiumMg} mg Natrium. Plane feste Trinkintervalle alle 15–20 Minuten (ca. 150-200 ml).`,
      urgency: 'warning'
    });
  } else {
    tacticalTips.push({
      category: 'nutrition',
      title: 'Flüssigkeitszufuhr',
      description: `Für diese Distanz reicht 1 Trinkflasche bzw. Softflask (ca. ${totalFluidLiters} L). Regelmäßig kleine Schlucke trinken.`,
      urgency: 'info'
    });
  }

  if (totalMovingSeconds > 5400) {
    tacticalTips.push({
      category: 'nutrition',
      title: 'Kohlenhydrat-Versorgung',
      description: `Bei einer Dauer von ${formatSecondsToTime(totalMovingSeconds)} benötigst du ca. ${hourlyCarbIntake}g Kohlenhydrate pro Stunde (z.B. Riegel, Gels oder Sportgetränk), um einen Hungerast zu verhindern.`,
      urgency: 'info'
    });
  }

  if (maxGrade > 14) {
    tacticalTips.push({
      category: 'gear',
      title: isCycling ? 'Übersetzung & Bremsen-Check' : 'Schuhprofil & Trittsicherheit',
      description: isCycling
        ? `Maximale Steigung/Gefälle von bis zu ${Math.round(maxGrade)}% registriert. Stelle sicher, dass Bremsbeläge intakt sind und für lange Abfahrten dosiert gebremst wird (Intervallbremsen gegen Fading).`
        : `Maximale Steigung/Gefälle von bis zu ${Math.round(maxGrade)}% registriert. Bei starkem Gefälle auf trittsichere Trail-Laufschuhe, sauberen Fußaufsatz und dosierte Schrittfrequenz zur Gelenkschonung achten.`,
      urgency: 'warning'
    });
  }

  // Caution zones based on actual steepest section on track
  const cautionZones: IntensiveAnalysisResult['cautionZones'] = [];
  if (steepClimbDist > 0 || steepestSpanAbsGrade >= 8) {
    cautionZones.push({
      kmStart: Number(steepestSpanStartKm.toFixed(1)),
      kmEnd: Number(Math.min(totalDist, Math.max(steepestSpanStartKm + 0.2, steepestSpanEndKm)).toFixed(1)),
      reason: `${isCycling ? 'Steilstufe & kurvige Bergpassage' : 'Steilstufe & anspruchsvolle Trail-Passage'} (~${Math.round(steepestSpanAbsGrade)}%)`,
      severity: steepestSpanAbsGrade >= 14 ? 'high' : 'medium',
      advice: isCycling
        ? 'Vorausschauend fahren, Gegenverkehr und Rollsplitt in Kehren beachten.'
        : 'Vorausschauend laufen, auf Wurzeln, loses Geröll und nasse Passagen achten.'
    });
  }

  // POIs (Highest Point, Halfway, Water points)
  const poiRecommendations: IntensiveAnalysisResult['poiRecommendations'] = [];
  
  // Find highest point
  let highestIdx = 0;
  let highestEle = -Infinity;
  points.forEach((p, idx) => {
    if (p.ele !== undefined && p.ele > highestEle) {
      highestEle = p.ele;
      highestIdx = idx;
    }
  });

  if (highestEle > -Infinity && points[highestIdx]) {
    poiRecommendations.push({
      kmLocation: cumDists[highestIdx] || 0,
      type: 'summit',
      title: `Höchster Punkt (${Math.round(highestEle)} m)`,
      description: isCycling 
        ? 'Streckenscheitelpunkt. Idealer Ort für Windweste anziehen vor der Abfahrt.'
        : 'Streckenscheitelpunkt. Höchster Punkt erreicht – vor dem Bergablauf ggf. Windweste anziehen.',
      lat: points[highestIdx].lat,
      lng: points[highestIdx].lng
    });
  }

  // Halfway point by cumulative distance (not array index)
  const targetHalfDist = rawTotalDist * 0.5;
  let halfIdx = Math.floor(points.length / 2);
  let bestHalfDiff = Infinity;
  for (let i = 0; i < cumDists.length; i++) {
    const diff = Math.abs(cumDists[i] - targetHalfDist);
    if (diff < bestHalfDiff) {
      bestHalfDiff = diff;
      halfIdx = i;
    }
  }
  if (points[halfIdx]) {
    poiRecommendations.push({
      kmLocation: Number((totalDist / 2).toFixed(1)),
      type: 'refuel',
      title: 'Halbzeit / Verpflegung',
      description: '50% der Distanz erreicht. Trinkflaschenstand prüfen und Energie nachladen.',
      lat: points[halfIdx].lat,
      lng: points[halfIdx].lng
    });
  }

  // Calculate climbs and categorized ascents
  const rawClimbs = track.climbs && track.climbs.length > 0
    ? track.climbs
    : findClimbs(points, getActiveClimbCriteria());

  const intensiveClimbs: IntensiveClimb[] = rawClimbs.map((climb, idx) => {
    const startKm = Number(cumDists[climb.startIndex]?.toFixed(2) || '0');
    const endKm = Number(cumDists[climb.endIndex]?.toFixed(2) || '0');
    const distanceKm = Number((climb.distance / 1000).toFixed(2));
    const ascentMeters = Math.round(climb.ascent);
    const startEle = Math.round(points[climb.startIndex]?.ele ?? 0);
    const endEle = Math.round(points[climb.endIndex]?.ele ?? 0);
    const avgGrad = Number(climb.avgGradient.toFixed(1));
    const maxGrad = Number(climb.maxGradient.toFixed(1));

    // Continuous physics-based time estimation on the specific climb (matches track model)
    let climbSpeedKmh = 12;
    if (isCycling) {
      climbSpeedKmh = solveCyclingSpeedKmh({
        powerWatts: targetPower,
        totalWeightKg: totalWeight,
        gradePercent: avgGrad,
        subType,
        headwindKmh
      });
    } else {
      const gapMultiplier = minettiGapFactor(avgGrad / 100);
      const climbPace = defaultRunBasePace * gapMultiplier;
      climbSpeedKmh = Math.max(2.6, 60 / climbPace);
      if (subType === 'trail') climbSpeedKmh *= 0.88;
    }

    const estTimeSec = Math.max(30, Math.round((distanceKm / climbSpeedKmh) * 3600));
    const vam = estTimeSec > 0 ? Math.round((ascentMeters / estTimeSec) * 3600) : 0;

    // Difficulty score and categorization
    const score = (ascentMeters * avgGrad) / 10 + ((ascentMeters * ascentMeters) / Math.max(100, climb.distance)) * 0.1;
    let catLabel = 'Kategorie 4';
    let catColor = 'bg-blue-600 text-white dark:bg-blue-600/90';
    let catDesc = 'Kurzer Hügel / Rampe. Ideal für spritzige Antritte.';

    if (score >= 200) {
      catLabel = 'HC (Hors Catégorie)';
      catColor = 'bg-slate-950 text-amber-400 border border-amber-400/40 dark:bg-black dark:text-amber-300';
      catDesc = 'Monumentaler Pass. Extrem steil und konditionell fordernd.';
    } else if (score >= 120) {
      catLabel = 'Kategorie 1';
      catColor = 'bg-rose-600 text-white dark:bg-rose-700';
      catDesc = 'Schwerer Alpen-/Mittelgebirgs-Pass mit vielen Gesamthöhenmetern.';
    } else if (score >= 50) {
      catLabel = 'Kategorie 2';
      catColor = 'bg-orange-500 text-white dark:bg-orange-600';
      catDesc = 'Mittelschwerer Anstieg. Erfordert gleichmäßigen Krafteinsatz.';
    } else if (score >= 20) {
      catLabel = 'Kategorie 3';
      catColor = 'bg-amber-500 text-slate-950 dark:bg-amber-600 dark:text-slate-950';
      catDesc = 'Klassischer Hügel / Bergaufpassage mit moderater Steigung.';
    }

    return {
      index: idx,
      startIndex: climb.startIndex,
      endIndex: climb.endIndex,
      startKm,
      endKm,
      distanceKm,
      ascentMeters,
      startElevationM: startEle,
      endElevationM: endEle,
      avgGradePercent: avgGrad,
      maxGradePercent: maxGrad,
      estimatedTimeSeconds: estTimeSec,
      estimatedPowerWatts: isCycling ? Math.round(targetPower) : undefined,
      categoryLabel: catLabel,
      categoryColor: catColor,
      hexColor: getClimbHexColor(catLabel),
      categoryDescription: catDesc,
      vam,
      startPoint: { lat: points[climb.startIndex]?.lat || 0, lng: points[climb.startIndex]?.lng || 0 },
      peakPoint: { lat: points[climb.endIndex]?.lat || 0, lng: points[climb.endIndex]?.lng || 0 },
      points: points.slice(climb.startIndex, climb.endIndex + 1)
    };
  });

  const totalClimbAscentMeters = intensiveClimbs.reduce((acc, c) => acc + c.ascentMeters, 0);
  const totalClimbDistanceKm = Number(intensiveClimbs.reduce((acc, c) => acc + c.distanceKm, 0).toFixed(2));

  return {
    trackId: track.id,
    trackName: track.name || 'Unbenannte Route',
    totalDistanceKm: Number(totalDist.toFixed(2)),
    totalAscentMeters: finalAscent,
    totalDescentMeters: finalDescent,
    minElevation: Math.round(minEle),
    maxElevation: Math.round(maxEle),
    maxGradePercent: Number(maxGrade.toFixed(1)),
    avgGradePercent: avgGrade,
    activityType: isCycling ? 'cycling' : 'running',
    subType,
    estimatedMovingTimeSeconds: Math.round(totalMovingSeconds),
    estimatedElapsedTimeSeconds: totalElapsedSeconds,
    estimatedAverageSpeedKmh: avgSpeedKmh,
    estimatedAveragePowerWatts: isCycling ? Math.round(targetPower) : undefined,
    estimatedAverageHeartRateBpm: fitnessLevel === 'elite' ? 142 : fitnessLevel === 'advanced' ? 148 : 155,
    totalCaloriesKcal: totalCalories,
    carbsBurnedGrams: carbsBurned,
    fatBurnedGrams: fatBurned,
    hourlyCarbIntakeRecommendedGrams: hourlyCarbIntake,
    totalFluidRecommendedLiters: totalFluidLiters,
    sodiumRecommendedMg: totalSodiumMg,
    flatDistanceKm: Number(flatDist.toFixed(1)),
    climbingDistanceKm: Number(climbingDist.toFixed(1)),
    steepClimbDistanceKm: Number(steepClimbDist.toFixed(1)),
    descentDistanceKm: Number(descentDist.toFixed(1)),
    difficultyScore,
    climbs: intensiveClimbs,
    totalClimbAscentMeters,
    totalClimbDistanceKm,
    tacticalTips,
    splits,
    cautionZones,
    poiRecommendations
  };
}

export interface RealTrackSplit {
  splitIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  durationSeconds: number;
  cumulativeSeconds: number;
  avgSpeedKmh: number;
  paceFormatted: string;
  ascentMeters: number;
  descentMeters: number;
  avgGradePercent: number;
  avgHr?: number;
  maxHr?: number;
  avgPower?: number;
  avgGapPaceFormatted?: string;
  avgCadence?: number;
  vam?: number;
  terrainType: string;
  isRealTiming: boolean;
  bounds: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  };
}

function formatPaceMinKm(speedKmh: number): string {
  if (!speedKmh || speedKmh <= 0.5 || !Number.isFinite(speedKmh)) return '-:--';
  const totalSecPerKm = 3600 / speedKmh;
  const mins = Math.floor(totalSecPerKm / 60);
  const secs = Math.round(totalSecPerKm % 60);
  if (secs === 60) {
    return `${mins + 1}:00`;
  }
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

/**
 * Computes real or physics-modeled splits (1 km, 5 km, 10 km) in a single O(N) pass
 * including bounding boxes for direct map zoom and elevation profile highlighting.
 */
export function computeRealTrackSplits(
  track: GPXTrack,
  intervalKm: 1 | 5 | 10 = 1,
  fallbackSpeedKmh: number = 22
): RealTrackSplit[] {
  const points = track.points || [];
  if (points.length < 2) return [];

  const isCycling = (track.activityType || 'cycling') !== 'running';
  const baseSpeed = fallbackSpeedKmh > 1 ? fallbackSpeedKmh : (isCycling ? 25 : 11);
  const hasRealElevation = checkHasRealElevation(track);

  let cadenceMultiplier = 1;
  if (!isCycling) {
    const rawCads = points
      .map((p) => p.cadence)
      .filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 20 && c < 250)
      .sort((a, b) => a - b);
    if (rawCads.length > 0 && rawCads[Math.floor(rawCads.length / 2)] < 110) {
      cadenceMultiplier = 2;
    }
  }

  const results: RealTrackSplit[] = [];
  let accumDist = 0;
  let splitStartDist = 0;
  let nextSplitTarget = intervalKm;
  let splitIdx = 1;

  let splitAscent = 0;
  let splitDescent = 0;
  let splitTimeSec = 0;
  let splitRealTimeCount = 0;
  let cumulativeSec = 0;
  let splitGapEquivM = 0;

  let hrWeightedSum = 0;
  let hrWeightSec = 0;
  let maxHr = 0;
  let powerWeightedSum = 0;
  let powerWeightSec = 0;
  let cadenceWeightedSum = 0;
  let cadenceWeightSec = 0;

  let minLat = points[0].lat;
  let maxLat = points[0].lat;
  let minLng = points[0].lng;
  let maxLng = points[0].lng;
  let startEle = points[0].ele ?? 0;

  const finalizeSplit = (endDistKm: number, currentEle: number) => {
    const distKm = Math.max(0.01, endDistKm - splitStartDist);
    const gradePct = Number((((currentEle - startEle) / (distKm * 1000)) * 100).toFixed(1));

    let durationSec = splitTimeSec;
    const isReal = splitRealTimeCount > 0 && durationSec > 1;

    if (!isReal) {
      // Physics fallback based on gradient and activity type
      let modeledSpeed = baseSpeed;
      if (isCycling) {
        if (gradePct > 6) modeledSpeed = Math.max(7, baseSpeed * (1 - gradePct * 0.075));
        else if (gradePct > 1.5) modeledSpeed = Math.max(11, baseSpeed * (1 - gradePct * 0.055));
        else if (gradePct < -2) modeledSpeed = Math.min(52, baseSpeed * 1.32);
      } else {
        const slopePenalty = gradePct > 0 ? 1 + gradePct * 0.045 : Math.max(0.82, 1 + gradePct * 0.018);
        modeledSpeed = Math.max(4, baseSpeed / slopePenalty);
      }
      durationSec = Math.max(1, Math.round((distKm / modeledSpeed) * 3600));
    }

    cumulativeSec += durationSec;
    const avgSpeedKmh = Number(((distKm / durationSec) * 3600).toFixed(1));
    const paceFormatted = formatPaceMinKm(avgSpeedKmh);
    const avgGapPaceFormatted =
      !isCycling && isReal && hasRealElevation && splitGapEquivM > 20
        ? formatPaceSeconds((durationSec / splitGapEquivM) * 1000)
        : undefined;
    const vam = durationSec > 10 && splitAscent > 3 ? Math.round((splitAscent / durationSec) * 3600) : 0;

    let terrainType = 'Flach';
    if (gradePct > 5) terrainType = 'Steiler Anstieg';
    else if (gradePct > 1.5) terrainType = 'Anstieg';
    else if (gradePct < -3) terrainType = 'Abfahrt';
    else if (splitAscent > distKm * 18) terrainType = 'Wellig';

    const latPad = Math.max((maxLat - minLat) * 0.12, 0.0012);
    const lngPad = Math.max((maxLng - minLng) * 0.12, 0.0012);

    results.push({
      splitIndex: splitIdx++,
      startKm: Number(splitStartDist.toFixed(2)),
      endKm: Number(endDistKm.toFixed(2)),
      distanceKm: Number(distKm.toFixed(2)),
      durationSeconds: Math.round(durationSec),
      cumulativeSeconds: Math.round(cumulativeSec),
      avgSpeedKmh,
      paceFormatted,
      avgGapPaceFormatted,
      ascentMeters: Math.round(splitAscent),
      descentMeters: Math.round(splitDescent),
      avgGradePercent: gradePct,
      avgHr: hrWeightSec > 0 ? Math.round(hrWeightedSum / hrWeightSec) : undefined,
      maxHr: maxHr > 0 ? Math.round(maxHr) : undefined,
      avgPower: powerWeightSec > 0 ? Math.round(powerWeightedSum / powerWeightSec) : undefined,
      avgCadence: cadenceWeightSec > 0 ? Math.round(cadenceWeightedSum / cadenceWeightSec) : undefined,
      vam: vam > 0 ? vam : undefined,
      terrainType,
      isRealTiming: isReal,
      bounds: {
        minLat: minLat - latPad,
        maxLat: maxLat + latPad,
        minLng: minLng - lngPad,
        maxLng: maxLng + lngPad
      }
    });
  };

  const medianDtSec = estimateMedianSamplingIntervalSec(points);

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const stepKm = calculateDistance(prev, curr);

    let stepSec = 0;
    let isPauseGap = false;
    if (prev.time && curr.time) {
      const t1 = prev.time instanceof Date ? prev.time.getTime() : new Date(prev.time).getTime();
      const t2 = curr.time instanceof Date ? curr.time.getTime() : new Date(curr.time).getTime();
      if (!isNaN(t1) && !isNaN(t2) && t2 > t1) {
        const dt = (t2 - t1) / 1000;
        if (dt >= 600 || isRecordingPauseGap(dt, stepKm, medianDtSec)) {
          isPauseGap = true;
        } else {
          stepSec = dt;
          splitTimeSec += dt;
          splitRealTimeCount++;
        }
      }
    }

    if (isPauseGap) {
      continue;
    }

    accumDist += stepKm;
    const stepM = stepKm * 1000;

    if (!isCycling && hasRealElevation && stepM > 0.5) {
      const stepGrade = ((curr.ele ?? 0) - (prev.ele ?? 0)) / stepM;
      splitGapEquivM += stepM * minettiGapFactor(stepGrade);
    } else if (!isCycling && stepM > 0) {
      splitGapEquivM += stepM;
    }

    if (curr.lat < minLat) minLat = curr.lat;
    if (curr.lat > maxLat) maxLat = curr.lat;
    if (curr.lng < minLng) minLng = curr.lng;
    if (curr.lng > maxLng) maxLng = curr.lng;

    const eleDiff = (curr.ele ?? 0) - (prev.ele ?? 0);
    if (eleDiff > 0) splitAscent += eleDiff;
    else splitDescent += Math.abs(eleDiff);

    if (curr.hr && Number.isFinite(curr.hr) && curr.hr > 35 && curr.hr < 245) {
      const w = stepSec > 0 ? stepSec : 1;
      hrWeightedSum += curr.hr * w;
      hrWeightSec += w;
      if (curr.hr > maxHr) maxHr = curr.hr;
    }

    const ptPower = curr.power ?? prev.power;
    if (ptPower !== undefined && ptPower >= 0) {
      const w = stepSec > 0 ? stepSec : 1;
      powerWeightedSum += ptPower * w;
      powerWeightSec += w;
    }

    const ptCad = curr.cadence;
    if (ptCad !== undefined && Number.isFinite(ptCad) && ptCad > 20 && ptCad < 250) {
      const w = stepSec > 0 ? stepSec : 1;
      cadenceWeightedSum += ptCad * cadenceMultiplier * w;
      cadenceWeightSec += w;
    }

    if (accumDist >= nextSplitTarget) {
      finalizeSplit(accumDist, curr.ele ?? 0);
      splitStartDist = accumDist;
      while (nextSplitTarget <= accumDist) {
        nextSplitTarget += intervalKm;
      }
      splitAscent = 0;
      splitDescent = 0;
      splitTimeSec = 0;
      splitRealTimeCount = 0;
      splitGapEquivM = 0;
      hrWeightedSum = 0;
      hrWeightSec = 0;
      maxHr = 0;
      powerWeightedSum = 0;
      powerWeightSec = 0;
      cadenceWeightedSum = 0;
      cadenceWeightSec = 0;
      minLat = curr.lat;
      maxLat = curr.lat;
      minLng = curr.lng;
      maxLng = curr.lng;
      startEle = curr.ele ?? 0;
    }
  }

  // Remainder split at the end of the track if > 50 meters
  if (accumDist - splitStartDist >= 0.05) {
    const lastPt = points[points.length - 1];
    finalizeSplit(accumDist, lastPt.ele ?? 0);
  }

  return results;
}

