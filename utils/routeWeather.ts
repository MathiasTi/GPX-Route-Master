import type {
  DepartureWindowOption,
  GPXPoint,
  GPXTrack,
  HourlyWeatherSlot,
  KitRecommendationItem,
  RouteWeatherAnalysis,
  RouteWeatherCheckpoint,
  RouteWeatherSampleInput,
  RouteWeatherSummary,
  WeatherOverlayMode,
  WindRegime,
} from '../types';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371;

export interface RawCheckpointWeatherPayload {
  index: number;
  locationName?: string;
  gridElevationM?: number;
  sunriseIso?: string;
  sunsetIso?: string;
  hourly: HourlyWeatherSlot[];
}

export interface RouteWeatherApiResponse {
  checkpoints: RawCheckpointWeatherPayload[];
  locationStart?: string;
  locationSummit?: string;
  locationEnd?: string;
  sunriseIso?: string;
  sunsetIso?: string;
  isFallback: boolean;
  fallbackNotice?: string;
}

export function haversineDistanceKm(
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
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const lat1Rad = lat1 * DEG_TO_RAD;
  const lat2Rad = lat2 * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const y = Math.sin(dLng) * Math.cos(lat2Rad);
  const x =
    Math.cos(lat1Rad) * Math.sin(lat2Rad) -
    Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLng);
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
}

export function normalizeSignedAngleDeg(angle: number): number {
  let a = ((angle + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

export function windDirectionToCardinal(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(normalized / 45) % 8];
}

export function mapWmoCodeToCondition(
  code: number,
  lang: 'de' | 'en' = 'de'
): { condition: string; conditionDetail: string } {
  const c = Number.isFinite(code) ? Math.round(code) : 0;
  const isEn = lang === 'en';
  if (c === 0) {
    return {
      condition: 'Sunny',
      conditionDetail: isEn ? 'Clear sky' : 'Sonnig & klar',
    };
  }
  if (c === 1) {
    return {
      condition: 'Sunny',
      conditionDetail: isEn ? 'Mainly clear' : 'Überwiegend sonnig',
    };
  }
  if (c === 2) {
    return {
      condition: 'Partly Cloudy',
      conditionDetail: isEn ? 'Partly cloudy' : 'Heiter bis wolkig',
    };
  }
  if (c === 3) {
    return {
      condition: 'Cloudy',
      conditionDetail: isEn ? 'Overcast' : 'Bedeckt',
    };
  }
  if (c === 45 || c === 48) {
    return {
      condition: 'Cloudy',
      conditionDetail: isEn ? 'Fog / low mist' : 'Nebel / Hochnebel',
    };
  }
  if (c >= 51 && c <= 57) {
    return {
      condition: 'Rainy',
      conditionDetail: isEn ? 'Light drizzle' : 'Sprühregen',
    };
  }
  if (c >= 61 && c <= 67) {
    return {
      condition: 'Rainy',
      conditionDetail: c >= 65 ? (isEn ? 'Heavy rain' : 'Starker Regen') : (isEn ? 'Rain' : 'Regen'),
    };
  }
  if (c >= 71 && c <= 77) {
    return {
      condition: 'Snowy',
      conditionDetail: isEn ? 'Snowfall / icy' : 'Schneefall / Glätte',
    };
  }
  if (c >= 80 && c <= 82) {
    return {
      condition: 'Rainy',
      conditionDetail: c === 82 ? (isEn ? 'Heavy rain showers' : 'Starke Schauer') : (isEn ? 'Rain showers' : 'Regenschauer'),
    };
  }
  if (c === 85 || c === 86) {
    return {
      condition: 'Snowy',
      conditionDetail: isEn ? 'Snow showers' : 'Schneeschauer',
    };
  }
  if (c >= 95) {
    return {
      condition: 'Stormy',
      conditionDetail: isEn ? 'Thunderstorm risk' : 'Gewittergefahr',
    };
  }
  return {
    condition: 'Partly Cloudy',
    conditionDetail: isEn ? 'Partly cloudy' : 'Teils bewölkt',
  };
}

/**
 * Decomposes meteorological wind (speed + direction wind blows FROM) against the rider's travel bearing.
 * Positive headwindKmh = headwind; negative = tailwind.
 * Positive crosswindKmh = wind coming from rider's right; negative = from rider's left.
 */
export function computeWindVector(
  windSpeedKmh: number,
  windFromDeg: number,
  riderBearingDeg: number
): {
  headwindKmh: number;
  crosswindKmh: number;
  windFlowDeg: number;
  windRegime: WindRegime;
  windColor: string;
} {
  const safeSpeed = Math.max(0, Number.isFinite(windSpeedKmh) ? windSpeedKmh : 0);
  const safeFrom = ((Number.isFinite(windFromDeg) ? windFromDeg : 0) % 360 + 360) % 360;
  const safeBearing = ((Number.isFinite(riderBearingDeg) ? riderBearingDeg : 0) % 360 + 360) % 360;

  const deltaDeg = normalizeSignedAngleDeg(safeFrom - safeBearing);
  const deltaRad = deltaDeg * DEG_TO_RAD;

  const headwindKmh = Number((safeSpeed * Math.cos(deltaRad)).toFixed(1));
  const crosswindKmh = Number((safeSpeed * Math.sin(deltaRad)).toFixed(1));
  const windFlowDeg = Math.round((safeFrom + 180) % 360);

  let windRegime: WindRegime;
  if (safeSpeed < 6) {
    windRegime = 'calm';
  } else if (headwindKmh >= 16) {
    windRegime = 'strong-headwind';
  } else if (headwindKmh >= 5) {
    windRegime = 'headwind';
  } else if (headwindKmh <= -16) {
    windRegime = 'strong-tailwind';
  } else if (headwindKmh <= -5) {
    windRegime = 'tailwind';
  } else {
    windRegime = 'crosswind';
  }

  const windColor = getWindRegimeColor(windRegime);
  return { headwindKmh, crosswindKmh, windFlowDeg, windRegime, windColor };
}

export function getWindRegimeColor(regime: WindRegime): string {
  switch (regime) {
    case 'strong-headwind':
      return '#b91c1c'; // deep crimson
    case 'headwind':
      return '#ef4444'; // rose-red
    case 'crosswind':
      return '#d97706'; // amber
    case 'tailwind':
      return '#16a34a'; // emerald
    case 'strong-tailwind':
      return '#059669'; // deep emerald
    case 'calm':
    default:
      return '#64748b'; // neutral slate
  }
}

export function getRainColor(precipProb: number, precipMm: number): string {
  if (precipMm >= 2.5 || precipProb >= 80) return '#1d4ed8'; // heavy rain blue
  if (precipMm >= 0.8 || precipProb >= 55) return '#2563eb'; // moderate rain
  if (precipMm >= 0.1 || precipProb >= 30) return '#0ea5e9'; // light drizzle / risk
  return '#64748b'; // dry
}

export function getTempColor(tempC: number): string {
  if (tempC <= 2) return '#1d4ed8'; // freezing blue
  if (tempC <= 9) return '#0284c7'; // cold sky
  if (tempC <= 16) return '#0d9488'; // cool teal
  if (tempC <= 23) return '#16a34a'; // ideal green
  if (tempC <= 29) return '#d97706'; // warm amber
  return '#dc2626'; // hot crimson
}

export function getCheckpointOverlayColor(
  cp: RouteWeatherCheckpoint,
  mode: WeatherOverlayMode
): string {
  if (mode === 'rain') return cp.rainColor;
  if (mode === 'temp') return cp.tempColor;
  return cp.windColor;
}

/**
 * Estimates aerodynamic power cost (+ watts) or gain (- watts) at given riding speed and elevation.
 */
export function estimateWindAeroDelta(
  headwindKmh: number,
  speedKmh: number,
  elevationM: number = 300,
  sport: 'cycling' | 'running' = 'cycling'
): { aeroDeltaWatts: number; paceDeltaSecPerKm: number } {
  const vRider = Math.max(2, speedKmh) / 3.6;
  const vHead = headwindKmh / 3.6;
  // Barometric air density rho(h) = 1.225 * exp(-h / 8500)
  const rho = 1.225 * Math.exp(-Math.max(0, elevationM) / 8500);

  if (sport === 'running') {
    // Running aero penalty ~ 1.5–2.2 sec/km per 5 km/h headwind depending on pace
    const vAir = Math.max(0.5, vRider + vHead);
    const deltaDragForce = 0.5 * rho * 0.45 * (vAir * vAir - vRider * vRider);
    const aeroDeltaWatts = Math.round(deltaDragForce * vRider);
    // Approximate pace delta in sec/km (headwind slows, tailwind assists at ~55% symmetry)
    const effectiveHead = headwindKmh >= 0 ? headwindKmh : headwindKmh * 0.55;
    const paceDeltaSecPerKm = Math.round(effectiveHead * 0.65);
    return { aeroDeltaWatts, paceDeltaSecPerKm };
  }

  // Road/gravel cycling standard hoods CdA ~ 0.34 m^2
  const cda = 0.34;
  const vAir = Math.max(0.5, vRider + vHead);
  const powerWithWind = 0.5 * rho * cda * vAir * vAir * vRider;
  const powerCalm = 0.5 * rho * cda * vRider * vRider * vRider;
  const aeroDeltaWatts = Math.round(powerWithWind - powerCalm);

  // Approximate pace delta sec/km if rider holds constant ~200W
  const baseSecPerKm = 3600 / Math.max(8, speedKmh);
  const speedRatio = Math.max(0.65, Math.min(1.45, 1 - (aeroDeltaWatts / 520)));
  const paceDeltaSecPerKm = Math.round(baseSecPerKm / speedRatio - baseSecPerKm);
  return { aeroDeltaWatts, paceDeltaSecPerKm };
}

function parseStartDateTime(dateStr: string, timeStr: string): Date {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? dateStr
    : new Date().toISOString().split('T')[0];
  const safeTime = /^\d{2}:\d{2}/.test(timeStr) ? timeStr.slice(0, 5) : '08:00';
  const [y, m, d] = safeDate.split('-').map(Number);
  const [hh, mm] = safeTime.split(':').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, hh || 8, mm || 0, 0, 0);
}

export function formatLocalIsoHourMinute(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function formatClockHHMM(dt: Date): string {
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

/**
 * Samples a GPX track into 6–14 well-spaced checkpoints (always preserving Start, Summit, End),
 * computing smoothed local route travel bearings and elevation-adjusted arrival times.
 */
export function sampleRouteForWeather(
  track: GPXTrack,
  dateStr: string,
  timeStr: string,
  avgSpeedKmh: number = 24,
  sport: 'cycling' | 'running' = 'cycling'
): RouteWeatherSampleInput[] {
  const validPts: { pointIndex: number; lat: number; lng: number; ele?: number }[] = [];
  for (let i = 0; i < (track.points || []).length; i++) {
    const p = track.points[i];
    if (!p) continue;
    const lat = typeof p.lat === 'number' ? p.lat : parseFloat(String(p.lat));
    const lng = typeof p.lng === 'number' ? p.lng : parseFloat(String(p.lng));
    const ele = p.ele !== undefined && Number.isFinite(Number(p.ele)) ? Number(p.ele) : undefined;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) continue;
    validPts.push({ pointIndex: i, lat, lng, ele });
  }

  if (validPts.length === 0) return [];
  const startDt = parseStartDateTime(dateStr, timeStr);

  if (validPts.length === 1) {
    return [
      {
        index: 0,
        pointIndex: validPts[0].pointIndex,
        lat: validPts[0].lat,
        lng: validPts[0].lng,
        ele: validPts[0].ele,
        distKm: 0,
        segmentKm: 0,
        bearingDeg: 0,
        elapsedMin: 0,
        arrivalIso: formatLocalIsoHourMinute(startDt),
        arrivalLabel: formatClockHHMM(startDt),
        isStart: true,
        isEnd: true,
      },
    ];
  }

  const cumDistKm: number[] = new Array(validPts.length).fill(0);
  const cumTimeMin: number[] = new Array(validPts.length).fill(0);
  const safeBaseSpeed = Math.max(sport === 'running' ? 4 : 8, Math.min(55, avgSpeedKmh || (sport === 'running' ? 10 : 24)));

  let maxEle = -Infinity;
  let summitValidIdx = -1;

  for (let i = 0; i < validPts.length; i++) {
    const ele = validPts[i].ele;
    if (ele !== undefined && ele > maxEle) {
      maxEle = ele;
      summitValidIdx = i;
    }
    if (i === 0) continue;
    const dKm = haversineDistanceKm(
      validPts[i - 1].lat,
      validPts[i - 1].lng,
      validPts[i].lat,
      validPts[i].lng
    );
    cumDistKm[i] = cumDistKm[i - 1] + dKm;

    // Elevation-aware segment speed so alpine climbs & descents estimate arrival hours realistically
    let segSpeed = safeBaseSpeed;
    const prevEle = validPts[i - 1].ele;
    if (dKm > 0.005 && ele !== undefined && prevEle !== undefined) {
      const gradePct = ((ele - prevEle) / (dKm * 1000)) * 100;
      if (gradePct > 1.5) {
        // Climbing slows down proportionally
        const climbFactor = sport === 'running'
          ? 1 / (1 + Math.min(18, gradePct) * 0.055)
          : 1 / (1 + Math.min(18, gradePct) * 0.11);
        segSpeed = Math.max(sport === 'running' ? 3.5 : 6.5, safeBaseSpeed * climbFactor);
      } else if (gradePct < -2) {
        const descentFactor = sport === 'running'
          ? 1 + Math.min(10, Math.abs(gradePct)) * 0.015
          : 1 + Math.min(12, Math.abs(gradePct)) * 0.032;
        segSpeed = Math.min(sport === 'running' ? 20 : 54, safeBaseSpeed * descentFactor);
      }
    }
    cumTimeMin[i] = cumTimeMin[i - 1] + (dKm / segSpeed) * 60;
  }

  const totalDistKm = cumDistKm[validPts.length - 1];
  // Pick between 6 and 14 checkpoints depending on route length
  const targetCount = totalDistKm <= 8 ? 5 : totalDistKm <= 25 ? 7 : totalDistKm <= 70 ? 10 : 12;
  const chosenSet = new Set<number>([0, validPts.length - 1]);

  // Add summit if it's meaningfully distinct from start/end
  if (
    summitValidIdx > 0 &&
    summitValidIdx < validPts.length - 1 &&
    totalDistKm > 1 &&
    cumDistKm[summitValidIdx] > totalDistKm * 0.08 &&
    cumDistKm[summitValidIdx] < totalDistKm * 0.92
  ) {
    chosenSet.add(summitValidIdx);
  }

  // Evenly space remaining checkpoints by cumulative distance
  for (let s = 1; s < targetCount - 1; s++) {
    const targetKm = (totalDistKm * s) / (targetCount - 1);
    let lo = 0;
    let hi = validPts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumDistKm[mid] < targetKm) lo = mid + 1;
      else hi = mid;
    }
    // Avoid placing a point within 4% of the summit if summit is already there
    if (
      summitValidIdx !== -1 &&
      Math.abs(cumDistKm[lo] - cumDistKm[summitValidIdx]) < totalDistKm * 0.045
    ) {
      continue;
    }
    chosenSet.add(lo);
  }

  const sortedIndices = Array.from(chosenSet).sort((a, b) => a - b);

  // Helper: smoothed local route tangent bearing over ±250m window
  const getSmoothedBearing = (vIdx: number): number => {
    const windowKm = Math.min(0.35, Math.max(0.08, totalDistKm * 0.015));
    const curKm = cumDistKm[vIdx];
    let backIdx = vIdx;
    while (backIdx > 0 && curKm - cumDistKm[backIdx] < windowKm) {
      backIdx--;
    }
    let fwdIdx = vIdx;
    while (fwdIdx < validPts.length - 1 && cumDistKm[fwdIdx] - curKm < windowKm) {
      fwdIdx++;
    }
    if (backIdx === fwdIdx) {
      if (vIdx < validPts.length - 1) fwdIdx = vIdx + 1;
      else if (vIdx > 0) backIdx = vIdx - 1;
    }
    return Math.round(
      computeBearingDeg(
        validPts[backIdx].lat,
        validPts[backIdx].lng,
        validPts[fwdIdx].lat,
        validPts[fwdIdx].lng
      )
    );
  };

  return sortedIndices.map((vIdx, idx) => {
    const pt = validPts[vIdx];
    const distKm = Number(cumDistKm[vIdx].toFixed(2));
    const prevDist = idx > 0 ? cumDistKm[sortedIndices[idx - 1]] : 0;
    const nextDist = idx < sortedIndices.length - 1 ? cumDistKm[sortedIndices[idx + 1]] : totalDistKm;
    // Distance weight attributed to this checkpoint (half-way to neighbors)
    const segStart = idx === 0 ? 0 : (prevDist + distKm) / 2;
    const segEnd = idx === sortedIndices.length - 1 ? totalDistKm : (distKm + nextDist) / 2;
    const segmentKm = Number(Math.max(0.1, segEnd - segStart).toFixed(2));
    const elapsedMin = Math.round(cumTimeMin[vIdx]);
    const arrivalDt = new Date(startDt.getTime() + elapsedMin * 60 * 1000);

    return {
      index: idx,
      pointIndex: pt.pointIndex,
      lat: Number(pt.lat.toFixed(5)),
      lng: Number(pt.lng.toFixed(5)),
      ele: pt.ele !== undefined ? Math.round(pt.ele) : undefined,
      distKm,
      segmentKm,
      bearingDeg: getSmoothedBearing(vIdx),
      elapsedMin,
      arrivalIso: formatLocalIsoHourMinute(arrivalDt),
      arrivalLabel: formatClockHHMM(arrivalDt),
      isStart: idx === 0,
      isSummit: vIdx === summitValidIdx && summitValidIdx > 0 && summitValidIdx < validPts.length - 1,
      isEnd: idx === sortedIndices.length - 1,
    };
  });
}

/**
 * Picks the closest hourly weather slot to a given arrival time ISO string (YYYY-MM-DDTHH:MM).
 */
export function pickHourlySlotForArrival(
  hourly: HourlyWeatherSlot[],
  targetIso: string
): HourlyWeatherSlot | null {
  if (!hourly || hourly.length === 0) return null;
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return hourly[Math.min(12, hourly.length - 1)];

  let best = hourly[0];
  let bestDiff = Infinity;
  for (const slot of hourly) {
    const ms = Date.parse(slot.timeIso);
    if (!Number.isFinite(ms)) continue;
    const diff = Math.abs(ms - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = slot;
    }
  }
  return best;
}

/**
 * Adjusts model grid temperature for sharp GPX summit elevation deltas using -6.5°C / 1000m lapse rate.
 */
function adjustTempForElevation(
  tempC: number,
  gpxEleM?: number,
  gridEleM?: number
): number {
  if (
    gpxEleM === undefined ||
    gridEleM === undefined ||
    !Number.isFinite(gpxEleM) ||
    !Number.isFinite(gridEleM)
  ) {
    return Number(tempC.toFixed(1));
  }
  const deltaM = gpxEleM - gridEleM;
  if (Math.abs(deltaM) < 120) return Number(tempC.toFixed(1));
  const adjustment = Math.max(-5, Math.min(5, -0.0065 * deltaM));
  return Number((tempC + adjustment).toFixed(1));
}

function buildCheckpointsAtTimeOffset(
  samples: RouteWeatherSampleInput[],
  rawPayloads: RawCheckpointWeatherPayload[],
  offsetHours: number,
  avgSpeedKmh: number,
  sport: 'cycling' | 'running',
  lang: 'de' | 'en',
  baseDateStr: string,
  baseTimeStr: string
): RouteWeatherCheckpoint[] {
  const baseStartDt = parseStartDateTime(baseDateStr, baseTimeStr);
  const shiftedStartMs = baseStartDt.getTime() + offsetHours * 3600 * 1000;

  return samples.map((sample, idx) => {
    const raw = rawPayloads[idx] || rawPayloads[rawPayloads.length - 1];
    const arrivalDt = new Date(shiftedStartMs + sample.elapsedMin * 60 * 1000);
    const arrivalIso = formatLocalIsoHourMinute(arrivalDt);
    const arrivalLabel = formatClockHHMM(arrivalDt);

    const slot = pickHourlySlotForArrival(raw?.hourly || [], arrivalIso) || {
      timeIso: arrivalIso,
      tempC: 15,
      feelsLikeC: 14,
      windSpeedKmh: 10,
      windGustKmh: 16,
      windFromDeg: 240,
      precipProb: 15,
      precipMm: 0,
      humidity: 60,
      uvIndex: 3,
      cloudCover: 35,
      wmoCode: 2,
    };

    const tempC = adjustTempForElevation(slot.tempC, sample.ele, raw?.gridElevationM);
    const feelsLikeC = adjustTempForElevation(slot.feelsLikeC, sample.ele, raw?.gridElevationM);
    const windVec = computeWindVector(slot.windSpeedKmh, slot.windFromDeg, sample.bearingDeg);
    const { aeroDeltaWatts, paceDeltaSecPerKm } = estimateWindAeroDelta(
      windVec.headwindKmh,
      avgSpeedKmh,
      sample.ele ?? raw?.gridElevationM ?? 300,
      sport
    );
    const { condition, conditionDetail } = mapWmoCodeToCondition(slot.wmoCode, lang);

    return {
      ...sample,
      arrivalIso,
      arrivalLabel,
      locationName: raw?.locationName,
      gridElevationM: raw?.gridElevationM,
      tempC,
      feelsLikeC,
      windSpeedKmh: Number(slot.windSpeedKmh.toFixed(1)),
      windGustKmh: Number(Math.max(slot.windSpeedKmh, slot.windGustKmh).toFixed(1)),
      windFromDeg: Math.round(((slot.windFromDeg % 360) + 360) % 360),
      windFlowDeg: windVec.windFlowDeg,
      headwindKmh: windVec.headwindKmh,
      crosswindKmh: windVec.crosswindKmh,
      windRegime: windVec.windRegime,
      windColor: windVec.windColor,
      rainColor: getRainColor(slot.precipProb, slot.precipMm),
      tempColor: getTempColor(tempC),
      precipProb: Math.round(slot.precipProb),
      precipMm: Number(slot.precipMm.toFixed(2)),
      humidity: Math.round(slot.humidity),
      uvIndex: Number(slot.uvIndex.toFixed(1)),
      cloudCover: Math.round(slot.cloudCover),
      wmoCode: slot.wmoCode,
      condition,
      conditionDetail,
      aeroDeltaWatts,
      paceDeltaSecPerKm,
      hourlyWindow: offsetHours === 0 ? raw?.hourly : undefined,
    };
  });
}

export function buildKitRecommendations(
  summary: RouteWeatherSummary,
  sport: 'cycling' | 'running'
): KitRecommendationItem[] {
  const items: KitRecommendationItem[] = [];
  const minEffective = Math.min(summary.minTempC, summary.minFeelsLikeC);
  const summitChill = summary.summitTempC !== undefined ? summary.summitTempC : summary.minTempC;
  const maxTemp = summary.maxTempC;
  const isWet = summary.maxPrecipProb >= 45 || summary.totalPrecipMm >= 0.6;
  const isHeavyWet = summary.maxPrecipProb >= 70 || summary.totalPrecipMm >= 2.5;
  const isWindy = summary.maxGustKmh >= 32 || summary.avgWindSpeedKmh >= 20;
  const hasElevationChill =
    summary.summitEleM !== undefined &&
    summary.maxTempC - summitChill >= 4 &&
    summitChill <= 14;

  // 1. Upper body layering
  if (minEffective <= 4) {
    items.push({
      id: 'upper-thermal-jacket',
      category: 'upper',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Winddichte Thermojacke + Langarm-Baselayer' : 'Isolierte Laufjacke + Thermo-Baselayer',
      titleEn: sport === 'cycling' ? 'Windproof thermal jacket + long-sleeve base' : 'Insulated running jacket + thermal base',
      reasonDe: `Gefühlte Tiefsttemperatur ${Math.round(minEffective)} °C entlang der Strecke`,
      reasonEn: `Feels-like lows reach ${Math.round(minEffective)} °C along the route`,
    });
  } else if (minEffective <= 11) {
    items.push({
      id: 'upper-mid-layer',
      category: 'upper',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Langarm-Trikot + Merino/Funktions-Unterhemd' : 'Atmungsaktives Langarm-Shirt',
      titleEn: sport === 'cycling' ? 'Long-sleeve jersey + midweight base layer' : 'Breathable long-sleeve top',
      reasonDe: `Kühle Passagen bis ${Math.round(summary.minTempC)} °C (gefühlt ${Math.round(summary.minFeelsLikeC)} °C)`,
      reasonEn: `Cool stretches down to ${Math.round(summary.minTempC)} °C (feels like ${Math.round(summary.minFeelsLikeC)} °C)`,
    });
  } else if (minEffective <= 17) {
    items.push({
      id: 'upper-short-plus-arms',
      category: 'upper',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Kurzarm-Trikot + Armlinge / Windweste' : 'Kurzarm-Shirt + leichte Windschicht',
      titleEn: sport === 'cycling' ? 'Short-sleeve jersey + arm warmers / gilet' : 'Short-sleeve tee + light wind shell',
      reasonDe: `Temperaturspanne ${Math.round(summary.minTempC)}–${Math.round(maxTemp)} °C ideal für Zwiebellook`,
      reasonEn: `${Math.round(summary.minTempC)}–${Math.round(maxTemp)} °C range suits removable layers`,
    });
  } else {
    items.push({
      id: 'upper-summer-mesh',
      category: 'upper',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Ultraleichtes Sommer-Trikot (Mesh)' : 'Leichtes Singlet / Sommer-Shirt',
      titleEn: sport === 'cycling' ? 'Lightweight breathable summer jersey' : 'Lightweight singlet / summer tee',
      reasonDe: `Warme Bedingungen bis ${Math.round(maxTemp)} °C`,
      reasonEn: `Warm conditions peaking at ${Math.round(maxTemp)} °C`,
    });
  }

  // Summit descent wind gilet
  if (sport === 'cycling' && (hasElevationChill || (isWindy && minEffective > 4 && minEffective <= 18))) {
    items.push({
      id: 'upper-descent-gilet',
      category: 'upper',
      priority: hasElevationChill ? 'essential' : 'packable',
      titleDe: 'Packbare Windweste für Abfahrten',
      titleEn: 'Packable wind gilet for descents',
      reasonDe: hasElevationChill
        ? `Gipfel auf ${Math.round(summary.summitEleM || 0)} m kühlt auf ${Math.round(summitChill)} °C ab`
        : `Windböen bis ${Math.round(summary.maxGustKmh)} km/h kühlen den Oberkörper aus`,
      reasonEn: hasElevationChill
        ? `Summit at ${Math.round(summary.summitEleM || 0)} m drops to ${Math.round(summitChill)} °C`
        : `Gusts up to ${Math.round(summary.maxGustKmh)} km/h increase windchill`,
    });
  }

  // Rain shell
  if (isWet) {
    items.push({
      id: 'upper-rain-shell',
      category: 'upper',
      priority: isHeavyWet ? 'essential' : 'packable',
      titleDe: isHeavyWet ? 'Wasserdichte Regenjacke (getapte Nähte)' : 'Ultraleichte Regen-/Spritzschutzjacke',
      titleEn: isHeavyWet ? 'Waterproof rain shell (taped seams)' : 'Packable showerproof shell',
      reasonDe: `Bis ${summary.maxPrecipProb}% Regenrisiko (${summary.totalPrecipMm.toFixed(1)} mm) ab km ${summary.wettestDistKm.toFixed(0)}`,
      reasonEn: `Up to ${summary.maxPrecipProb}% rain risk (${summary.totalPrecipMm.toFixed(1)} mm) around km ${summary.wettestDistKm.toFixed(0)}`,
    });
  }

  // 2. Lower body
  if (minEffective <= 6) {
    items.push({
      id: 'lower-thermal-tights',
      category: 'lower',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Lange Thermo-Bib-Tight' : 'Lange Thermo-Lauftight',
      titleEn: sport === 'cycling' ? 'Full-length thermal bib tights' : 'Full-length thermal running tights',
      reasonDe: `Schützt Knie und Muskulatur unter 7 °C`,
      reasonEn: `Protects knees and muscles below 7 °C`,
    });
  } else if (minEffective <= 13) {
    items.push({
      id: 'lower-knee-warmers',
      category: 'lower',
      priority: 'recommended',
      titleDe: sport === 'cycling' ? 'Bib-Short + Knie- oder Beinlinge' : 'Halblange Tight / Shorts',
      titleEn: sport === 'cycling' ? 'Bib shorts + knee or leg warmers' : 'Half-tights or shorts',
      reasonDe: `Morgendliche Kühle (${Math.round(summary.minTempC)} °C), später flexibel ablegbar`,
      reasonEn: `Cool start (${Math.round(summary.minTempC)} °C) with easy peel-off flexibility`,
    });
  } else {
    items.push({
      id: 'lower-shorts',
      category: 'lower',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Kurze Bib-Shorts' : 'Laufshorts',
      titleEn: sport === 'cycling' ? 'Short bib shorts' : 'Running shorts',
      reasonDe: `Angenehme Temperaturen (${Math.round(summary.minTempC)}–${Math.round(maxTemp)} °C)`,
      reasonEn: `Comfortable range (${Math.round(summary.minTempC)}–${Math.round(maxTemp)} °C)`,
    });
  }

  // 3. Extremities & Eyewear
  if (minEffective <= 8) {
    items.push({
      id: 'ext-gloves-overshoes',
      category: 'extremities',
      priority: 'essential',
      titleDe: sport === 'cycling' ? 'Langfinger-Handschuhe + Überschuhe / Zehenwärmer' : 'Leichte Laufhandschuhe + Stirnband',
      titleEn: sport === 'cycling' ? 'Full-finger windproof gloves + toe covers' : 'Lightweight running gloves + earband',
      reasonDe: `Kälte & Fahrtwind bei ${Math.round(minEffective)} °C kühlen Finger und Zehen stark aus`,
      reasonEn: `Cold windchill at ${Math.round(minEffective)} °C quickly numbs extremities`,
    });
  } else if (minEffective <= 13 && sport === 'cycling') {
    items.push({
      id: 'ext-light-gloves',
      category: 'extremities',
      priority: 'recommended',
      titleDe: 'Dünne Langfinger-Handschuhe oder Zehenkappen',
      titleEn: 'Light full-finger gloves or toe covers',
      reasonDe: `Angenehmer auf kühlen Abfahrten (${Math.round(summitChill)} °C)`,
      reasonEn: `Keeps grip warm on cool descents (${Math.round(summitChill)} °C)`,
    });
  }

  if (summary.maxUvIndex >= 4 || summary.avgHumidity < 85) {
    const clearLens = isWet || (summary.minutesBeforeSunset !== undefined && summary.minutesBeforeSunset < 45);
    items.push({
      id: 'ext-eyewear',
      category: 'extremities',
      priority: summary.maxUvIndex >= 5 || isWet ? 'essential' : 'recommended',
      titleDe: clearLens ? 'Klare oder photochrome Sportbrille' : 'UV-Sportbrille (getönt)',
      titleEn: clearLens ? 'Clear or photochromic sports eyewear' : 'Tinted UV sports sunglasses',
      reasonDe: clearLens
        ? 'Schützt vor Spritzwasser, Wind und Dämmerung bei optimaler Sicht'
        : `UV-Index bis ${summary.maxUvIndex.toFixed(0)} + Windschutz für die Augen`,
      reasonEn: clearLens
        ? 'Shields against road spray, wind, and low evening light'
        : `UV index peaks at ${summary.maxUvIndex.toFixed(0)} plus wind protection`,
    });
  }

  // 4. Safety, Gear & Hydration
  if (summary.minutesBeforeSunset !== undefined && summary.minutesBeforeSunset < 45) {
    items.push({
      id: 'gear-lights',
      category: 'gear',
      priority: 'essential',
      titleDe: 'Front- & Rücklicht (aufgeladen)',
      titleEn: 'Front & rear lights (charged)',
      reasonDe:
        summary.minutesBeforeSunset < 0
          ? `Zielankunft (${summary.finishTimeLabel}) liegt ${Math.abs(summary.minutesBeforeSunset)} Min nach Sonnenuntergang`
          : `Zielankunft nur ${summary.minutesBeforeSunset} Min vor Sonnenuntergang`,
      reasonEn:
        summary.minutesBeforeSunset < 0
          ? `Estimated finish (${summary.finishTimeLabel}) is ${Math.abs(summary.minutesBeforeSunset)} min after sunset`
          : `Estimated finish is only ${summary.minutesBeforeSunset} min before sunset`,
    });
  } else if (isHeavyWet) {
    items.push({
      id: 'gear-daylight-rear',
      category: 'gear',
      priority: 'recommended',
      titleDe: 'Rücklicht (Tagfahrlicht) & Spritzschutz',
      titleEn: 'Daytime rear light & mudguard',
      reasonDe: `Stark verringerte Sicht & nasse Straßen bei ${summary.maxPrecipProb}% Regenrisiko`,
      reasonEn: `Reduced visibility and wet roads with ${summary.maxPrecipProb}% rain probability`,
    });
  }

  if (sport === 'cycling' && summary.maxCrosswindKmh >= 24) {
    items.push({
      id: 'gear-crosswind-wheels',
      category: 'gear',
      priority: 'recommended',
      titleDe: 'Flachere Laufräder (<45 mm) & Seitenwind-Achtsamkeit',
      titleEn: 'Shallow wheels (<45 mm) & crosswind alert',
      reasonDe: `Seitenwind bis ${Math.round(summary.maxCrosswindKmh)} km/h (Böen ${Math.round(summary.maxGustKmh)} km/h) bei km ${summary.maxCrosswindDistKm.toFixed(0)}`,
      reasonEn: `Crosswind peaks at ${Math.round(summary.maxCrosswindKmh)} km/h (gusts ${Math.round(summary.maxGustKmh)} km/h) near km ${summary.maxCrosswindDistKm.toFixed(0)}`,
    });
  }

  if (summary.maxUvIndex >= 5 || maxTemp >= 24) {
    items.push({
      id: 'gear-sunscreen-electrolytes',
      category: 'gear',
      priority: maxTemp >= 27 || summary.maxUvIndex >= 7 ? 'essential' : 'recommended',
      titleDe: `Sonnenschutz LSF 30+ & Elektrolyte (${summary.fluidMlPerHour} ml/h)`,
      titleEn: `SPF 30+ sunscreen & electrolytes (${summary.fluidMlPerHour} ml/h)`,
      reasonDe: `Bis ${Math.round(maxTemp)} °C und UV-Index ${summary.maxUvIndex.toFixed(0)} erhöhen Schweißverlust`,
      reasonEn: `Up to ${Math.round(maxTemp)} °C and UV ${summary.maxUvIndex.toFixed(0)} increase sweat loss`,
    });
  } else {
    items.push({
      id: 'gear-hydration',
      category: 'gear',
      priority: 'recommended',
      titleDe: `Flüssigkeitsziel: ~${summary.fluidMlPerHour} ml/h`,
      titleEn: `Hydration target: ~${summary.fluidMlPerHour} ml/h`,
      reasonDe: `Angepasst an ${Math.round(maxTemp)} °C Höchsttemperatur & ${summary.avgHumidity}% Luftfeuchte`,
      reasonEn: `Calibrated for ${Math.round(maxTemp)} °C peak temp and ${summary.avgHumidity}% humidity`,
    });
  }

  return items;
}

function summarizeCheckpoints(
  checkpoints: RouteWeatherCheckpoint[],
  meta: {
    locationStart?: string;
    locationSummit?: string;
    locationEnd?: string;
    sunriseIso?: string;
    sunsetIso?: string;
    isFallback: boolean;
    fallbackNotice?: string;
  }
): RouteWeatherSummary {
  const safeCps = checkpoints.length > 0 ? checkpoints : [];
  let totalWeight = 0;
  let weightedHeadwind = 0;
  let weightedWindSpeed = 0;
  let weightedAeroWatts = 0;
  let weightedHumidity = 0;
  let headKm = 0;
  let crossKm = 0;
  let tailKm = 0;
  let calmKm = 0;
  let windSinSum = 0;
  let windCosSum = 0;

  let minTempC = Infinity;
  let maxTempC = -Infinity;
  let minFeelsLikeC = Infinity;
  let maxFeelsLikeC = -Infinity;
  let maxGustKmh = 0;
  let maxGustDistKm = 0;
  let maxCrosswindKmh = 0;
  let maxCrosswindDistKm = 0;
  let maxPrecipProb = 0;
  let totalPrecipMm = 0;
  let wettestDistKm = 0;
  let wettestTimeLabel = safeCps[0]?.arrivalLabel || '08:00';
  let maxUvIndex = 0;
  let estimatedTimeImpactSec = 0;
  let summitCp: RouteWeatherCheckpoint | undefined;

  for (const cp of safeCps) {
    const w = Math.max(0.1, cp.segmentKm);
    totalWeight += w;
    weightedHeadwind += cp.headwindKmh * w;
    weightedWindSpeed += cp.windSpeedKmh * w;
    weightedAeroWatts += cp.aeroDeltaWatts * w;
    weightedHumidity += cp.humidity * w;
    estimatedTimeImpactSec += cp.paceDeltaSecPerKm * cp.segmentKm;

    windSinSum += Math.sin(cp.windFromDeg * DEG_TO_RAD) * cp.windSpeedKmh * w;
    windCosSum += Math.cos(cp.windFromDeg * DEG_TO_RAD) * cp.windSpeedKmh * w;

    if (cp.windRegime === 'strong-headwind' || cp.windRegime === 'headwind') headKm += w;
    else if (cp.windRegime === 'strong-tailwind' || cp.windRegime === 'tailwind') tailKm += w;
    else if (cp.windRegime === 'crosswind') crossKm += w;
    else calmKm += w;

    if (cp.tempC < minTempC) minTempC = cp.tempC;
    if (cp.tempC > maxTempC) maxTempC = cp.tempC;
    if (cp.feelsLikeC < minFeelsLikeC) minFeelsLikeC = cp.feelsLikeC;
    if (cp.feelsLikeC > maxFeelsLikeC) maxFeelsLikeC = cp.feelsLikeC;

    if (cp.windGustKmh > maxGustKmh) {
      maxGustKmh = cp.windGustKmh;
      maxGustDistKm = cp.distKm;
    }
    if (Math.abs(cp.crosswindKmh) > maxCrosswindKmh) {
      maxCrosswindKmh = Math.abs(cp.crosswindKmh);
      maxCrosswindDistKm = cp.distKm;
    }
    if (cp.precipProb > maxPrecipProb || (cp.precipProb === maxPrecipProb && cp.precipMm > 0)) {
      maxPrecipProb = cp.precipProb;
      wettestDistKm = cp.distKm;
      wettestTimeLabel = cp.arrivalLabel;
    }
    // Scale hourly mm by estimated time spent in segment
    totalPrecipMm += cp.precipMm * Math.min(1, w / 22);
    if (cp.uvIndex > maxUvIndex) maxUvIndex = cp.uvIndex;
    if (cp.isSummit) summitCp = cp;
  }

  if (totalWeight <= 0) totalWeight = 1;
  const netHeadwindKmh = Number((weightedHeadwind / totalWeight).toFixed(1));
  const avgWindSpeedKmh = Number((weightedWindSpeed / totalWeight).toFixed(1));
  const estimatedAeroDeltaWatts = Math.round(weightedAeroWatts / totalWeight);
  const avgHumidity = Math.round(weightedHumidity / totalWeight);

  const headwindPct = Math.round((headKm / totalWeight) * 100);
  const crosswindPct = Math.round((crossKm / totalWeight) * 100);
  const tailwindPct = Math.round((tailKm / totalWeight) * 100);
  const calmPct = Math.max(0, 100 - headwindPct - crosswindPct - tailwindPct);

  const dominantWindDeg =
    windSinSum === 0 && windCosSum === 0
      ? 240
      : ((Math.atan2(windSinSum, windCosSum) * RAD_TO_DEG) + 360) % 360;
  const dominantWindCardinal = windDirectionToCardinal(dominantWindDeg);

  const startCp = safeCps[0];
  const endCp = safeCps[safeCps.length - 1];
  const startTimeLabel = startCp?.arrivalLabel || '08:00';
  const finishTimeLabel = endCp?.arrivalLabel || startTimeLabel;

  let minutesBeforeSunset: number | undefined;
  if (meta.sunsetIso && endCp?.arrivalIso) {
    const sunsetMs = Date.parse(meta.sunsetIso);
    const finishMs = Date.parse(endCp.arrivalIso);
    if (Number.isFinite(sunsetMs) && Number.isFinite(finishMs)) {
      minutesBeforeSunset = Math.round((sunsetMs - finishMs) / 60000);
    }
  }

  const safeMinTemp = Number.isFinite(minTempC) ? Number(minTempC.toFixed(1)) : 12;
  const safeMaxTemp = Number.isFinite(maxTempC) ? Number(maxTempC.toFixed(1)) : 18;
  const safeMinFeels = Number.isFinite(minFeelsLikeC) ? Number(minFeelsLikeC.toFixed(1)) : safeMinTemp;
  const safeMaxFeels = Number.isFinite(maxFeelsLikeC) ? Number(maxFeelsLikeC.toFixed(1)) : safeMaxTemp;

  // Heat-calibrated fluid recommendation (500–950 ml/h)
  const baseFluid = safeMaxTemp >= 28 ? 850 : safeMaxTemp >= 22 ? 700 : safeMaxTemp >= 14 ? 580 : 480;
  const humidityBonus = avgHumidity >= 75 && safeMaxTemp >= 20 ? 100 : 0;
  const fluidMlPerHour = Math.min(1000, baseFluid + humidityBonus);

  const hasStorm = safeCps.some((c) => c.wmoCode >= 95);
  const hasSnow = safeCps.some((c) => c.condition === 'Snowy');
  let advisoryLevel: RouteWeatherSummary['advisoryLevel'] = 'great';
  if (hasStorm || maxGustKmh >= 55 || safeMinFeels <= -2) {
    advisoryLevel = 'severe';
  } else if (
    hasSnow ||
    maxPrecipProb >= 65 ||
    maxGustKmh >= 38 ||
    safeMaxTemp >= 32 ||
    (minutesBeforeSunset !== undefined && minutesBeforeSunset < 0)
  ) {
    advisoryLevel = 'caution';
  } else if (maxPrecipProb >= 35 || Math.abs(netHeadwindKmh) >= 12 || safeMinTemp <= 7) {
    advisoryLevel = 'moderate';
  }

  return {
    locationStart: meta.locationStart || startCp?.locationName || 'Start',
    locationSummit: meta.locationSummit || summitCp?.locationName,
    locationEnd: meta.locationEnd || endCp?.locationName,
    minTempC: safeMinTemp,
    maxTempC: safeMaxTemp,
    minFeelsLikeC: safeMinFeels,
    maxFeelsLikeC: safeMaxFeels,
    summitTempC: summitCp?.tempC,
    summitEleM: summitCp?.ele,
    netHeadwindKmh,
    avgWindSpeedKmh,
    maxGustKmh: Number(maxGustKmh.toFixed(1)),
    maxGustDistKm: Number(maxGustDistKm.toFixed(1)),
    maxCrosswindKmh: Number(maxCrosswindKmh.toFixed(1)),
    maxCrosswindDistKm: Number(maxCrosswindDistKm.toFixed(1)),
    headwindPct,
    crosswindPct,
    tailwindPct,
    calmPct,
    maxPrecipProb: Math.round(maxPrecipProb),
    totalPrecipMm: Number(totalPrecipMm.toFixed(1)),
    wettestDistKm: Number(wettestDistKm.toFixed(1)),
    wettestTimeLabel,
    maxUvIndex: Number(maxUvIndex.toFixed(1)),
    avgHumidity,
    estimatedAeroDeltaWatts,
    estimatedTimeImpactSec: Math.round(estimatedTimeImpactSec),
    sunriseIso: meta.sunriseIso,
    sunsetIso: meta.sunsetIso,
    startTimeLabel,
    finishTimeLabel,
    minutesBeforeSunset,
    fluidMlPerHour,
    dominantWindCardinal,
    advisoryLevel,
    isFallback: meta.isFallback,
    fallbackNotice: meta.fallbackNotice,
  };
}

/**
 * Evaluates departure time shifts (-2h, -1h, 0h, +1h, +2h, +3h) using already-fetched hourly arrays.
 */
export function evaluateDepartureWindows(
  samples: RouteWeatherSampleInput[],
  rawPayloads: RawCheckpointWeatherPayload[],
  avgSpeedKmh: number,
  sport: 'cycling' | 'running',
  lang: 'de' | 'en',
  dateStr: string,
  timeStr: string,
  sunsetIso?: string
): DepartureWindowOption[] {
  const offsets = [-2, -1, 0, 1, 2, 3];
  const baseStart = parseStartDateTime(dateStr, timeStr);

  return offsets.map((offsetHours) => {
    const shiftedStart = new Date(baseStart.getTime() + offsetHours * 3600 * 1000);
    // Skip negative day wrap that goes before 04:00 or after 21:00 only visually? Still compute safely
    const cps = buildCheckpointsAtTimeOffset(
      samples,
      rawPayloads,
      offsetHours,
      avgSpeedKmh,
      sport,
      lang,
      dateStr,
      timeStr
    );
    const sum = summarizeCheckpoints(cps, { sunsetIso, isFallback: false });
    const avgTempC = Number(
      (cps.reduce((acc, c) => acc + c.tempC, 0) / Math.max(1, cps.length)).toFixed(1)
    );
    const finishAfterSunset =
      sum.minutesBeforeSunset !== undefined ? sum.minutesBeforeSunset < 0 : shiftedStart.getHours() >= 20;

    // Comfort score (0–100): penalize rain, storms, extreme cold/heat, strong headwind, gusts, darkness
    let score = 100;
    score -= Math.min(45, sum.maxPrecipProb * 0.45 + sum.totalPrecipMm * 6);
    score -= Math.max(0, sum.netHeadwindKmh) * 1.1;
    score -= Math.max(0, sum.maxGustKmh - 25) * 0.9;
    if (sum.minTempC < 8) score -= (8 - sum.minTempC) * 2.2;
    if (sum.maxTempC > 27) score -= (sum.maxTempC - 27) * 2.5;
    if (finishAfterSunset) score -= 22;
    if (cps.some((c) => c.wmoCode >= 95)) score -= 40;
    score = Math.max(0, Math.min(100, Math.round(score)));

    const verdict: DepartureWindowOption['verdict'] =
      score >= 76 ? 'optimal' : score >= 56 ? 'good' : score >= 36 ? 'caution' : 'avoid';

    return {
      offsetHours,
      startTimeLabel: formatClockHHMM(shiftedStart),
      finishTimeLabel: sum.finishTimeLabel,
      avgTempC,
      minTempC: sum.minTempC,
      maxPrecipProb: sum.maxPrecipProb,
      totalPrecipMm: sum.totalPrecipMm,
      netHeadwindKmh: sum.netHeadwindKmh,
      maxGustKmh: sum.maxGustKmh,
      finishAfterSunset,
      score,
      verdict,
    };
  });
}

/**
 * Full pipeline: builds RouteWeatherAnalysis from sampled points and API response.
 */
export function buildRouteWeatherAnalysis(params: {
  trackId: string;
  date: string;
  startTime: string;
  avgSpeedKmh: number;
  sport: 'cycling' | 'running';
  lang: 'de' | 'en';
  samples: RouteWeatherSampleInput[];
  apiResponse: RouteWeatherApiResponse;
}): RouteWeatherAnalysis {
  const { trackId, date, startTime, avgSpeedKmh, sport, lang, samples, apiResponse } = params;
  const checkpoints = buildCheckpointsAtTimeOffset(
    samples,
    apiResponse.checkpoints,
    0,
    avgSpeedKmh,
    sport,
    lang,
    date,
    startTime
  );

  const summary = summarizeCheckpoints(checkpoints, {
    locationStart: apiResponse.locationStart,
    locationSummit: apiResponse.locationSummit,
    locationEnd: apiResponse.locationEnd,
    sunriseIso: apiResponse.sunriseIso,
    sunsetIso: apiResponse.sunsetIso,
    isFallback: apiResponse.isFallback,
    fallbackNotice: apiResponse.fallbackNotice,
  });

  const departureWindows = evaluateDepartureWindows(
    samples,
    apiResponse.checkpoints,
    avgSpeedKmh,
    sport,
    lang,
    date,
    startTime,
    apiResponse.sunsetIso
  );

  const kitItems = buildKitRecommendations(summary, sport);

  return {
    trackId,
    date,
    startTime,
    avgSpeedKmh,
    sport,
    checkpoints,
    summary,
    departureWindows,
    kitItems,
    fetchedAtIso: new Date().toISOString(),
  };
}

/**
 * Maps every track point to its nearest RouteWeatherCheckpoint color so Map.tsx can render
 * smooth wind / rain / temperature polylines with zero flicker.
 */
export function buildWeatherColoredSegments(
  points: GPXPoint[],
  checkpoints: RouteWeatherCheckpoint[],
  mode: WeatherOverlayMode
): { color: string; positions: [number, number][] }[] {
  if (!points.length || !checkpoints.length) return [];

  const sortedCps = [...checkpoints].sort((a, b) => a.pointIndex - b.pointIndex);
  const segments: { color: string; positions: [number, number][] }[] = [];
  let cpCursor = 0;
  let activeColor: string | null = null;
  let currentPositions: [number, number][] = [];

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;

    while (
      cpCursor < sortedCps.length - 1 &&
      Math.abs(sortedCps[cpCursor + 1].pointIndex - i) <= Math.abs(sortedCps[cpCursor].pointIndex - i)
    ) {
      cpCursor++;
    }

    const color = getCheckpointOverlayColor(sortedCps[cpCursor], mode);
    const latlng: [number, number] = [pt.lat, pt.lng];

    if (activeColor === null) {
      activeColor = color;
      currentPositions = [latlng];
    } else if (activeColor === color) {
      currentPositions.push(latlng);
    } else {
      currentPositions.push(latlng);
      segments.push({ color: activeColor, positions: currentPositions });
      activeColor = color;
      currentPositions = [latlng];
    }
  }

  if (activeColor !== null && currentPositions.length > 0) {
    segments.push({ color: activeColor, positions: currentPositions });
  }

  return segments;
}

export function formatTimeDeltaMinutes(seconds: number): string {
  const absSec = Math.abs(Math.round(seconds));
  const sign = seconds > 0 ? '+' : seconds < 0 ? '-' : '';
  if (absSec < 60) return `${sign}${absSec}s`;
  const mins = Math.round(absSec / 60);
  return `${sign}${mins} min`;
}
