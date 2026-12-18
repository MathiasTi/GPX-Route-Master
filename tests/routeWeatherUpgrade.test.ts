import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { GPXTrack, HourlyWeatherSlot } from '../types';
import {
  buildRouteWeatherAnalysis,
  buildWeatherColoredSegments,
  computeWindVector,
  sampleRouteForWeather,
  windDirectionToCardinal,
  type RouteWeatherApiResponse,
} from '../utils/routeWeather';

function makeNorthboundMountainTrack(): GPXTrack {
  const points = [];
  // 20 km northbound route climbing from 500 m to 1400 m at km 10, then descending to 600 m at km 20
  for (let i = 0; i <= 100; i++) {
    const frac = i / 100;
    const lat = 47.0 + frac * 0.18; // ~20 km North
    const lng = 11.4;
    const ele = frac <= 0.5 ? 500 + (frac / 0.5) * 900 : 1400 - ((frac - 0.5) / 0.5) * 800;
    points.push({ lat, lng, ele });
  }
  return {
    id: 'track-alpine-north',
    name: 'Alpine North Climb',
    points,
    color: '#2563eb',
    distance: 20,
    ascent: 900,
    descent: 800,
    maxSlope: 9.5,
    visible: true,
    activityType: 'cycling',
  };
}

function makeHourlyDay(
  dateStr: string,
  overrides?: Partial<HourlyWeatherSlot> | ((hour: number) => Partial<HourlyWeatherSlot>)
): HourlyWeatherSlot[] {
  const slots: HourlyWeatherSlot[] = [];
  for (let hour = 0; hour < 24; hour++) {
    const extra = typeof overrides === 'function' ? overrides(hour) : overrides || {};
    slots.push({
      timeIso: `${dateStr}T${String(hour).padStart(2, '0')}:00`,
      tempC: 16,
      feelsLikeC: 15,
      windSpeedKmh: 20,
      windGustKmh: 30,
      windFromDeg: 0, // From North
      precipProb: 15,
      precipMm: 0,
      humidity: 58,
      uvIndex: 4,
      cloudCover: 30,
      wmoCode: 2,
      ...extra,
    });
  }
  return slots;
}

test('computeWindVector decomposes headwind, tailwind, crosswind and wind flow angle accurately', () => {
  // Riding North (0°), wind blowing FROM North (0°) at 20 km/h => +20 km/h headwind, arrow flows South (180°)
  const head = computeWindVector(20, 0, 0);
  assert.equal(head.headwindKmh, 20);
  assert.equal(Math.abs(head.crosswindKmh), 0);
  assert.equal(head.windFlowDeg, 180);
  assert.equal(head.windRegime, 'strong-headwind');

  // Riding North (0°), wind blowing FROM South (180°) at 18 km/h => -18 km/h tailwind, arrow flows North (0°)
  const tail = computeWindVector(18, 180, 0);
  assert.equal(tail.headwindKmh, -18);
  assert.equal(tail.windFlowDeg, 0);
  assert.equal(tail.windRegime, 'strong-tailwind');

  // Riding North (0°), wind blowing FROM East (90°) at 22 km/h => +22 km/h crosswind from right, 0 headwind
  const cross = computeWindVector(22, 90, 0);
  assert.equal(Math.abs(cross.headwindKmh), 0);
  assert.equal(cross.crosswindKmh, 22);
  assert.equal(cross.windFlowDeg, 270);
  assert.equal(cross.windRegime, 'crosswind');

  // Calm breeze
  const calm = computeWindVector(4, 240, 90);
  assert.equal(calm.windRegime, 'calm');
  assert.equal(windDirectionToCardinal(240), 'SW');
});

test('sampleRouteForWeather preserves start, summit, end and applies climb slowdown to ETAs', () => {
  const track = makeNorthboundMountainTrack();
  const samples = sampleRouteForWeather(track, '2026-06-15', '08:00', 24, 'cycling');

  assert.ok(samples.length >= 6 && samples.length <= 14);
  assert.equal(samples[0].isStart, true);
  assert.equal(samples[samples.length - 1].isEnd, true);

  const summit = samples.find((s) => s.isSummit);
  assert.ok(summit, 'Expected distinct summit sample to be included');
  assert.ok((summit!.ele || 0) >= 1350, `Expected summit ele near 1400m, got ${summit!.ele}`);
  // Northbound bearing should be close to 0° / 360°
  const northError = Math.min(summit!.bearingDeg, 360 - summit!.bearingDeg);
  assert.ok(northError <= 5, `Expected northbound bearing near 0°, got ${summit!.bearingDeg}`);

  // Uphill half (0..10 km climbing 900 m) should take significantly longer than flat 25 min
  assert.ok(summit!.elapsedMin > 35, `Expected climb slowdown ETA > 35 min, got ${summit!.elapsedMin}`);
});

test('buildRouteWeatherAnalysis generates wind stats, departure optimizer, and weather-triggered kit advice', () => {
  const track = makeNorthboundMountainTrack();
  const dateStr = '2026-06-15';
  const samples = sampleRouteForWeather(track, dateStr, '18:30', 22, 'cycling');

  // Morning dry/calm, late afternoon wet + strong cross/headwind + summit chill + finish near sunset
  const apiResponse: RouteWeatherApiResponse = {
    locationStart: 'Innsbruck, Tirol',
    locationSummit: 'Patscherkofel',
    locationEnd: 'Hall in Tirol',
    sunriseIso: `${dateStr}T05:20`,
    sunsetIso: `${dateStr}T19:40`,
    isFallback: false,
    checkpoints: samples.map((s) => ({
      index: s.index,
      gridElevationM: s.isSummit ? 1050 : s.ele, // Summit GPX is 350m higher => lapse adjustment applies
      sunriseIso: `${dateStr}T05:20`,
      sunsetIso: `${dateStr}T19:40`,
      hourly: makeHourlyDay(dateStr, (hour) => ({
        tempC: s.isSummit ? 11 : 17,
        feelsLikeC: s.isSummit ? 9 : 16,
        windSpeedKmh: hour >= 18 ? 26 : 10,
        windGustKmh: hour >= 18 ? 42 : 16,
        windFromDeg: hour >= 18 ? 45 : 180, // NE head-crosswind in evening, tailwind earlier
        precipProb: hour >= 18 ? 78 : 10,
        precipMm: hour >= 18 ? 2.2 : 0,
        wmoCode: hour >= 18 ? 63 : 1,
      })),
    })),
  };

  const analysis = buildRouteWeatherAnalysis({
    trackId: track.id,
    date: dateStr,
    startTime: '18:30',
    avgSpeedKmh: 22,
    sport: 'cycling',
    lang: 'en',
    samples,
    apiResponse,
  });

  assert.ok(analysis.summary.netHeadwindKmh > 10, 'Expected strong net headwind in evening NE wind');
  assert.ok(analysis.summary.maxPrecipProb >= 75, 'Expected peak rain risk >= 75%');
  assert.ok(analysis.summary.summitTempC !== undefined && analysis.summary.summitTempC < 10, 'Expected elevation-lapsed summit chill');

  // Departure window -2h (16:30) should score higher than 18:30 wet/windy/sunset window
  const earlierWin = analysis.departureWindows.find((w) => w.offsetHours === -2);
  const currentWin = analysis.departureWindows.find((w) => w.offsetHours === 0);
  assert.ok(earlierWin && currentWin);
  assert.ok(
    earlierWin!.score > currentWin!.score,
    `Expected earlier dry window (${earlierWin!.score}) to outscore rainy evening (${currentWin!.score})`
  );

  // Kit recommendations must include rain shell + lights (finishing near/after sunset) + descent wind gilet
  const kitIds = new Set(analysis.kitItems.map((k) => k.id));
  assert.ok(kitIds.has('upper-rain-shell'), 'Expected rain shell recommendation');
  assert.ok(kitIds.has('gear-lights'), 'Expected front & rear lights recommendation near sunset');
  assert.ok(kitIds.has('upper-descent-gilet'), 'Expected packable wind gilet for summit descent');

  // Map segment builder produces contiguous colored segments for all 3 modes
  const windSegs = buildWeatherColoredSegments(track.points, analysis.checkpoints, 'wind');
  const rainSegs = buildWeatherColoredSegments(track.points, analysis.checkpoints, 'rain');
  const tempSegs = buildWeatherColoredSegments(track.points, analysis.checkpoints, 'temp');
  assert.ok(windSegs.length >= 1);
  assert.ok(rainSegs.length >= 1);
  assert.ok(tempSegs.length >= 1);
});

test('route weather router and overlay component uphold security and static UI guards', () => {
  const routerSrc = fs.readFileSync(path.resolve('server/routes/weatherRouter.ts'), 'utf8');
  const overlaySrc = fs.readFileSync(path.resolve('components/WeatherOverlay.tsx'), 'utf8');
  const mapSrc = fs.readFileSync(path.resolve('components/Map.tsx'), 'utf8');

  assert.ok(routerSrc.includes('api.open-meteo.com/v1/forecast'));
  assert.ok(routerSrc.includes('samples.length > 20'), 'Expected strict sample count cap on backend');
  assert.ok(!overlaySrc.includes('dangerouslySetInnerHTML'), 'WeatherOverlay must not use dangerouslySetInnerHTML');
  assert.ok(!overlaySrc.includes('window.alert'), 'WeatherOverlay must not use window.alert');
  assert.ok(overlaySrc.includes('minWidth={0}'), 'Recharts ResponsiveContainer must set minWidth={0}');
  assert.ok(mapSrc.includes('id="btn-map-weather"'), 'Map should expose quick Weather toggle button');
});
