import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { GPXTrack, RouteTurnCue } from '../types';
import {
  computeAutoZoomTarget,
  computeLiveTrackProgress,
  createSimulationFixAtDistance,
  filterAndSmoothGpsFix,
  formatArrivalClock,
  formatLiveEta,
  formatTurnInstruction,
  selectRejoinTargetPoint,
  smoothHeadingDeg
} from '../utils/liveNavigation';
import {
  buildValhallaRoutePayload,
  convertOsrmRouteToSnappedResult,
  mapValhallaManeuverType,
  validateValhallaRouteRequest
} from '../utils/valhallaRouting';
import {
  computeVoiceCueBands,
  createInitialVoiceGuidanceState,
  evaluateVoiceGuidanceCue
} from '../utils/voiceGuidance';

function makeOutAndBackTrack(): GPXTrack {
  // Outbound North: 48.100 -> 48.110 (~1.11 km), Return South along exact same road: 48.110 -> 48.100 (~2.22 km total)
  const points = [];
  for (let i = 0; i <= 10; i++) {
    points.push({ lat: 48.1 + i * 0.001, lng: 11.58, ele: 500 + i * 5 });
  }
  for (let i = 9; i >= 0; i--) {
    points.push({ lat: 48.1 + i * 0.001, lng: 11.58002, ele: 500 + i * 5 });
  }
  return {
    id: 'out-and-back-test',
    name: 'Isar Out-and-Back',
    points,
    color: '#2563eb',
    distance: 2.22,
    ascent: 50,
    descent: 50,
    maxSlope: 4,
    visible: true,
    activityType: 'cycling'
  };
}

describe('Live Routing Pro Upgrades', () => {
  it('snaps accurately on overlapping out-and-back loops without leg-jumping', () => {
    const track = makeOutAndBackTrack();
    // Rider is on outbound leg at ~0.55km heading North (0 deg)
    const outbound = computeLiveTrackProgress(
      { lat: 48.105, lng: 11.58, accuracyM: 8, speedKmh: 26, heading: 2 },
      track,
      [],
      { lastCompletedKm: 0.48, wasOffRoute: false }
    );
    assert.ok(outbound);
    assert.ok(
      outbound.distanceCompletedKm >= 0.45 && outbound.distanceCompletedKm <= 0.65,
      `Expected outbound ~0.55km, got ${outbound.distanceCompletedKm}`
    );
    assert.equal(outbound.isWrongWay, false);

    // Same exact coordinates on the return leg (~1.67km) heading South (180 deg)
    const returnLeg = computeLiveTrackProgress(
      { lat: 48.105, lng: 11.58, accuracyM: 8, speedKmh: 28, heading: 180 },
      track,
      [],
      { lastCompletedKm: 1.58, wasOffRoute: false }
    );
    assert.ok(returnLeg);
    assert.ok(
      returnLeg.distanceCompletedKm >= 1.55 && returnLeg.distanceCompletedKm <= 1.78,
      `Expected return leg ~1.67km, got ${returnLeg.distanceCompletedKm}`
    );
    assert.equal(returnLeg.isWrongWay, false);
  });

  it('rejects impossible GPS teleport spikes and smooths heading across 359° -> 1° wrap', () => {
    const wrapped = smoothHeadingDeg(355, 5, 0.5);
    assert.ok(wrapped >= 359 || wrapped <= 1, `Expected wrapped heading near 0°, got ${wrapped}`);

    const t0 = 1_700_000_000_000;
    const first = filterAndSmoothGpsFix(
      { lat: 48.135, lng: 11.58, accuracyM: 8, speedKmh: 25, heading: 90, timestampMs: t0 },
      null
    );
    assert.equal(first.wasRejected, false);

    // 500m teleport in 1 second (~1800 km/h) -> must be rejected!
    const spike = filterAndSmoothGpsFix(
      { lat: 48.1395, lng: 11.58, accuracyM: 12, speedKmh: 25, heading: 90, timestampMs: t0 + 1000 },
      first.state
    );
    assert.equal(spike.wasRejected, true);
    assert.equal(spike.fix.lat, first.fix.lat);

    // Poor accuracy dropout (>75m) while recent lock is good -> rejected
    const noisy = filterAndSmoothGpsFix(
      { lat: 48.1352, lng: 11.5802, accuracyM: 95, speedKmh: 25, heading: 90, timestampMs: t0 + 2000 },
      first.state
    );
    assert.equal(noisy.wasRejected, true);
  });

  it('scales off-route hysteresis under poor GPS accuracy and detects wrong-way riding', () => {
    const track = makeOutAndBackTrack();
    // 52m east of track with 55m GPS accuracy -> effective threshold ~63m, so NOT off-route yet
    const treeCover = computeLiveTrackProgress(
      { lat: 48.103, lng: 11.5807, accuracyM: 55, speedKmh: 20, heading: 0 },
      track,
      [],
      { lastCompletedKm: 0.3, wasOffRoute: false }
    );
    assert.ok(treeCover);
    assert.equal(treeCover.isOffRoute, false);
    assert.ok((treeCover.effectiveOffRouteEnterM ?? 45) > 55);

    // On-track moving South (180 deg) while on outbound North leg (0 deg) -> Wrong-Way!
    const wrongWay = computeLiveTrackProgress(
      { lat: 48.103, lng: 11.58, accuracyM: 8, speedKmh: 20, heading: 180 },
      track,
      [],
      { lastCompletedKm: 0.3, wasOffRoute: false }
    );
    assert.ok(wrongWay);
    assert.equal(wrongWay.isWrongWay, true);
  });

  it('computes turn-after-next (secondTurn), upcomingTurns, live ETA, and adaptive rejoin lookahead', () => {
    const track = makeOutAndBackTrack();
    const cues: RouteTurnCue[] = [
      { index: 3, lat: 48.103, lng: 11.58, distFromStartKm: 0.33, direction: 'right', instruction: 'Rechts abbiegen', streetName: 'Talstraße' },
      { index: 4, lat: 48.104, lng: 11.58, distFromStartKm: 0.42, direction: 'left', instruction: 'Links abbiegen', streetName: 'Bergweg' },
      { index: 8, lat: 48.108, lng: 11.58, distFromStartKm: 0.89, direction: 'roundabout', instruction: 'Kreisverkehr: 2. Ausfahrt', roundaboutExitCount: 2 }
    ];

    const prog = computeLiveTrackProgress(
      { lat: 48.102, lng: 11.58, accuracyM: 8, speedKmh: 24, heading: 0, timestampMs: 1_700_000_000_000 },
      track,
      cues,
      { lastCompletedKm: 0.2, nowMs: 1_700_000_000_000 }
    );
    assert.ok(prog);
    assert.equal(prog.nextTurn?.cue.streetName, 'Talstraße');
    assert.equal(prog.secondTurn?.cue.streetName, 'Bergweg');
    assert.equal(prog.upcomingTurns?.length, 3);
    assert.ok((prog.etaSeconds ?? 0) > 60);
    assert.ok(formatLiveEta(prog.etaSeconds, 'de').includes('min'));
    assert.match(formatArrivalClock(prog.estimatedArrivalMs), /^\d{2}:\d{2}$/);

    // Fast rider far off-track gets extended forward rejoin (> 350m)
    const fastRejoin = selectRejoinTargetPoint(track, 2, 0.22, 220, {
      speedKmh: 45,
      distanceToTrackM: 280
    });
    assert.ok(fastRejoin.distFromStartKm >= 0.55, `Expected adaptive lookahead >= 0.55km, got ${fastRejoin.distFromStartKm}`);
  });

  it('supports Valhalla heading bias, roundabout parsing, and OSRM multi-engine fallback conversion', () => {
    const validated = validateValhallaRouteRequest({
      waypoints: [
        { lat: 48.135, lng: 11.58 },
        { lat: 48.145, lng: 11.59 }
      ],
      profile: 'gravel',
      language: 'de-DE',
      heading: 405
    });
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.data.heading, 45);
    }

    const payload = buildValhallaRoutePayload(
      [
        { lat: 48.135, lng: 11.58 },
        { lat: 48.145, lng: 11.59 }
      ],
      'road',
      'de-DE',
      125
    ) as any;
    assert.equal(payload.locations[0].heading, 125);
    assert.equal(payload.locations[0].heading_tolerance, 55);
    assert.equal(payload.locations[1].heading, undefined);
    assert.equal(mapValhallaManeuverType(26), 'roundabout');
    assert.equal(mapValhallaManeuverType(27), 'roundabout');
    assert.equal(formatTurnInstruction('roundabout', 'de', 2), 'Kreisverkehr: 2. Ausfahrt');
    assert.equal(formatTurnInstruction('roundabout', 'en', 3), 'Roundabout: take 3rd exit');

    const osrmResult = convertOsrmRouteToSnappedResult(
      {
        code: 'Ok',
        routes: [
          {
            distance: 950,
            duration: 180,
            geometry: {
              coordinates: [
                [11.58, 48.135],
                [11.583, 48.137],
                [11.586, 48.139]
              ]
            },
            legs: [
              {
                steps: [
                  {
                    distance: 450,
                    name: 'Isarweg',
                    maneuver: { type: 'depart', location: [11.58, 48.135] }
                  },
                  {
                    distance: 500,
                    name: 'Lindwurmstraße',
                    maneuver: { type: 'roundabout', exit: 2, location: [11.583, 48.137] }
                  },
                  {
                    distance: 0,
                    name: '',
                    maneuver: { type: 'arrive', location: [11.586, 48.139] }
                  }
                ]
              }
            ]
          }
        ]
      },
      'road',
      'de-DE'
    );
    assert.equal(osrmResult.source, 'osrm');
    assert.equal(osrmResult.points.length, 3);
    assert.equal(osrmResult.maneuvers[1].direction, 'roundabout');
    assert.equal(osrmResult.maneuvers[1].roundaboutExitCount, 2);
    assert.equal(osrmResult.maneuvers[1].streetName, 'Lindwurmstraße');
    assert.ok(osrmResult.maneuvers[1].instruction.includes('2. Ausfahrt'));
  });

  it('scales voice cue bands by speed, chains turn-after-next speech, and alerts on wrong-way', () => {
    const fastBands = computeVoiceCueBands(42);
    const runBands = computeVoiceCueBands(10);
    assert.ok(fastBands.warningMaxM > runBands.warningMaxM + 100);
    assert.ok(fastBands.actionMaxM > runBands.actionMaxM + 20);

    const track = makeOutAndBackTrack();
    const baseProg = computeLiveTrackProgress(
      { lat: 48.102, lng: 11.58, accuracyM: 8, speedKmh: 24, heading: 0 },
      track,
      [
        { index: 3, lat: 48.103, lng: 11.58, distFromStartKm: 0.35, direction: 'right', instruction: 'Rechts abbiegen', streetName: 'Talstraße' },
        { index: 4, lat: 48.104, lng: 11.58, distFromStartKm: 0.43, direction: 'left', instruction: 'Links abbiegen', streetName: 'Bergweg' }
      ],
      { lastCompletedKm: 0.2 }
    )!;

    const chained = evaluateVoiceGuidanceCue({
      language: 'de',
      gpsStatus: 'active',
      progress: baseProg,
      activeDetour: null,
      detourProgress: null,
      autoRerouteEnabled: true,
      climbPro: null,
      prevState: createInitialVoiceGuidanceState(),
      speedKmh: 24
    });
    assert.equal(chained.reason, 'turn-warning');
    assert.ok(chained.utterance?.includes('danach Links abbiegen'), `Got: ${chained.utterance}`);

    const wrongWayRes = evaluateVoiceGuidanceCue({
      language: 'en',
      gpsStatus: 'active',
      progress: { ...baseProg, isWrongWay: true },
      activeDetour: null,
      detourProgress: null,
      autoRerouteEnabled: true,
      climbPro: null,
      prevState: createInitialVoiceGuidanceState()
    });
    assert.equal(wrongWayRes.reason, 'wrong-way');
    assert.ok(wrongWayRes.utterance?.includes('Wrong direction'));
  });

  it('synthesizes simulation fixes (on-route and off-route) and computes auto-zoom curve', () => {
    const track = makeOutAndBackTrack();
    const simOn = createSimulationFixAtDistance(track, 0.5, { speedKmh: 28, offRouteOffsetM: 0 });
    const simOff = createSimulationFixAtDistance(track, 0.5, { speedKmh: 28, offRouteOffsetM: 75 });
    assert.ok(simOn && simOff);
    assert.ok(Math.abs(simOff.lng - simOn.lng) > 0.0005);

    const zoomTurn = computeAutoZoomTarget({ nextTurnDistanceM: 50, speedKmh: 25, isRoundabout: true });
    const zoomCruise = computeAutoZoomTarget({ nextTurnDistanceM: 1200, speedKmh: 38 });
    assert.ok(zoomTurn > zoomCruise + 2);
  });

  it('wires Heading-Up, Sunlight HUD, Turn-After-Next, Upcoming Drawer, and Desktop Simulation safely', () => {
    const root = process.cwd();
    const hudSrc = fs.readFileSync(path.join(root, 'components/mobile/LiveNavigationHUD.tsx'), 'utf8');
    const mapSrc = fs.readFileSync(path.join(root, 'components/Map.tsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(root, 'index.css'), 'utf8');

    assert.ok(hudSrc.includes('id="live-nav-second-turn"'));
    assert.ok(hudSrc.includes('id="live-nav-upcoming-turns"'));
    assert.ok(hudSrc.includes('id="live-nav-wrong-way-banner"'));
    assert.ok(hudSrc.includes('id="live-nav-sim-dock"'));
    assert.ok(hudSrc.includes('id="btn-live-nav-sunlight"'));
    assert.ok(hudSrc.includes('id="btn-live-nav-heading-up"'));
    assert.ok(hudSrc.includes('id="btn-live-nav-auto-zoom"'));
    assert.ok(!hudSrc.includes('dangerouslySetInnerHTML'));
    assert.ok(!hudSrc.includes('backdrop-blur-xl'));

    assert.ok(mapSrc.includes('id="btn-desktop-live-sim"'));
    assert.ok(!mapSrc.includes('id="btn-map-live-nav"'));
    assert.ok(mapSrc.includes('map-heading-stage'));
    assert.ok(mapSrc.includes('filterAndSmoothGpsFix'));
    assert.ok(mapSrc.includes('playNavigationChime'));
    assert.ok(cssSrc.includes('.map-heading-stage'));
  });
});
