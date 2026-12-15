
import { GPXPoint, GPXTrack, PowerStats, ClimbSegment, TimeGap, TrackValidationReport, ValidationIssue, TextMarker, TrackWaypoint, TrackWaypointCategory } from '../types';
import { toValidTimestampMs } from '../domain/telemetry/safeTime';
import { validateTrackStartPoint } from './startPointValidator';
import { getKomootSourceMeta, getVersionedGpxFilename } from './komootVersioning';
import {
  sanitizePlainText,
  containsUnsafeMarkup,
  sanitizeSafeHttpUrl,
  sanitizeMetadataRecursive,
  hasUnsafeMetadataRecursive,
  sanitizeMarkerColor,
  sanitizeTextMarker,
  sanitizeTextMarkers,
  sanitizeTrackMetadata,
  detectUnsafeTrackAndMarkerMetadata,
  preCheckGpxUploadContent
} from './trackSanitizer';
export {
  validateTrackStartPoint,
  sanitizePlainText,
  containsUnsafeMarkup,
  sanitizeSafeHttpUrl,
  sanitizeMetadataRecursive,
  hasUnsafeMetadataRecursive,
  sanitizeMarkerColor,
  sanitizeTextMarker,
  sanitizeTextMarkers,
  sanitizeTrackMetadata,
  detectUnsafeTrackAndMarkerMetadata,
  preCheckGpxUploadContent
};

export const toDate = (timeVal: any): Date | undefined => {
  if (!timeVal) return undefined;
  if (timeVal instanceof Date) return timeVal;
  const d = new Date(timeVal);
  return isNaN(d.getTime()) ? undefined : d;
};

/**
 * Linearly interpolates missing elevation values (null, undefined, or NaN)
 * in a robust manner to ensure a continuous and realistic ground profile.
 * Handles negative elevations correctly.
 */
export const interpolateMissingElevations = (points: GPXPoint[]): void => {
  if (!points || points.length === 0) return;

  const n = points.length;
  // Find the first point that has a valid numerical elevation (could be negative or 0)
  const firstValidIndex = points.findIndex(
    p => p.ele !== undefined && p.ele !== null && !isNaN(p.ele)
  );

  if (firstValidIndex === -1) {
    // If absolutely no valid elevation data is present, default everything to flat 0m
    for (const p of points) {
      p.ele = 0;
    }
    return;
  }

  // Backfill any points before the first valid index with that index's elevation value
  const firstValidEle = points[firstValidIndex].ele!;
  for (let i = 0; i < firstValidIndex; i++) {
    points[i].ele = firstValidEle;
  }

  // Iteratively process and linearly interpolate any internal gaps of missing elevations
  let i = firstValidIndex;
  while (i < n) {
    if (points[i].ele === undefined || points[i].ele === null || isNaN(points[i].ele!)) {
      // Find the next point that has a valid elevation
      let nextValidIndex = -1;
      for (let j = i + 1; j < n; j++) {
        if (points[j].ele !== undefined && points[j].ele !== null && !isNaN(points[j].ele)) {
          nextValidIndex = j;
          break;
        }
      }

      if (nextValidIndex !== -1) {
        // Linearly interpolate between points[i - 1] and points[nextValidIndex]
        const startVal = points[i - 1].ele!;
        const endVal = points[nextValidIndex].ele!;
        const totalSteps = nextValidIndex - (i - 1);
        for (let k = i; k < nextValidIndex; k++) {
          const ratio = (k - (i - 1)) / totalSteps;
          points[k].ele = Number((startVal + ratio * (endVal - startVal)).toFixed(2));
        }
        i = nextValidIndex + 1;
      } else {
        // If there are no more valid elevations, forward-fill the remaining points with points[i - 1]'s value
        const lastVal = points[i - 1].ele!;
        for (let k = i; k < n; k++) {
          points[k].ele = lastVal;
        }
        break;
      }
    } else {
      i++;
    }
  }
};

/**
 * Sanitizes GPX/FIT trackpoints by filtering out unrealistic sensor values.
 * Unrealistic values (e.g. Heart Rate = 255 or >= 230, Power > 2500W, Cadence > 250rpm)
 * are smoothly interpolated using linear interpolation from surrounding valid points.
 */
export const sanitizeGPXPoints = (points: GPXPoint[]): GPXPoint[] => {
  if (!points || points.length === 0) return points;

  // Filter out invalid coordinates (NaN, out-of-bounds, Null Island) and isolated impossible GPS spikes
  const validCoordPoints = points.filter(p => {
    if (!p) return false;
    const lat = Number(p.lat);
    const lng = Number(p.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return false;
    return true;
  });

  // Remove isolated 1-2 point GPS teleport glitches (jumping > 0.5 km at > 150 km/h and snapping right back)
  const despiked: GPXPoint[] = [];
  for (let i = 0; i < validCoordPoints.length; i++) {
    const curr = validCoordPoints[i];
    if (despiked.length > 0 && i + 1 < validCoordPoints.length) {
      const prev = despiked[despiked.length - 1];
      const next = validCoordPoints[i + 1];
      const dPrevCurr = calculateDistance(prev, curr);
      const dPrevNext = calculateDistance(prev, next);
      if (dPrevCurr > 0.5 && dPrevNext < 0.3) {
        const tPrev = toValidTimestampMs(prev.time);
        const tCurr = toValidTimestampMs(curr.time);
        const dtHours = tPrev !== undefined && tCurr !== undefined ? Math.max(1 / 3600, Math.abs(tCurr - tPrev) / 3600000) : 1 / 3600;
        if (dPrevCurr / dtHours > 150) {
          continue;
        }
      }
    }
    despiked.push(curr);
  }

  const isInvalidHr = (hr: number | undefined): boolean => {
    if (hr === undefined || isNaN(hr)) return false;
    return hr === 255 || hr >= 230 || hr <= 30;
  };

  const isInvalidPower = (pwr: number | undefined): boolean => {
    if (pwr === undefined || isNaN(pwr)) return false;
    return pwr >= 2500 || pwr < 0;
  };

  const isInvalidCadence = (cad: number | undefined): boolean => {
    if (cad === undefined || isNaN(cad)) return false;
    return cad >= 250 || cad < 0;
  };

  const sanitized = despiked.map(p => ({ ...p }));

  const interpolateKey = (key: 'hr' | 'power' | 'cadence', isInvalidFn: (val: number | undefined) => boolean) => {
    for (let i = 0; i < sanitized.length; i++) {
      const val = sanitized[i][key];
      if (val !== undefined && isInvalidFn(val)) {
        let prevValidVal: number | undefined = undefined;
        let prevIndex = -1;
        for (let j = i - 1; j >= 0; j--) {
          const v = sanitized[j][key];
          if (v !== undefined && !isInvalidFn(v)) {
            prevValidVal = v;
            prevIndex = j;
            break;
          }
        }

        let nextValidVal: number | undefined = undefined;
        let nextIndex = -1;
        for (let j = i + 1; j < sanitized.length; j++) {
          const v = sanitized[j][key];
          if (v !== undefined && !isInvalidFn(v)) {
            nextValidVal = v;
            nextIndex = j;
            break;
          }
        }

        if (prevValidVal !== undefined && nextValidVal !== undefined) {
          const fraction = (i - prevIndex) / (nextIndex - prevIndex);
          sanitized[i][key] = Math.round(prevValidVal + fraction * (nextValidVal - prevValidVal));
        } else if (prevValidVal !== undefined) {
          sanitized[i][key] = prevValidVal;
        } else if (nextValidVal !== undefined) {
          sanitized[i][key] = nextValidVal;
        } else {
          sanitized[i][key] = undefined;
        }
      }
    }
  };

  interpolateKey('hr', isInvalidHr);
  interpolateKey('power', isInvalidPower);
  interpolateKey('cadence', isInvalidCadence);

  return sanitized;
};

export interface GradientAnomaly {
  id: string;
  startIndex: number;
  endIndex: number;
  startDistKm: number;
  endDistKm: number;
  startEle: number;
  endEle: number;
  peakEle: number;
  peakIndex: number;
  gradient: number; // in percent
  gradientDelta: number; // gradient change in percent
  distanceMeters: number;
  eleChangeMeters: number;
  type: 'impossible_slope' | 'gradient_spike' | 'summit_anomaly';
  severity: 'warning' | 'error';
  description: string;
}

/**
 * Detects segments with physically impossible gradient changes or extreme elevation cliffs,
 * typically caused by barometric sensor failures, DEM interpolation artifacts, or corrupted summit data.
 */
export const detectImpossibleGradientAnomalies = (
  points: GPXPoint[],
  maxRealisticSlope: number = 40, // Slopes > 40% (e.g. 50%+) on non-rockclimbing roads/trails are almost certainly bad data
  maxGradientDelta: number = 55 // Instantaneous gradient reversals/shifts > 55% over short distances
): GradientAnomaly[] => {
  if (!points || points.length < 2) return [];

  const anomalies: GradientAnomaly[] = [];
  const cumDistKm = new Float64Array(points.length);
  const filledEle = new Float64Array(points.length);
  const tempPoints = points.map(p => ({ ...p }));
  interpolateMissingElevations(tempPoints);

  cumDistKm[0] = 0;
  filledEle[0] = tempPoints[0].ele ?? 0;

  for (let i = 1; i < points.length; i++) {
    filledEle[i] = tempPoints[i].ele ?? 0;
    cumDistKm[i] = cumDistKm[i - 1] + calculateDistance(points[i - 1], points[i]);
  }

  // 1. First, check for sharp summit needle spikes / culmination reversal anomalies
  for (let c = 1; c < points.length - 1; c++) {
    // Find window backwards
    let prevIdx = Math.max(0, c - 1);
    let d1 = (cumDistKm[c] - cumDistKm[prevIdx]) * 1000;
    while (prevIdx > 0 && d1 < 15 && c - prevIdx < 4) {
      prevIdx--;
      d1 = (cumDistKm[c] - cumDistKm[prevIdx]) * 1000;
    }

    // Find window forwards
    let nextIdx = Math.min(points.length - 1, c + 1);
    let d2 = (cumDistKm[nextIdx] - cumDistKm[c]) * 1000;
    while (nextIdx < points.length - 1 && d2 < 15 && nextIdx - c < 4) {
      nextIdx++;
      d2 = (cumDistKm[nextIdx] - cumDistKm[c]) * 1000;
    }

    if (d1 >= 5 && d1 <= 200 && d2 >= 5 && d2 <= 200) {
      const gradUp = ((filledEle[c] - filledEle[prevIdx]) / d1) * 100;
      const gradDown = ((filledEle[nextIdx] - filledEle[c]) / d2) * 100;
      const gradientDelta = gradUp - gradDown; // e.g. +35% then -35% -> delta = 70%

      const isNeedleSummit = gradUp > 20 && gradDown < -20 && (filledEle[c] - filledEle[prevIdx] >= 12) && (filledEle[c] - filledEle[nextIdx] >= 12);
      const isNeedleAbyss = gradUp < -20 && gradDown > 20 && (filledEle[prevIdx] - filledEle[c] >= 12) && (filledEle[nextIdx] - filledEle[c] >= 12);
      const isUpwardReversal = (isNeedleSummit || gradientDelta > maxGradientDelta) && (gradUp > 20 && gradDown < -20);
      const isDownwardReversal = (isNeedleAbyss || -gradientDelta > maxGradientDelta) && (gradUp < -20 && gradDown > 20);

      if (isUpwardReversal || isDownwardReversal) {
        if (isUpwardReversal) {
          // Expand backwards to base of the climb if continuous ascent
          while (prevIdx > 0 && filledEle[prevIdx - 1] < filledEle[prevIdx] && (cumDistKm[c] - cumDistKm[prevIdx - 1]) * 1000 <= 250) {
            prevIdx--;
          }
          // Expand forwards to base of descent if continuous descent
          while (nextIdx < points.length - 1 && filledEle[nextIdx + 1] < filledEle[nextIdx] && (cumDistKm[nextIdx + 1] - cumDistKm[c]) * 1000 <= 250) {
            nextIdx++;
          }
        } else {
          // Expand backwards to top of drop if continuous descent into abyss
          while (prevIdx > 0 && filledEle[prevIdx - 1] > filledEle[prevIdx] && (cumDistKm[c] - cumDistKm[prevIdx - 1]) * 1000 <= 250) {
            prevIdx--;
          }
          // Expand forwards to top of recovery if continuous ascent out of abyss
          while (nextIdx < points.length - 1 && filledEle[nextIdx + 1] > filledEle[nextIdx] && (cumDistKm[nextIdx + 1] - cumDistKm[c]) * 1000 <= 250) {
            nextIdx++;
          }
        }

        const totalDistMeters = Math.round((cumDistKm[nextIdx] - cumDistKm[prevIdx]) * 1000);
        const alreadyCovered = anomalies.some(a => (c >= a.startIndex && c <= a.endIndex) || (prevIdx <= a.endIndex && nextIdx >= a.startIndex));
        if (!alreadyCovered) {
          const eleDiffPeak = isUpwardReversal
            ? Math.round(filledEle[c] - Math.min(filledEle[prevIdx], filledEle[nextIdx]))
            : -Math.round(Math.max(filledEle[prevIdx], filledEle[nextIdx]) - filledEle[c]);
          anomalies.push({
            id: `summit-anomaly-${prevIdx}-${nextIdx}`,
            startIndex: prevIdx,
            endIndex: nextIdx,
            startDistKm: parseFloat(cumDistKm[prevIdx].toFixed(3)),
            endDistKm: parseFloat(cumDistKm[nextIdx].toFixed(3)),
            startEle: Math.round(filledEle[prevIdx]),
            endEle: Math.round(filledEle[nextIdx]),
            peakEle: Math.round(filledEle[c]),
            peakIndex: c,
            gradient: parseFloat(gradUp.toFixed(1)),
            gradientDelta: parseFloat(Math.abs(gradientDelta).toFixed(1)),
            distanceMeters: totalDistMeters,
            eleChangeMeters: eleDiffPeak,
            type: 'summit_anomaly',
            severity: 'error',
            description: `Fehlerhafte Gipfelspitze: Extreme Richtungsänderung der Steigung (Δ ${Math.abs(gradientDelta).toFixed(0)}%, ${gradUp > 0 ? '+' : ''}${Math.round(gradUp)}% ➔ ${gradDown > 0 ? '+' : ''}${Math.round(gradDown)}%) auf nur ${totalDistMeters}m`
          });
        }
      }
    }
  }

  // 2. Check point-to-point and short-segment extreme gradients (e.g. vertical cliff / barometric spike)
  let i = 0;
  while (i < points.length - 1) {
    let j = i + 1;
    let distMeters = (cumDistKm[j] - cumDistKm[i]) * 1000;

    // Expand search window up to 100m or 5 points if step distance is tiny (< 10m) to calculate meaningful gradient
    while (j < points.length - 1 && distMeters < 15 && j - i < 5) {
      j++;
      distMeters = (cumDistKm[j] - cumDistKm[i]) * 1000;
    }

    const eleDiff = filledEle[j] - filledEle[i];
    const absEleDiff = Math.abs(eleDiff);

    // Calculate segment gradient
    let grad = 0;
    if (distMeters > 0.5) {
      grad = (eleDiff / distMeters) * 100;
    }

    const absGrad = Math.abs(grad);

    // Skip if already inside or overlapping a detected summit anomaly
    const alreadyCovered = anomalies.some(a => (i <= a.endIndex && j >= a.startIndex));

    if (!alreadyCovered && ((absGrad > maxRealisticSlope && absEleDiff >= 12 && distMeters < 250) || (absEleDiff >= 25 && distMeters <= 40) || (absEleDiff >= 70 && distMeters < 150))) {
      // Find peak/extreme within the segment
      let peakIdx = i;
      let extremeEle = filledEle[i];
      for (let k = i; k <= j; k++) {
        if (absEleDiff > 0 && (eleDiff > 0 ? filledEle[k] > extremeEle : filledEle[k] < extremeEle)) {
          extremeEle = filledEle[k];
          peakIdx = k;
        }
      }

      const isSevere = absGrad > 65 || absEleDiff > 50;

      anomalies.push({
        id: `grad-anomaly-${i}-${j}`,
        startIndex: i,
        endIndex: j,
        startDistKm: parseFloat(cumDistKm[i].toFixed(3)),
        endDistKm: parseFloat(cumDistKm[j].toFixed(3)),
        startEle: Math.round(filledEle[i]),
        endEle: Math.round(filledEle[j]),
        peakEle: Math.round(extremeEle),
        peakIndex: peakIdx,
        gradient: parseFloat(grad.toFixed(1)),
        gradientDelta: parseFloat(absGrad.toFixed(1)),
        distanceMeters: Math.round(distMeters),
        eleChangeMeters: Math.round(eleDiff),
        type: absEleDiff >= 30 && distMeters <= 50 ? 'gradient_spike' : 'impossible_slope',
        severity: isSevere ? 'error' : 'warning',
        description: `Unmögliche Steigung: ${grad > 0 ? '+' : ''}${grad.toFixed(1)}% (${eleDiff > 0 ? '+' : ''}${Math.round(eleDiff)}m auf ${Math.round(distMeters)}m) – Wahrscheinlicher Höhenausreißer / fehlerhafte Gipfelhöhe`
      });

      i = j; // Skip past anomaly
      continue;
    }

    i++;
  }

  // Sort anomalies by start distance
  anomalies.sort((a, b) => a.startDistKm - b.startDistKm);

  return anomalies;
};

/**
 * One-Click Auto-Repair for Gradient & Elevation Anomalies:
 * Repairs impossible gradient cliffs and sharp false summit needle spikes.
 * Uses distance-weighted monotonic smooth interpolation between the clean base points.
 */
export const repairGradientAnomalies = (
  points: GPXPoint[],
  anomalies?: GradientAnomaly[]
): { repairedPoints: GPXPoint[]; fixedCount: number } => {
  if (!points || points.length < 3) {
    return { repairedPoints: points.map(p => ({ ...p })), fixedCount: 0 };
  }

  const initialDetected = anomalies && anomalies.length > 0 ? anomalies : detectImpossibleGradientAnomalies(points);
  if (initialDetected.length === 0) {
    return { repairedPoints: points.map(p => ({ ...p })), fixedCount: 0 };
  }

  const n = points.length;
  const repairedPoints = points.map(p => ({ ...p }));
  interpolateMissingElevations(repairedPoints);

  // Cumulative distance array for distance-weighted interpolation
  const cumDistMeters = new Float64Array(n);
  cumDistMeters[0] = 0;
  for (let i = 1; i < n; i++) {
    cumDistMeters[i] = cumDistMeters[i - 1] + calculateDistance(points[i - 1], points[i]) * 1000;
  }

  let fixedCount = 0;
  const maxAllowedSlope = 0.25; // 25% max repaired gradient (safely below 35% and 40% thresholds)

  for (let pass = 0; pass < 6; pass++) {
    const currentAnomalies = pass === 0 ? initialDetected : detectImpossibleGradientAnomalies(repairedPoints);
    if (currentAnomalies.length === 0) break;

    // Sort by startIndex and merge nearby/overlapping anomalies (e.g. entry + exit cliffs of a plateau spike)
    const sorted = [...currentAnomalies].sort((a, b) => a.startIndex - b.startIndex);
    const mergedSpans: { startIndex: number; endIndex: number }[] = [];
    for (const a of sorted) {
      const s = Math.max(0, Math.min(n - 1, a.startIndex));
      const e = Math.max(0, Math.min(n - 1, a.endIndex));
      if (mergedSpans.length === 0) {
        mergedSpans.push({ startIndex: s, endIndex: e });
      } else {
        const last = mergedSpans[mergedSpans.length - 1];
        const gapMeters = cumDistMeters[s] - cumDistMeters[last.endIndex];
        if (s <= last.endIndex + 10 || gapMeters <= 250) {
          last.endIndex = Math.max(last.endIndex, e);
        } else {
          mergedSpans.push({ startIndex: s, endIndex: e });
        }
      }
    }

    for (const span of mergedSpans) {
      // Step at least 1 index outside the anomaly when possible so endpoints do not sit on the spike point itself
      let sIdx = span.startIndex > 0 ? span.startIndex - 1 : 0;
      let eIdx = span.endIndex < n - 1 ? span.endIndex + 1 : n - 1;
      if (eIdx <= sIdx) continue;

      // Expand [sIdx, eIdx] outward until the linear bridging slope is <= maxAllowedSlope
      // and the immediate outer steps at sIdx and eIdx are also realistic.
      while (sIdx > 0 || eIdx < n - 1) {
        const spanDist = cumDistMeters[eIdx] - cumDistMeters[sIdx];
        const eleDiff = Math.abs((repairedPoints[eIdx].ele ?? 0) - (repairedPoints[sIdx].ele ?? 0));
        const bridgeSlopeOk = spanDist > 0.5 && eleDiff / spanDist <= maxAllowedSlope;

        let leftOk = true;
        if (sIdx > 0) {
          const dLeft = Math.max(1, cumDistMeters[sIdx] - cumDistMeters[sIdx - 1]);
          const diffLeft = Math.abs((repairedPoints[sIdx].ele ?? 0) - (repairedPoints[sIdx - 1].ele ?? 0));
          if (diffLeft / dLeft > 0.30 && diffLeft >= 8) leftOk = false;
        }

        let rightOk = true;
        if (eIdx < n - 1) {
          const dRight = Math.max(1, cumDistMeters[eIdx + 1] - cumDistMeters[eIdx]);
          const diffRight = Math.abs((repairedPoints[eIdx + 1].ele ?? 0) - (repairedPoints[eIdx].ele ?? 0));
          if (diffRight / dRight > 0.30 && diffRight >= 8) rightOk = false;
        }

        if (bridgeSlopeOk && leftOk && rightOk) break;

        if (!leftOk && sIdx > 0) {
          sIdx--;
        } else if (!rightOk && eIdx < n - 1) {
          eIdx++;
        } else {
          if (sIdx > 0) sIdx--;
          if (eIdx < n - 1) eIdx++;
        }
      }

      const startEle = repairedPoints[sIdx].ele ?? 0;
      const endEle = repairedPoints[eIdx].ele ?? 0;
      const totalSpanDist = cumDistMeters[eIdx] - cumDistMeters[sIdx];
      const absSpanDiff = Math.abs(endEle - startEle);

      if (totalSpanDist > 0 && absSpanDiff / totalSpanDist <= maxAllowedSlope) {
        // Linear distance-weighted interpolation across [sIdx, eIdx] without altering sIdx or eIdx
        for (let k = sIdx + 1; k < eIdx; k++) {
          const segDist = cumDistMeters[k] - cumDistMeters[sIdx];
          const t = Math.max(0, Math.min(1, segDist / totalSpanDist));
          repairedPoints[k].ele = Number((startEle + (endEle - startEle) * t).toFixed(1));
        }
      } else {
        // Whole track or boundary-attached barometric offset where total available distance is shorter than needed
        // Anchor on the clean side and propagate a smooth 25% slope limit all the way to the track boundary
        const leftCleanCount = span.startIndex;
        const rightCleanCount = n - 1 - span.endIndex;
        if (leftCleanCount >= rightCleanCount && span.startIndex > 0) {
          const anchorIdx = span.startIndex;
          for (let k = anchorIdx; k < n - 1; k++) {
            const stepMeters = Math.max(0, cumDistMeters[k + 1] - cumDistMeters[k]);
            const maxDelta = stepMeters * maxAllowedSlope;
            const curDelta = (repairedPoints[k + 1].ele ?? 0) - (repairedPoints[k].ele ?? 0);
            if (Math.abs(curDelta) > maxDelta) {
              repairedPoints[k + 1].ele = Number(((repairedPoints[k].ele ?? 0) + Math.sign(curDelta) * maxDelta).toFixed(1));
            }
          }
          for (let k = anchorIdx; k > 0; k--) {
            const stepMeters = Math.max(0, cumDistMeters[k] - cumDistMeters[k - 1]);
            const maxDelta = stepMeters * maxAllowedSlope;
            const curDelta = (repairedPoints[k - 1].ele ?? 0) - (repairedPoints[k].ele ?? 0);
            if (Math.abs(curDelta) > maxDelta) {
              repairedPoints[k - 1].ele = Number(((repairedPoints[k].ele ?? 0) + Math.sign(curDelta) * maxDelta).toFixed(1));
            }
          }
        } else {
          const anchorIdx = Math.min(n - 1, span.endIndex);
          for (let k = anchorIdx; k > 0; k--) {
            const stepMeters = Math.max(0, cumDistMeters[k] - cumDistMeters[k - 1]);
            const maxDelta = stepMeters * maxAllowedSlope;
            const curDelta = (repairedPoints[k - 1].ele ?? 0) - (repairedPoints[k].ele ?? 0);
            if (Math.abs(curDelta) > maxDelta) {
              repairedPoints[k - 1].ele = Number(((repairedPoints[k].ele ?? 0) + Math.sign(curDelta) * maxDelta).toFixed(1));
            }
          }
          for (let k = anchorIdx; k < n - 1; k++) {
            const stepMeters = Math.max(0, cumDistMeters[k + 1] - cumDistMeters[k]);
            const maxDelta = stepMeters * maxAllowedSlope;
            const curDelta = (repairedPoints[k + 1].ele ?? 0) - (repairedPoints[k].ele ?? 0);
            if (Math.abs(curDelta) > maxDelta) {
              repairedPoints[k + 1].ele = Number(((repairedPoints[k].ele ?? 0) + Math.sign(curDelta) * maxDelta).toFixed(1));
            }
          }
        }
      }

      if (pass === 0) {
        fixedCount++;
      }
    }
  }

  // Final safety guarantee: if any sharp reversal or residual cliff still triggers detectImpossibleGradientAnomalies,
  // apply local moving average / forward slope clamp until 0 anomalies remain.
  let safetyIter = 0;
  while (safetyIter < 5) {
    const remaining = detectImpossibleGradientAnomalies(repairedPoints);
    if (remaining.length === 0) break;
    for (const rem of remaining) {
      const s = Math.max(0, rem.startIndex - 2);
      const e = Math.min(n - 1, rem.endIndex + 2);
      const sEle = repairedPoints[s].ele ?? 0;
      const eEle = repairedPoints[e].ele ?? 0;
      const spanD = cumDistMeters[e] - cumDistMeters[s];
      for (let k = s + 1; k < e; k++) {
        const t = spanD > 0 ? (cumDistMeters[k] - cumDistMeters[s]) / spanD : 0.5;
        repairedPoints[k].ele = Number((sEle + (eEle - sEle) * t).toFixed(1));
      }
    }
    if (safetyIter >= 2) {
      for (let k = 0; k < n - 1; k++) {
        const stepMeters = Math.max(0, cumDistMeters[k + 1] - cumDistMeters[k]);
        const maxDelta = stepMeters * 0.22;
        const curDelta = (repairedPoints[k + 1].ele ?? 0) - (repairedPoints[k].ele ?? 0);
        if (Math.abs(curDelta) > maxDelta) {
          repairedPoints[k + 1].ele = Number(((repairedPoints[k].ele ?? 0) + Math.sign(curDelta) * maxDelta).toFixed(1));
        }
      }
    }
    safetyIter++;
  }

  return { repairedPoints, fixedCount: Math.max(1, fixedCount) };
};

/**
 * Repairs all gradient anomalies on a full GPXTrack and recalculates elevation/power/climb statistics.
 */
export const repairTrackGradientAnomalies = (
  track: GPXTrack,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): GPXTrack => {
  if (!track || !track.points || track.points.length < 3) return track;

  const { repairedPoints, fixedCount } = repairGradientAnomalies(track.points);
  if (fixedCount === 0) return track;

  const eleStats = calculateElevationStats(repairedPoints);
  const climbs = findClimbs(repairedPoints);
  const powerStats = calculatePowerStats(repairedPoints, ftp, userWeight, estimatedSpeed, track.activityType);

  return {
    ...track,
    points: repairedPoints,
    ascent: eleStats.ascent,
    descent: eleStats.descent,
    maxSlope: eleStats.maxSlope,
    climbs,
    powerStats
  };
};

export type ElevationFilterStrength = 'off' | 'light' | 'medium' | 'alpine_aggressive';

/**
 * Smart Elevation Noise Filter:
 * Implements moving-median and Savitzky-Golay / Gaussian weighted smoothing filters
 * that eliminate sensor jitter and barometric noise without shaving real peaks/summits.
 */
export const filterElevationProfile = (
  points: GPXPoint[],
  strength: ElevationFilterStrength = 'light'
): GPXPoint[] => {
  if (!points || points.length < 3 || strength === 'off') {
    return points.map(p => ({ ...p }));
  }

  const result = points.map(p => ({ ...p }));
  interpolateMissingElevations(result);

  const n = result.length;
  const rawEles = new Float64Array(n);
  const cumDistMeters = new Float64Array(n);
  cumDistMeters[0] = 0;

  for (let i = 0; i < n; i++) {
    rawEles[i] = result[i].ele ?? 0;
    if (i > 0) {
      cumDistMeters[i] = cumDistMeters[i - 1] + calculateDistance(result[i - 1], result[i]) * 1000;
    }
  }

  // Identify true local summits / crests so we never shave true peak heights
  const isLocalPeak = new Uint8Array(n);
  for (let i = 2; i < n - 2; i++) {
    const e = rawEles[i];
    if (e >= rawEles[i - 1] && e >= rawEles[i - 2] && e >= rawEles[i + 1] && e >= rawEles[i + 2]) {
      const prominence = e - Math.min(rawEles[i - 2], rawEles[i + 2]);
      if (prominence >= 2.0) {
        isLocalPeak[i] = 1; // Significant peak summit
      }
    }
  }

  // Window configurations (distance-based in meters)
  const windowDistance = strength === 'light' ? 30 : strength === 'medium' ? 80 : 160;

  // Step 1: Moving median filter (suppresses single-point spikes & sensor dropouts)
  const medianEles = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (isLocalPeak[i]) {
      medianEles[i] = rawEles[i];
      continue;
    }

    const windowVals: number[] = [];
    let left = i;
    while (left >= 0 && (cumDistMeters[i] - cumDistMeters[left]) <= windowDistance / 2) {
      windowVals.push(rawEles[left]);
      left--;
    }
    let right = i + 1;
    while (right < n && (cumDistMeters[right] - cumDistMeters[i]) <= windowDistance / 2) {
      windowVals.push(rawEles[right]);
      right++;
    }

    if (windowVals.length <= 2) {
      medianEles[i] = rawEles[i];
    } else {
      windowVals.sort((a, b) => a - b);
      const mid = Math.floor(windowVals.length / 2);
      medianEles[i] = windowVals.length % 2 !== 0 ? windowVals[mid] : (windowVals[mid - 1] + windowVals[mid]) / 2;
    }
  }

  // Step 2: Savitzky-Golay / Gaussian weighted smoothing with peak preservation
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1 || isLocalPeak[i]) {
      result[i].ele = Number(rawEles[i].toFixed(1));
      continue;
    }

    let weightedSum = 0;
    let totalWeight = 0;
    const sigma = windowDistance / 3;

    let left = i;
    while (left >= 0 && (cumDistMeters[i] - cumDistMeters[left]) <= windowDistance) {
      const d = cumDistMeters[i] - cumDistMeters[left];
      const weight = Math.exp(-(d * d) / (2 * sigma * sigma));
      weightedSum += medianEles[left] * weight;
      totalWeight += weight;
      left--;
    }

    let right = i + 1;
    while (right < n && (cumDistMeters[right] - cumDistMeters[i]) <= windowDistance) {
      const d = cumDistMeters[right] - cumDistMeters[i];
      const weight = Math.exp(-(d * d) / (2 * sigma * sigma));
      weightedSum += medianEles[right] * weight;
      totalWeight += weight;
      right++;
    }

    const smoothedVal = totalWeight > 0 ? weightedSum / totalWeight : medianEles[i];
    result[i].ele = Number(smoothedVal.toFixed(1));
  }

  return result;
};

/**
 * Applies elevation filtering directly to a track and updates its metrics.
 */
export const applyElevationFilterToTrack = (
  track: GPXTrack,
  strength: ElevationFilterStrength = 'medium',
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): GPXTrack => {
  if (!track || !track.points || track.points.length < 3 || strength === 'off') return track;

  const filteredPoints = filterElevationProfile(track.points, strength);
  const eleStats = calculateElevationStats(filteredPoints);
  const climbs = findClimbs(filteredPoints);
  const powerStats = calculatePowerStats(filteredPoints, ftp, userWeight, estimatedSpeed, track.activityType);

  return {
    ...track,
    points: filteredPoints,
    ascent: eleStats.ascent,
    descent: eleStats.descent,
    maxSlope: eleStats.maxSlope,
    climbs,
    powerStats
  };
};

export interface ClimbCriteria {
  type: 'standard' | 'strava' | 'garmin' | 'custom';
  minDistance: number;
  minGradient: number;
  minScore: number;
  smoothingWindow: number;
}

export const getActiveClimbCriteria = (): ClimbCriteria => {
  if (typeof window === 'undefined') {
    return { type: 'garmin', minDistance: 500, minGradient: 3.0, minScore: 1500, smoothingWindow: 30 };
  }
  try {
    const stored = localStorage.getItem('gpx_climb_criteria');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === 'object' && parsed.type) {
        return parsed;
      }
    }
  } catch (e) {}
  return { type: 'garmin', minDistance: 500, minGradient: 3.0, minScore: 1500, smoothingWindow: 30 };
};

/**
 * Barometric air density rho (kg/m³) at elevation (meters above sea level).
 * Standard ISA exponential atmosphere approximation (~1.225 at sea level, ~0.968 at 2000m).
 */
export const airDensityAtElevation = (elevationM: number = 0): number => {
  const safeEle = Number.isFinite(elevationM) ? Math.max(-300, Math.min(6000, elevationM)) : 0;
  return 1.225 * Math.exp(-safeEle / 8500);
};

/**
 * Resolves rolling resistance coefficient (Crr) from a road/trail surface tag.
 */
export const resolveSurfaceCrr = (surface?: string, fallbackCrr: number = 0.0045): number => {
  if (!surface) return fallbackCrr;
  const s = surface.toLowerCase();
  if (s.includes('asphalt') || s.includes('paved') || s.includes('beton') || s.includes('concrete') || s.includes('road')) {
    return 0.0040;
  }
  if (s.includes('fahrrad') || s.includes('radweg') || s.includes('cycleway')) {
    return 0.0042;
  }
  if (s.includes('pflaster') || s.includes('cobble') || s.includes('sett')) {
    return 0.0072;
  }
  if (s.includes('schotter') || s.includes('gravel') || s.includes('kies') || s.includes('compacted') || s.includes('fine_gravel')) {
    return 0.0065;
  }
  if (
    s.includes('wald') ||
    s.includes('trail') ||
    s.includes('pfad') ||
    s.includes('unbefestigt') ||
    s.includes('unpaved') ||
    s.includes('dirt') ||
    s.includes('earth') ||
    s.includes('mud') ||
    s.includes('sand') ||
    s.includes('grass')
  ) {
    return 0.0090;
  }
  return fallbackCrr;
};

/**
 * Checks whether a track contains genuine positive power-meter readings rather than
 * undefined, zero-padded, or corrupted sensor streams.
 */
export const hasGenuinePowerTelemetry = (points: GPXPoint[]): boolean => {
  if (!points || points.length === 0) return false;
  let positiveCount = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]?.power;
    if (typeof p === 'number' && Number.isFinite(p) && p > 0 && p <= 2500) {
      positiveCount++;
    }
  }
  const minRequired = points.length <= 20 ? Math.min(2, points.length) : Math.min(10, Math.max(3, Math.ceil(points.length * 0.05)));
  return positiveCount >= minRequired;
};

/**
 * Suppresses isolated single-point GPS elevation spikes (>15m jump over <40m step when both neighbors agree)
 * and computes a distance-based centered moving average.
 */
export const computeDistanceSmoothedElevations = (
  points: GPXPoint[],
  cumDistM: Float64Array,
  windowM: number = 60
): Float64Array => {
  const n = points.length;
  const filledEle = new Float64Array(n);
  if (n === 0) return filledEle;

  const tempPoints = points.map((p) => ({ ...p }));
  interpolateMissingElevations(tempPoints);
  for (let i = 0; i < n; i++) {
    filledEle[i] = Number.isFinite(tempPoints[i].ele as number) ? (tempPoints[i].ele as number) : 0;
  }

  // Despike isolated single-point altitude glitches (> 15m deviation from neighbor average over short horizontal steps)
  const despikedEle = new Float64Array(filledEle);
  for (let i = 1; i < n - 1; i++) {
    const stepPrev = cumDistM[i] - cumDistM[i - 1];
    const stepNext = cumDistM[i + 1] - cumDistM[i];
    if (stepPrev < 60 && stepNext < 60) {
      const neighborAvg = 0.5 * (filledEle[i - 1] + filledEle[i + 1]);
      const neighborDiff = Math.abs(filledEle[i + 1] - filledEle[i - 1]);
      const deviation = Math.abs(filledEle[i] - neighborAvg);
      if (deviation > 15 && neighborDiff < 10) {
        despikedEle[i] = neighborAvg;
      }
    }
  }

  const smoothedEle = new Float64Array(n);
  const halfWin = Math.max(5, windowM / 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    let j = i;
    while (j >= 0 && cumDistM[i] - cumDistM[j] <= halfWin) {
      sum += despikedEle[j];
      count++;
      j--;
    }
    j = i + 1;
    while (j < n && cumDistM[j] - cumDistM[i] <= halfWin) {
      sum += despikedEle[j];
      count++;
      j++;
    }
    smoothedEle[i] = count > 0 ? sum / count : despikedEle[i];
  }

  return smoothedEle;
};

export const findClimbs = (
  points: GPXPoint[],
  criteria: ClimbCriteria = getActiveClimbCriteria()
): ClimbSegment[] => {
  if (points.length < 5) return [];

  const minClimbDistance = Math.max(10, criteria.minDistance || 500);
  const minAvgGradient = criteria.minGradient ?? 3.0;
  const minScore = criteria.minScore || 0;
  const SMOOTH_WINDOW_M = Math.max(30, criteria.smoothingWindow || 30);

  // Calculate cumulative distance (meters)
  const cumDist = new Float64Array(points.length);
  cumDist[0] = 0;
  for (let i = 1; i < points.length; i++) {
    cumDist[i] = cumDist[i - 1] + calculateDistance(points[i - 1], points[i]) * 1000;
  }

  const smoothedEle = computeDistanceSmoothedElevations(points, cumDist, SMOOTH_WINDOW_M);

  const computeWindowMaxGradient = (startIdx: number, endIdx: number): number => {
    const WINDOW_M = 50;
    let maxGrad = 0;
    for (let idx = startIdx; idx <= endIdx; idx++) {
      let prevIdx = idx;
      while (prevIdx > startIdx && cumDist[idx] - cumDist[prevIdx] < WINDOW_M / 2) {
        prevIdx--;
      }
      let nextIdx = idx;
      while (nextIdx < endIdx && cumDist[nextIdx] - cumDist[idx] < WINDOW_M / 2) {
        nextIdx++;
      }
      const d = cumDist[nextIdx] - cumDist[prevIdx];
      if (d >= 15) {
        const g = ((smoothedEle[nextIdx] - smoothedEle[prevIdx]) / d) * 100;
        if (g > maxGrad) maxGrad = g;
      }
    }
    return Number(Math.min(35, Math.max(0, maxGrad)).toFixed(1));
  };

  const climbs: ClimbSegment[] = [];

  for (let i = 0; i < points.length - 2; i++) {
    // Look for a point at least minClimbDistance ahead
    for (let j = i + 1; j < points.length; j++) {
      const dist = cumDist[j] - cumDist[i];
      if (dist < minClimbDistance) continue;

      const eleDiff = smoothedEle[j] - smoothedEle[i];
      const avgGrad = (eleDiff / dist) * 100;

      if (avgGrad >= minAvgGradient) {
        // Optimize start point to lowest valley floor before climb
        let optStart = i;
        let minEleInStartWindow = smoothedEle[i];
        for (let k = Math.max(0, i - 10); k <= i; k++) {
          if (smoothedEle[k] < minEleInStartWindow) {
            minEleInStartWindow = smoothedEle[k];
            optStart = k;
          }
        }

        // Extend forward to find the true summit with dip-tolerance for false-flats/short hairpins
        let summitIndex = optStart;
        let summitEle = smoothedEle[optStart];

        for (let k = optStart; k <= j; k++) {
          if (smoothedEle[k] >= summitEle) {
            summitEle = smoothedEle[k];
            summitIndex = k;
          }
        }

        let k = j;
        while (k < points.length - 1) {
          const nextIdx = k + 1;
          const nextDist = cumDist[nextIdx] - cumDist[k];
          const nextEleDiff = smoothedEle[nextIdx] - smoothedEle[k];
          const segmentGrad = nextDist > 0 ? (nextEleDiff / nextDist) * 100 : 0;

          if (smoothedEle[nextIdx] > summitEle) {
            summitEle = smoothedEle[nextIdx];
            summitIndex = nextIdx;
          }

          const dropFromSummit = summitEle - smoothedEle[nextIdx];
          const distFromSummit = cumDist[nextIdx] - cumDist[summitIndex];

          // True summit reached criteria (tolerant of brief micro-dips on multi-step climbs):
          // 1. Sustained drop > 15m below summit peak
          // 2. Traveled > 200m past summit while dropping > 5m
          // 3. Real sustained steep descent (>= 40m step at < -3.5% grade or drop > 8m at < -3%)
          if (
            dropFromSummit > 15 ||
            (distFromSummit > 200 && dropFromSummit > 5) ||
            (nextDist >= 40 && segmentGrad < -3.5) ||
            (dropFromSummit > 8 && segmentGrad < -3.0)
          ) {
            break;
          }

          const currentOverallGrad =
            ((smoothedEle[nextIdx] - smoothedEle[optStart]) / Math.max(1, cumDist[nextIdx] - cumDist[optStart])) * 100;
          if (currentOverallGrad < minAvgGradient * 0.9 && dropFromSummit > 4) {
            break;
          }

          k = nextIdx;
        }

        // Refine summit index to highest smoothed peak in a small window around summitIndex
        let exactSummitIndex = summitIndex;
        let maxPeakEle = smoothedEle[summitIndex];
        const searchMin = Math.max(optStart, summitIndex - 6);
        const searchMax = Math.min(points.length - 1, summitIndex + 6);
        for (let r = searchMin; r <= searchMax; r++) {
          if (smoothedEle[r] > maxPeakEle) {
            maxPeakEle = smoothedEle[r];
            exactSummitIndex = r;
          }
        }

        const finalDist = cumDist[exactSummitIndex] - cumDist[optStart];
        const finalAscent = Math.max(0, smoothedEle[exactSummitIndex] - smoothedEle[optStart]);
        const finalAvgGrad = finalDist > 0 ? (finalAscent / finalDist) * 100 : 0;
        const finalScore = finalDist * finalAvgGrad;

        if (
          finalDist >= minClimbDistance &&
          finalAvgGrad >= minAvgGradient &&
          finalScore >= minScore &&
          exactSummitIndex > optStart
        ) {
          const maxWindowGrad = Math.max(finalAvgGrad, computeWindowMaxGradient(optStart, exactSummitIndex));
          climbs.push({
            startIndex: optStart,
            endIndex: exactSummitIndex,
            distance: finalDist,
            ascent: Math.round(finalAscent),
            avgGradient: finalAvgGrad,
            maxGradient: maxWindowGrad
          });
          i = exactSummitIndex;
          break;
        }
      } else if (avgGrad < -3) {
        break;
      }
    }
  }

  // Merge adjacent climbs separated only by a very short, shallow false-flat/dip
  if (climbs.length <= 1) return climbs;
  const merged: ClimbSegment[] = [climbs[0]];
  for (let idx = 1; idx < climbs.length; idx++) {
    const prev = merged[merged.length - 1];
    const curr = climbs[idx];
    const gapDist = cumDist[curr.startIndex] - cumDist[prev.endIndex];
    const dipDrop = Math.max(0, smoothedEle[prev.endIndex] - smoothedEle[curr.startIndex]);
    const combinedDist = cumDist[curr.endIndex] - cumDist[prev.startIndex];
    const combinedAscent = Math.max(0, smoothedEle[curr.endIndex] - smoothedEle[prev.startIndex]);
    const combinedGrad = combinedDist > 0 ? (combinedAscent / combinedDist) * 100 : 0;

    if (gapDist <= 300 && dipDrop <= 12 && combinedGrad >= minAvgGradient) {
      merged[merged.length - 1] = {
        startIndex: prev.startIndex,
        endIndex: curr.endIndex,
        distance: combinedDist,
        ascent: Math.round(combinedAscent),
        avgGradient: combinedGrad,
        maxGradient: Math.max(prev.maxGradient, curr.maxGradient)
      };
    } else {
      merged.push(curr);
    }
  }

  return merged;
};

export const estimateTrackPower = (
  points: GPXPoint[],
  weightKg: number = 75,
  speedKmh: number = 15,
  activityType?: 'cycling' | 'running',
  bikeWeightKg: number = 8.5
): GPXPoint[] => {
  const medianDtSec = estimateMedianSamplingIntervalSec(points);
  const cumDistM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    cumDistM[i] = cumDistM[i - 1] + calculateDistance(points[i - 1], points[i]) * 1000;
  }
  const eleSmoothed = computeDistanceSmoothedElevations(points, cumDistM, 60);

  if (activityType === 'running') {
    return points.map((p, i) => {
      if (typeof p.power === 'number' && Number.isFinite(p.power) && p.power > 0 && p.power <= 2500) {
        return p;
      }

      let slope = 0;
      let speedMs = Math.min(8.5, Math.max(0, speedKmh / 3.6));

      if (i > 0) {
        const pPrev = points[i - 1];
        const distKm = calculateDistance(pPrev, p);
        const distM = distKm * 1000;

        if (distM > 1) {
          const eleDiff = eleSmoothed[i] - eleSmoothed[i - 1];
          slope = eleDiff / distM;
        }

        const t1 = toDate(p.time);
        const t2 = toDate(pPrev.time);
        if (t1 && t2) {
          const dt = (t1.getTime() - t2.getTime()) / 1000;
          if (dt > 0) {
            if (dt >= 600 || isRecordingPauseGap(dt, distKm, medianDtSec)) {
              speedMs = 0;
            } else if (distM > 0) {
              speedMs = Math.min(8.5, distM / dt);
            }
          }
        }
      }

      const runningFactor = 1.04;
      let power = runningFactor * weightKg * speedMs;

      slope = Math.max(-0.25, Math.min(0.25, slope));
      if (slope > 0) {
        power *= 1 + slope * 3.6;
      } else if (slope < 0) {
        power *= Math.max(0.60, 1 + slope * 1.5);
      }

      if (speedMs < 0.2) {
        power = 0;
      }

      return {
        ...p,
        power: Math.round(power)
      };
    });
  }

  const totalMass = Math.max(35, weightKg) + Math.max(0, bikeWeightKg);
  const g = 9.81;
  const CdA = 0.34;
  const drivetrainEfficiency = 0.972;

  return points.map((p, i) => {
    if (typeof p.power === 'number' && Number.isFinite(p.power) && p.power > 0 && p.power <= 2500) {
      return p;
    }

    let slope = 0;
    let speedMs = Math.min(28, Math.max(0, speedKmh / 3.6));

    if (i > 0) {
      const pPrev = points[i - 1];
      const distKm = calculateDistance(pPrev, p);
      const distM = distKm * 1000;

      if (distM > 1) {
        const eleDiff = eleSmoothed[i] - eleSmoothed[i - 1];
        slope = eleDiff / distM;
      }

      const t1 = toDate(p.time);
      const t2 = toDate(pPrev.time);
      if (t1 && t2) {
        const dt = (t1.getTime() - t2.getTime()) / 1000;
        if (dt > 0) {
          if (dt >= 600 || isRecordingPauseGap(dt, distKm, medianDtSec)) {
            speedMs = 0;
          } else if (distM > 0) {
            speedMs = Math.min(28, distM / dt);
          }
        }
      }
    }

    slope = Math.max(-0.22, Math.min(0.22, slope));

    const rho = airDensityAtElevation(eleSmoothed[i]);
    const crr = resolveSurfaceCrr(p.surface, 0.0045);
    const fGrav = totalMass * g * Math.sin(Math.atan(slope));
    const fRoll = totalMass * g * Math.cos(Math.atan(slope)) * crr;
    const fAero = 0.5 * rho * CdA * speedMs * speedMs;

    const rawPower = (fGrav + fRoll + fAero) * speedMs;
    let power = rawPower / drivetrainEfficiency;

    if (slope < -0.04) {
      power = 0;
    } else {
      power = Math.max(10, Math.min(950, power));
    }

    if (speedMs < 0.2) {
      power = 0;
    }

    return {
      ...p,
      power: Math.round(power)
    };
  });
};

export const calculatePowerStats = (
  points: GPXPoint[],
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 15,
  activityType?: 'cycling' | 'running',
  bikeWeightKg: number = 8.5
): PowerStats | undefined => {
  // Distinguish genuine native power-meter readings from zero-only or missing streams
  const hasRealPower = hasGenuinePowerTelemetry(points);
  const processedPoints = hasRealPower
    ? points
    : estimateTrackPower(points, userWeight, estimatedSpeed, activityType, bikeWeightKg);

  const powerPoints = processedPoints.filter(
    (p) => typeof p.power === 'number' && Number.isFinite(p.power) && p.time
  );
  if (powerPoints.length < 2) return undefined;

  // 1. Smooth power data (5-point moving average, rejecting corrupted <0W or >2500W sensor spikes)
  const smoothedPower = processedPoints.map((p, i) => {
    if (typeof p.power !== 'number' || !Number.isFinite(p.power)) return undefined;
    const window = 2;
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - window); j <= Math.min(processedPoints.length - 1, i + window); j++) {
      const pj = processedPoints[j].power;
      if (typeof pj === 'number' && Number.isFinite(pj) && pj >= 0 && pj <= 2500) {
        sum += pj;
        count++;
      }
    }
    return count > 0 ? sum / count : undefined;
  });

  // 2. Time-weighted Average Power and Work (pause-aware!)
  const statsMedianDtSec = estimateMedianSamplingIntervalSec(processedPoints);
  let totalEnergy = 0;
  let totalTime = 0;
  const activeSegments: Array<{ dt: number; avgP: number }> = [];

  for (let i = 1; i < processedPoints.length; i++) {
    const p1 = processedPoints[i - 1];
    const p2 = processedPoints[i];
    const t1 = toDate(p1.time);
    const t2 = toDate(p2.time);
    if (smoothedPower[i - 1] !== undefined && smoothedPower[i] !== undefined && t1 && t2) {
      const dt = (t2.getTime() - t1.getTime()) / 1000;
      const distKm = calculateDistance(p1, p2);
      if (dt > 0 && dt < 600 && !isRecordingPauseGap(dt, distKm, statsMedianDtSec)) {
        const avgP = (smoothedPower[i]! + smoothedPower[i - 1]!) / 2;
        totalEnergy += avgP * dt;
        totalTime += dt;
        activeSegments.push({ dt, avgP });
      }
    }
  }
  const avgPower = totalTime > 0 ? totalEnergy / totalTime : 0;
  const work = totalEnergy / 1000;

  // 3. Max Power (from smoothed data)
  const validSmoothed = smoothedPower.filter((p): p is number => p !== undefined);
  const maxPower = validSmoothed.length > 0 ? Math.max(...validSmoothed) : 0;

  // 4. Build pause-free 1s active power stream for rolling bests & Normalized Power (NP)
  const activeSecTotal = Math.min(604800, Math.round(totalTime));
  if (activeSecTotal < 5 || activeSegments.length === 0) {
    return {
      avgPower,
      maxPower,
      best20s: avgPower,
      best1m: avgPower,
      best20m: avgPower,
      work,
      isEstimated: !hasRealPower
    };
  }

  const power1s = new Float32Array(activeSecTotal);
  let pCursor = 0;
  for (let s = 0; s < activeSegments.length && pCursor < activeSecTotal; s++) {
    const seg = activeSegments[s];
    const steps = Math.max(1, Math.round(seg.dt));
    for (let k = 0; k < steps && pCursor < activeSecTotal; k++) {
      power1s[pCursor++] = seg.avgP;
    }
  }
  const activeLength = Math.max(1, pCursor);

  const getBestRolling = (window: number) => {
    if (activeLength < window) return 0;
    let currentSum = 0;
    for (let i = 0; i < window; i++) currentSum += power1s[i];
    let maxSum = currentSum;
    for (let i = window; i < activeLength; i++) {
      currentSum += power1s[i] - power1s[i - window];
      if (currentSum > maxSum) maxSum = currentSum;
    }
    return maxSum / window;
  };

  // 5. Normalized Power (NP) over active moving time
  let normalizedPower = avgPower;
  if (activeLength >= 30) {
    let rollingSum30 = 0;
    for (let i = 0; i < 30; i++) rollingSum30 += power1s[i];

    let sumPowers = Math.pow(rollingSum30 / 30, 4);
    let count = 1;

    for (let i = 30; i < activeLength; i++) {
      rollingSum30 += power1s[i] - power1s[i - 30];
      sumPowers += Math.pow(rollingSum30 / 30, 4);
      count++;
    }
    normalizedPower = Math.pow(sumPowers / count, 0.25);
  }

  const safeFtp = ftp > 0 ? ftp : 250;
  const intensityFactor = normalizedPower / safeFtp;
  const tss = (totalTime * normalizedPower * intensityFactor) / (safeFtp * 36);
  const variabilityIndex = avgPower > 0 ? normalizedPower / avgPower : 1;

  return {
    avgPower,
    maxPower,
    best20s: getBestRolling(20),
    best1m: getBestRolling(60),
    best20m: getBestRolling(1200),
    normalizedPower,
    intensityFactor,
    tss,
    variabilityIndex,
    work,
    isEstimated: !hasRealPower
  };
};

export const formatPace = (durationSecs: number, distanceKm: number): string => {
  if (!distanceKm || !durationSecs) return "--:-- min/km";
  const paceTotalSec = durationSecs / distanceKm;
  if (paceTotalSec > 3600) return ">60:00 min/km";
  const roundedTotalSec = Math.round(paceTotalSec);
  const mins = Math.floor(roundedTotalSec / 60);
  const secs = roundedTotalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} min/km`;
};

export const getPaceString = (speedKmh: number): string => {
  if (!speedKmh || isNaN(speedKmh) || speedKmh <= 0.1) return "--:-- min/km";
  const paceMinKm = 60 / speedKmh;
  if (paceMinKm > 60) return ">60:00 min/km";
  const roundedTotalSec = Math.round(paceMinKm * 60);
  const mins = Math.floor(roundedTotalSec / 60);
  const secs = roundedTotalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} min/km`;
};

/**
 * Basic Haversine distance calculation in kilometers
 */
export const calculateDistance = (p1: GPXPoint, p2: GPXPoint): number => {
  const R = 6371; // Earth's radius in km
  const dLat = (p2.lat - p1.lat) * Math.PI / 180;
  const dLng = (p2.lng - p1.lng) * Math.PI / 180;
  const a = 
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(p1.lat * Math.PI / 180) * Math.cos(p2.lat * Math.PI / 180) * 
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const safeA = Math.max(0, Math.min(1, a));
  const c = 2 * Math.atan2(Math.sqrt(safeA), Math.sqrt(Math.max(0, 1 - safeA)));
  return R * c;
};

/**
 * Calculates the bearing between two points in degrees
 */
export const calculateBearing = (p1: GPXPoint, p2: GPXPoint): number => {
  const lat1 = p1.lat * Math.PI / 180;
  const lat2 = p2.lat * Math.PI / 180;
  const lon1 = p1.lng * Math.PI / 180;
  const lon2 = p2.lng * Math.PI / 180;

  const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) -
            Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  const θ = Math.atan2(y, x);
  return (θ * 180 / Math.PI + 360) % 360;
};

export const calculateElevationStats = (points: GPXPoint[]) => {
  let ascent = 0;
  let descent = 0;
  let maxSlope = 0;
  let totalDist = 0;

  if (points.length < 2) return { ascent, descent, maxSlope, totalDist };

  // Calculate cumulative distance for each point
  const cumDist = new Float64Array(points.length);
  const cumDistM = new Float64Array(points.length);
  cumDist[0] = 0;
  cumDistM[0] = 0;
  for (let i = 1; i < points.length; i++) {
    const d = calculateDistance(points[i - 1], points[i]);
    cumDist[i] = cumDist[i - 1] + d;
    cumDistM[i] = cumDist[i] * 1000;
    totalDist += d;
  }

  // 1. Pre-despike single-point altitude glitches & smooth elevation data (60m window)
  const smoothedEle = computeDistanceSmoothedElevations(points, cumDistM, 60);

  // 2. Calculate ascent/descent using a cumulative deadband filter to prevent noise while keeping gentle slopes
  let lastAcceptedEle = smoothedEle[0];
  const ELE_THRESHOLD = 1.5; // 1.5 meters threshold for robust noise filtering matching Garmin/Strava
  for (let i = 1; i < points.length; i++) {
    const e = smoothedEle[i];
    if (!isNaN(e)) {
      const diff = e - lastAcceptedEle;
      if (diff >= ELE_THRESHOLD) {
        ascent += diff;
        lastAcceptedEle = e;
      } else if (diff <= -ELE_THRESHOLD) {
        descent += Math.abs(diff);
        lastAcceptedEle = e;
      }
    }
  }

  // 3. Calculate point-by-point slope and max slope over a centered distance window (50 meters)
  const SLOPE_WINDOW_KM = 0.050; 
  
  for (let i = 0; i < points.length; i++) {
    points[i].dist = Number(cumDist[i].toFixed(3));

    if (isNaN(smoothedEle[i])) {
      if (points[i].slope === undefined) points[i].slope = 0;
      continue;
    }
    
    let prevIdx = i;
    while (prevIdx > 0 && cumDist[i] - cumDist[prevIdx] < SLOPE_WINDOW_KM / 2) {
      prevIdx--;
    }
    let nextIdx = i;
    while (nextIdx < points.length - 1 && cumDist[nextIdx] - cumDist[i] < SLOPE_WINDOW_KM / 2) {
      nextIdx++;
    }
    
    const dSum = cumDist[nextIdx] - cumDist[prevIdx];
    if (dSum >= 0.015) { // At least 15m to calculate a stable slope
      const eleDiff = smoothedEle[nextIdx] - smoothedEle[prevIdx];
      const ptSlope = Number(((eleDiff / (dSum * 1000)) * 100).toFixed(1));
      points[i].slope = ptSlope;
      if (ptSlope > maxSlope) {
        maxSlope = ptSlope;
      }
    } else {
      points[i].slope = 0;
    }
  }

  return { 
    ascent: Math.round(ascent), 
    descent: Math.round(descent), 
    maxSlope, 
    totalDist 
  };
};

export const calculateTrackCenterAndBounds = (track: GPXTrack): { centerLat: number; centerLng: number; minLat: number; maxLat: number; minLng: number; maxLng: number } | null => {
  if (!track || !track.points || track.points.length === 0) return null;
  const validPoints = track.points.filter(p => {
    const lat = typeof p.lat === 'number' ? p.lat : parseFloat(p.lat as any);
    const lng = typeof p.lng === 'number' ? p.lng : parseFloat(p.lng as any);
    return !isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  });
  if (validPoints.length === 0) return null;

  let minLat = validPoints[0].lat;
  let maxLat = validPoints[0].lat;
  let minLng = validPoints[0].lng;
  let maxLng = validPoints[0].lng;

  for (let i = 1; i < validPoints.length; i++) {
    const p = validPoints[i];
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }

  return {
    centerLat: (minLat + maxLat) / 2,
    centerLng: (minLng + maxLng) / 2,
    minLat,
    maxLat,
    minLng,
    maxLng
  };
};

export const normalizeSurfaceName = (rawSurface?: string): string => {
  if (!rawSurface) return 'Asphalt';
  const s = rawSurface.trim().toLowerCase();
  
  if (s.includes('schotter') || s.includes('gravel') || s.includes('dirt') || s.includes('unpaved') || s.includes('compacted') || s.includes('pebble') || s.includes('fine_gravel') || s.includes('grit')) {
    return 'Schotter';
  }
  if (s.includes('wald') || s.includes('trail') || s.includes('path') || s.includes('forest') || s.includes('ground') || s.includes('earth') || s.includes('singletrack') || s.includes('wood') || s.includes('grass')) {
    return 'Waldweg';
  }
  if (s.includes('fahrrad') || s.includes('radweg') || s.includes('cycleway') || s.includes('bike')) {
    return 'Fahrradweg';
  }
  if (s.includes('asphalt') || s.includes('paved') || s.includes('concrete') || s.includes('straß') || s.includes('strasse') || s.includes('road') || s.includes('tar') || s.includes('cement') || s.includes('cobblestone') || s.includes('paving')) {
    return 'Asphalt';
  }
  
  return rawSurface.charAt(0).toUpperCase() + rawSurface.slice(1);
};

export const calculateSurfaceStatsFromPoints = (points: GPXPoint[]): { type: string; distance: number }[] => {
  if (!points || points.length < 2) return [];
  
  let hasSurface = false;
  const surfaceDistances: Record<string, number> = {};

  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const stepDist = calculateDistance(p1, p2);
    const sType = p1.surface || p2.surface;
    if (sType) {
      hasSurface = true;
      const normType = normalizeSurfaceName(sType);
      surfaceDistances[normType] = (surfaceDistances[normType] || 0) + stepDist;
    }
  }

  if (!hasSurface) return [];

  return Object.entries(surfaceDistances)
    .map(([type, distance]) => ({ type, distance: Math.round(distance * 10) / 10 }))
    .filter(s => s.distance > 0)
    .sort((a, b) => b.distance - a.distance);
};

export const hydratePointsWithSurface = (points: GPXPoint[], surfaceStats: { type: string; distance: number }[], totalDist: number) => {
  if (!points || points.length === 0 || !surfaceStats || surfaceStats.length === 0) return;
  const numPts = points.length;
  const trackDist = totalDist > 0 ? totalDist : calculateElevationStats(points).totalDist;

  if (trackDist <= 0) {
    const defaultSurf = surfaceStats[0]?.type || 'Asphalt';
    points.forEach(p => { if (!p.surface) p.surface = defaultSurf; });
    return;
  }

  points.forEach((pt, idx) => {
    if (pt.surface) return;
    const currentDist = (idx / Math.max(1, numPts - 1)) * trackDist;
    let accDist = 0;
    let matchedType = surfaceStats[surfaceStats.length - 1].type;
    for (const stat of surfaceStats) {
      accDist += stat.distance;
      if (currentDist <= accDist) {
        matchedType = stat.type;
        break;
      }
    }
    pt.surface = matchedType;
  });
};

const HIGH_CONTRAST_COLORS = [
  '#2563eb', // Velo Royal Blue
  '#0284c7', // Ocean Sky Blue
  '#059669', // Emerald Green
  '#d97706', // Amber Gold
  '#6366f1', // Indigo Blue
  '#0891b2', // Teal
  '#dc2626', // Classic Crimson
  '#7c3aed', // Deep Violet
];

let colorIndex = 0;
const locationCache = new Map<string, string>();
const LOCATION_CACHE_MAX_SIZE = 500;

const setLocationCacheEntry = (key: string, value: string) => {
  if (locationCache.size >= LOCATION_CACHE_MAX_SIZE && !locationCache.has(key)) {
    const oldestKey = locationCache.keys().next().value;
    if (oldestKey !== undefined) locationCache.delete(oldestKey);
  }
  locationCache.set(key, value);
};

export const getLocationName = async (lat: number, lng: number): Promise<string> => {
  const fallback = `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  const cacheKey = `${lat.toFixed(2)}_${lng.toFixed(2)}`;
  if (locationCache.has(cacheKey)) {
    return locationCache.get(cacheKey)!;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=10&addressdetails=1`,
      {
        headers: {
          'Accept-Language': 'de-DE, de;q=0.9, en;q=0.8',
          'User-Agent': 'GPXRouteMasterApplet/1.0 (velo-route-master@local.dev)'
        },
        signal: controller.signal
      }
    );

    if (!response.ok) {
      return fallback;
    }

    const text = await response.text();
    if (!text || !text.startsWith('{')) {
      return fallback;
    }

    const data = JSON.parse(text);
    if (data && data.address) {
      const resolved = data.address.city || data.address.town || data.address.village || data.address.suburb || data.address.county || "Unbekannter Ort";
      setLocationCacheEntry(cacheKey, resolved);
      return resolved;
    }
    setLocationCacheEntry(cacheKey, fallback);
    return fallback;
  } catch {
    // Graceful fallback without poisoning cache on transient offline errors
    return fallback;
  } finally {
    clearTimeout(timeoutId);
  }
};

export const getGPXPoints = (xml: Document): Element[] => {
  try {
    const allElements = xml.getElementsByTagName("*");
    const trkpts: Element[] = [];
    const rtepts: Element[] = [];
    const wpts: Element[] = [];

    for (let i = 0; i < allElements.length; i++) {
      const elem = allElements[i];
      const localName = (elem.localName || elem.nodeName).toLowerCase();
      if (localName === "trkpt" || localName === "trackpoint") {
        trkpts.push(elem);
      } else if (localName === "rtept" || localName === "routepoint") {
        rtepts.push(elem);
      } else if (localName === "wpt" || localName === "waypoint") {
        wpts.push(elem);
      }
    }

    if (trkpts.length > 0) return trkpts;
    if (rtepts.length > 0) return rtepts;
    return wpts;
  } catch (e) {
    console.error("Error extracting GPX points:", e);
    return [];
  }
};

export const getChildNode = (parent: Element, tagName: string): Element | null => {
  try {
    let node: Element | null = null;
    if (!tagName.includes(':')) {
      try {
        node = parent.querySelector(tagName);
      } catch (e) {
        // ignore invalid query selector
      }
    }
    if (node) return node;

    // Direct match with colon support or querySelector with namespaces
    const escapedTag = tagName.replace(/:/g, '\\:');
    try {
      node = parent.querySelector(escapedTag);
      if (node) return node;
    } catch (e) {
      // ignore
    }

    const allChildren = parent.getElementsByTagName("*");
    const targetLower = tagName.toLowerCase();
    for (let i = 0; i < allChildren.length; i++) {
      const child = allChildren[i];
      const localName = (child.localName || "").toLowerCase();
      const nodeName = child.nodeName.toLowerCase();
      if (localName === targetLower || nodeName === targetLower || nodeName.endsWith(":" + targetLower)) {
        return child;
      }
    }
  } catch (e) {
    // ignore
  }
  return null;
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function inferWaypointCategoryFromSym(
  sym?: string,
  name?: string
): TrackWaypointCategory {
  const combined = `${sym || ''} ${name || ''}`.toLowerCase();
  if (/(lodging|\bhotel\b|\bpension\b|\bgasthof\b|\bhostel\b|\bcamp|h[üu]tte|\bmotel\b|\bchalet\b)/.test(combined)) {
    return 'hotel';
  }
  if (/(ground transportation|\btrain\b|\bbahnhof\b|\bstation\b|\btransit\b|\bgleis\b|s-bahn|u-bahn|\bferry\b)/.test(combined)) {
    return 'train';
  }
  if (/(\bwater\b|\bbrunnen\b|\bquelle\b|trinkwasser)/.test(combined)) {
    return 'water';
  }
  if (/(\brestaurant\b|\bcafe\b|\bcaf[eé]\b|b[äa]ckerei|\bbakery\b|\bfood\b|verpflegung|supermarkt|\beinkehr\b)/.test(combined)) {
    return 'food';
  }
  if (/(scenic|\bsummit\b|\bgipfel\b|\bpass\b|\bcol\b|\bjoch\b|\bpeak\b|aussicht)/.test(combined)) {
    return 'summit';
  }
  if (/(\bcity\b|\btown\b|\bvillage\b|\bort\b|\bstadt\b|\bdorf\b|\bplace\b)/.test(combined)) {
    return 'place';
  }
  return 'note';
}

export function buildHydratedTrackWaypoints(
  entries: ReadonlyArray<{
    name: string;
    lat: number;
    lng: number;
    ele?: number;
    note?: string;
    sym?: string;
  }>,
  trackPoints: readonly GPXPoint[]
): TrackWaypoint[] {
  if (!entries || entries.length === 0) return [];

  const cumKm: number[] = [];
  if (trackPoints.length > 0) {
    let acc = 0;
    cumKm.push(0);
    for (let i = 1; i < trackPoints.length; i++) {
      acc += calculateDistance(trackPoints[i - 1], trackPoints[i]);
      cumKm.push(acc);
    }
  }

  const hydrated: TrackWaypoint[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entries.length && hydrated.length < 200; i++) {
    const raw = entries[i];
    if (
      !Number.isFinite(raw.lat) ||
      !Number.isFinite(raw.lng) ||
      raw.lat < -90 ||
      raw.lat > 90 ||
      raw.lng < -180 ||
      raw.lng > 180
    ) {
      continue;
    }
    const cleanName = sanitizePlainText(raw.name || `Wegpunkt #${i + 1}`, 120) || `Wegpunkt #${i + 1}`;
    const dedupeKey = `${raw.lat.toFixed(5)},${raw.lng.toFixed(5)},${cleanName.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const cleanNote = raw.note ? sanitizePlainText(raw.note, 280) : undefined;
    const cleanSym = raw.sym ? sanitizePlainText(raw.sym, 48) : undefined;
    const category = inferWaypointCategoryFromSym(cleanSym, cleanName);

    let distanceAlongTrackKm: number | undefined;
    if (trackPoints.length > 0) {
      let bestIdx = 0;
      let bestDistKm = Infinity;
      const step = trackPoints.length > 2000 ? Math.ceil(trackPoints.length / 1000) : 1;
      for (let p = 0; p < trackPoints.length; p += step) {
        const d = calculateDistance(
          { lat: raw.lat, lng: raw.lng },
          trackPoints[p]
        );
        if (d < bestDistKm) {
          bestDistKm = d;
          bestIdx = p;
        }
      }
      if (step > 1) {
        const lo = Math.max(0, bestIdx - step);
        const hi = Math.min(trackPoints.length - 1, bestIdx + step);
        for (let p = lo; p <= hi; p++) {
          const d = calculateDistance(
            { lat: raw.lat, lng: raw.lng },
            trackPoints[p]
          );
          if (d < bestDistKm) {
            bestDistKm = d;
            bestIdx = p;
          }
        }
      }
      distanceAlongTrackKm = Number((cumKm[bestIdx] ?? 0).toFixed(2));
    }

    hydrated.push({
      id: `gpx-wpt-${i + 1}-${Math.abs(Math.round(raw.lat * 10000))}-${Math.abs(Math.round(raw.lng * 10000))}`,
      name: cleanName,
      category,
      lat: Number(raw.lat.toFixed(6)),
      lng: Number(raw.lng.toFixed(6)),
      ele: typeof raw.ele === 'number' && Number.isFinite(raw.ele) ? Number(raw.ele.toFixed(1)) : undefined,
      note: cleanNote || undefined,
      sym: cleanSym || undefined,
      distanceAlongTrackKm
    });
  }

  return hydrated;
}

export const validateGPX = (xmlString: string): { isValid: boolean; error?: string; warning?: string } => {
  try {
    // Security pre-check: block DOCTYPE/ENTITY/SYSTEM (XXE) and neutralize active XSS markup in GPX metadata
    const preCheck = preCheckGpxUploadContent(xmlString);
    if (preCheck.blocked) {
      return { isValid: false, error: preCheck.error };
    }
    const safeXml = preCheck.sanitizedXml ?? xmlString;

    const parser = new DOMParser();
    const xml = parser.parseFromString(safeXml, "text/xml");
    
    // Check for XML parsing errors
    const parserError = xml.getElementsByTagName("parsererror");
    if (parserError.length > 0) {
      return { isValid: false, error: "Ungültiges XML-Format." };
    }

    // Check for root <gpx> element (ignoring namespace or casing)
    const rootName = (xml.documentElement.localName || xml.documentElement.nodeName).toLowerCase().split(":").pop();
    if (rootName !== "gpx") {
      // Find out if we have any trackpoints anyway
      const ptsCount = getGPXPoints(xml).length;
      if (ptsCount === 0) {
        return { isValid: false, error: "Keine gültige GPX-Datei (Root-Element fehlt)." };
      }
    }

    // Check for any points (trackpoints, routepoints, or waypoints)
    const pts = getGPXPoints(xml);
    if (pts.length === 0) {
      return { isValid: false, error: "Die Datei enthält keine gültigen Trackpunkte oder Routepunkte." };
    }

    return { isValid: true };
  } catch (e) {
    return { isValid: false, error: "Fehler beim Validieren der Datei." };
  }
};

export const detectActivityType = (
  points: GPXPoint[],
  name: string,
  fileName: string,
  explicitSport?: string
): 'cycling' | 'running' => {
  const sportLower = (explicitSport || '').toLowerCase();
  if (sportLower) {
    if (
      sportLower.includes('cycl') ||
      sportLower.includes('rad') ||
      sportLower.includes('bike') ||
      sportLower.includes('gravel') ||
      sportLower.includes('mtb') ||
      sportLower.includes('biking')
    ) {
      return 'cycling';
    }
    if (
      sportLower.includes('run') ||
      sportLower.includes('lauf') ||
      sportLower.includes('jog') ||
      sportLower.includes('walk') ||
      sportLower.includes('hik') ||
      sportLower.includes('wander')
    ) {
      return 'running';
    }
  }

  const rawCombined = (name + " " + fileName).toLowerCase();
  const combined = rawCombined.replace(/umrundung|rundkurs|rundfahrt|rundstrecke|rundwander|rund um|runde/g, ' ');
  const cyclingKeywords = [
    'cycling', 'cycle', 'cycl', 'bike', 'biking', 'radfahren', 'radtour', 'radmarathon',
    'radfahrt', 'radrennen', 'rennrad', 'gravel', 'mtb', 'mountainbike', 'ebike', 'e-bike',
    'pedelec', 'bikepacking', 'velo', 'enduro', 'downhill', 'singletrail', 'zeitfahren',
    'chrono', 'cyclocross'
  ];
  for (const kw of cyclingKeywords) {
    if (combined.includes(kw)) return 'cycling';
  }
  if (/\brad\b/i.test(combined)) return 'cycling';

  const keywords = [
    'run', 'lauf', 'jog', 'walk', 'hik', 'hiking', 'running', 'laufen', 'jogging',
    'spazier', 'wander', 'pace', 'lauft', 'marathon', 'halbmarathon', 'trail',
    'trailrun', 'ultratrail', 'dauerlauf', 'tempodauerlauf', 'crosslauf', 'berglauf'
  ];
  for (const kw of keywords) {
    if (combined.includes(kw)) return 'running';
  }

  // Speed check (pause-aware, accounting for high-speed cycling descents)
  const hasTime = points.filter(p => p.time !== undefined);
  if (hasTime.length > 5) {
    const medianDt = estimateMedianSamplingIntervalSec(hasTime);
    let distSum = 0;
    let timeSum = 0;
    let maxStepSpeedKmh = 0;
    for (let i = 1; i < hasTime.length; i++) {
      const pPrev = hasTime[i - 1];
      const pCurr = hasTime[i];
      const d = calculateDistance(pPrev, pCurr);
      const t1 = toDate(pCurr.time);
      const t2 = toDate(pPrev.time);
      const dt = t1 && t2 ? (t1.getTime() - t2.getTime()) / 1000 : 0;
      if (dt > 0 && !isRecordingPauseGap(dt, d, medianDt)) {
        distSum += d;
        timeSum += dt;
        if (dt >= 1 && d > 0.005) {
          const stepKmh = (d / dt) * 3600;
          if (stepKmh < 110 && stepKmh > maxStepSpeedKmh) {
            maxStepSpeedKmh = stepKmh;
          }
        }
      }
    }
    if (timeSum > 0) {
      const avgKmh = distSum / (timeSum / 3600);
      if (avgKmh < 15.5 && maxStepSpeedKmh < 38) {
        return 'running';
      }
    }
  }
  return 'cycling';
};

/**
 * Strips German loop/round-trip words ("Runde", "Umrundung", etc.) before substring-matching "run".
 */
export function stripGermanRoundTokens(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/umrundung|rundkurs|rundfahrt|rundstrecke|rundwander|rund um|runde/g, ' ');
}

export function isEBikeType(type?: string, name?: string): boolean {
  const combined = `${type || ''} ${name || ''}`.toLowerCase();
  if (!combined.trim()) return false;
  return /\b(e[-_ ]?bike|e[-_ ]?biking|pedelec|e[-_ ]?mtb|emtb|e[-_ ]?mountain|e[-_ ]?road|e[-_ ]?gravel)\b/.test(combined) ||
    combined.includes('e_bik') ||
    combined.includes('ebike') ||
    combined.includes('e-bike') ||
    combined.includes('pedelec');
}

export function isStopWatchType(type: string | undefined): boolean {
  const t = (type || '').toLowerCase().trim();
  return t.includes('stop_watch') || t.includes('stopwatch');
}

export function isCyclingType(type: string | undefined, name?: string): boolean {
  if (!type && !name) return false;
  const t = (type || '').toLowerCase().trim();
  if (t) {
    if (
      t.includes('cycl') ||
      t.includes('bike') ||
      t.includes('biking') ||
      t.includes('rad') ||
      t.includes('gravel') ||
      t.includes('mtb') ||
      t.includes('virtual_ride') ||
      t.includes('spin') ||
      t.includes('rennrad') ||
      t.includes('ebike') ||
      t.includes('e-bike') ||
      t.includes('pedelec') ||
      t === 'ride'
    ) {
      return true;
    }
    if (t !== 'other' && t !== 'unknown' && t !== 'uncategorized') {
      return false;
    }
  }
  const n = stripGermanRoundTokens(name || '');
  return (
    n.includes('cycl') ||
    n.includes('bike') ||
    n.includes('biking') ||
    n.includes('rad') ||
    n.includes('fahrrad') ||
    n.includes('rennrad') ||
    n.includes('gravel') ||
    n.includes('mtb') ||
    n.includes('virtual_ride') ||
    n.includes('spin') ||
    n.includes('ebike') ||
    n.includes('e-bike') ||
    n.includes('pedelec')
  );
}

export function isRunningType(type: string | undefined, name?: string): boolean {
  if (!type && !name) return false;
  if (isCyclingType(type, name)) return false;
  const t = (type || '').toLowerCase().trim();
  if (t) {
    if (
      t.includes('run') ||
      t.includes('lauf') ||
      t.includes('jog') ||
      t.includes('walk') ||
      t.includes('hik') ||
      t.includes('wander') ||
      t.includes('treadmill')
    ) {
      return true;
    }
    if (t !== 'other' && t !== 'unknown' && t !== 'uncategorized') {
      return false;
    }
  }
  const n = stripGermanRoundTokens(name || '');
  return (
    n.includes('run') ||
    n.includes('lauf') ||
    n.includes('jog') ||
    n.includes('walk') ||
    n.includes('hik') ||
    n.includes('wander') ||
    n.includes('marathon')
  );
}

export function isStrictCyclingType(type: string | undefined, name?: string): boolean {
  if (isStopWatchType(type)) return false;
  return isCyclingType(type, name);
}

export function isStrictRunningType(type: string | undefined, name?: string): boolean {
  const t = (type || '').toLowerCase().trim();
  if (
    isStopWatchType(t) ||
    t.includes('walk') ||
    t.includes('hik') ||
    t.includes('wander') ||
    isCyclingType(type, name)
  ) {
    return false;
  }
  if (t) {
    if (t.includes('run') || t.includes('lauf') || t.includes('jog') || t.includes('treadmill')) {
      return true;
    }
    if (t !== 'other' && t !== 'unknown' && t !== 'uncategorized') {
      return false;
    }
  }
  const n = stripGermanRoundTokens(name || '');
  return n.includes('run') || n.includes('lauf') || n.includes('jog') || n.includes('marathon');
}

export const hasRealGpsData = (track: Partial<GPXTrack> | null | undefined): boolean => {
  if (!track) return false;
  if (track.isVirtual === true) return false;
  if (Array.isArray(track.tags) && track.tags.some((t) => String(t).trim().toLowerCase() === 'indoor/virtuell')) {
    return false;
  }
  if ((track as any).rawFileDetails?.metadata?.isVirtual === true) {
    return false;
  }
  const pts = track.points;
  if (!Array.isArray(pts) || pts.length < 2) return false;

  let validCount = 0;
  let firstValid: { lat: number; lng: number } | null = null;
  let lastValid: { lat: number; lng: number } | null = null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) continue;
    const lat = typeof p.lat === 'number' ? p.lat : parseFloat(String(p.lat));
    const lng = typeof p.lng === 'number' ? p.lng : parseFloat(String(p.lng));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) continue;

    validCount++;
    if (!firstValid) firstValid = { lat, lng };
    lastValid = { lat, lng };
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  if (validCount < 2) return false;
  if (Math.abs(maxLat - minLat) < 1e-6 && Math.abs(maxLng - minLng) < 1e-6) {
    return false;
  }
  // Reject 2-point straight-line seed stubs spanning > 1 km regardless of timestamps/elevation
  if (validCount === 2 && firstValid && lastValid && calculateDistance(firstValid, lastValid) > 1.0) {
    return false;
  }
  return true;
};

export const parseGPX = async (xmlString: string, fileName: string): Promise<GPXTrack | null> => {
  const preCheck = preCheckGpxUploadContent(xmlString);
  if (preCheck.blocked) {
    console.error("GPX Validation Error:", preCheck.error);
    return null;
  }
  const safeXml = preCheck.sanitizedXml ?? xmlString;
  const validation = validateGPX(safeXml);
  if (!validation.isValid) {
    console.error("GPX Validation Error:", validation.error);
    return null;
  }

  try {
    const parser = new DOMParser();
    const xml = parser.parseFromString(safeXml, "text/xml");
    const trkpts = getGPXPoints(xml);
    
    // Try to extract name, description, and metadata timestamp from GPX XML
    const gpxNameNode = xml.querySelector("gpx > metadata > name") || xml.querySelector("gpx > name") || xml.querySelector("trk > name") || xml.querySelector("rte > name");
    const parsedGpxName = gpxNameNode?.textContent?.trim() || "";

    const gpxDescNode = xml.querySelector("gpx > metadata > desc") || xml.querySelector("gpx > desc") || xml.querySelector("trk > desc") || xml.querySelector("rte > desc") || xml.querySelector("gpx > metadata > comment") || xml.querySelector("gpx > comment");
    const parsedGpxDesc = gpxDescNode?.textContent?.trim() || "";

    const metadataTimeRaw =
      xml.querySelector("gpx > metadata > time")?.textContent?.trim() ||
      xml.querySelector("trk > time")?.textContent?.trim() ||
      xml.querySelector("rte > time")?.textContent?.trim() ||
      undefined;
    const metadataDate = metadataTimeRaw ? toDate(metadataTimeRaw) : undefined;

    const rawPoints: GPXPoint[] = Array.from(trkpts).map((pt) => {
      const latAttr = pt.getAttribute("lat") || pt.getAttribute("latitude") || "0";
      const lngAttr = pt.getAttribute("lon") || pt.getAttribute("lng") || pt.getAttribute("longitude") || "0";
      const lat = parseFloat(latAttr);
      const lng = parseFloat(lngAttr);
      const eleNode = getChildNode(pt, "ele");
      const ele = eleNode ? parseFloat(eleNode.textContent || "0") : undefined;
      const timeStr = getChildNode(pt, "time")?.textContent;
      const time = timeStr ? new Date(timeStr) : undefined;
      
      // Extract power from extensions
      let power: number | undefined;
      const powerNode = getChildNode(pt, "power");
      if (powerNode) {
        power = parseFloat(powerNode.textContent || "0");
      }

      // Extract HR from extensions
      let hr: number | undefined;
      const hrNode = getChildNode(pt, "hr");
      if (hrNode) {
        hr = parseInt(hrNode.textContent || "0", 10);
      }

      // Extract Cadence from extensions
      let cadence: number | undefined;
      const cadNode = getChildNode(pt, "cad");
      if (cadNode) {
        cadence = parseInt(cadNode.textContent || "0", 10);
      }

      // Extract Surface from extensions or comment tags
      let surface: string | undefined;
      const surfaceNode = getChildNode(pt, "surface") || getChildNode(pt, "brouter:surface") || getChildNode(pt, "komoot:surface");
      if (surfaceNode && surfaceNode.textContent?.trim()) {
        surface = normalizeSurfaceName(surfaceNode.textContent);
      } else {
        const cmtNode = getChildNode(pt, "cmt") || getChildNode(pt, "comment");
        if (cmtNode && cmtNode.textContent) {
          const cmtText = cmtNode.textContent.toLowerCase();
          if (cmtText.includes("surface:") || cmtText.includes("untergrund:")) {
            const parts = cmtText.split(/surface:|untergrund:/i);
            if (parts[1]) {
              surface = normalizeSurfaceName(parts[1].trim());
            }
          }
        }
      }

      return { lat, lng, ele, time, power, hr, cadence, surface };
    });

    const points = sanitizeGPXPoints(rawPoints);

    // Validate elevation data existence and provide a meaningful default if missing
    interpolateMissingElevations(points);

    const hasTimestamps = points.some(p => toDate(p.time) !== undefined);
    const firstAuthenticPointDate = points.map(p => toDate(p.time)).find((d): d is Date => d !== undefined);
    const authenticDateCreated = (firstAuthenticPointDate || metadataDate)?.toISOString();

    if (!hasTimestamps && points.length > 0) {
      // Only fill relative pacing timestamps when the GPX lacks per-point <time> tags;
      // anchor to GPX metadata <time> when present instead of overwriting with today's clock.
      let currentTimeMs = metadataDate ? metadataDate.getTime() : Date.now() - 3600 * 2000;
      points[0].time = new Date(currentTimeMs);
      for (let i = 1; i < points.length; i++) {
        const distKm = calculateDistance(points[i - 1], points[i]);
        const timeDeltaHours = distKm / 20.0; // 20 km/h baseline speed
        currentTimeMs += timeDeltaHours * 3600 * 1000;
        points[i].time = new Date(currentTimeMs);
      }
    }

    let activityName = parsedGpxName;
    if (!activityName || activityName === "0" || activityName.trim() === "") {
      const firstPoint = points.find(p => p.time !== undefined) || points[0];
      const startDate = firstPoint?.time || new Date();
      const dateStr = startDate.toLocaleDateString('de-DE', { 
        year: 'numeric', 
        month: '2-digit', 
        day: '2-digit' 
      });
      const timeStr = startDate.toLocaleTimeString('de-DE', { 
        hour: '2-digit', 
        minute: '2-digit' 
      });
      
      activityName = `${dateStr}, ${timeStr}`;
      if (firstPoint?.lat !== undefined && firstPoint?.lng !== undefined) {
        const location = await getLocationName(firstPoint.lat, firstPoint.lng);
        activityName += ` (${location})`;
      } else {
        activityName += ` - ${fileName.replace(/\.[^/.]+$/, "") || "Unbenannter Track"}`;
      }
    }

    // Extract activity type from GPX XML type tag or heuristic
    const typeNode = xml.querySelector("trk > type") || xml.querySelector("gpx > metadata > type") || xml.querySelector("type");
    const parsedType = typeNode?.textContent?.trim().toLowerCase() || "";
    let activityType: 'cycling' | 'running';
    if (parsedType.includes('cycl') || parsedType.includes('bike') || parsedType.includes('rad') || parsedType.includes('ride') || parsedType.includes('gravel') || parsedType.includes('mtb')) {
      activityType = 'cycling';
    } else if (parsedType.includes('run') || parsedType.includes('lauf') || parsedType.includes('jog') || parsedType.includes('walk') || parsedType.includes('hik') || parsedType.includes('trail')) {
      activityType = 'running';
    } else {
      activityType = detectActivityType(points, activityName, fileName);
    }
    const { ascent, descent, maxSlope, totalDist: rawTotalDist } = calculateElevationStats(points);
    const activeStats = computeActiveTrackStats(points);
    const totalDist =
      activeStats.hasTimestamps &&
      activeStats.pauseDurationSeconds > 0 &&
      activeStats.activeDistanceKm > 0.05 &&
      activeStats.rawDistanceKm - activeStats.activeDistanceKm > 0.02
        ? activeStats.activeDistanceKm
        : rawTotalDist;

    const powerStats = calculatePowerStats(points, 250, 75, 15, activityType);
    
    const realSurfaceStats = calculateSurfaceStatsFromPoints(points);
    const surfaceStats = realSurfaceStats;
    hydratePointsWithSurface(points, surfaceStats, totalDist);

    const climbs = findClimbs(points);
    
    let duration: number | undefined;
    const trackHasTimestamps = points.some(p => p.time !== undefined);
    if (trackHasTimestamps && points.length > 1) {
      if (activeStats.activeDurationSeconds > 0) {
        duration = activeStats.activeDurationSeconds;
      } else if (activeStats.grossElapsedSeconds > 0) {
        duration = activeStats.grossElapsedSeconds;
      }
    }

    const color = HIGH_CONTRAST_COLORS[colorIndex % HIGH_CONTRAST_COLORS.length];
    colorIndex++;

    // Extrakt für GPX-Rohdaten
    const creator = xml.querySelector("gpx")?.getAttribute("creator") || undefined;
    const version = xml.querySelector("gpx")?.getAttribute("version") || undefined;
    const wpts = xml.querySelectorAll("gpx > wpt");
    const rawRecords: { type: string; data: Record<string, any> }[] = [];
    const parsedWptEntries: Array<{
      name: string;
      lat: number;
      lng: number;
      ele?: number;
      note?: string;
      sym?: string;
    }> = [];

    // Erfasse Waypoints als Rohdaten-Sätze und strukturierte TrackWaypoints
    wpts.forEach((wpt, i) => {
      const rawName = wpt.querySelector("name")?.textContent || `Wegpunkt #${i + 1}`;
      const rawLat = wpt.getAttribute("lat");
      const rawLon = wpt.getAttribute("lon");
      const rawEle = wpt.querySelector("ele")?.textContent || undefined;
      const rawDesc = wpt.querySelector("desc")?.textContent || undefined;
      const rawSym = wpt.querySelector("sym")?.textContent || undefined;
      if (i < 100) {
        rawRecords.push({
          type: 'waypoint',
          data: {
            name: rawName,
            lat: rawLat,
            lon: rawLon,
            ele: rawEle,
            desc: rawDesc,
            sym: rawSym,
          }
        });
      }
      if (parsedWptEntries.length < 200) {
        const latNum = rawLat !== null ? parseFloat(rawLat) : NaN;
        const lngNum = rawLon !== null ? parseFloat(rawLon) : NaN;
        const eleNum = rawEle !== undefined ? parseFloat(rawEle) : NaN;
        if (
          Number.isFinite(latNum) &&
          Number.isFinite(lngNum) &&
          latNum >= -90 &&
          latNum <= 90 &&
          lngNum >= -180 &&
          lngNum <= 180
        ) {
          parsedWptEntries.push({
            name: rawName,
            lat: latNum,
            lng: lngNum,
            ele: Number.isFinite(eleNum) ? eleNum : undefined,
            note: rawDesc,
            sym: rawSym,
          });
        }
      }
    });

    const hydratedWaypoints = buildHydratedTrackWaypoints(parsedWptEntries, points);

    // Erfasse Metadaten-Infos
    const boundsNode = xml.querySelector("gpx > metadata > bounds");
    if (boundsNode) {
      rawRecords.push({
        type: 'bounds',
        data: {
          minlat: boundsNode.getAttribute("minlat") || '',
          minlon: boundsNode.getAttribute("minlon") || '',
          maxlat: boundsNode.getAttribute("maxlat") || '',
          maxlon: boundsNode.getAttribute("maxlon") || ''
        }
      });
    }

    const metadataTime = xml.querySelector("gpx > metadata > time")?.textContent;
    if (metadataTime) {
      rawRecords.push({
        type: 'metadata_time',
        data: { timestamp: metadataTime }
      });
    }

    const trks = xml.querySelectorAll("gpx > trk");
    trks.forEach((trk, i) => {
      rawRecords.push({
        type: 'track_info',
        data: {
          index: i + 1,
          name: trk.querySelector("name")?.textContent || `Track #${i+1}`,
          desc: trk.querySelector("desc")?.textContent || '',
          pointsCount: trk.querySelectorAll("trkpt").length
        }
      });
    });

    const rawTrack: GPXTrack = {
      id: crypto.randomUUID ? crypto.randomUUID() : `track-${Date.now()}-${Math.random()}`,
      name: activityName,
      points,
      color,
      distance: totalDist,
      ascent,
      descent,
      maxSlope,
      visible: true,
      activityType,
      powerStats,
      surfaceStats,
      climbs,
      duration,
      hasTimestamps,
      dateCreated: authenticDateCreated,
      description: parsedGpxDesc,
      ...(hydratedWaypoints.length > 0 ? { waypoints: hydratedWaypoints } : {}),
      rawFileDetails: {
        fileType: 'gpx',
        fileName,
        metadata: {
          creator,
          version,
          rawRecords
        }
      }
    };

    return sanitizeTrackMetadata(rawTrack).track;
  } catch (error) {
    console.error("Error parsing GPX:", error);
    return null;
  }
};

export const mergeTracks = (tracks: GPXTrack[]): GPXTrack => {
  const combinedPoints: GPXPoint[] = tracks.flatMap(t => t.points);
  const names = tracks.map(t => t.name).join(" → ");
  const { ascent, descent, maxSlope, totalDist } = calculateElevationStats(combinedPoints);
  const activityType = tracks[0]?.activityType || 'cycling';
  const powerStats = calculatePowerStats(combinedPoints, 250, 75, 15, activityType);
  
  const realSurfaceStats = calculateSurfaceStatsFromPoints(combinedPoints);
  const surfaceStats = realSurfaceStats;
  hydratePointsWithSurface(combinedPoints, surfaceStats, totalDist);

  const climbs = findClimbs(combinedPoints);
  
  let duration = 0;
  const firstTime = combinedPoints[0]?.time;
  const lastTime = combinedPoints[combinedPoints.length - 1]?.time;
  if (firstTime && lastTime) {
    duration = Math.max(0, Math.round((lastTime.getTime() - firstTime.getTime()) / 1000));
  } else {
    duration = tracks.reduce((acc, t) => acc + (t.duration || 0), 0);
  }

  const hasTimestamps = combinedPoints.some(p => p.time !== undefined);

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `merged-${Date.now()}-${Math.random()}`,
    name: `Kombiniert: ${names.substring(0, 40)}${names.length > 40 ? '...' : ''}`,
    points: combinedPoints,
    color: "#ef4444",
    distance: totalDist,
    ascent,
    descent,
    maxSlope,
    visible: true,
    activityType,
    duration,
    hasTimestamps,
    powerStats,
    surfaceStats,
    climbs
  };
};

/**
 * Reverses the directional flow of a GPX track, recalculating ascent, descent, max slope,
 * power statistics, climbs, and maintaining forward chronological timestamps if present.
 */
export const reverseTrack = (
  track: GPXTrack, 
  ftp: number = 250, 
  userWeight: number = 75, 
  speed: number = 25
): GPXTrack => {
  if (!track || !track.points || track.points.length === 0) return track;

  // 1. Reverse the points array
  const reversedPoints = [...track.points].reverse().map(p => ({ ...p }));

  // 2. Re-sequence timestamps forward in time if original track had time data
  if (track.hasTimestamps && track.points.some(p => p.time !== undefined)) {
    const validTimes = track.points
      .map(p => p.time)
      .filter((t): t is Date => t instanceof Date && !isNaN(t.getTime()));
    
    if (validTimes.length > 0) {
      const startTime = validTimes[0].getTime();
      // Measure inter-point deltas from original points
      const deltas: number[] = [0];
      for (let i = 1; i < track.points.length; i++) {
        const t1 = track.points[i - 1].time?.getTime();
        const t2 = track.points[i].time?.getTime();
        if (t1 !== undefined && t2 !== undefined && t2 >= t1) {
          deltas.push(t2 - t1);
        } else {
          deltas.push(1000); // Default 1-second step
        }
      }
      
      const reversedDeltas = [...deltas].reverse();
      let currentMs = startTime;
      reversedPoints[0].time = new Date(currentMs);
      for (let i = 1; i < reversedPoints.length; i++) {
        currentMs += reversedDeltas[i - 1] || 1000;
        reversedPoints[i].time = new Date(currentMs);
      }
    }
  }

  // 3. Recalculate elevation statistics, power stats, and climbs
  const { ascent, descent, maxSlope, totalDist } = calculateElevationStats(reversedPoints);
  const powerStats = calculatePowerStats(reversedPoints, ftp, userWeight, speed, track.activityType);
  const climbs = findClimbs(reversedPoints);

  // 4. Update surface stats if available
  const realSurfaceStats = calculateSurfaceStatsFromPoints(reversedPoints);
  hydratePointsWithSurface(reversedPoints, realSurfaceStats, totalDist);

  let newName = track.name;
  if (newName.includes(' (Umgekehrt)')) {
    newName = newName.replace(' (Umgekehrt)', '');
  } else {
    newName = `${newName} (Umgekehrt)`;
  }

  return {
    ...track,
    name: newName,
    points: reversedPoints,
    distance: Number(totalDist.toFixed(2)),
    ascent,
    descent,
    maxSlope,
    powerStats,
    surfaceStats: realSurfaceStats,
    climbs
  };
};

export interface ExportGPXOptions {
  textMarkers?: TextMarker[];
  waypoints?: TrackWaypoint[];
  creator?: string;
  filenamePrefix?: string;
  segmentBreakSeconds?: number;
}

export const exportToGPX = (track: GPXTrack, options?: ExportGPXOptions): string => {
  const safeTrack = sanitizeTrackMetadata(track).track;
  track = safeTrack;

  const escapeXml = (unsafe: string): string => {
    return (unsafe || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  };

  const points = track.points || [];
  
  // Compute geographic bounds
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  let firstTime: string | null = null;

  points.forEach(p => {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
    if (!firstTime && p.time) {
      try {
        const d = p.time instanceof Date ? p.time : new Date(p.time);
        if (!isNaN(d.getTime())) {
          firstTime = d.toISOString();
        }
      } catch (e) {}
    }
  });

  if (minLat > maxLat) {
    minLat = 0; maxLat = 0; minLng = 0; maxLng = 0;
  }

  const komootMeta = getKomootSourceMeta(track);
  const creator = options?.creator || track.rawFileDetails?.metadata?.creator || 'GPX Route Master (https://ai.studio)';
  const authorName = track.rawFileDetails?.metadata?.deviceManufacturer || 'GPX Route Master';
  const creationTime = firstTime || new Date().toISOString();
  const versionLabel = komootMeta ? ` (v${komootMeta.version})` : '';

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="${escapeXml(creator)}" 
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd http://www.garmin.com/xmlschemas/GpxExtensions/v3 http://www.garmin.com/xmlschemas/GpxExtensionsv3.xsd http://www.garmin.com/xmlschemas/TrackPointExtension/v1 http://www.garmin.com/xmlschemas/TrackPointExtensionv1.xsd"
  xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"
  xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3">
  <metadata>
    <name>${escapeXml(track.name)}</name>
    <desc>${escapeXml(track.description || `GPX Route Master Export: ${track.name}${versionLabel} - ${track.distance.toFixed(2)} km, +${Math.round(track.ascent)} m`)}</desc>
    <author>
      <name>${escapeXml(authorName)}</name>
    </author>
    <time>${creationTime}</time>
    <bounds minlat="${minLat.toFixed(6)}" minlon="${minLng.toFixed(6)}" maxlat="${maxLat.toFixed(6)}" maxlon="${maxLng.toFixed(6)}" />
    <extensions>
      <gpxx:TrackStatsExtension>
        <gpxx:DistanceMeters>${Math.round(track.distance * 1000)}</gpxx:DistanceMeters>
        <gpxx:TotalAscentMeters>${Math.round(track.ascent)}</gpxx:TotalAscentMeters>
        <gpxx:TotalDescentMeters>${Math.round(track.descent)}</gpxx:TotalDescentMeters>
        <gpxx:MaxSlopePercent>${track.maxSlope?.toFixed(1) || '0.0'}</gpxx:MaxSlopePercent>
        <gpxx:ActivityType>${escapeXml(track.activityType || 'cycling')}</gpxx:ActivityType>
      </gpxx:TrackStatsExtension>`;

  if (komootMeta) {
    xml += `\n      <gpxx:SourceVersionExtension>`;
    xml += `\n        <gpxx:SourceType>${escapeXml(komootMeta.sourceType)}</gpxx:SourceType>`;
    xml += `\n        <gpxx:Version>v${komootMeta.version}</gpxx:Version>`;
    if (komootMeta.contentHash) {
      xml += `\n        <gpxx:ContentHash>${escapeXml(komootMeta.contentHash)}</gpxx:ContentHash>`;
    }
    if (komootMeta.sourceUrl) {
      xml += `\n        <gpxx:SourceUrl>${escapeXml(komootMeta.sourceUrl)}</gpxx:SourceUrl>`;
    }
    if (komootMeta.komootTourId) {
      xml += `\n        <gpxx:KomootTourId>${escapeXml(komootMeta.komootTourId)}</gpxx:KomootTourId>`;
    }
    if (komootMeta.komootCollectionId) {
      xml += `\n        <gpxx:KomootCollectionId>${escapeXml(komootMeta.komootCollectionId)}</gpxx:KomootCollectionId>`;
    }
    xml += `\n        <gpxx:ImportedAt>${escapeXml(komootMeta.importedAt)}</gpxx:ImportedAt>`;
    xml += `\n      </gpxx:SourceVersionExtension>`;
  }

  if (track.surfaceStats && track.surfaceStats.length > 0) {
    xml += `\n      <surfaceStats>`;
    track.surfaceStats.forEach(s => {
      xml += `\n        <surfaceSegment type="${escapeXml(s.type)}" distanceKm="${s.distance.toFixed(2)}" />`;
    });
    xml += `\n      </surfaceStats>`;
  }

  if (track.powerStats) {
    xml += `\n      <powerStats avgPower="${Math.round(track.powerStats.avgPower)}" maxPower="${Math.round(track.powerStats.maxPower)}"`;
    if (track.powerStats.normalizedPower) xml += ` normalizedPower="${Math.round(track.powerStats.normalizedPower)}"`;
    if (track.powerStats.work) xml += ` workKj="${Math.round(track.powerStats.work)}"`;
    if (track.powerStats.tss) xml += ` tss="${Math.round(track.powerStats.tss)}"`;
    xml += ` />`;
  }

  xml += `\n    </extensions>
  </metadata>`;

  // Export Waypoints (Structured GPX Waypoints + Text Markers)
  const combinedWaypoints: TrackWaypoint[] = [
    ...(Array.isArray(track.waypoints) ? track.waypoints : []),
    ...(Array.isArray(options?.waypoints) ? options.waypoints : [])
  ];
  const seenWptKeys = new Set<string>();
  combinedWaypoints.forEach((w) => {
    if (
      !w ||
      typeof w.lat !== 'number' ||
      typeof w.lng !== 'number' ||
      !Number.isFinite(w.lat) ||
      !Number.isFinite(w.lng) ||
      w.lat < -90 ||
      w.lat > 90 ||
      w.lng < -180 ||
      w.lng > 180
    ) {
      return;
    }
    const wptName = sanitizePlainText(w.name || 'Waypoint', 120) || 'Waypoint';
    const dedupeKey = `${w.lat.toFixed(5)},${w.lng.toFixed(5)},${wptName.toLowerCase()}`;
    if (seenWptKeys.has(dedupeKey)) return;
    seenWptKeys.add(dedupeKey);

    const wptDesc = w.note ? sanitizePlainText(w.note, 280) : '';
    const wptSym = sanitizePlainText(w.sym || 'Waypoint', 48) || 'Waypoint';
    xml += `\n  <wpt lat="${w.lat.toFixed(6)}" lon="${w.lng.toFixed(6)}">`;
    if (typeof w.ele === 'number' && Number.isFinite(w.ele)) {
      xml += `\n    <ele>${w.ele.toFixed(1)}</ele>`;
    }
    xml += `\n    <name>${escapeXml(wptName)}</name>`;
    if (wptDesc) {
      xml += `\n    <desc>${escapeXml(wptDesc)}</desc>`;
    }
    xml += `\n    <sym>${escapeXml(wptSym)}</sym>`;
    xml += `\n  </wpt>`;
  });

  if (options?.textMarkers && options.textMarkers.length > 0) {
    const cleanMarkers = sanitizeTextMarkers(options.textMarkers);
    cleanMarkers.forEach(m => {
      const markerName = sanitizePlainText(m.label || 'Waypoint', 120) || 'Waypoint';
      const dedupeKey = `${m.lat.toFixed(5)},${m.lng.toFixed(5)},${markerName.toLowerCase()}`;
      if (seenWptKeys.has(dedupeKey)) return;
      seenWptKeys.add(dedupeKey);
      xml += `\n  <wpt lat="${m.lat.toFixed(6)}" lon="${m.lng.toFixed(6)}">`;
      xml += `\n    <name>${escapeXml(markerName)}</name>`;
      xml += `\n    <sym>Waypoint</sym>`;
      xml += `\n  </wpt>`;
    });
  }

  // Export Track and Segments
  xml += `\n  <trk>
    <name>${escapeXml(track.name)}</name>
    <desc>${escapeXml(track.description || '')}</desc>
    <type>${escapeXml(track.activityType || 'cycling')}</type>
    <extensions>
      <gpxx:TrackExtension>
        <gpxx:DisplayColor>${escapeXml(track.color || 'Cyan')}</gpxx:DisplayColor>
      </gpxx:TrackExtension>
    </extensions>`;

  // Break into clean segments if time gap exceeds threshold (default: 15 minutes = 900s)
  const gapThresholdSeconds = options?.segmentBreakSeconds || 900;
  let inSegment = false;
  let lastTime: number | null = null;

  points.forEach((p, idx) => {
    let pTimeMs: number | null = null;
    if (p.time) {
      try {
        const d = p.time instanceof Date ? p.time : new Date(p.time);
        if (!isNaN(d.getTime())) {
          pTimeMs = d.getTime();
        }
      } catch (e) {}
    }

    const isNewSegment = idx === 0 || (lastTime !== null && pTimeMs !== null && (pTimeMs - lastTime) / 1000 > gapThresholdSeconds);

    if (isNewSegment) {
      if (inSegment) {
        xml += `\n    </trkseg>`;
      }
      xml += `\n    <trkseg>`;
      inSegment = true;
    }

    if (pTimeMs !== null) {
      lastTime = pTimeMs;
    }

    const lat = p.lat.toFixed(6);
    const lon = p.lng.toFixed(6);
    const eleStr = p.ele !== undefined && p.ele !== null && !isNaN(p.ele) ? `\n        <ele>${p.ele.toFixed(2)}</ele>` : '';
    
    let timeStr = '';
    if (pTimeMs !== null) {
      timeStr = `\n        <time>${new Date(pTimeMs).toISOString()}</time>`;
    }

    const powerStr = p.power !== undefined && p.power !== null && !isNaN(p.power) ? `\n        <power>${Math.round(p.power)}</power>` : '';
    
    let extensionStr = '';
    const hasHr = p.hr !== undefined && p.hr !== null && !isNaN(p.hr);
    const hasCad = p.cadence !== undefined && p.cadence !== null && !isNaN(p.cadence);
    const hasSpeed = p.speed !== undefined && p.speed !== null && !isNaN(p.speed);
    const hasTemp = p.temp !== undefined && p.temp !== null && !isNaN(p.temp);
    const hasSurface = !!p.surface;
    
    if (hasHr || hasCad || hasSpeed || hasTemp || hasSurface) {
      extensionStr = `\n        <extensions>`;
      if (hasSurface) {
        extensionStr += `\n          <surface>${escapeXml(p.surface!)}</surface>`;
      }
      if (hasHr || hasCad || hasSpeed || hasTemp) {
        extensionStr += `\n          <gpxtpx:TrackPointExtension>`;
        if (hasHr) {
          extensionStr += `\n            <gpxtpx:hr>${Math.round(p.hr!)}</gpxtpx:hr>`;
        }
        if (hasCad) {
          extensionStr += `\n            <gpxtpx:cad>${Math.round(p.cadence!)}</gpxtpx:cad>`;
        }
        if (hasSpeed) {
          extensionStr += `\n            <gpxtpx:speed>${p.speed!.toFixed(2)}</gpxtpx:speed>`;
        }
        if (hasTemp) {
          extensionStr += `\n            <gpxtpx:atemp>${p.temp!.toFixed(1)}</gpxtpx:atemp>`;
        }
        extensionStr += `\n          </gpxtpx:TrackPointExtension>`;
      }
      extensionStr += `\n        </extensions>`;
    }

    xml += `\n      <trkpt lat="${lat}" lon="${lon}">${eleStr}${timeStr}${powerStr}${extensionStr}\n      </trkpt>`;
  });

  if (inSegment) {
    xml += `\n    </trkseg>`;
  } else if (points.length === 0) {
    xml += `\n    <trkseg></trkseg>`;
  }

  xml += `\n  </trk>\n</gpx>`;
  return xml;
};

export const downloadTrackAsGPX = (
  track: GPXTrack,
  options?: ExportGPXOptions
): { success: boolean; fileName: string; byteSize: number } => {
  try {
    const xml = exportToGPX(track, options);
    const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const fileName = getVersionedGpxFilename(track, options?.filenamePrefix || '');
    link.href = url;
    link.setAttribute('download', fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return { success: true, fileName, byteSize: blob.size };
  } catch (e) {
    console.error('Error downloading GPX track:', e);
    throw e;
  }
};

export const parseGPXStream = async (blob: Blob, fileName: string): Promise<GPXTrack | null> => {
  try {
    const stream = blob.stream();
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const trkpts: GPXPoint[] = [];
    const rtepts: GPXPoint[] = [];
    const wpts: Array<GPXPoint & { wptName?: string; wptDesc?: string; wptSym?: string }> = [];
    let foundMeta = false;
    let creator: string | undefined;
    let version: string | undefined;
    let gpxName: string | undefined;
    let gpxDesc: string | undefined;
    let metadataTime: string | undefined;

    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
      }

      // Extract metadata on the first chunk(s)
      if (!foundMeta && buffer.length > 0) {
        const creatorMatch = buffer.match(/<gpx[^>]*creator="([^"]*)"/i);
        if (creatorMatch) creator = creatorMatch[1];
        const verMatch = buffer.match(/<gpx[^>]*version="([^"]*)"/i);
        if (verMatch) version = verMatch[1];

        const nameMatch = buffer.match(/<(?:metadata|trk|rte)>(?:[\s\S]*?)<name>([\s\S]*?)<\/name>/i);
        if (nameMatch) gpxName = nameMatch[1].trim();

        const descMatch = buffer.match(/<(?:metadata|trk|rte)>(?:[\s\S]*?)<desc>([\s\S]*?)<\/desc>/i);
        if (descMatch) gpxDesc = descMatch[1].trim();

        const metaBlockMatch = buffer.match(/<metadata(?:\s[^>]*)?>([\s\S]*?)<\/metadata>/i);
        if (metaBlockMatch) {
          const metaTimeMatch = metaBlockMatch[1].match(/<time(?:\s[^>]*)?>([^<]+)<\/time>/i);
          if (metaTimeMatch) metadataTime = metaTimeMatch[1].trim();
        }
        if (!metadataTime) {
          const trkPreMatch = buffer.match(/<trk(?:\s[^>]*)?>([\s\S]*?)<(?:trkseg|trkpt)/i);
          if (trkPreMatch) {
            const trkTimeMatch = trkPreMatch[1].match(/<time(?:\s[^>]*)?>([^<]+)<\/time>/i);
            if (trkTimeMatch) metadataTime = trkTimeMatch[1].trim();
          }
        }

        if (buffer.includes('<trkseg>') || buffer.includes('<trkpt') || buffer.includes('<rtept') || buffer.includes('<wpt') || buffer.length > 100000) {
          foundMeta = true;
        }
      }

      // Process complete trackpoints / routepoints / waypoints in the buffer
      while (true) {
        const trkptStart = buffer.search(/<(?:trkpt|rtept|wpt)/i);
        if (trkptStart === -1) {
          if (buffer.length > 200) {
            buffer = buffer.slice(-100);
          }
          break;
        }

        const tagMatch = buffer.slice(trkptStart).match(/^<(trkpt|rtept|wpt)/i);
        if (!tagMatch) {
          // partial tag at the end of buffer, wait for more data
          break;
        }
        const tagName = tagMatch[1];
        const endTag = `</${tagName}>`;
        const trkptEnd = buffer.indexOf(endTag, trkptStart);

        if (trkptEnd === -1) {
          if (buffer.length > 10 * 1024 * 1024) {
            buffer = ''; // safeguard
          }
          break;
        }

        const trkptXml = buffer.slice(trkptStart, trkptEnd + endTag.length);
        buffer = buffer.slice(trkptEnd + endTag.length);

        const latMatch = trkptXml.match(/lat="([^"]*)"/i);
        const lonMatch = trkptXml.match(/(?:lon|longitude)="([^"]*)"/i);
        if (latMatch && lonMatch) {
          const lat = parseFloat(latMatch[1]);
          const lng = parseFloat(lonMatch[1]);

          const eleMatch = trkptXml.match(/<ele(?:\s[^>]*)?>([^<]*)<\/ele>/i);
          const ele = eleMatch ? parseFloat(eleMatch[1]) : undefined;

          const timeMatch = trkptXml.match(/<time(?:\s[^>]*)?>([^<]*)<\/time>/i);
          const time = timeMatch ? new Date(timeMatch[1]) : undefined;

          const powerMatch = trkptXml.match(/<power(?:\s[^>]*)?>([^<]*)<\/power>/i);
          const power = powerMatch ? parseFloat(powerMatch[1]) : undefined;

          const hrMatch = trkptXml.match(/<(?:[a-zA-Z0-9]+:)?hr(?:\s[^>]*)?>([^<]*)<\/(?:[a-zA-Z0-9]+:)?hr>/i);
          const hr = hrMatch ? parseInt(hrMatch[1], 10) : undefined;

          const cadMatch = trkptXml.match(/<(?:[a-zA-Z0-9]+:)?cad(?:\s[^>]*)?>([^<]*)<\/(?:[a-zA-Z0-9]+:)?cad>/i);
          const cadence = cadMatch ? parseInt(cadMatch[1], 10) : undefined;

          const surfaceMatch = trkptXml.match(/<(?:[a-zA-Z0-9]+:)?surface(?:\s[^>]*)?>([^<]*)<\/(?:[a-zA-Z0-9]+:)?surface>/i) ||
                              trkptXml.match(/<cmt(?:\s[^>]*)?>.*?(?:surface|untergrund):\s*([^<;]+).*?<\/cmt>/i);
          const surface = surfaceMatch ? normalizeSurfaceName(surfaceMatch[1]) : undefined;

          const ptObj = { lat, lng, ele, time, power, hr, cadence, surface };
          const tagNameLower = tagName.toLowerCase();
          if (tagNameLower === 'trkpt') {
            trkpts.push(ptObj);
          } else if (tagNameLower === 'rtept') {
            rtepts.push(ptObj);
          } else {
            const wptNameMatch = trkptXml.match(/<name(?:\s[^>]*)?>([\s\S]*?)<\/name>/i);
            const wptDescMatch = trkptXml.match(/<desc(?:\s[^>]*)?>([\s\S]*?)<\/desc>/i);
            const wptSymMatch = trkptXml.match(/<sym(?:\s[^>]*)?>([\s\S]*?)<\/sym>/i);
            wpts.push({
              ...ptObj,
              wptName: wptNameMatch ? decodeXmlEntities(wptNameMatch[1].trim()) : undefined,
              wptDesc: wptDescMatch ? decodeXmlEntities(wptDescMatch[1].trim()) : undefined,
              wptSym: wptSymMatch ? decodeXmlEntities(wptSymMatch[1].trim()) : undefined,
            });
          }
        }
      }

      if (done) {
        break;
      }
    }

    const selectedPoints = trkpts.length > 0 ? trkpts : (rtepts.length > 0 ? rtepts : wpts);
    const sanitizedPoints = sanitizeGPXPoints(selectedPoints);

    if (sanitizedPoints.length === 0) {
      console.error("GPX parsing error: No valid points found");
      return null;
    }

    // Validate elevation data existence and provide a meaningful default if missing
    interpolateMissingElevations(sanitizedPoints);

    const metadataDate = metadataTime ? toDate(metadataTime) : undefined;
    const hasTimestamps = sanitizedPoints.some(p => toDate(p.time) !== undefined);
    const firstAuthenticPointDate = sanitizedPoints.map(p => toDate(p.time)).find((d): d is Date => d !== undefined);
    const authenticDateCreated = (firstAuthenticPointDate || metadataDate)?.toISOString();

    if (!hasTimestamps && sanitizedPoints.length > 0) {
      let currentTimeMs = metadataDate ? metadataDate.getTime() : Date.now() - 3600 * 2000;
      sanitizedPoints[0].time = new Date(currentTimeMs);
      for (let i = 1; i < sanitizedPoints.length; i++) {
        const distKm = calculateDistance(sanitizedPoints[i - 1], sanitizedPoints[i]);
        const timeDeltaHours = distKm / 20.0;
        currentTimeMs += timeDeltaHours * 3600 * 1000;
        sanitizedPoints[i].time = new Date(currentTimeMs);
      }
    }

    let activityName = gpxName;
    if (!activityName || activityName === "0" || activityName.trim() === "") {
      const firstPoint = sanitizedPoints.find(p => p.time !== undefined) || sanitizedPoints[0];
      const startDate = firstPoint?.time || new Date();
      const dateStr = startDate.toLocaleDateString('de-DE', { 
        year: 'numeric', 
        month: '2-digit', 
        day: '2-digit' 
      });
      const timeStr = startDate.toLocaleTimeString('de-DE', { 
        hour: '2-digit', 
        minute: '2-digit' 
      });
      
      activityName = `${dateStr}, ${timeStr}`;
      if (firstPoint?.lat !== undefined && firstPoint?.lng !== undefined) {
        const location = await getLocationName(firstPoint.lat, firstPoint.lng);
        activityName += ` (${location})`;
      } else {
        activityName += ` - ${fileName.replace(/\.[^/.]+$/, "") || "Unbenannter Track"}`;
      }
    }

    const activityType = detectActivityType(sanitizedPoints, activityName, fileName);
    const { ascent, descent, maxSlope, totalDist: rawTotalDist } = calculateElevationStats(sanitizedPoints);
    const activeStats = computeActiveTrackStats(sanitizedPoints);
    const totalDist =
      activeStats.hasTimestamps &&
      activeStats.pauseDurationSeconds > 0 &&
      activeStats.activeDistanceKm > 0.05 &&
      activeStats.rawDistanceKm - activeStats.activeDistanceKm > 0.02
        ? activeStats.activeDistanceKm
        : rawTotalDist;

    const powerStats = calculatePowerStats(sanitizedPoints, 250, 75, 15, activityType);
    
    const realSurfaceStats = calculateSurfaceStatsFromPoints(sanitizedPoints);
    const surfaceStats = realSurfaceStats;
    hydratePointsWithSurface(sanitizedPoints, surfaceStats, totalDist);

    const climbs = findClimbs(sanitizedPoints);
    
    let duration: number | undefined;
    if (hasTimestamps && sanitizedPoints.length > 1) {
      if (activeStats.activeDurationSeconds > 0) {
        duration = activeStats.activeDurationSeconds;
      } else if (activeStats.grossElapsedSeconds > 0) {
        duration = activeStats.grossElapsedSeconds;
      }
    }

    const color = HIGH_CONTRAST_COLORS[colorIndex % HIGH_CONTRAST_COLORS.length];
    colorIndex++;

    const rawRecords: { type: string; data: Record<string, any> }[] = [];
    if (activityName) {
      rawRecords.push({
        type: 'track_info',
        data: {
          name: activityName,
          pointsCount: sanitizedPoints.length
        }
      });
    }

    if (metadataTime) {
      rawRecords.push({
        type: 'metadata_time',
        data: { timestamp: metadataTime }
      });
    }

    // Add waypoints to rawRecords and hydrate TrackWaypoint[]
    const streamWptEntries: Array<{
      name: string;
      lat: number;
      lng: number;
      ele?: number;
      note?: string;
      sym?: string;
    }> = [];
    wpts.forEach((wpt, i) => {
      const resolvedName = wpt.wptName || `Wegpunkt #${i + 1}`;
      if (i < 100) {
        rawRecords.push({
          type: 'waypoint',
          data: {
            name: resolvedName,
            lat: wpt.lat.toString(),
            lon: wpt.lng.toString(),
            ele: wpt.ele !== undefined ? wpt.ele.toString() : undefined,
            desc: wpt.wptDesc,
            sym: wpt.wptSym,
          }
        });
      }
      if (streamWptEntries.length < 200 && Number.isFinite(wpt.lat) && Number.isFinite(wpt.lng)) {
        streamWptEntries.push({
          name: resolvedName,
          lat: wpt.lat,
          lng: wpt.lng,
          ele: typeof wpt.ele === 'number' && Number.isFinite(wpt.ele) ? wpt.ele : undefined,
          note: wpt.wptDesc,
          sym: wpt.wptSym,
        });
      }
    });

    const hydratedStreamWaypoints = buildHydratedTrackWaypoints(streamWptEntries, sanitizedPoints);

    const rawStreamTrack: GPXTrack = {
      id: crypto.randomUUID ? crypto.randomUUID() : `track-${Date.now()}-${Math.random()}`,
      name: activityName,
      points: sanitizedPoints,
      color,
      distance: totalDist,
      ascent,
      descent,
      maxSlope,
      visible: true,
      activityType,
      powerStats,
      surfaceStats,
      climbs,
      duration,
      hasTimestamps,
      dateCreated: authenticDateCreated,
      description: gpxDesc || '',
      ...(hydratedStreamWaypoints.length > 0 ? { waypoints: hydratedStreamWaypoints } : {}),
      rawFileDetails: {
        fileType: 'gpx',
        fileName,
        metadata: {
          creator,
          version,
          rawRecords
        }
      }
    };

    return sanitizeTrackMetadata(rawStreamTrack).track;
  } catch (error) {
    console.error("Error parsing GPX stream:", error);
    return null;
  }
};

/**
 * Parses a location string and returns lat/lng coordinates if a match is found.
 */
export const parseLocationCoords = (locationStr?: string): { lat: number; lng: number } | null => {
  if (!locationStr) return null;
  
  // Try to match coordinates like "48.1351, 11.5820" or "48.1351;11.5820"
  const coordRegex = /(-?\d+\.\d+)\s*[,;]\s*(-?\d+\.\d+)/;
  const match = locationStr.match(coordRegex);
  if (match) {
    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);
    if (!isNaN(lat) && !isNaN(lng)) {
      return { lat, lng };
    }
  }
  
  // City mapping
  const city = locationStr.toLowerCase();
  const cities: Record<string, { lat: number; lng: number }> = {
    'münchen': { lat: 48.1351, lng: 11.5820 },
    'munich': { lat: 48.1351, lng: 11.5820 },
    'berlin': { lat: 52.5200, lng: 13.4050 },
    'frankfurt': { lat: 50.1109, lng: 8.6821 },
    'hamburg': { lat: 53.5511, lng: 9.9937 },
    'stuttgart': { lat: 48.7758, lng: 9.1829 },
    'köln': { lat: 50.9375, lng: 6.9603 },
    'cologne': { lat: 50.9375, lng: 6.9603 },
    'düsseldorf': { lat: 51.2271, lng: 6.7735 },
    'dortmund': { lat: 51.5136, lng: 7.4653 },
    'bochum': { lat: 51.4818, lng: 7.2162 },
    'essen': { lat: 51.4556, lng: 7.0116 },
    'duisburg': { lat: 51.4344, lng: 6.7623 },
    'wuppertal': { lat: 51.2562, lng: 7.1508 },
    'bielefeld': { lat: 52.0302, lng: 8.5325 },
    'münster': { lat: 51.9607, lng: 7.6261 },
    'bonn': { lat: 50.7374, lng: 7.0982 },
    'karlsruhe': { lat: 49.0069, lng: 8.4037 },
    'mannheim': { lat: 49.4875, lng: 8.4660 },
    'augsburg': { lat: 48.3705, lng: 10.8978 },
    'regensburg': { lat: 49.0134, lng: 12.1016 },
    'kiel': { lat: 54.3233, lng: 10.1228 },
    'bremen': { lat: 53.0793, lng: 8.8017 },
    'hannover': { lat: 52.3759, lng: 9.7320 },
    'innsbruck': { lat: 47.2692, lng: 11.4041 },
    'salzburg': { lat: 47.8095, lng: 13.0550 },
    'basel': { lat: 47.5596, lng: 7.5886 },
    'bern': { lat: 46.9480, lng: 7.4474 },
    'garmisch': { lat: 47.4917, lng: 11.0955 },
    'dresden': { lat: 51.0504, lng: 13.7373 },
    'leipzig': { lat: 51.3397, lng: 12.3731 },
    'nürnberg': { lat: 49.4521, lng: 11.0767 },
    'wien': { lat: 48.2082, lng: 16.3738 },
    'vienna': { lat: 48.2082, lng: 16.3738 },
    'zürich': { lat: 47.3769, lng: 8.5417 },
    'zurich': { lat: 47.3769, lng: 8.5417 },
    'mainz': { lat: 49.9929, lng: 8.2473 },
    'freiburg': { lat: 47.9990, lng: 7.8421 },
    'london': { lat: 51.5074, lng: -0.1278 },
    'paris': { lat: 48.8566, lng: 2.3522 },
  };
  
  for (const [name, coords] of Object.entries(cities)) {
    if (city.includes(name)) {
      return coords;
    }
  }
  
  return null;
};

/**
 * Generates a virtual track route in the form of a loop starting at the specified coordinates.
 */
export const generateVirtualRoute = (
  startLat: number, 
  startLng: number, 
  distanceKm: number, 
  durationSec: number, 
  ascentM: number, 
  descentM: number, 
  avgHr?: number,
  activityType?: string
): GPXPoint[] => {
  const pointsCount = 100;
  const points: GPXPoint[] = [];
  
  // Calculate radius for a circular path. Circumference = distanceKm
  const circumference = distanceKm || 1; // avoid 0
  const radiusKm = circumference / (2 * Math.PI);
  
  // Convert radius in Km to degrees latitude and longitude approx
  const rLat = radiusKm / 111;
  const rLng = radiusKm / (111 * Math.cos(startLat * Math.PI / 180));
  
  const startTime = new Date();
  
  for (let i = 0; i < pointsCount; i++) {
    const angle = (i / (pointsCount - 1)) * 2 * Math.PI;
    
    // Create a beautiful loop shape (tear-drop / bean shape)
    const lat = startLat + rLat * Math.sin(angle);
    const lng = startLng + rLng * (1 - Math.cos(angle)) * 0.5;
    
    // Elevation: distribute ascent and descent smoothly in a sinusoidal pattern
    let ele = 100;
    const elevationPhase = Math.sin((i / (pointsCount - 1)) * Math.PI);
    ele += elevationPhase * (ascentM || 0);
    
    // Heart Rate: only carry the recorded session average (never fabricate variability)
    const hr = avgHr && avgHr > 0 ? Math.round(avgHr) : undefined;

    // Placeholder geometry must not fabricate sensor telemetry (power / cadence), otherwise
    // power curves, NP, TSS and zone distributions would treat synthetic noise as measured data.
    void activityType;

    // Time
    const timeOffsetSec = (i / (pointsCount - 1)) * durationSec;
    const time = new Date(startTime.getTime() + timeOffsetSec * 1000);

    points.push({
      lat,
      lng,
      ele: parseFloat(ele.toFixed(1)),
      time,
      hr
    });
  }
  
  return points;
};

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  confidence: number; // 0 to 100
  similarityPercentage: number; // 0 to 100
  matchedTrackName?: string;
  matchedTrackId?: string;
  reason?: string;
  matchType?: 'exact_coords' | 'pattern_overlap' | 'timestamp_and_start' | 'name_and_distance';
}

export interface DuplicateTrackGroup {
  keptTrackId: string;
  keptTrackName: string;
  duplicateIds: string[];
  duplicateNames: string[];
}

export interface DuplicateTracksAnalysis {
  duplicateIds: string[];
  duplicateGroups: DuplicateTrackGroup[];
  uniqueTracks: GPXTrack[];
}

function extractValidGpsCoords(track: GPXTrack): Array<{ lat: number; lng: number }> {
  const pts = track?.points;
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const coords: Array<{ lat: number; lng: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) continue;
    const lat = typeof p.lat === 'number' ? p.lat : Number(p.lat);
    const lng = typeof p.lng === 'number' ? p.lng : Number(p.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) continue;
    coords.push({ lat, lng });
  }
  return coords;
}

function computeGpsCoordHash(coords: ReadonlyArray<{ lat: number; lng: number }>): string {
  // Dual 32-bit FNV-1a over 1e-5 degree quantized coords (~1.1m precision) for fast O(N) bucketing
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < coords.length; i++) {
    const qLat = Math.round(coords[i].lat * 100000);
    const qLng = Math.round(coords[i].lng * 100000);
    h1 ^= qLat & 0xffffffff;
    h1 = Math.imul(h1, 0x01000193);
    h1 ^= qLng & 0xffffffff;
    h1 = Math.imul(h1, 0x01000193);

    h2 ^= (qLat ^ (i * 31)) & 0xffffffff;
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= (qLng ^ (i * 17)) & 0xffffffff;
    h2 = Math.imul(h2, 0xc2b2ae35);
  }
  return `${coords.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function areGpsCoordinateSequencesIdentical(
  a: ReadonlyArray<{ lat: number; lng: number }>,
  b: ReadonlyArray<{ lat: number; lng: number }>
): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const EPS = 1e-5; // ~1.1m max difference to absorb GPX/JSON/FIT coordinate rounding
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i].lat - b[i].lat) > EPS || Math.abs(a[i].lng - b[i].lng) > EPS) {
      return false;
    }
  }
  return true;
}

/**
 * Identifies duplicate tracks in a list that share identical GPS coordinates.
 * Virtual tracks or tracks with fewer than 2 valid GPS points are excluded from matching.
 * Within each duplicate group, prefers keeping `preferredKeepId`, then the first visible track, then earliest order.
 */
export const findDuplicateTracksByIdenticalGPS = (
  tracks: GPXTrack[],
  preferredKeepId?: string | null
): DuplicateTracksAnalysis => {
  if (!Array.isArray(tracks) || tracks.length < 2) {
    return {
      duplicateIds: [],
      duplicateGroups: [],
      uniqueTracks: Array.isArray(tracks) ? [...tracks] : []
    };
  }

  interface IndexedTrackCoords {
    track: GPXTrack;
    coords: Array<{ lat: number; lng: number }>;
  }

  const buckets = new Map<string, IndexedTrackCoords[]>();
  const clusterGroups: IndexedTrackCoords[][] = [];

  for (const track of tracks) {
    const coords = extractValidGpsCoords(track);
    if (coords.length < 2) continue;
    const hashKey = computeGpsCoordHash(coords);
    const list = buckets.get(hashKey);
    if (list) {
      list.push({ track, coords });
    } else {
      buckets.set(hashKey, [{ track, coords }]);
    }
  }

  for (const bucketItems of buckets.values()) {
    if (bucketItems.length < 2) continue;
    // Verify exact point-by-point coordinates inside the hash bucket to avoid any collision false positives
    const visited = new Array<boolean>(bucketItems.length).fill(false);
    for (let i = 0; i < bucketItems.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const group: IndexedTrackCoords[] = [bucketItems[i]];
      for (let j = i + 1; j < bucketItems.length; j++) {
        if (visited[j]) continue;
        if (areGpsCoordinateSequencesIdentical(bucketItems[i].coords, bucketItems[j].coords)) {
          visited[j] = true;
          group.push(bucketItems[j]);
        }
      }
      if (group.length >= 2) {
        clusterGroups.push(group);
      }
    }
  }

  const duplicateIdSet = new Set<string>();
  const duplicateIds: string[] = [];
  const duplicateGroups: DuplicateTrackGroup[] = [];

  for (const group of clusterGroups) {
    // Keeper priority: preferredKeepId -> visible track -> earliest track in workspace
    let keeper = group.find(item => preferredKeepId && item.track.id === preferredKeepId);
    if (!keeper) {
      keeper = group.find(item => item.track.visible) || group[0];
    }

    const dupIdsInGroup: string[] = [];
    const dupNamesInGroup: string[] = [];
    for (const item of group) {
      if (item.track.id !== keeper.track.id) {
        duplicateIdSet.add(item.track.id);
        duplicateIds.push(item.track.id);
        dupIdsInGroup.push(item.track.id);
        dupNamesInGroup.push(item.track.name);
      }
    }

    if (dupIdsInGroup.length > 0) {
      duplicateGroups.push({
        keptTrackId: keeper.track.id,
        keptTrackName: keeper.track.name,
        duplicateIds: dupIdsInGroup,
        duplicateNames: dupNamesInGroup
      });
    }
  }

  const uniqueTracks = tracks.filter(t => !duplicateIdSet.has(t.id));

  return {
    duplicateIds,
    duplicateGroups,
    uniqueTracks
  };
};

/**
 * Checks if a track (candidate) is a duplicate of any existing track by comparing
 * exact GPS coordinates, spatial path patterns, timestamps, start/end locations, and distance.
 */
export const checkTrackDuplicateGPS = (
  candidate: GPXTrack,
  existingTracks: GPXTrack[]
): DuplicateCheckResult => {
  if (!existingTracks || existingTracks.length === 0 || !candidate) {
    return { isDuplicate: false, confidence: 0, similarityPercentage: 0 };
  }

  const candPts = candidate.points || [];
  const candNameLower = candidate.name ? candidate.name.toLowerCase().trim() : '';

  if (candPts.length === 0) {
    const nameMatch = existingTracks.find(t => 
      t.id !== candidate.id &&
      t.name.toLowerCase().trim() === candNameLower &&
      Math.abs(t.distance - candidate.distance) < 0.05
    );
    if (nameMatch) {
      return {
        isDuplicate: true,
        confidence: 90,
        similarityPercentage: 100,
        matchedTrackName: nameMatch.name,
        matchedTrackId: nameMatch.id,
        reason: `Exakter Name "${nameMatch.name}" und identische Distanz (${nameMatch.distance.toFixed(2)} km)`,
        matchType: 'name_and_distance'
      };
    }
    return { isDuplicate: false, confidence: 0, similarityPercentage: 0 };
  }

  let bestMatch: DuplicateCheckResult = { isDuplicate: false, confidence: 0, similarityPercentage: 0 };

  const candStart = candPts[0];
  const candEnd = candPts[candPts.length - 1];

  for (const existing of existingTracks) {
    if (candidate.id && existing.id && candidate.id === existing.id) {
      return {
        isDuplicate: true,
        confidence: 100,
        similarityPercentage: 100,
        matchedTrackName: existing.name,
        matchedTrackId: existing.id,
        reason: `Identische ID (${existing.id}) bereits im Workspace geladen`,
        matchType: 'exact_coords'
      };
    }

    const exPts = existing.points || [];
    if (exPts.length === 0) continue;

    const exNameLower = existing.name ? existing.name.toLowerCase().trim() : '';

    // 1. Distance difference check
    const distDiffKm = Math.abs(candidate.distance - existing.distance);
    const maxDist = Math.max(0.1, candidate.distance, existing.distance);
    const distDiffRatio = distDiffKm / maxDist;

    // Fast skip: if total distances differ by more than 25% AND more than 2.5 km, skip heavy spatial check
    if (distDiffRatio > 0.25 && distDiffKm > 2.5) {
      continue;
    }

    // 2. Start & End Proximity (in meters)
    const exStart = exPts[0];
    const exEnd = exPts[exPts.length - 1];

    const startDistM = calculateDistance(candStart, exStart) * 1000;
    const endDistM = calculateDistance(candEnd, exEnd) * 1000;

    // Reverse direction check
    const startEndDistM = calculateDistance(candStart, exEnd) * 1000;
    const endStartDistM = calculateDistance(candEnd, exStart) * 1000;
    const isReversed = (startEndDistM < 50 && endStartDistM < 50) && (startDistM > 200 || endDistM > 200);

    const effStartDistM = isReversed ? startEndDistM : startDistM;
    const effEndDistM = isReversed ? endStartDistM : endDistM;

    // 3. Exact Point Count & Identical Start/End match
    const samePointCount = candPts.length === exPts.length;
    if (samePointCount && effStartDistM < 30 && effEndDistM < 30 && distDiffKm < 0.05) {
      // Check sampled points for exact coordinate match
      let exactMatches = 0;
      const sampleSize = Math.min(15, candPts.length);
      const step = Math.max(1, Math.floor(candPts.length / sampleSize));
      let evaluatedCount = 0;

      for (let i = 0; i < candPts.length; i += step) {
        evaluatedCount++;
        const targetIdx = isReversed ? (exPts.length - 1 - i) : i;
        if (targetIdx >= 0 && targetIdx < exPts.length) {
          const d = calculateDistance(candPts[i], exPts[targetIdx]) * 1000;
          if (d < 15) exactMatches++;
        }
      }

      if (evaluatedCount > 0 && (exactMatches / evaluatedCount) >= 0.8) {
        return {
          isDuplicate: true,
          confidence: 100,
          similarityPercentage: 100,
          matchedTrackName: existing.name,
          matchedTrackId: existing.id,
          reason: `Exakte GPS-Koordinaten und Punktanzahl (${candPts.length} Punkte)`,
          matchType: 'exact_coords'
        };
      }
    }

    // 4. Timestamp & Start Location check (if both recorded with timestamps)
    const candTime = candPts.find(p => p.time)?.time ? toDate(candPts.find(p => p.time)?.time) : undefined;
    const exTime = exPts.find(p => p.time)?.time ? toDate(exPts.find(p => p.time)?.time) : undefined;
    if (candTime && exTime) {
      const timeDiffSec = Math.abs((candTime.getTime() - exTime.getTime()) / 1000);
      if (timeDiffSec < 120 && effStartDistM < 100 && distDiffKm < 0.3) {
        return {
          isDuplicate: true,
          confidence: 99,
          similarityPercentage: 99,
          matchedTrackName: existing.name,
          matchedTrackId: existing.id,
          reason: `Gleicher Aufzeichnungszeitpunkt (${candTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}) und Startort`,
          matchType: 'timestamp_and_start'
        };
      }
    }

    // 5. GPS Coordinate Pattern & Spatial Overlap Analysis
    // Sample up to 35 equidistant points along candidate track
    const SAMPLE_COUNT = Math.min(35, candPts.length);
    const candStep = Math.max(1, Math.floor(candPts.length / SAMPLE_COUNT));
    
    let matchedSamplesCount = 0;
    let totalSampleDistM = 0;
    let sampledPointsEvaluated = 0;

    for (let i = 0; i < candPts.length; i += candStep) {
      const pCand = candPts[i];
      sampledPointsEvaluated++;

      // Fast windowed search around expected relative position
      const relPos = i / candPts.length;
      const targetCenterIdx = Math.floor((isReversed ? (1 - relPos) : relPos) * exPts.length);
      const windowSize = Math.max(60, Math.floor(exPts.length * 0.15));
      const startIdx = Math.max(0, targetCenterIdx - windowSize);
      const endIdx = Math.min(exPts.length - 1, targetCenterIdx + windowSize);

      let minDistM = Infinity;
      for (let j = startIdx; j <= endIdx; j++) {
        const d = calculateDistance(pCand, exPts[j]) * 1000;
        if (d < minDistM) {
          minDistM = d;
        }
      }

      // If local window didn't find a close point, check coarse global step
      if (minDistM > 80) {
        const globalStep = Math.max(1, Math.floor(exPts.length / 40));
        for (let j = 0; j < exPts.length; j += globalStep) {
          const d = calculateDistance(pCand, exPts[j]) * 1000;
          if (d < minDistM) {
            minDistM = d;
          }
        }
      }

      if (minDistM <= 40) { // Point is within 40m of existing track
        matchedSamplesCount++;
      }
      totalSampleDistM += Math.min(minDistM, 800);
    }

    const overlapRatio = sampledPointsEvaluated > 0 ? (matchedSamplesCount / sampledPointsEvaluated) : 0;
    const avgSampleDistM = sampledPointsEvaluated > 0 ? (totalSampleDistM / sampledPointsEvaluated) : Infinity;
    const similarityPct = Math.round(overlapRatio * 100);

    const isHighGPSMatch = (overlapRatio >= 0.80 && avgSampleDistM < 35 && (distDiffRatio < 0.15 || distDiffKm < 0.5)) ||
                           (overlapRatio >= 0.90 && avgSampleDistM < 50);

    const sameName = candNameLower.length > 0 && candNameLower === exNameLower;

    if (isHighGPSMatch || (sameName && overlapRatio >= 0.55 && distDiffKm < 0.3)) {
      const confidence = isHighGPSMatch ? Math.min(99, Math.round(similarityPct + Math.max(0, 20 - avgSampleDistM))) : 88;

      if (confidence > bestMatch.confidence) {
        bestMatch = {
          isDuplicate: true,
          confidence,
          similarityPercentage: similarityPct,
          matchedTrackName: existing.name,
          matchedTrackId: existing.id,
          reason: `${similarityPct}% GPS-Musterübereinstimmung mit "${existing.name}" (Ø Abweichung: ${Math.round(avgSampleDistM)}m)`,
          matchType: 'pattern_overlap'
        };
      }
    }
  }

  return bestMatch;
};

/**
 * Detects time gaps larger than minSeconds (default 30s) within a GPXTrack's points.
 */
export const detectTimeGaps = (track: GPXTrack, minSeconds: number = 30): TimeGap[] => {
  if (!track || !track.points || track.points.length < 2) return [];

  const gaps: TimeGap[] = [];
  let cumDistKm = 0;

  for (let i = 0; i < track.points.length - 1; i++) {
    const p1 = track.points[i];
    const p2 = track.points[i + 1];

    if (i > 0) {
      cumDistKm += calculateDistance(track.points[i - 1], p1);
    }

    if (!p1.time || !p2.time) continue;

    const t1 = toDate(p1.time);
    const t2 = toDate(p2.time);

    if (!t1 || !t2) continue;

    const diffSec = (t2.getTime() - t1.getTime()) / 1000;

    if (diffSec >= minSeconds) {
      const distM = calculateDistance(p1, p2) * 1000;
      gaps.push({
        id: `${track.id}-gap-${i}`,
        trackId: track.id,
        trackName: track.name,
        startIndex: i,
        endIndex: i + 1,
        startTime: t1,
        endTime: t2,
        gapSeconds: Math.round(diffSec),
        distanceMeters: Math.round(distM),
        distanceFromStartKm: parseFloat(cumDistKm.toFixed(2)),
        startPoint: p1,
        endPoint: p2,
      });
    }
  }

  return gaps;
};

/**
 * Splits a track into two separate tracks at a given point index (gap.startIndex).
 */
export const splitTrackAtIndex = (
  track: GPXTrack,
  splitIndex: number,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): { track1: GPXTrack; track2: GPXTrack } | null => {
  if (!track || !track.points || splitIndex < 0 || splitIndex >= track.points.length - 1) {
    return null;
  }

  const points1 = track.points.slice(0, splitIndex + 1);
  const points2 = track.points.slice(splitIndex + 1);

  if (points1.length === 0 || points2.length === 0) return null;

  const buildSubTrack = (pts: GPXPoint[], partName: string, idSuffix: string): GPXTrack => {
    let dist = 0;
    for (let j = 0; j < pts.length - 1; j++) {
      dist += calculateDistance(pts[j], pts[j + 1]);
    }

    const eleStats = calculateElevationStats(pts);
    const surfaceStats = calculateSurfaceStatsFromPoints(pts);
    hydratePointsWithSurface(pts, surfaceStats, dist);

    let duration: number | undefined = undefined;
    const startTime = pts[0]?.time ? toDate(pts[0].time) : undefined;
    const endTime = pts[pts.length - 1]?.time ? toDate(pts[pts.length - 1].time) : undefined;
    if (startTime && endTime) {
      duration = Math.max(0, Math.round((endTime.getTime() - startTime.getTime()) / 1000));
    }

    const powerStats = calculatePowerStats(pts, ftp, userWeight, estimatedSpeed, track.activityType);

    return {
      id: crypto.randomUUID ? crypto.randomUUID() : `${track.id}-${idSuffix}-${Date.now()}`,
      name: `${track.name} (${partName})`,
      points: pts,
      color: track.color,
      distance: parseFloat(dist.toFixed(2)),
      ascent: eleStats.ascent,
      descent: eleStats.descent,
      maxSlope: eleStats.maxSlope,
      duration,
      visible: true,
      activityType: track.activityType,
      powerStats,
      surfaceStats,
      hasTimestamps: pts.some(p => p.time !== undefined)
    };
  };

  const track1 = buildSubTrack(points1, "Teil 1", "part1");
  const track2 = buildSubTrack(points2, "Teil 2", "part2");

  return { track1, track2 };
};

/**
 * Extracts a sub-segment of a track between startDistKm and endDistKm into a new standalone GPXTrack
 */
export const sliceTrackRange = (
  track: GPXTrack,
  startDistKm: number,
  endDistKm: number,
  customName?: string,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): GPXTrack | null => {
  if (!track || !track.points || track.points.length < 2) return null;
  const minD = Math.max(0, Math.min(startDistKm, endDistKm));
  const maxD = Math.min(track.distance || Infinity, Math.max(startDistKm, endDistKm));

  if (maxD - minD < 0.05) return null;

  let cumD = 0;
  const ptsWithDist: { pt: GPXPoint; dist: number }[] = [];
  ptsWithDist.push({ pt: track.points[0], dist: 0 });
  for (let i = 1; i < track.points.length; i++) {
    cumD += calculateDistance(track.points[i - 1], track.points[i]);
    ptsWithDist.push({ pt: track.points[i], dist: cumD });
  }

  const slicedPts = ptsWithDist
    .filter(p => p.dist >= minD - 0.03 && p.dist <= maxD + 0.03)
    .map(p => ({ ...p.pt }));

  if (slicedPts.length < 2) return null;

  let dist = 0;
  for (let j = 0; j < slicedPts.length - 1; j++) {
    dist += calculateDistance(slicedPts[j], slicedPts[j + 1]);
  }

  const eleStats = calculateElevationStats(slicedPts);
  const surfaceStats = calculateSurfaceStatsFromPoints(slicedPts);
  hydratePointsWithSurface(slicedPts, surfaceStats, dist);

  let duration: number | undefined = undefined;
  const startTime = slicedPts[0]?.time ? toDate(slicedPts[0].time) : undefined;
  const endTime = slicedPts[slicedPts.length - 1]?.time ? toDate(slicedPts[slicedPts.length - 1].time) : undefined;
  if (startTime && endTime) {
    duration = Math.max(0, Math.round((endTime.getTime() - startTime.getTime()) / 1000));
  }

  const powerStats = calculatePowerStats(slicedPts, ftp, userWeight, estimatedSpeed, track.activityType);

  return {
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `track-sub-${Date.now()}`,
    name: customName || `${track.name} (km ${minD.toFixed(1)}–${maxD.toFixed(1)})`,
    points: slicedPts,
    color: track.color,
    distance: parseFloat(dist.toFixed(2)),
    ascent: eleStats.ascent,
    descent: eleStats.descent,
    maxSlope: eleStats.maxSlope,
    duration,
    visible: true,
    activityType: track.activityType,
    powerStats,
    surfaceStats,
    hasTimestamps: slicedPts.some(p => p.time !== undefined)
  };
};

/**
 * Adjusts timestamps in a track to close or reduce a time gap without splitting the track.
 */
export const closeTimeGapInTrack = (
  track: GPXTrack,
  gap: TimeGap,
  targetPauseSeconds: number = 0,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): GPXTrack => {
  if (!track || !track.points || gap.endIndex >= track.points.length) return track;

  const originalGapSec = gap.gapSeconds;
  const shiftSec = originalGapSec - targetPauseSeconds;

  if (shiftSec <= 0) return track;

  const shiftMs = shiftSec * 1000;
  const newPoints = track.points.map((p, idx) => {
    if (idx >= gap.endIndex && p.time) {
      const pDate = toDate(p.time);
      if (pDate) {
        return {
          ...p,
          time: new Date(pDate.getTime() - shiftMs)
        };
      }
    }
    return p;
  });

  const startTime = newPoints[0]?.time ? toDate(newPoints[0].time) : undefined;
  const endTime = newPoints[newPoints.length - 1]?.time ? toDate(newPoints[newPoints.length - 1].time) : undefined;
  const duration = (startTime && endTime) ? Math.max(0, Math.round((endTime.getTime() - startTime.getTime()) / 1000)) : track.duration;

  const powerStats = calculatePowerStats(newPoints, ftp, userWeight, estimatedSpeed, track.activityType);

  return {
    ...track,
    points: newPoints,
    duration,
    powerStats
  };
};

/**
 * Helper to format gap seconds into human readable German string
 */
export const formatGapDuration = (seconds: number): string => {
  if (seconds < 60) return `${seconds} Sek`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) {
    return s > 0 ? `${m} Min ${s} Sek` : `${m} Min`;
  }
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h} Std ${remM} Min` : `${h} Std`;
};

/**
 * Perpendicular distance squared from point p to line segment (p1, p2) in lat/lng space.
 */
function getPerpendicularDistanceSq(p: GPXPoint, p1: GPXPoint, p2: GPXPoint): number {
  let x = p1.lng, y = p1.lat;
  let dx = p2.lng - x, dy = p2.lat - y;

  if (dx !== 0 || dy !== 0) {
    const t = ((p.lng - x) * dx + (p.lat - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = p2.lng;
      y = p2.lat;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }

  dx = p.lng - x;
  dy = p.lat - y;
  return dx * dx + dy * dy;
}

/**
 * Simplifies a sequence of GPXTrack points using the Ramer-Douglas-Peucker (RDP) algorithm.
 * Reduces point counts by up to 90% while maintaining visual fidelity for 60 FPS Leaflet rendering.
 */
export const simplifyTrackPoints = (points: GPXPoint[], toleranceSq: number = 0.0000002): GPXPoint[] => {
  if (!points || points.length <= 2) return points || [];

  const last = points.length - 1;
  const simplified: GPXPoint[] = [points[0]];

  function simplifySection(start: number, end: number) {
    if (end <= start + 1) return;

    let maxDistSq = toleranceSq;
    let index = -1;

    for (let i = start + 1; i < end; i++) {
      const distSq = getPerpendicularDistanceSq(points[i], points[start], points[end]);
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        index = i;
      }
    }

    if (index !== -1) {
      simplifySection(start, index);
      simplified.push(points[index]);
      simplifySection(index, end);
    }
  }

  simplifySection(0, last);
  simplified.push(points[last]);

  return simplified;
};

// Internal cache for simplified track point coordinates
const simplifiedPointCache = new Map<string, { count: number; simplified: GPXPoint[] }>();

/**
 * Retrieves simplified track points using LRU/Map memoization cache.
 * Uses fine GPS tolerance (~1.1 m) first and steps up gently only when needed
 * to fit `targetMaxPoints`, preserving tight mountain switchbacks.
 */
export const getCachedSimplifiedPoints = (trackId: string, points: GPXPoint[], targetMaxPoints: number = 2500): GPXPoint[] => {
  if (!points || points.length <= targetMaxPoints) return points || [];

  const first = points[0];
  const mid = points[Math.floor(points.length / 2)];
  const last = points[points.length - 1];
  const coordSig = `${first.lat.toFixed(4)},${first.lng.toFixed(4)}|${mid.lat.toFixed(4)},${mid.lng.toFixed(4)}|${last.lat.toFixed(4)},${last.lng.toFixed(4)}`;
  const cacheKey = `${trackId}-${points.length}-${targetMaxPoints}-${coordSig}`;
  const cached = simplifiedPointCache.get(cacheKey);
  if (cached && cached.count === points.length) {
    return cached.simplified;
  }

  // Start at sub-2m visual accuracy (1e-10 deg^2 ~ 1.1m) and relax only if still above targetMaxPoints
  let toleranceSq = 1e-10;
  let simplified = simplifyTrackPoints(points, toleranceSq);
  const maxToleranceSq = 1e-7; // ~35m upper bound so hairpins stay recognizable
  let attempts = 0;
  while (simplified.length > targetMaxPoints && toleranceSq < maxToleranceSq && attempts < 6) {
    toleranceSq = Math.min(maxToleranceSq, toleranceSq * 2.5);
    simplified = simplifyTrackPoints(points, toleranceSq);
    attempts++;
  }

  // Keep cache small
  if (simplifiedPointCache.size > 50) {
    const firstKey = simplifiedPointCache.keys().next().value;
    if (firstKey) simplifiedPointCache.delete(firstKey);
  }

  simplifiedPointCache.set(cacheKey, { count: points.length, simplified });
  return simplified;
};

/**
 * Performs a comprehensive validation pre-check on a track to identify coordinate errors,
 * extreme outliers, Null Island drops, missing elevations, and sensor spikes.
 */
export const analyzeTrackValidation = (
  track: GPXTrack,
  textMarkers: TextMarker[] = []
): TrackValidationReport => {
  const points = track.points || [];
  const totalPoints = points.length;
  const issues: ValidationIssue[] = [];

  let outOfBoundsCount = 0;
  const outOfBoundsIndices: number[] = [];

  let nullIslandCount = 0;
  const nullIslandIndices: number[] = [];

  let missingEleCount = 0;
  const missingEleIndices: number[] = [];

  let eleSpikeCount = 0;
  const eleSpikeIndices: number[] = [];

  let extremeJumpCount = 0;
  const extremeJumpIndices: number[] = [];

  let minElevation: number | undefined = undefined;
  let maxElevation: number | undefined = undefined;
  let maxSpeedJumpKmh: number | null = null;

  for (let i = 0; i < totalPoints; i++) {
    const p = points[i];

    // 1. Check coordinates out of valid geographic ranges
    if (isNaN(p.lat) || isNaN(p.lng) || p.lat < -90 || p.lat > 90 || p.lng < -180 || p.lng > 180) {
      outOfBoundsCount++;
      outOfBoundsIndices.push(i);
    } else if (Math.abs(p.lat) < 0.0001 && Math.abs(p.lng) < 0.0001) {
      // 2. Check "Null Island" (0,0) GPS dropoff
      nullIslandCount++;
      nullIslandIndices.push(i);
    }

    // 3. Check elevation
    if (p.ele === undefined || p.ele === null || isNaN(p.ele)) {
      missingEleCount++;
      missingEleIndices.push(i);
    } else {
      if (minElevation === undefined || p.ele < minElevation) minElevation = p.ele;
      if (maxElevation === undefined || p.ele > maxElevation) maxElevation = p.ele;

      // Impossible elevation limits (< -430m or > 8900m)
      if (p.ele < -430 || p.ele > 8900) {
        eleSpikeCount++;
        eleSpikeIndices.push(i);
      }
    }

    // 4. Consecutive jump checks
    if (i > 0) {
      const prev = points[i - 1];
      const isValidCoord = (pt: GPXPoint) => !isNaN(pt.lat) && !isNaN(pt.lng) && Math.abs(pt.lat) <= 90 && Math.abs(pt.lng) <= 180 && !(Math.abs(pt.lat) < 0.0001 && Math.abs(pt.lng) < 0.0001);
      
      if (isValidCoord(p) && isValidCoord(prev)) {
        const stepDistKm = calculateDistance(prev, p);
        
        // Jump > 25 km in a single step
        if (stepDistKm > 25) {
          extremeJumpCount++;
          extremeJumpIndices.push(i);
        }

        // Speed check if timestamps exist
        if (p.time && prev.time) {
          const t1 = toDate(prev.time);
          const t2 = toDate(p.time);
          if (t1 && t2) {
            const dtSec = (t2.getTime() - t1.getTime()) / 1000;
            if (dtSec > 0 && dtSec < 3600) {
              const speedKmh = stepDistKm / (dtSec / 3600);
              if (maxSpeedJumpKmh === null || speedKmh > maxSpeedJumpKmh) {
                maxSpeedJumpKmh = Math.round(speedKmh);
              }
              if (speedKmh > 300 && stepDistKm > 2) {
                if (!extremeJumpIndices.includes(i)) {
                  extremeJumpCount++;
                  extremeJumpIndices.push(i);
                }
              }
            }
          }
        }

        // Sudden extreme vertical cliff (> 300m height difference in < 50m distance)
        if (p.ele !== undefined && prev.ele !== undefined && !isNaN(p.ele) && !isNaN(prev.ele)) {
          const eleDiff = Math.abs(p.ele - prev.ele);
          if (eleDiff > 300 && stepDistKm < 0.05) {
            if (!eleSpikeIndices.includes(i)) {
              eleSpikeCount++;
              eleSpikeIndices.push(i);
            }
          }
        }
      }
    }
  }

  // 5. Isolated outlier coordinate spike check (p[i] jumping away while p[i-1] and p[i+1] are close)
  for (let i = 1; i < totalPoints - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    
    if (!extremeJumpIndices.includes(i)) {
      const d1 = calculateDistance(prev, curr);
      const d2 = calculateDistance(curr, next);
      const dDirect = calculateDistance(prev, next);

      if (d1 > 15 && d2 > 15 && dDirect < 2) {
        extremeJumpCount++;
        extremeJumpIndices.push(i);
      }
    }
  }

  // Construct structured issues
  if (outOfBoundsCount > 0) {
    issues.push({
      id: 'issue-coord-oob',
      type: 'coord_out_of_bounds',
      severity: 'error',
      title: 'Geografisch ungültige Koordinaten',
      description: `${outOfBoundsCount} Punkt(e) liegen außerhalb der gültigen Erdkoordinaten (-90°..+90° Lat, -180°..+180° Lng).`,
      affectedCount: outOfBoundsCount,
      affectedIndices: outOfBoundsIndices,
      autoFixable: true,
      fixDescription: 'Ungültige Punkte werden automatisch aus dem Streckenverlauf entfernt.'
    });
  }

  if (nullIslandCount > 0) {
    issues.push({
      id: 'issue-null-island',
      type: 'null_island',
      severity: 'warning',
      title: 'GPS-Abbruch / Null-Island (0.0°, 0.0°)',
      description: `${nullIslandCount} Punkt(e) weisen Koordinaten am Äquator/Nullmeridian auf (typischer GPS-Fix-Verlust).`,
      affectedCount: nullIslandCount,
      affectedIndices: nullIslandIndices,
      autoFixable: true,
      fixDescription: 'Null-Island-Ausreißer werden restlos herausgefiltert.'
    });
  }

  if (extremeJumpCount > 0) {
    issues.push({
      id: 'issue-extreme-jumps',
      type: 'coord_extreme_jump',
      severity: 'warning',
      title: 'Extreme GPS-Distanzsprünge / Ausreißer',
      description: `${extremeJumpCount} Punkt(e) weisen extreme Koordinatensprünge (> 25 km oder > 300 km/h) auf.`,
      affectedCount: extremeJumpCount,
      affectedIndices: extremeJumpIndices,
      autoFixable: true,
      fixDescription: 'Teleportations-Ausreißer werden isoliert und bereinigt.'
    });
  }

  if (missingEleCount === totalPoints && totalPoints > 0) {
    issues.push({
      id: 'issue-missing-ele-all',
      type: 'missing_elevation',
      severity: 'warning',
      title: 'Vollständig fehlende Höhendaten',
      description: `Alle ${totalPoints} Punkte besitzen keine Höhenangaben (ele).`,
      affectedCount: missingEleCount,
      affectedIndices: missingEleIndices,
      autoFixable: true,
      fixDescription: 'Wird mit einer flachen Baseline (0m) initialisiert oder über Höhenmodelle geglättet.'
    });
  } else if (missingEleCount > 0) {
    const percent = Math.round((missingEleCount / totalPoints) * 100);
    issues.push({
      id: 'issue-missing-ele-partial',
      type: 'missing_elevation',
      severity: percent > 20 ? 'warning' : 'info',
      title: 'Lückenhafte Höhendaten',
      description: `${missingEleCount} von ${totalPoints} Punkten (${percent}%) haben keine Höhendaten.`,
      affectedCount: missingEleCount,
      affectedIndices: missingEleIndices,
      autoFixable: true,
      fixDescription: 'Fehlende Höhenwerte werden nahtlos linear zwischen benachbarten Höhenpunkten interpoliert.'
    });
  }

  if (eleSpikeCount > 0) {
    issues.push({
      id: 'issue-ele-spikes',
      type: 'elevation_spike',
      severity: 'warning',
      title: 'Unrealistische Höhenausreißer / Sensor-Spitzen',
      description: `${eleSpikeCount} Punkt(e) weisen physikalisch unplausible Höhen (< -430m, > 8900m) oder vertikale Klippen auf.`,
      affectedCount: eleSpikeCount,
      affectedIndices: eleSpikeIndices,
      autoFixable: true,
      fixDescription: 'Unrealistische Höhenspitzen werden geglättet und durch realistische Näherungswerte ersetzt.'
    });
  }

  // 6. Automated Start Point & Expected Entry Point Deviation Check
  const startValidation = validateTrackStartPoint(track);
  if (startValidation.issue) {
    issues.push(startValidation.issue);
  }

  // 7. Recursive Track Metadata & TextMarker Security Check
  const relatedMarkers = textMarkers.filter((m) => !m.trackId || m.trackId === track.id);
  const unsafeCheck = detectUnsafeTrackAndMarkerMetadata(track, relatedMarkers);
  if (unsafeCheck.count > 0) {
    issues.push({
      id: 'issue-unsafe-metadata',
      type: 'unsafe_metadata',
      severity: 'warning',
      title: 'Unsichere HTML-/Skript-Zeichen in Metadaten oder Markern',
      description: `${unsafeCheck.count} Feld(er) (${unsafeCheck.fields.slice(0, 4).join(', ')}) enthalten potenziell unsichere HTML- oder Skript-Sequenzen.`,
      affectedCount: unsafeCheck.count,
      autoFixable: true,
      fixDescription: 'Track-Metadaten und Marker-Namen werden rekursiv in sicheren Klartext bereinigt.'
    });
  }

  let overallStatus: 'clean' | 'info' | 'warning' | 'error' = 'clean';
  if (issues.some(i => i.severity === 'error')) {
    overallStatus = 'error';
  } else if (issues.some(i => i.severity === 'warning')) {
    overallStatus = 'warning';
  } else if (issues.length > 0) {
    overallStatus = 'info';
  }

  return {
    trackId: track.id,
    trackName: track.name,
    status: overallStatus,
    issues,
    startPointValidation: startValidation.detail,
    stats: {
      totalPoints,
      pointsWithElevation: totalPoints - missingEleCount,
      missingElevationCount: missingEleCount,
      outlierCoordinateCount: outOfBoundsCount + nullIslandCount + extremeJumpCount + (startValidation.detail.suggestedFixStartIndex ? 1 : 0),
      nullIslandCount,
      extremeJumpCount,
      elevationSpikeCount: eleSpikeCount,
      startPointDeviationKm: startValidation.detail.distanceToExpectedKm ?? startValidation.detail.distanceToNearestCentroidKm,
      minElevation,
      maxElevation,
      maxSpeedJumpKmh
    }
  };
};

/**
 * Automatically repairs detected validation anomalies: removes out-of-bounds and null island points,
 * filters isolated teleportation outliers, trims anomalous start-point waypoint deviations,
 * interpolates missing elevation values, and recalculates track statistics.
 */
export const autoFixTrackValidation = (
  track: GPXTrack,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 25
): GPXTrack => {
  const metadataSanitized = sanitizeTrackMetadata(track).track;
  if (!metadataSanitized.points || metadataSanitized.points.length === 0) return metadataSanitized;
  track = metadataSanitized;

  // 1. Filter out invalid coords and Null Island
  const isValidCoord = (p: GPXPoint) => {
    if (isNaN(p.lat) || isNaN(p.lng)) return false;
    if (p.lat < -90 || p.lat > 90 || p.lng < -180 || p.lng > 180) return false;
    if (Math.abs(p.lat) < 0.0001 && Math.abs(p.lng) < 0.0001) return false;
    return true;
  };

  let validPoints: GPXPoint[] = track.points.filter(isValidCoord).map(p => ({ ...p }));

  if (validPoints.length === 0) {
    // If all were invalid, fallback to original to prevent empty track
    validPoints = track.points.map(p => ({ ...p }));
  }

  // 1.5. Trim isolated start point anomaly / prepended waypoint outlier if detected
  const startCheck = validateTrackStartPoint(track);
  if (
    startCheck.detail.suggestedFixStartIndex &&
    startCheck.detail.suggestedFixStartIndex > 0 &&
    startCheck.detail.suggestedFixStartIndex < validPoints.length
  ) {
    validPoints = validPoints.slice(startCheck.detail.suggestedFixStartIndex);
  }

  // 2. Remove isolated outlier coordinate spikes
  if (validPoints.length > 3) {
    const filteredPoints: GPXPoint[] = [];
    filteredPoints.push(validPoints[0]);

    for (let i = 1; i < validPoints.length - 1; i++) {
      const prev = filteredPoints[filteredPoints.length - 1];
      const curr = validPoints[i];
      const next = validPoints[i + 1];

      const d1 = calculateDistance(prev, curr);
      const d2 = calculateDistance(curr, next);
      const dDirect = calculateDistance(prev, next);

      // If current point jumps far away while neighbors are close, skip it
      if (d1 > 15 && d2 > 15 && dDirect < 3) {
        continue; // skip outlier
      }
      filteredPoints.push(curr);
    }
    filteredPoints.push(validPoints[validPoints.length - 1]);
    validPoints = filteredPoints;
  }

  // 3. Clean and clamp extreme elevation spikes (< -430 or > 8900)
  for (const p of validPoints) {
    if (p.ele !== undefined && p.ele !== null) {
      if (p.ele < -430 || p.ele > 8900) {
        p.ele = undefined;
      }
    }
  }

  // 4. Linearly interpolate missing elevations and repair impossible gradient / cliff spikes
  interpolateMissingElevations(validPoints);
  if (validPoints.length >= 3) {
    validPoints = repairGradientAnomalies(validPoints).repairedPoints;
  }

  // 5. Recalculate track distance, ascent, descent, maxSlope
  let distance = 0;
  let ascent = 0;
  let descent = 0;
  let maxSlope = 0;

  for (let i = 1; i < validPoints.length; i++) {
    const prev = validPoints[i - 1];
    const curr = validPoints[i];
    const d = calculateDistance(prev, curr);
    distance += d;

    if (curr.ele !== undefined && prev.ele !== undefined) {
      const eleDiff = curr.ele - prev.ele;
      if (eleDiff > 0) {
        ascent += eleDiff;
      } else {
        descent += Math.abs(eleDiff);
      }

      if (d > 0.01) {
        const slope = Math.abs((eleDiff / (d * 1000)) * 100);
        if (slope > maxSlope && slope < 40) {
          maxSlope = slope;
        }
      }
    }
  }

  // Calculate climbs and power stats
  const climbs = findClimbs(validPoints);
  const powerStats = calculatePowerStats(validPoints, ftp, userWeight, estimatedSpeed);

  const cleanName = track.name.includes('(Bereinigt)') ? track.name : `${track.name} (Bereinigt)`;

  return {
    ...track,
    name: cleanName,
    points: validPoints,
    distance: Number(distance.toFixed(2)),
    ascent: Math.round(ascent),
    descent: Math.round(descent),
    maxSlope: Number(maxSlope.toFixed(1)),
    climbs,
    powerStats
  };
};

export interface DetectedPause {
  id: string;
  startIndex: number;
  endIndex: number;
  startKm: number;
  durationSeconds: number;
  lat: number;
  lng: number;
  elevationM: number;
  type: 'stopped' | 'gap';
}

export interface ActiveTrackStats {
  hasTimestamps: boolean;
  medianDtSec: number;
  grossElapsedSeconds: number;
  activeDurationSeconds: number;
  pauseDurationSeconds: number;
  activeDistanceKm: number;
  rawDistanceKm: number;
}

/**
 * Computes the median positive sampling interval (in seconds) across trackpoints.
 */
export function estimateMedianSamplingIntervalSec(points: GPXPoint[]): number {
  if (!points || points.length < 3) return 0;
  const dts: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const t1 = toValidTimestampMs(points[i - 1].time);
    const t2 = toValidTimestampMs(points[i].time);
    if (t1 !== undefined && t2 !== undefined && t2 > t1) {
      const dt = (t2 - t1) / 1000;
      if (dt > 0 && dt <= 60) {
        dts.push(dt);
      }
    }
  }
  if (dts.length === 0) return 0;
  dts.sort((a, b) => a - b);
  return dts[Math.floor(dts.length / 2)];
}

/**
 * Determines whether a consecutive point transition represents a device pause / timer-stop gap
 * (including interval rests where the athlete walks between efforts while the watch timer is paused).
 */
export function isRecordingPauseGap(dtSec: number, distKm: number, medianDtSec: number): boolean {
  if (!Number.isFinite(dtSec) || dtSec <= 0) return false;
  const distM = distKm * 1000;
  if (dtSec >= 20 && distM < 40) return true;
  const impliedSpeedKmh = (distKm / dtSec) * 3600;
  if (dtSec >= 60 && impliedSpeedKmh < 1.5) return true;
  if (medianDtSec > 0 && medianDtSec <= 6 && dtSec >= Math.max(15, medianDtSec * 5) && impliedSpeedKmh < 10.0) {
    return true;
  }
  if (medianDtSec > 6 && medianDtSec <= 30 && dtSec >= Math.max(30, medianDtSec * 5) && impliedSpeedKmh < 2.0) {
    return true;
  }
  return false;
}

/**
 * Computes gross elapsed duration, active moving duration, pause duration, and pause-free distance.
 */
export function computeActiveTrackStats(points: GPXPoint[]): ActiveTrackStats {
  if (!points || points.length < 2) {
    return {
      hasTimestamps: false,
      medianDtSec: 0,
      grossElapsedSeconds: 0,
      activeDurationSeconds: 0,
      pauseDurationSeconds: 0,
      activeDistanceKm: 0,
      rawDistanceKm: 0
    };
  }

  let timestampCount = 0;
  let firstMs: number | undefined;
  let lastMs: number | undefined;
  for (const p of points) {
    const ms = toValidTimestampMs(p.time);
    if (ms !== undefined) {
      timestampCount++;
      if (firstMs === undefined) firstMs = ms;
      lastMs = ms;
    }
  }

  const hasTimestamps = timestampCount > points.length * 0.5 && firstMs !== undefined && lastMs !== undefined;
  const grossElapsedSeconds = hasTimestamps && firstMs !== undefined && lastMs !== undefined
    ? Math.max(0, Math.round((lastMs - firstMs) / 1000))
    : 0;
  const medianDtSec = hasTimestamps ? estimateMedianSamplingIntervalSec(points) : 0;

  let activeDurationSeconds = 0;
  let pauseDurationSeconds = 0;
  let activeDistanceKm = 0;
  let rawDistanceKm = 0;

  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const stepKm = calculateDistance(p1, p2);
    rawDistanceKm += stepKm;

    if (!hasTimestamps) {
      activeDistanceKm += stepKm;
      continue;
    }

    const t1 = toValidTimestampMs(p1.time);
    const t2 = toValidTimestampMs(p2.time);
    if (t1 !== undefined && t2 !== undefined && t2 >= t1) {
      const dtSec = (t2 - t1) / 1000;
      if (isRecordingPauseGap(dtSec, stepKm, medianDtSec)) {
        pauseDurationSeconds += dtSec;
        continue;
      }
      activeDurationSeconds += dtSec;
      activeDistanceKm += stepKm;
    } else {
      activeDistanceKm += stepKm;
    }
  }

  return {
    hasTimestamps,
    medianDtSec,
    grossElapsedSeconds,
    activeDurationSeconds: Math.round(activeDurationSeconds),
    pauseDurationSeconds: Math.round(pauseDurationSeconds),
    activeDistanceKm,
    rawDistanceKm
  };
}

export interface TrackPauseAnalysis {
  hasTimestamps: boolean;
  grossElapsedSeconds: number;
  netMovingSeconds: number;
  totalPauseSeconds: number;
  movingRatioPercent: number;
  averageMovingSpeedKmh: number;
  averageGrossSpeedKmh: number;
  pauses: DetectedPause[];
}

export const detectTrackPauses = (track: GPXTrack): TrackPauseAnalysis => {
  if (!track || !track.points || track.points.length < 2) {
    return {
      hasTimestamps: false,
      grossElapsedSeconds: 0,
      netMovingSeconds: 0,
      totalPauseSeconds: 0,
      movingRatioPercent: 100,
      averageMovingSpeedKmh: 0,
      averageGrossSpeedKmh: 0,
      pauses: []
    };
  }

  const points = track.points;
  const hasTimes = points.filter(p => p.time !== undefined).length > points.length * 0.5;
  const pauses: DetectedPause[] = [];

  let grossElapsedSeconds = 0;
  if (hasTimes) {
    const firstMs = toValidTimestampMs(points.find(p => p.time)?.time);
    const lastMs = toValidTimestampMs([...points].reverse().find(p => p.time)?.time);
    if (firstMs !== undefined && lastMs !== undefined) {
      grossElapsedSeconds = Math.max(0, Math.round((lastMs - firstMs) / 1000));
    }
  } else if (track.duration) {
    grossElapsedSeconds = track.duration;
  }

  let totalPauseSeconds = 0;
  let activeDistKm = 0;
  let rawDistKm = 0;

  if (hasTimes) {
    const medianDtSec = estimateMedianSamplingIntervalSec(points);
    let pauseStartIdx: number | null = null;
    let accumulatedPauseTime = 0;

    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const distKm = calculateDistance(p1, p2);
      rawDistKm += distKm;

      const t1 = toValidTimestampMs(p1.time);
      const t2 = toValidTimestampMs(p2.time);
      if (t1 === undefined || t2 === undefined) {
        activeDistKm += distKm;
        continue;
      }

      const dtSec = Math.max(0, (t2 - t1) / 1000);
      const distM = distKm * 1000;
      const speedKmh = dtSec > 0 ? (distM / dtSec) * 3.6 : 0;

      // Condition 1: Direct recording time gap (auto-pause or manual timer stop)
      if (isRecordingPauseGap(dtSec, distKm, medianDtSec)) {
        if (pauseStartIdx !== null && accumulatedPauseTime >= 25) {
          const sPt = points[pauseStartIdx];
          pauses.push({
            id: `pause-stop-${pauseStartIdx}`,
            startIndex: pauseStartIdx,
            endIndex: i,
            startKm: Number(activeDistKm.toFixed(2)),
            durationSeconds: Math.round(accumulatedPauseTime),
            lat: sPt.lat,
            lng: sPt.lng,
            elevationM: sPt.ele ?? 0,
            type: 'stopped'
          });
          totalPauseSeconds += accumulatedPauseTime;
        }
        pauseStartIdx = null;
        accumulatedPauseTime = 0;

        pauses.push({
          id: `pause-gap-${i}`,
          startIndex: i,
          endIndex: i + 1,
          startKm: p1.dist ? p1.dist / 1000 : Number(activeDistKm.toFixed(2)),
          durationSeconds: Math.round(dtSec),
          lat: p1.lat,
          lng: p1.lng,
          elevationM: p1.ele ?? 0,
          type: 'gap'
        });
        totalPauseSeconds += dtSec;
        continue;
      }

      activeDistKm += distKm;

      // Condition 2: Very slow creeping / standstill (speed < 1.6 km/h)
      if (speedKmh < 1.6 && dtSec > 0) {
        if (pauseStartIdx === null) {
          pauseStartIdx = i;
          accumulatedPauseTime = dtSec;
        } else {
          accumulatedPauseTime += dtSec;
        }
      } else {
        if (pauseStartIdx !== null && accumulatedPauseTime >= 25) {
          const sPt = points[pauseStartIdx];
          pauses.push({
            id: `pause-stop-${pauseStartIdx}`,
            startIndex: pauseStartIdx,
            endIndex: i,
            startKm: sPt.dist ? sPt.dist / 1000 : Number(activeDistKm.toFixed(2)),
            durationSeconds: Math.round(accumulatedPauseTime),
            lat: sPt.lat,
            lng: sPt.lng,
            elevationM: sPt.ele ?? 0,
            type: 'stopped'
          });
          totalPauseSeconds += accumulatedPauseTime;
        }
        pauseStartIdx = null;
        accumulatedPauseTime = 0;
      }
    }

    if (pauseStartIdx !== null && accumulatedPauseTime >= 25) {
      const sPt = points[pauseStartIdx];
      pauses.push({
        id: `pause-stop-${pauseStartIdx}`,
        startIndex: pauseStartIdx,
        endIndex: points.length - 1,
        startKm: sPt.dist ? sPt.dist / 1000 : Number(activeDistKm.toFixed(2)),
        durationSeconds: Math.round(accumulatedPauseTime),
        lat: sPt.lat,
        lng: sPt.lng,
        elevationM: sPt.ele ?? 0,
        type: 'stopped'
      });
      totalPauseSeconds += accumulatedPauseTime;
    }
  } else {
    activeDistKm = track.distance || 0;
    rawDistKm = activeDistKm;
  }

  totalPauseSeconds = Math.round(totalPauseSeconds);
  const netMovingSeconds = Math.max(0, grossElapsedSeconds - totalPauseSeconds);
  const movingRatioPercent = grossElapsedSeconds > 0
    ? Math.min(100, Math.max(0, Math.round((netMovingSeconds / grossElapsedSeconds) * 100)))
    : 100;

  // Prefer active/watch distance over phantom distance summed across paused GPS gaps
  const effectiveDistanceKm =
    hasTimes && activeDistKm > 0.05 && rawDistKm - activeDistKm > 0.02
      ? (track.distance > 0 && track.distance <= activeDistKm + 0.03 ? track.distance : activeDistKm)
      : (track.distance || activeDistKm);

  const averageMovingSpeedKmh = netMovingSeconds > 0
    ? Number(((effectiveDistanceKm / (netMovingSeconds / 3600))).toFixed(1))
    : 0;

  const averageGrossSpeedKmh = grossElapsedSeconds > 0
    ? Number(((effectiveDistanceKm / (grossElapsedSeconds / 3600))).toFixed(1))
    : 0;

  return {
    hasTimestamps: hasTimes,
    grossElapsedSeconds,
    netMovingSeconds,
    totalPauseSeconds,
    movingRatioPercent,
    averageMovingSpeedKmh,
    averageGrossSpeedKmh,
    pauses
  };
};


export const shiftLoopStartTrack = (
  track: GPXTrack,
  targetPointIndex: number,
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): GPXTrack => {
  if (!track || !track.points || track.points.length < 3) return track;
  const idx = Math.max(0, Math.min(track.points.length - 1, targetPointIndex));
  if (idx === 0) return track;

  const rotatedPoints: GPXPoint[] = [
    ...track.points.slice(idx).map(p => ({ ...p })),
    ...track.points.slice(0, idx).map(p => ({ ...p }))
  ];

  // Recalculate distance
  let cumMeters = 0;
  rotatedPoints[0].dist = 0;
  for (let i = 1; i < rotatedPoints.length; i++) {
    cumMeters += calculateDistance(rotatedPoints[i - 1], rotatedPoints[i]) * 1000;
    rotatedPoints[i].dist = cumMeters;
  }
  const totalDistKm = Number((cumMeters / 1000).toFixed(2));

  // Timestamps
  if (track.points.some(p => p.time)) {
    const firstTime = track.points[0].time ? new Date(track.points[0].time).getTime() : Date.now();
    let curTime = firstTime;
    rotatedPoints[0].time = new Date(curTime);
    for (let i = 1; i < rotatedPoints.length; i++) {
      const dt = Math.max(1000, ((calculateDistance(rotatedPoints[i - 1], rotatedPoints[i]) / Math.max(5, estimatedSpeed)) * 3600 * 1000));
      curTime += dt;
      rotatedPoints[i].time = new Date(curTime);
    }
  }

  const eleStats = calculateElevationStats(rotatedPoints);
  const climbs = findClimbs(rotatedPoints);
  const surfaceStats = calculateSurfaceStatsFromPoints(rotatedPoints);
  hydratePointsWithSurface(rotatedPoints, surfaceStats, totalDistKm);
  const powerStats = calculatePowerStats(rotatedPoints, ftp, userWeight, estimatedSpeed, track.activityType);

  return {
    ...track,
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `track-shift-${Date.now()}`,
    name: `${track.name} (Neuer Start)`,
    points: rotatedPoints,
    distance: totalDistKm,
    ascent: eleStats.ascent,
    descent: eleStats.descent,
    maxSlope: eleStats.maxSlope,
    climbs,
    powerStats,
    surfaceStats
  };
};

export const sanitizeTrackAllInOne = (
  track: GPXTrack,
  options: {
    removeSpikes?: boolean;
    smoothElevation?: boolean;
    simplifyPoints?: boolean;
    sanitizeMetadata?: boolean;
    textMarkers?: TextMarker[];
  } = {
    removeSpikes: true,
    smoothElevation: true,
    simplifyPoints: true,
    sanitizeMetadata: true
  },
  ftp: number = 250,
  userWeight: number = 75,
  estimatedSpeed: number = 20
): {
  sanitizedTrack: GPXTrack;
  removedOutliers: number;
  fixedSpikes: number;
  reducedPoints: number;
  sanitizedMetadataFields: number;
  sanitizedTextMarkers: TextMarker[];
} => {
  const shouldSanitizeMeta = options.sanitizeMetadata !== false;
  const metaResult = shouldSanitizeMeta
    ? sanitizeTrackMetadata(track)
    : { track, sanitizedFieldsCount: 0 };
  const sanitizedTrackBase = metaResult.track;
  let sanitizedMetadataFields = metaResult.sanitizedFieldsCount;

  const rawMarkers = Array.isArray(options.textMarkers) ? options.textMarkers : [];
  const sanitizedTextMarkers = shouldSanitizeMeta
    ? rawMarkers.map((m) => {
        const clean = sanitizeTextMarker(m);
        if (clean.label !== m.label || clean.color !== m.color || clean.trackId !== m.trackId) {
          sanitizedMetadataFields++;
        }
        return clean;
      })
    : rawMarkers;

  if (!sanitizedTrackBase || !sanitizedTrackBase.points || sanitizedTrackBase.points.length < 3) {
    return {
      sanitizedTrack: sanitizedTrackBase,
      removedOutliers: 0,
      fixedSpikes: 0,
      reducedPoints: 0,
      sanitizedMetadataFields,
      sanitizedTextMarkers
    };
  }

  let pts = sanitizedTrackBase.points.map(p => ({ ...p }));
  let removedOutliers = 0;
  let fixedSpikes = 0;

  // 1. Remove obvious coordinate teleport spikes / 0,0 island
  if (options.removeSpikes !== false) {
    const valid: GPXPoint[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (Math.abs(p.lat) < 0.0001 && Math.abs(p.lng) < 0.0001) {
        removedOutliers++;
        continue;
      }
      if (i > 0 && i < pts.length - 1) {
        const prev = pts[i - 1];
        const next = pts[i + 1];
        const d1 = calculateDistance(prev, p);
        const d2 = calculateDistance(p, next);
        const dBase = calculateDistance(prev, next);
        if (d1 > 1.0 && d2 > 1.0 && dBase < 0.3) {
          removedOutliers++;
          continue;
        }
      }
      valid.push(p);
    }
    pts = valid;
  }

  // 2. Smooth extreme vertical elevation spikes
  if (options.smoothElevation !== false && pts.length > 3) {
    const res = repairGradientAnomalies(pts);
    pts = res.repairedPoints;
    fixedSpikes = res.fixedCount;
  }

  // 3. Simplify collinear points with conservative epsilon (toleranceSq: 0.0000001 ~ 1.5m)
  const preSimplifyCount = pts.length;
  if (options.simplifyPoints !== false && pts.length > 50) {
    pts = simplifyTrackPoints(pts, 0.0000001);
    if (options.smoothElevation !== false && pts.length > 3) {
      pts = repairGradientAnomalies(pts).repairedPoints;
    }
  }
  const reducedPoints = Math.max(0, preSimplifyCount - pts.length);

  // Recalculate distance and statistics
  let distance = 0;
  pts[0].dist = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = calculateDistance(pts[i - 1], pts[i]);
    distance += d;
    pts[i].dist = distance * 1000;
  }
  const totalDistKm = Number(distance.toFixed(2));

  const eleStats = calculateElevationStats(pts);
  const climbs = findClimbs(pts);
  const surfaceStats = calculateSurfaceStatsFromPoints(pts);
  hydratePointsWithSurface(pts, surfaceStats, totalDistKm);
  const powerStats = calculatePowerStats(pts, ftp, userWeight, estimatedSpeed, sanitizedTrackBase.activityType);

  const cleanName = sanitizedTrackBase.name.includes('(Bereinigt)')
    ? sanitizedTrackBase.name
    : `${sanitizedTrackBase.name} (Bereinigt)`;

  return {
    sanitizedTrack: {
      ...sanitizedTrackBase,
      name: cleanName,
      points: pts,
      distance: totalDistKm,
      ascent: eleStats.ascent,
      descent: eleStats.descent,
      maxSlope: eleStats.maxSlope,
      climbs,
      powerStats,
      surfaceStats
    },
    removedOutliers,
    fixedSpikes,
    reducedPoints,
    sanitizedMetadataFields,
    sanitizedTextMarkers
  };
};



