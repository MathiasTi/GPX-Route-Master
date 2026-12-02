import type { GPXPoint, GPXTrack } from '../types';
import {
  buildClimbComparisonSeries,
  buildClimbFingerprint,
  buildCurrentClimbAttempt,
  computeRealClimbTelemetry,
  matchClimbAgainstActivity,
  rankClimbAttempts,
  type RawCandidateActivity
} from '../utils/climbHistoryMatcher';
import {
  buildCoachingTakeaways,
  buildCsvReport,
  buildElevationProfileSvgMarkup,
  buildMarkdownReport,
  buildRouteMapSvgMarkup,
  buildStandaloneHtmlReport,
  computeReportZoneSummary,
  escapeHtml,
  sanitizeCsvCell,
  toSafeExportFilename,
  type ReportExportPayload
} from '../utils/analysisInsightsAndReport';
import { performLocalIntensiveAnalysis, computeRealTrackSplits } from '../utils/intensiveAnalysis';
import { computeTrackSportsMetrics } from '../utils/sportsMetricsEngine';
import { detectTrackPauses } from '../utils/gpxUtils';
import { resolveTrackCapabilities } from '../utils/trackTelemetryCapabilities';

function buildSyntheticClimbTrack(opts: {
  id: string;
  name: string;
  speedKmh?: number;
  startTimeIso?: string;
  latOffsetDeg?: number;
  lngOffsetDeg?: number;
  reverse?: boolean;
  repeatTwice?: boolean;
  withSensors?: boolean;
  secondHalfFaster?: boolean;
  activityType?: 'cycling' | 'running';
}): GPXTrack {
  const {
    id,
    name,
    speedKmh = 14,
    startTimeIso = '2026-06-10T08:00:00.000Z',
    latOffsetDeg = 0,
    lngOffsetDeg = 0,
    reverse = false,
    repeatTwice = false,
    withSensors = true,
    secondHalfFaster = false,
    activityType = 'cycling'
  } = opts;

  // 2.5 km straight north climb (~225 m ascent -> ~9% average grade) with a 100m steep ramp
  const totalSteps = 100;
  const stepDistM = 25; // 25m per point -> 2.5km
  const degLatPerMeter = 1 / 111320;
  const baseLat = 47.4 + latOffsetDeg;
  const baseLng = 11.1 + lngOffsetDeg;

  const buildSinglePassCoords = (isRev: boolean) => {
    const coords: Array<{ lat: number; lng: number; ele: number; stepM: number; idx: number }> = [];
    let ele = 600;
    const eles: number[] = [ele];
    for (let i = 1; i <= totalSteps; i++) {
      // Steep 14% ramp between steps 60..66 (~150m)
      const grade = i >= 60 && i <= 66 ? 0.14 : 0.08;
      ele += stepDistM * grade;
      eles.push(ele);
    }

    for (let i = 0; i <= totalSteps; i++) {
      const k = isRev ? totalSteps - i : i;
      coords.push({
        lat: baseLat + k * stepDistM * degLatPerMeter,
        lng: baseLng + Math.sin(k * 0.08) * 0.0002,
        ele: Number(eles[k].toFixed(1)),
        stepM: i === 0 ? 0 : stepDistM,
        idx: i
      });
    }
    return coords;
  };

  let rawPath = buildSinglePassCoords(reverse);
  if (repeatTwice && !reverse) {
    // Climb up, descend back down, then climb up a second time
    const down = buildSinglePassCoords(true).slice(1);
    const up2 = buildSinglePassCoords(false).slice(1);
    rawPath = [...rawPath, ...down, ...up2];
  }

  let curTimeMs = new Date(startTimeIso).getTime();
  const points: GPXPoint[] = rawPath.map((c, idx) => {
    if (idx > 0) {
      let segSpeed = speedKmh;
      if (secondHalfFaster && idx > rawPath.length / 2) {
        segSpeed = speedKmh * 1.18;
      }
      const dtSec = (c.stepM / 1000 / segSpeed) * 3600;
      curTimeMs += Math.round(dtSec * 1000);
    }
    return {
      lat: c.lat,
      lng: c.lng,
      ele: c.ele,
      time: startTimeIso ? new Date(curTimeMs) : undefined,
      hr: withSensors ? Math.round(152 + (idx / Math.max(1, rawPath.length)) * 14) : undefined,
      power: withSensors && activityType === 'cycling' ? Math.round(255 + (idx % 10) * 3) : undefined,
      cadence: withSensors ? (activityType === 'running' ? 174 : 78) : undefined
    };
  });

  const totalDistKm = Number(((rawPath.length - 1) * stepDistM / 1000).toFixed(2));
  const durationSec = startTimeIso
    ? Math.round((curTimeMs - new Date(startTimeIso).getTime()) / 1000)
    : 0;

  return {
    id,
    name,
    points,
    distance: totalDistKm,
    ascent: 210,
    descent: 0,
    maxSlope: 14,
    duration: durationSec,
    dateCreated: startTimeIso || '2026-06-10T08:00:00.000Z',
    color: '#4f46e5',
    visible: true,
    activityType
  };
}

export function runAnalysisReportAndClimbHistoryTests(): boolean {
  console.log('🧪 Running Analysis Insights, Report Export & Climb History Matcher Tests...');
  let passed = 0;
  let failed = 0;

  const assert = (condition: boolean, message: string) => {
    if (condition) {
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  };

  try {
    // 1. Climb Telemetry & Fingerprint
    const currentTrack = buildSyntheticClimbTrack({
      id: 'track-cur',
      name: 'Kesselberg Nord',
      speedKmh: 13.5,
      startTimeIso: '2026-06-10T08:00:00.000Z',
      withSensors: true,
      secondHalfFaster: true
    });
    const analysis = performLocalIntensiveAnalysis(currentTrack, {
      activityType: 'cycling',
      userWeightKg: 75,
      equipmentWeightKg: 8,
      targetFtp: 260,
      temperatureC: 18
    });

    assert(analysis.climbs.length >= 1, 'Synthetic 2.5km 8-9% track detects at least 1 climb');
    const climb = analysis.climbs[0];

    const realTel = computeRealClimbTelemetry(climb, currentTrack.points, {
      activityType: 'cycling',
      weightKg: 75
    });

    assert(realTel.hasRealTimestamps === true, 'Real climb telemetry detects recorded timestamps');
    assert((realTel.actualMovingSec ?? 0) > 400 && (realTel.actualMovingSec ?? 0) < 900, `Realistic climb moving time (${realTel.actualMovingSec}s)`);
    assert((realTel.actualAvgPowerW ?? 0) >= 245 && (realTel.actualAvgPowerW ?? 0) <= 290, `Avg power extracted (${realTel.actualAvgPowerW}W)`);
    assert(realTel.wkgSource === 'power' && (realTel.actualWkg ?? 0) > 3.0, `Power-based W/kg computed (${realTel.actualWkg})`);
    assert((realTel.actualAvgHr ?? 0) >= 145 && (realTel.actualAvgHr ?? 0) <= 175, `Avg HR extracted (${realTel.actualAvgHr} bpm)`);
    assert(realTel.efficiencyUnit === 'W/bpm' && (realTel.climbingEfficiency ?? 0) > 1.2, `Climbing efficiency computed (${realTel.climbingEfficiency} ${realTel.efficiencyUnit})`);
    assert(realTel.fietsScore > 1.0, `FIETS score > 1.0 (${realTel.fietsScore})`);
    assert(realTel.steepest100mGradePct >= 11.5, `Steepest 100m ramp detected (${realTel.steepest100mGradePct}%)`);
    assert(realTel.pacingLabel === 'negative', `Negative split detected when 2nd half faster (${realTel.pacingLabel}, ${realTel.pacingSplitPct}%)`);
    const bandSum = realTel.slopeDistribution.reduce((acc, b) => acc + b.sharePct, 0);
    assert(bandSum >= 96 && bandSum <= 104, `5-band slope distribution sums ~100% (got ${bandSum}%)`);
    assert(realTel.progressProfile.length === 21, `Progress profile has 21 samples (0..100% in 5% steps, got ${realTel.progressProfile.length})`);
    assert(realTel.sparklinePoints.length === 25, `Sparkline has 25 samples (got ${realTel.sparklinePoints.length})`);

    // Untimed track fallback
    const untimedTrack = buildSyntheticClimbTrack({
      id: 'track-untimed',
      name: 'Planned Route',
      startTimeIso: '',
      withSensors: false
    });
    const untimedTel = computeRealClimbTelemetry(climb, untimedTrack.points, { activityType: 'cycling', weightKg: 75 });
    assert(untimedTel.hasRealTimestamps === false && untimedTel.actualElapsedSec === null, 'Untimed climb cleanly reports null elapsed time');

    // 2. Climb History Matching (Forward, Garmin Compact Array, Reverse Rejection, Parallel Offset, Hill Repeats, Tolerance)
    const fp = buildClimbFingerprint(climb, currentTrack.points);
    assert(fp.checkpoints.length === 17, `Fingerprint builds 17 checkpoints (0..100%, got ${fp.checkpoints.length})`);

    // 2a. Faster historical effort (object points)
    const fasterOldTrack = buildSyntheticClimbTrack({
      id: 'hist-fast',
      name: 'Kesselberg PR 2025',
      speedKmh: 16.0,
      startTimeIso: '2025-07-12T07:30:00.000Z',
      latOffsetDeg: 0.0001, // ~11m GPS drift
      lngOffsetDeg: 0.0001
    });
    const fasterMatches = matchClimbAgainstActivity(
      fp,
      {
        id: fasterOldTrack.id,
        name: fasterOldTrack.name,
        source: 'library',
        date: '2025-07-12',
        activityType: 'cycling',
        points: fasterOldTrack.points
      },
      { toleranceMeters: 85, weightKg: 75 }
    );
    assert(fasterMatches.length === 1, `Forward historical pass matches 1 attempt (got ${fasterMatches.length})`);
    assert(fasterMatches[0].overlapPct >= 90, `High GPS overlap (${fasterMatches[0].overlapPct}%)`);
    assert((fasterMatches[0].movingSec ?? 9999) < (realTel.actualMovingSec ?? 0), 'Faster historical attempt records shorter moving time');

    // 2b. Compact Garmin array format [lng, lat, ele, time]
    const garminCompactPoints = fasterOldTrack.points.map((p) => [
      p.lng,
      p.lat,
      p.ele ?? 0,
      p.time ? new Date(p.time).toISOString() : null
    ]);
    const garminMatches = matchClimbAgainstActivity(
      fp,
      {
        id: 'garmin-101',
        name: 'Garmin Morning Ride',
        source: 'garmin',
        date: '2025-08-20',
        activityType: 'cycling',
        points: garminCompactPoints
      },
      { toleranceMeters: 85, weightKg: 75 }
    );
    assert(garminMatches.length === 1 && garminMatches[0].hasRealTimestamps, 'Garmin compact [lng,lat,ele,time] array matches with timestamps');

    // 2c. Reject reverse downhill pass
    const reverseTrack = buildSyntheticClimbTrack({
      id: 'hist-reverse',
      name: 'Kesselberg Descent',
      speedKmh: 45,
      reverse: true
    });
    const reverseMatches = matchClimbAgainstActivity(
      fp,
      {
        id: reverseTrack.id,
        name: reverseTrack.name,
        source: 'library',
        date: '2025-09-01',
        activityType: 'cycling',
        points: reverseTrack.points
      },
      { toleranceMeters: 85, weightKg: 75 }
    );
    assert(reverseMatches.length === 0, 'Reverse downhill pass is strictly rejected');

    // 2d. Reject parallel road ~500m away
    const parallelTrack = buildSyntheticClimbTrack({
      id: 'hist-parallel',
      name: 'Parallel Valley Road',
      lngOffsetDeg: 0.007 // ~520m east
    });
    const parallelMatches = matchClimbAgainstActivity(
      fp,
      {
        id: parallelTrack.id,
        name: parallelTrack.name,
        source: 'library',
        date: '2025-09-05',
        activityType: 'cycling',
        points: parallelTrack.points
      },
      { toleranceMeters: 85, weightKg: 75 }
    );
    assert(parallelMatches.length === 0, 'Parallel road 520m away is rejected');

    // 2e. Tolerance sensitivity (~100m offset fails at 50m, matches at 150m)
    const driftedTrack = buildSyntheticClimbTrack({
      id: 'hist-drifted',
      name: 'Drifted GPS Ride',
      lngOffsetDeg: 0.0013 // ~98m east at 47.4°N
    });
    const driftedActivity: RawCandidateActivity = {
      id: driftedTrack.id,
      name: driftedTrack.name,
      source: 'library',
      date: '2025-09-10',
      activityType: 'cycling',
      points: driftedTrack.points
    };
    const tightMatches = matchClimbAgainstActivity(fp, driftedActivity, { toleranceMeters: 50 });
    const wideMatches = matchClimbAgainstActivity(fp, driftedActivity, { toleranceMeters: 150 });
    assert(tightMatches.length === 0 && wideMatches.length === 1, 'Tolerance parameter gates 98m GPS drift (0 @ 50m, 1 @ 150m)');

    // 2f. Multi-rep hill repeats in one activity
    const repeatTrack = buildSyntheticClimbTrack({
      id: 'hist-repeats',
      name: 'Hill Repeats 2x',
      speedKmh: 12.2,
      repeatTwice: true
    });
    const repeatMatches = matchClimbAgainstActivity(
      fp,
      {
        id: repeatTrack.id,
        name: repeatTrack.name,
        source: 'library',
        date: '2025-10-01',
        activityType: 'cycling',
        points: repeatTrack.points
      },
      { toleranceMeters: 85 }
    );
    assert(repeatMatches.length === 2, `Hill repeat activity detects 2 separate climb passes (got ${repeatMatches.length})`);
    assert(repeatMatches[0]?.repIndex === 1 && repeatMatches[1]?.repIndex === 2, 'Hill repeats numbered repIndex 1 and 2');

    // 3. Ranking & Ghost Comparison Series
    const currentAttempt = buildCurrentClimbAttempt(currentTrack, climb, realTel, 'cycling');
    const ranked = rankClimbAttempts(currentAttempt, [...fasterMatches, ...repeatMatches, currentAttempt]);
    assert(ranked.length === 4, `Deduplicated & merged ranked list has 4 efforts (got ${ranked.length})`);
    assert(ranked[0].activityId === 'hist-fast' && ranked[0].rank === 1 && ranked[0].isPr === true, 'Fastest historical effort ranked #1 with PR flag');
    assert((ranked[0].deltaTimeSec ?? 0) < 0, `PR effort has negative deltaTimeSec vs current (${ranked[0].deltaTimeSec}s)`);
    const curRanked = ranked.find((r) => r.isCurrent);
    assert(curRanked?.rank === 2, `Current attempt ranked #2 behind PR (got #${curRanked?.rank})`);

    const compSeries = buildClimbComparisonSeries(currentAttempt, ranked[0]);
    assert(compSeries.length === 21, `Ghost comparison series has 21 aligned points (got ${compSeries.length})`);
    assert((compSeries[compSeries.length - 1].timeDeltaSec ?? 0) > 0, `At summit (100%), slower current effort shows positive ghost lag (+${compSeries[compSeries.length - 1].timeDeltaSec}s)`);

    // 4. Coaching Takeaways & Report Zone Summary (Sensor Gating)
    const caps = resolveTrackCapabilities(currentTrack);
    const sportsMetrics = computeTrackSportsMetrics(currentTrack, {
      activityTypeOverride: 'cycling',
      ftp: 260,
      weightKg: 75,
      maxHr: 185,
      climate: 'moderate'
    });
    const pauseStats = detectTrackPauses(currentTrack);
    const takeaways = buildCoachingTakeaways({
      track: currentTrack,
      analysis,
      sportsMetrics,
      runningMetrics: null,
      pauseStats,
      capabilities: caps,
      activityType: 'cycling'
    });
    assert(takeaways.length >= 2, `Generates actionable coaching takeaways (${takeaways.length})`);

    const zonesWithSensors = computeReportZoneSummary(currentTrack, 'cycling', 185, 260);
    assert(zonesWithSensors.hr.available === true && zonesWithSensors.hr.avgHr > 140, 'HR zones computed when HR present');
    assert(zonesWithSensors.power.available === true && zonesWithSensors.power.isNativePower, 'Native Power zones computed when powermeter present');
    assert(zonesWithSensors.pace.available === false, 'Running pace zones disabled for cycling');

    const zonesNoSensors = computeReportZoneSummary(untimedTrack, 'cycling', 185, 260);
    assert(zonesNoSensors.hr.available === false && zonesNoSensors.power.available === false, 'Zones cleanly gated off when HR/Power absent');

    // 5. Vector SVGs + Report Exporters + XSS & CSV Injection Security
    const routeSvg = buildRouteMapSvgMarkup(currentTrack, analysis.climbs);
    const eleSvg = buildElevationProfileSvgMarkup(currentTrack, analysis);
    assert(routeSvg.startsWith('<svg') && routeSvg.includes('<polyline'), 'Route map SVG generates valid vector polyline');
    assert(eleSvg.startsWith('<svg') && eleSvg.includes('<path'), 'Elevation profile SVG generates valid vector area/line paths');

    const emptyTrack: GPXTrack = { ...currentTrack, points: [] };
    assert(buildRouteMapSvgMarkup(emptyTrack, []).includes('Keine GPS-Koordinaten'), 'Route map SVG handles empty track gracefully');
    assert(buildElevationProfileSvgMarkup(emptyTrack, analysis).includes('Keine Höhendaten'), 'Elevation SVG handles empty track gracefully');

    const xssTitle = '<script>alert("xss")</script> & Alpe d\'Huez';
    const formulaNote = '=HYPERLINK("http://evil.test","Click")\n+1+1';
    const splits = computeRealTrackSplits(currentTrack, 1, 14);
    const reportPayload: ReportExportPayload = {
      track: currentTrack,
      analysis,
      activityType: 'cycling',
      sportsMetrics,
      runningMetrics: null,
      capabilities: caps,
      takeaways,
      zoneSummary: zonesWithSensors,
      splits,
      splitIntervalKm: 1,
      climbHistoryByIndex: { [climb.index]: ranked },
      sections: {
        visuals: true,
        takeaways: true,
        sportsMetrics: true,
        zones: true,
        climbs: true,
        climbHistory: true,
        splits: true,
        nutrition: true,
        notes: true
      },
      customTitle: xssTitle,
      sessionConditions: '18°C <Sonnig>',
      athleteNotes: formulaNote,
      ftp: 260,
      weightKg: 75,
      maxHr: 185,
      temperatureC: 18
    };

    const htmlReport = buildStandaloneHtmlReport(reportPayload);
    assert(!htmlReport.includes('<script>alert'), 'Standalone HTML strictly escapes <script> XSS payloads');
    assert(htmlReport.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'), 'Escaped title safely rendered in HTML');
    assert(htmlReport.includes('Historischer Anstiegs- &amp; PR-Vergleich'), 'Standalone HTML includes Climb History PR table when scanned');

    const mdReport = buildMarkdownReport(reportPayload);
    assert(mdReport.includes('## Coaching-Takeaways') && mdReport.includes('## Historischer Anstiegs- & PR-Vergleich'), 'Markdown report contains all enabled sections');

    const csvReport = buildCsvReport(reportPayload);
    assert(csvReport.startsWith('\uFEFF'), 'CSV includes UTF-8 BOM for Excel compatibility');
    assert(sanitizeCsvCell('=CMD()').startsWith("'="), 'CSV neutralizes = formula prefix');
    assert(sanitizeCsvCell('+1+1').startsWith("'+"), 'CSV neutralizes + formula prefix');
    assert(sanitizeCsvCell('-2+3').startsWith("'-"), 'CSV neutralizes - formula prefix');
    assert(sanitizeCsvCell('-42.5') === '-42.5', 'CSV preserves plain negative numbers without apostrophe prefix');
    assert(sanitizeCsvCell('@SUM(A1)').startsWith("'@"), 'CSV neutralizes @ formula prefix');
    assert(csvReport.includes("'=HYPERLINK"), 'CSV report neutralizes formula injection in athlete notes');
    assert(escapeHtml('<img onerror=1>') === '&lt;img onerror=1&gt;', 'escapeHtml escapes angle brackets');
    assert(toSafeExportFilename('Kesselberg / Süd (2026)!', 'html') === 'kesselberg-sud-2026.html', 'toSafeExportFilename produces clean ASCII slug');

    if (analysis.climbs.length > 0) {
      const targetClimbIdx = analysis.climbs[0].index;
      const telemetryHtml = buildStandaloneHtmlReport({
        ...reportPayload,
        climbRealTelemetry: { [targetClimbIdx]: { actualVam: 1188 } }
      });
      const telemetryMd = buildMarkdownReport({
        ...reportPayload,
        climbRealTelemetry: { [targetClimbIdx]: { actualVam: 1188 } }
      });
      assert(telemetryHtml.includes('1188 m/h'), 'Standalone HTML renders actualVam from climbRealTelemetry');
      assert(telemetryMd.includes('1188 m/h'), 'Markdown report renders actualVam from climbRealTelemetry');
    }
  } catch (err) {
    console.error('  ❌ Uncaught error in Analysis/Report/ClimbHistory tests:', err);
    failed++;
  }

  console.log(`  ✅ Analysis, Report & Climb History Tests: ${passed} passed, ${failed} failed\n`);
  return failed === 0;
}
