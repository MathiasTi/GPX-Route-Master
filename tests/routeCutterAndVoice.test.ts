import fs from 'node:fs';
import path from 'node:path';
import type { GPXPoint, GPXTrack, TrackWaypoint } from '../types';
import { exportToGPX, inferWaypointCategoryFromSym, buildHydratedTrackWaypoints } from '../utils/gpxUtils';
import {
  compileFallbackCorridorStops,
  compileNominatimHotelFallbackForTrack,
  compileNominatimStopsForTrack,
  compileOverpassStopsForTrack,
  computeAutoSplitCuts,
  computeCumulativeDistancesKm,
  computeCutterStageSegments,
  computeLocalReshapeWindow,
  computeRouteViewbox,
  computeSmartRejoinWindow,
  createWaypointFromCorridorStop,
  exciseAndSpliceTrack,
  moveSplitCutToIndex,
  sampleRouteAnchorPoints,
  spliceRouteToStop,
  splitDetourPolylineAtStop,
  trimTrackToRange,
  validateCorridorStopsRequest,
  validateStopSearchRequest,
  type CutterSplitCut,
  type RawNominatimPlace,
  type RawOverpassStopElement,
  type RawPhotonFeature,
  type RouteCorridorStop
} from '../utils/routeCutter';
import {
  classifyClimbProCategory,
  computeLiveClimbProState,
  type LiveTrackProgress
} from '../utils/liveNavigation';
import {
  createInitialVoiceGuidanceState,
  evaluateVoiceGuidanceCue
} from '../utils/voiceGuidance';

function makeSyntheticTrack(pointCount = 120, stepDegLat = 0.002): GPXTrack {
  const points: GPXPoint[] = [];
  for (let i = 0; i < pointCount; i++) {
    // Realistic valley descent 0..39 (-1.8%), steady mountain climb 40..75 (~7.8 km, +525m, ~6.7%), descent 76..119
    let ele = 660 - i * 4;
    if (i >= 40 && i <= 75) {
      ele = 500 + (i - 40) * 15;
    } else if (i > 75) {
      ele = 500 + 35 * 15 - (i - 75) * 6;
    }
    points.push({
      lat: 47.2 + i * stepDegLat,
      lng: 11.1 + Math.sin(i * 0.05) * 0.002,
      ele
    });
  }
  return {
    id: 'track-alpine-tour',
    name: 'Transalp Test Tour',
    points,
    distance: 26.4,
    ascent: 525,
    descent: 304,
    maxSlope: 7.5,
    color: '#2563eb',
    visible: true,
    activityType: 'cycling'
  };
}

export function runRouteCutterAndVoiceTests(): boolean {
  console.log('--- Running Route Cutter, Waypoints, Voice Guidance & ClimbPro Tests ---');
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

  const track = makeSyntheticTrack(120, 0.002);

  // 1. Corridor Stops Input Validation (Security & Robustness)
  const validReq = validateCorridorStopsRequest({
    points: [
      { lat: 47.2, lng: 11.1 },
      { lat: 47.4, lng: 11.2 }
    ],
    bufferMeters: 2200
  });
  assert(validReq.ok && validReq.data.bufferMeters === 2200, 'validateCorridorStopsRequest accepts valid corridor payload');
  assert(!validateCorridorStopsRequest(null).ok, 'validateCorridorStopsRequest rejects null');
  assert(!validateCorridorStopsRequest({ points: [{ lat: 47.2, lng: 11.1 }] }).ok, 'validateCorridorStopsRequest rejects < 2 points');
  assert(
    !validateCorridorStopsRequest({
      points: [
        { lat: 47.2, lng: 11.1 },
        { lat: 60.0, lng: 25.0 }
      ]
    }).ok,
    'validateCorridorStopsRequest rejects oversized geographic span'
  );
  assert(
    !validateCorridorStopsRequest({
      points: [
        { lat: true, lng: 11.1 },
        { lat: 47.3, lng: 11.2 }
      ]
    }).ok,
    'validateCorridorStopsRequest rejects non-numeric/boolean coordinates'
  );

  // 2. Compile Overpass Towns & Hotels along Track
  const overpassElements: RawOverpassStopElement[] = [
    {
      type: 'node',
      id: 101,
      lat: track.points[30].lat + 0.001,
      lon: track.points[30].lng,
      tags: { place: 'town', name: 'Mittenwald' }
    },
    {
      type: 'node',
      id: 102,
      lat: track.points[75].lat,
      lon: track.points[75].lng + 0.0015,
      tags: { tourism: 'hotel', name: 'Alpenhof Seefeld', stars: '4' }
    },
    {
      type: 'node',
      id: 103,
      lat: track.points[75].lat + 0.0001,
      lon: track.points[75].lng + 0.0015,
      tags: { tourism: 'hotel', name: 'Alpenhof Seefeld' } // Duplicate
    },
    {
      type: 'node',
      id: 104,
      lat: 48.9, // Way outside corridor
      lon: 12.5,
      tags: { place: 'city', name: 'Faraway City' }
    }
  ];
  const stops: RouteCorridorStop[] = compileOverpassStopsForTrack(overpassElements, track.points, 2500);
  assert(stops.length === 2, `compileOverpassStopsForTrack snaps, filters, and deduplicates (got ${stops.length})`);
  assert(stops[0].kind === 'place' && stops[0].name === 'Mittenwald', 'First corridor stop is Town Mittenwald sorted by km');
  assert(stops[1].kind === 'hotel' && stops[1].name === 'Alpenhof Seefeld', 'Second corridor stop is Hotel Alpenhof Seefeld');
  assert(stops[0].distanceAlongTrackKm < stops[1].distanceAlongTrackKm, 'Corridor stops are sorted ascending along track');

  // 2b. Live Hotel & Place Search Validation + Nominatim Result Compilation
  const validSearchReq = validateStopSearchRequest({
    query: 'Hotel Post',
    kind: 'hotel',
    points: [
      { lat: 47.2, lng: 11.1 },
      { lat: 47.4, lng: 11.2 }
    ]
  });
  assert(
    validSearchReq.ok && validSearchReq.data.query === 'Hotel Post' && validSearchReq.data.kind === 'hotel',
    'validateStopSearchRequest accepts valid hotel search payload'
  );
  assert(!validateStopSearchRequest({ query: 'a', points: [{ lat: 47.2, lng: 11.1 }, { lat: 47.3, lng: 11.2 }] }).ok, 'validateStopSearchRequest rejects < 2 char query');
  assert(!validateStopSearchRequest({ query: 'Innsbruck', kind: 'invalid', points: [{ lat: 47.2, lng: 11.1 }, { lat: 47.3, lng: 11.2 }] }).ok, 'validateStopSearchRequest rejects invalid kind');

  const viewbox = computeRouteViewbox(track.points, 0.35);
  assert(viewbox.west < viewbox.east && viewbox.south < viewbox.north && viewbox.viewboxParam.split(',').length === 4, 'computeRouteViewbox builds valid west,north,east,south viewbox');

  const nominatimHits: RawNominatimPlace[] = [
    {
      osm_type: 'node',
      osm_id: 9001,
      lat: String(track.points[50].lat + 0.0005),
      lon: String(track.points[50].lng),
      class: 'tourism',
      type: 'hotel',
      name: 'Hotel Post <script>alert(1)</script>',
      address: { town: 'Seefeld', state: 'Tirol', country: 'Österreich' }
    },
    {
      osm_type: 'relation',
      osm_id: 9002,
      lat: String(track.points[25].lat),
      lon: String(track.points[25].lng + 0.002),
      class: 'place',
      type: 'town',
      name: 'Innsbruck',
      address: { state: 'Tirol', country: 'Österreich' }
    }
  ];
  const allSearchHits = compileNominatimStopsForTrack(nominatimHits, track.points, 'all');
  assert(allSearchHits.length === 2, `compileNominatimStopsForTrack compiles hotel & place hits (got ${allSearchHits.length})`);
  assert(
    allSearchHits[0].kind === 'hotel' &&
      !allSearchHits[0].name.includes('<script>') &&
      Boolean(allSearchHits[0].subtitle?.includes('Seefeld')),
    'compileNominatimStopsForTrack sanitizes names, classifies hotels, builds subtitles, and sorts closest-to-route first'
  );
  const hotelOnlyHits = compileNominatimStopsForTrack(nominatimHits, track.points, 'hotel');
  assert(hotelOnlyHits.length === 1 && hotelOnlyHits[0].kind === 'hotel', 'compileNominatimStopsForTrack respects hotel kind filter');
  const placeOnlyHits = compileNominatimStopsForTrack(nominatimHits, track.points, 'place');
  assert(placeOnlyHits.length === 1 && placeOnlyHits[0].kind === 'place', 'compileNominatimStopsForTrack respects place kind filter');

  // 3. Stage Splitting, Per-Stage Statistics & Waypoint Distribution
  const customWaypoints: TrackWaypoint[] = [
    createWaypointFromCorridorStop(stops[0]),
    createWaypointFromCorridorStop(stops[1]),
    {
      id: 'wpt-water-1',
      name: 'Brunnen & Quelle <Test>',
      lat: track.points[15].lat,
      lng: track.points[15].lng,
      ele: track.points[15].ele,
      category: 'water',
      note: 'Frisches Trinkwasser & Schatten',
      distanceAlongTrackKm: 3.3
    }
  ];

  const cuts: CutterSplitCut[] = [
    {
      pointIndex: stops[0].nearestPointIndex,
      label: stops[0].name,
      stopKind: 'place',
      stopId: stops[0].id
    },
    {
      pointIndex: stops[1].nearestPointIndex,
      label: stops[1].name,
      stopKind: 'hotel',
      stopId: stops[1].id
    }
  ];

  const stages = computeCutterStageSegments({
    track,
    splitCuts: cuts,
    waypoints: customWaypoints,
    corridorStops: stops,
    estimatedSpeed: 22,
    language: 'de'
  });
  assert(stages.length === 3, `computeCutterStageSegments returns 3 stages for 2 cuts (got ${stages.length})`);
  assert(
    stages[0].title.includes('Mittenwald') &&
      stages[1].title.includes('Mittenwald') &&
      stages[1].title.includes('Alpenhof Seefeld'),
    `Stage titles auto-name from Town/Hotel cut points ("${stages[0].title}" / "${stages[1].title}")`
  );
  assert(stages[1].ascentM > 400, `Middle climbing stage calculates ascent > 400m (got ${stages[1].ascentM}m)`);
  assert(stages[2].descentM > 150, `Final descending stage calculates descent > 150m (got ${stages[2].descentM}m)`);
  assert(stages[0].estimatedDurationSec > 0 && stages[1].estimatedDurationSec > 0, 'Each stage computes positive estimated duration');
  assert(stages[0].waypoints.some((w) => w.id === 'wpt-water-1'), 'Stage 1 receives waypoints inside its km range');
  assert(stages[0].track.points.length >= 2 && stages[1].track.id !== stages[0].track.id, 'Each stage produces a standalone saveable GPXTrack');

  // 4. Auto-Split by Distance & Count with Town/Hotel Snapping
  const autoByCountSnapped = computeAutoSplitCuts({
    track,
    mode: 'by-count',
    stageCount: 3,
    stops,
    snapToStops: true,
    snapToStopRadiusKm: 5
  });
  assert(autoByCountSnapped.length === 2, 'computeAutoSplitCuts by-count=3 produces 2 split points');
  assert(
    autoByCountSnapped.some((c) => c.stopId === stops[0].id || c.stopId === stops[1].id),
    'computeAutoSplitCuts snaps split points to nearby Towns & Hotels'
  );

  const autoByDist = computeAutoSplitCuts({
    track,
    mode: 'by-distance',
    targetKm: 10
  });
  assert(autoByDist.length >= 1, `computeAutoSplitCuts by-distance=10km produces cuts (got ${autoByDist.length})`);

  // 5. Trim & Excise/Splice
  const trimmed = trimTrackToRange({
    track,
    startIndex: 20,
    endIndex: 80,
    waypoints: customWaypoints
  });
  assert(trimmed !== null && trimmed.track.points.length === 61, 'trimTrackToRange extracts exact point slice');
  assert(
    (trimmed?.waypoints.length ?? 0) === 2,
    `trimTrackToRange preserves only in-range waypoints (got ${trimmed?.waypoints.length})`
  );

  const bridgePoints: GPXPoint[] = [
    track.points[40],
    { lat: track.points[45].lat, lng: track.points[45].lng + 0.004, ele: 650 },
    { lat: track.points[50].lat, lng: track.points[50].lng + 0.004, ele: 720 },
    track.points[55]
  ];
  const spliced = exciseAndSpliceTrack({
    track,
    startIndex: 40,
    endIndex: 55,
    bridgePoints,
    waypoints: customWaypoints
  });
  assert(
    spliced !== null && spliced.track.points.length === 41 + 2 + (120 - 55),
    'exciseAndSpliceTrack removes gap and splices interior bridge points without duplicate endpoints'
  );

  // 6. GPX Export with XML-escaped <wpt> Waypoints
  const gpxXml = exportToGPX(stages[0].track, { waypoints: stages[0].waypoints });
  assert(gpxXml.includes('<wpt lat='), 'exportToGPX emits standard GPX <wpt> tags');
  assert(
    gpxXml.includes('Brunnen &amp; Quelle') && !gpxXml.includes('<Test>'),
    'exportToGPX strips unsafe tags and XML-escapes waypoint names'
  );
  assert(gpxXml.includes('<sym>Drinking Water</sym>'), 'exportToGPX writes category symbol <sym> tag');

  // 7. Live ClimbPro State Computation
  assert(classifyClimbProCategory(12000, 7.5) === 'HC', 'classifyClimbProCategory classifies HC climb');
  assert(classifyClimbProCategory(4000, 5.0) === '3', 'classifyClimbProCategory classifies Cat 3 climb');

  const activeClimbPro = computeLiveClimbProState(track, 11.5);
  assert(
    activeClimbPro !== null &&
      activeClimbPro.status === 'climbing' &&
      activeClimbPro.distanceRemainingM > 0 &&
      activeClimbPro.elevationRemainingM > 0 &&
      activeClimbPro.profileBins.length >= 10,
    'computeLiveClimbProState returns live climbing metrics and gradient profile bins'
  );

  const approachKm = activeClimbPro ? Math.max(0, activeClimbPro.startKm - 0.2) : 8.7;
  const approachClimbPro = computeLiveClimbProState(track, approachKm, { approachMeters: 350 });
  assert(
    approachClimbPro !== null && approachClimbPro.status === 'approaching',
    `computeLiveClimbProState activates approaching status within 350m of climb start (got ${approachClimbPro?.status})`
  );

  const flatClimbPro = computeLiveClimbProState(track, 1.0);
  assert(flatClimbPro === null, 'computeLiveClimbProState returns null on flat/descent sections far from climbs');

  // 8. Spoken Voice Guidance Engine (200m + 40m Deduplication, Off-Route, Rejoin, Climb)
  const baseProgress: LiveTrackProgress = {
    nearestPointIndex: 10,
    nearestLat: track.points[10].lat,
    nearestLng: track.points[10].lng,
    distanceToTrackM: 5,
    bearingBackToTrackDeg: 0,
    isOffRoute: false,
    distanceCompletedKm: 2.0,
    distanceRemainingKm: 24.4,
    totalDistanceKm: 26.4,
    ascentRemainingM: 525,
    progressPct: 7.5,
    nextTurn: {
      cue: {
        index: 14,
        lat: track.points[14].lat,
        lng: track.points[14].lng,
        distFromStartKm: 2.2,
        direction: 'right',
        instruction: 'Rechts abbiegen',
        streetName: 'Bergstraße'
      },
      distanceToTurnM: 195
    }
  };

  let vState = createInitialVoiceGuidanceState();
  const res200 = evaluateVoiceGuidanceCue({
    language: 'de',
    gpsStatus: 'active',
    progress: baseProgress,
    activeDetour: null,
    detourProgress: null,
    autoRerouteEnabled: true,
    climbPro: null,
    prevState: vState
  });
  vState = res200.nextState;
  assert(
    res200.reason === 'turn-warning' && Boolean(res200.utterance?.includes('Bergstraße')),
    `Voice guidance announces 200m warning with street name ("${res200.utterance}")`
  );

  // Repeat at 180m -> must deduplicate!
  const res180 = evaluateVoiceGuidanceCue({
    language: 'de',
    gpsStatus: 'active',
    progress: { ...baseProgress, nextTurn: { ...baseProgress.nextTurn!, distanceToTurnM: 180 } },
    activeDetour: null,
    detourProgress: null,
    autoRerouteEnabled: true,
    climbPro: null,
    prevState: vState
  });
  vState = res180.nextState;
  assert(res180.utterance === null, 'Voice guidance deduplicates repeated 200m band updates');

  // Action band at 35m -> speaks action cue
  const res35 = evaluateVoiceGuidanceCue({
    language: 'de',
    gpsStatus: 'active',
    progress: { ...baseProgress, nextTurn: { ...baseProgress.nextTurn!, distanceToTurnM: 35 } },
    activeDetour: null,
    detourProgress: null,
    autoRerouteEnabled: true,
    climbPro: null,
    prevState: vState
  });
  vState = res35.nextState;
  assert(res35.reason === 'turn-now' && Boolean(res35.utterance?.startsWith('Jetzt')), 'Voice guidance announces 40m action cue');

  // Off-route & rejoin transitions
  const resOff = evaluateVoiceGuidanceCue({
    language: 'de',
    gpsStatus: 'active',
    progress: { ...baseProgress, isOffRoute: true, distanceToTrackM: 65, nextTurn: null },
    activeDetour: null,
    detourProgress: null,
    autoRerouteEnabled: true,
    climbPro: null,
    prevState: vState
  });
  vState = resOff.nextState;
  assert(resOff.reason === 'off-route' && Boolean(resOff.utterance?.includes('Strecke verlassen')), 'Voice guidance speaks off-route alert');

  const resBack = evaluateVoiceGuidanceCue({
    language: 'de',
    gpsStatus: 'active',
    progress: { ...baseProgress, isOffRoute: false, distanceToTrackM: 8, nextTurn: null },
    activeDetour: null,
    detourProgress: null,
    autoRerouteEnabled: true,
    climbPro: null,
    prevState: vState
  });
  vState = resBack.nextState;
  assert(resBack.reason === 'back-on-route' && Boolean(resBack.utterance?.includes('Zurück')), 'Voice guidance speaks back-on-route cue');

  // 9. Structural Regression Guards across App, Server, HUD & Settings
  const rootDir = process.cwd();
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  const cutterRouterSrc = fs.readFileSync(path.join(rootDir, 'server/routes/cutterRouter.ts'), 'utf8');
  const overpassGatewaySrc = fs.readFileSync(path.join(rootDir, 'utils/overpassGateway.ts'), 'utf8');
  const cutterSrc = fs.readFileSync(path.join(rootDir, 'components/RouteCutterView.tsx'), 'utf8');
  const cutterStagesSrc = fs.readFileSync(path.join(rootDir, 'components/cutter/CutterStagesPanel.tsx'), 'utf8');
  const hudSrc = fs.readFileSync(path.join(rootDir, 'components/mobile/LiveNavigationHUD.tsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(rootDir, 'components/AppSettingsModal.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(rootDir, 'App.tsx'), 'utf8');
  const mapSrc = fs.readFileSync(path.join(rootDir, 'components/Map.tsx'), 'utf8');

  assert(
    serverSrc.includes('createCutterRouter') &&
      cutterRouterSrc.includes('router.post("/cutter/stops"') &&
      cutterRouterSrc.includes('validateCorridorStopsRequest') &&
      cutterRouterSrc.includes('router.post("/cutter/stops/search"') &&
      cutterRouterSrc.includes('validateStopSearchRequest'),
    'server.ts mounts cutterRouter exposing validated POST /api/cutter/stops and POST /api/cutter/stops/search endpoints'
  );
  assert(
    cutterSrc.includes('id="route-cutter-studio"') &&
      cutterSrc.includes('id="btn-cutter-load-stops"') &&
      cutterSrc.includes('id="input-cutter-stop-search"') &&
      cutterSrc.includes('id="btn-cutter-search-stops"') &&
      cutterStagesSrc.includes('btn-cutter-save-stage-') &&
      cutterStagesSrc.includes('btn-cutter-map-stage-') &&
      cutterStagesSrc.includes('btn-cutter-gpx-stage-'),
    'RouteCutterView + CutterStagesPanel provide live Hotel/Town search, corridor discovery, and separate per-stage save/map/GPX controls'
  );
  assert(
    hudSrc.includes('id="btn-live-nav-voice"') &&
      hudSrc.includes('id="live-nav-climbpro-card"') &&
      !hudSrc.includes('backdrop-blur-xl') &&
      !hudSrc.includes('dangerouslySetInnerHTML'),
    'LiveNavigationHUD.tsx includes Voice toggle + ClimbPro card with safe rendering & no backdrop-blur-xl'
  );
  assert(
    settingsSrc.includes('id="settings-offline-packs-manager"') &&
      settingsSrc.includes('id="btn-settings-clear-offline-packs"'),
    'AppSettingsModal.tsx includes Offline Routing Packs storage manager'
  );
  assert(
    appSrc.includes('id="nav-tab-route-cutter"') && appSrc.includes('id="btn-mobile-open-cutter"'),
    'App.tsx exposes Route Cutter tab in desktop nav and mobile menu'
  );
  assert(
    !mapSrc.includes('id="btn-map-live-nav"'),
    'Map.tsx maintains strictly mobile-only live navigation gating'
  );

  // 10. Regression Guards for Bug-Fix Pass
  // 10a. Hotel search fallback must NEVER mislabel cities/towns/roads as hotels, while preserving branded hospitality POIs
  const mixedFallbackHits: RawNominatimPlace[] = [
    {
      place_id: 1,
      osm_type: 'relation',
      osm_id: 101,
      lat: String(track.points[25].lat),
      lon: String(track.points[25].lng),
      class: 'place',
      type: 'city',
      name: 'Innsbruck'
    },
    {
      place_id: 2,
      osm_type: 'way',
      osm_id: 102,
      lat: String(track.points[30].lat),
      lon: String(track.points[30].lng),
      class: 'highway',
      type: 'primary',
      name: 'Brennerstraße'
    },
    {
      place_id: 3,
      osm_type: 'way',
      osm_id: 103,
      lat: String(track.points[50].lat),
      lon: String(track.points[50].lng),
      class: 'building',
      type: 'yes',
      name: 'Schloss Elmau'
    }
  ];
  const hotelFallbackOnlySettlements = compileNominatimHotelFallbackForTrack(
    mixedFallbackHits.slice(0, 2),
    track.points
  );
  assert(
    hotelFallbackOnlySettlements.length === 0,
    'compileNominatimHotelFallbackForTrack rejects cities and highways instead of mislabeling them as hotels'
  );
  const hotelFallbackWithBrandedPoi = compileNominatimHotelFallbackForTrack(
    mixedFallbackHits,
    track.points
  );
  assert(
    hotelFallbackWithBrandedPoi.length === 1 &&
      hotelFallbackWithBrandedPoi[0].name === 'Schloss Elmau' &&
      hotelFallbackWithBrandedPoi[0].kind === 'hotel',
    'compileNominatimHotelFallbackForTrack preserves branded non-settlement hospitality POIs'
  );

  // 10b. GPX <wpt> category inference and TrackWaypoint hydration
  assert(
    inferWaypointCategoryFromSym('Lodging', 'Hotel Post') === 'hotel' &&
      inferWaypointCategoryFromSym('Drinking Water', 'Brunnen') === 'water' &&
      inferWaypointCategoryFromSym('Restaurant', 'Bäckerei') === 'food' &&
      inferWaypointCategoryFromSym('City', 'Mittenwald') === 'place' &&
      inferWaypointCategoryFromSym('Ground Transportation', 'Bahnhof') === 'train' &&
      inferWaypointCategoryFromSym('Scenic Area', 'Gipfel') === 'summit',
    'inferWaypointCategoryFromSym accurately restores waypoint categories from GPX <sym> tags'
  );
  const hydratedWpts = buildHydratedTrackWaypoints(
    [
      {
        name: 'Hotel Post',
        lat: track.points[50].lat,
        lng: track.points[50].lng,
        ele: 650,
        note: 'Fahrradkeller vorhanden',
        sym: 'Lodging'
      },
      {
        name: 'Hotel Post',
        lat: track.points[50].lat,
        lng: track.points[50].lng,
        ele: 650,
        sym: 'Lodging'
      }
    ],
    track.points
  );
  assert(
    hydratedWpts.length === 1 &&
      hydratedWpts[0].category === 'hotel' &&
      hydratedWpts[0].note === 'Fahrradkeller vorhanden' &&
      typeof hydratedWpts[0].distanceAlongTrackKm === 'number' &&
      hydratedWpts[0].distanceAlongTrackKm > 5,
    'buildHydratedTrackWaypoints deduplicates waypoints, restores category/notes, and projects km along track'
  );

  // 10c. ClimbPro missing-elevation resilience (no 0m drop cliff when an interior point lacks ele)
  const gappedTrack: GPXTrack = {
    ...track,
    points: track.points.map((p, idx) => (idx === 55 ? { lat: p.lat, lng: p.lng } : p))
  };
  const gappedClimbPro = computeLiveClimbProState(gappedTrack, 12.2, {
    climbsOverride: track.climbs
  });
  assert(
    gappedClimbPro !== null &&
      gappedClimbPro.profileBins.every((b) => b.gradientPct > -5) &&
      gappedClimbPro.currentGradientPct > 0,
    `computeLiveClimbProState handles missing interior point elevation without 0m cliff spikes (got grad=${gappedClimbPro?.currentGradientPct}%)`
  );

  // 10d. Voice guidance summit announcement on summit-finish climbs (climbPro still active at <= 15m remaining)
  const summitFinishClimb = activeClimbPro
    ? { ...activeClimbPro, status: 'climbing' as const, distanceRemainingM: 10, progressPct: 99.8 }
    : null;
  let summitState = createInitialVoiceGuidanceState();
  if (activeClimbPro && summitFinishClimb) {
    const enterRes = evaluateVoiceGuidanceCue({
      language: 'de',
      gpsStatus: 'active',
      progress: { ...baseProgress, nextTurn: null, distanceCompletedKm: activeClimbPro.startKm + 0.5 },
      activeDetour: null,
      detourProgress: null,
      autoRerouteEnabled: true,
      climbPro: activeClimbPro,
      prevState: summitState
    });
    summitState = enterRes.nextState;
    const finishRes = evaluateVoiceGuidanceCue({
      language: 'de',
      gpsStatus: 'active',
      progress: { ...baseProgress, nextTurn: null, distanceCompletedKm: activeClimbPro.endKm - 0.01 },
      activeDetour: null,
      detourProgress: null,
      autoRerouteEnabled: true,
      climbPro: summitFinishClimb,
      prevState: summitState
    });
    assert(
      finishRes.reason === 'climb-summit' && Boolean(finishRes.utterance?.includes('Gipfel')),
      `Voice guidance announces summit reached on summit-finish climbs ("${finishRes.utterance}")`
    );
  }

  // 10e. Static integrity checks for AppSettingsModal duplicate ID fix and server.ts waypoint persistence
  const ftpBtnMatches = settingsSrc.match(/id="btn-calculate-ftp-activities"/g) || [];
  assert(
    ftpBtnMatches.length === 1,
    `AppSettingsModal.tsx has exactly one id="btn-calculate-ftp-activities" (found ${ftpBtnMatches.length})`
  );
  assert(
    cutterRouterSrc.includes('compileNominatimHotelFallbackForTrack') &&
      cutterRouterSrc.includes('compileFallbackCorridorStops') &&
      cutterRouterSrc.includes('ALLOWED_PHOTON_REVERSE_URL') &&
      overpassGatewaySrc.includes("rawText.startsWith('{')") &&
      serverSrc.includes('parsedRawDetails?.metadata?.waypoints') &&
      serverSrc.includes('isNew: !existedBefore'),
    'cutterRouter + overpassGateway guard Overpass XML errors, wire Photon/Nominatim fallback, and server.ts persists waypoints & isNew'
  );

  // 10f. Resilient Photon + Nominatim fallback corridor stop compiler (used when Overpass returns 502)
  const anchors = sampleRouteAnchorPoints(track.points, 5);
  assert(
    anchors.length >= 3 &&
      anchors.length <= 5 &&
      anchors[0].km > 0 &&
      anchors[anchors.length - 1].km < track.distance,
    `sampleRouteAnchorPoints produces evenly spread interior anchors (got ${anchors.length})`
  );

  const mockReverseAnchors: Array<{
    anchorLat: number;
    anchorLng: number;
    features: RawPhotonFeature[];
  }> = [
    {
      anchorLat: track.points[25].lat,
      anchorLng: track.points[25].lng,
      features: [
        {
          geometry: { coordinates: [track.points[25].lng, track.points[25].lat] },
          properties: {
            city: 'Mittenwald',
            state: 'Bayern',
            osm_key: 'highway'
          }
        }
      ]
    },
    {
      anchorLat: track.points[85].lat,
      anchorLng: track.points[85].lng,
      features: [
        {
          geometry: { coordinates: [track.points[85].lng, track.points[85].lat] },
          properties: {
            village: 'Seefeld',
            state: 'Tirol',
            osm_key: 'place'
          }
        }
      ]
    }
  ];
  const mockPhotonHotels: RawPhotonFeature[] = [
    {
      geometry: { coordinates: [track.points[50].lng, track.points[50].lat] },
      properties: {
        osm_type: 'N',
        osm_id: 777,
        osm_key: 'tourism',
        osm_value: 'hotel',
        name: 'Alpenhotel <b>Karwendel</b>',
        city: 'Mittenwald'
      }
    },
    {
      // Far off-track hotel (> 50km away) must be filtered out
      geometry: { coordinates: [12.5, 48.5] },
      properties: {
        osm_type: 'N',
        osm_id: 778,
        osm_key: 'tourism',
        osm_value: 'hotel',
        name: 'Far Away Hotel'
      }
    }
  ];
  const fallbackStops = compileFallbackCorridorStops({
    reverseAnchors: mockReverseAnchors,
    hotelFeatures: mockPhotonHotels,
    trackPoints: track.points,
    maxOffTrackMeters: 3000
  });
  assert(
    fallbackStops.length === 3 &&
      fallbackStops[0].kind === 'place' &&
      fallbackStops[0].name === 'Mittenwald' &&
      fallbackStops[1].kind === 'hotel' &&
      fallbackStops[1].name === 'Alpenhotel Karwendel' &&
      !fallbackStops[1].name.includes('<') &&
      fallbackStops[2].name === 'Seefeld' &&
      fallbackStops[0].distanceAlongTrackKm <= fallbackStops[1].distanceAlongTrackKm &&
      fallbackStops[1].distanceAlongTrackKm <= fallbackStops[2].distanceAlongTrackKm,
    'compileFallbackCorridorStops compiles sanitized towns & hotels sorted monotonically along track and drops far off-track POIs'
  );

  // 11. Routing directly to any found Town or Hotel (detour-split, detour-only, extend-end)
  {
    const anchorIdx = 40;
    const anchorPt = track.points[anchorIdx];
    const targetHotel: RouteCorridorStop = {
      id: 'stop-hotel-detour-1',
      name: 'Berghotel Edelweiss',
      kind: 'hotel',
      subType: 'hotel',
      lat: anchorPt.lat,
      lng: anchorPt.lng + 0.015,
      nearestPointIndex: anchorIdx,
      distanceAlongTrackKm: 8.9,
      distanceOffTrackM: 1120
    };

    const fullValhallaDetour: GPXPoint[] = [
      { lat: anchorPt.lat, lng: anchorPt.lng, ele: anchorPt.ele },
      { lat: anchorPt.lat, lng: anchorPt.lng + 0.007, ele: (anchorPt.ele ?? 700) + 25 },
      { lat: targetHotel.lat, lng: targetHotel.lng, ele: (anchorPt.ele ?? 700) + 55 },
      { lat: anchorPt.lat + 0.001, lng: anchorPt.lng + 0.008, ele: (anchorPt.ele ?? 700) + 28 },
      { lat: anchorPt.lat, lng: anchorPt.lng, ele: anchorPt.ele }
    ];

    const splitLegs = splitDetourPolylineAtStop(fullValhallaDetour, targetHotel);
    assert(
      splitLegs.outbound.length === 3 &&
        splitLegs.returnLeg.length === 3 &&
        Math.abs(splitLegs.outbound[splitLegs.outbound.length - 1].lng - targetHotel.lng) < 1e-6 &&
        Math.abs(splitLegs.returnLeg[0].lng - targetHotel.lng) < 1e-6,
      'splitDetourPolylineAtStop splits 3-waypoint detour right at the target hotel vertex'
    );

    const existingDownstreamCut: CutterSplitCut = { pointIndex: 90, label: 'Murnau', stopId: 'murnau-1', stopKind: 'place' };
    const resDetourSplit = spliceRouteToStop({
      track,
      stop: targetHotel,
      mode: 'detour-split',
      outboundPoints: splitLegs.outbound,
      returnPoints: splitLegs.returnLeg,
      existingSplitCuts: [existingDownstreamCut],
      waypoints: []
    });
    assert(
      Boolean(resDetourSplit) &&
        resDetourSplit!.track.distance > track.distance + 1.5 &&
        resDetourSplit!.splitCuts.length === 2 &&
        resDetourSplit!.splitCuts[0].stopId === targetHotel.id &&
        resDetourSplit!.splitCuts[0].pointIndex === resDetourSplit!.stopPointIndex &&
        resDetourSplit!.splitCuts[1].stopId === 'murnau-1' &&
        resDetourSplit!.splitCuts[1].pointIndex > 90 &&
        resDetourSplit!.waypoints.some((w) => w.name === 'Berghotel Edelweiss'),
      'spliceRouteToStop (detour-split) routes to hotel & back, splits at hotel vertex, shifts downstream cuts, and saves GPX waypoint'
    );

    // Verify Stage 1 ends at Berghotel Edelweiss and Stage 2 starts at Berghotel Edelweiss
    const routedStages = computeCutterStageSegments({
      track: resDetourSplit!.track,
      splitCuts: resDetourSplit!.splitCuts,
      waypoints: resDetourSplit!.waypoints,
      corridorStops: [targetHotel]
    });
    const stage1LastPt = routedStages[0].track.points[routedStages[0].track.points.length - 1];
    const stage2FirstPt = routedStages[1].track.points[0];
    assert(
      routedStages.length === 3 &&
        Math.abs(stage1LastPt.lng - targetHotel.lng) < 1e-5 &&
        Math.abs(stage2FirstPt.lng - targetHotel.lng) < 1e-5,
      'detour-split stages end Stage 1 and start Stage 2 right at the routed hotel coordinates'
    );

    const resDetourOnly = spliceRouteToStop({
      track,
      stop: targetHotel,
      mode: 'detour-only',
      outboundPoints: splitLegs.outbound,
      returnPoints: splitLegs.returnLeg,
      existingSplitCuts: [existingDownstreamCut],
      waypoints: []
    });
    assert(
      Boolean(resDetourOnly) &&
        resDetourOnly!.splitCuts.length === 1 &&
        resDetourOnly!.splitCuts[0].stopId === 'murnau-1' &&
        resDetourOnly!.splitCuts[0].pointIndex > 90 &&
        resDetourOnly!.waypoints.some((w) => w.name === 'Berghotel Edelweiss'),
      'spliceRouteToStop (detour-only) splices detour without adding a split cut and preserves shifted downstream cuts'
    );

    const endPt = track.points[track.points.length - 1];
    const targetEndTown: RouteCorridorStop = {
      id: 'stop-town-end-1',
      name: 'Innsbruck',
      kind: 'place',
      subType: 'city',
      lat: endPt.lat + 0.02,
      lng: endPt.lng + 0.01,
      nearestPointIndex: track.points.length - 1,
      distanceAlongTrackKm: track.distance,
      distanceOffTrackM: 2400
    };
    const resExtend = spliceRouteToStop({
      track,
      stop: targetEndTown,
      mode: 'extend-end',
      outboundPoints: [
        { lat: endPt.lat, lng: endPt.lng, ele: endPt.ele },
        { lat: endPt.lat + 0.01, lng: endPt.lng + 0.005, ele: (endPt.ele ?? 700) - 20 },
        { lat: targetEndTown.lat, lng: targetEndTown.lng, ele: (endPt.ele ?? 700) - 40 }
      ],
      existingSplitCuts: [existingDownstreamCut],
      waypoints: []
    });
    const extendedLastPt = resExtend!.track.points[resExtend!.track.points.length - 1];
    assert(
      Boolean(resExtend) &&
        resExtend!.track.distance > track.distance + 1.5 &&
        Math.abs(extendedLastPt.lat - targetEndTown.lat) < 1e-5 &&
        resExtend!.splitCuts.length === 1 &&
        resExtend!.splitCuts[0].pointIndex === 90 &&
        resExtend!.waypoints.some((w) => w.name === 'Innsbruck'),
      'spliceRouteToStop (extend-end) extends route from track end to target town and preserves existing cuts'
    );

    const stopRouteCardSrc = fs.readFileSync(
      path.join(rootDir, 'components/cutter/CutterStopRoutePreviewCard.tsx'),
      'utf8'
    );
    assert(
      cutterSrc.includes('CutterStopRoutePreviewCard') &&
        cutterSrc.includes('btn-cutter-route-stop-') &&
        cutterSrc.includes('handleRouteToStop') &&
        stopRouteCardSrc.includes('btn-cutter-apply-stop-route') &&
        stopRouteCardSrc.includes('btn-cutter-apply-stop-route-direct'),
      'RouteCutterView + CutterStopRoutePreviewCard wire Route buttons, Valhalla preview, and direct fallback'
    );
  }

  // 12. Smart Rejoin Detour Routing, Cut-Drag Magnetic Snapping, Local Reshape Window & Studio Wiring
  {
    const cumKm = computeCumulativeDistancesKm(track.points);

    // 12a. Smart Rejoin Window calculation
    const smartWin = computeSmartRejoinWindow(track.points, cumKm, 55, 1400);
    assert(
      smartWin.departIndex < 55 && smartWin.rejoinIndex > 55 && smartWin.rejoinIndex < track.points.length,
      `computeSmartRejoinWindow brackets anchor 55 cleanly (depart=${smartWin.departIndex}, rejoin=${smartWin.rejoinIndex})`
    );

    // 12b. spliceRouteToStop with mode='smart-rejoin' replaces bypassed corridor, prunes bypassed cut, shifts downstream cut, splits at stop
    const stopSmart: RouteCorridorStop = {
      id: 'stop-smart-hotel',
      name: 'Gasthof Bergblick',
      kind: 'hotel',
      subType: 'hotel',
      lat: track.points[55].lat,
      lng: track.points[55].lng + 0.014,
      nearestPointIndex: 55,
      distanceAlongTrackKm: cumKm[55],
      distanceOffTrackM: 1050
    };
    const departPt = track.points[smartWin.departIndex];
    const rejoinPt = track.points[smartWin.rejoinIndex];
    const smartOutbound: GPXPoint[] = [
      { lat: departPt.lat, lng: departPt.lng, ele: departPt.ele },
      { lat: (departPt.lat + stopSmart.lat) / 2, lng: stopSmart.lng - 0.005, ele: 740 },
      { lat: stopSmart.lat, lng: stopSmart.lng, ele: 760 }
    ];
    const smartReturn: GPXPoint[] = [
      { lat: stopSmart.lat, lng: stopSmart.lng, ele: 760 },
      { lat: (rejoinPt.lat + stopSmart.lat) / 2, lng: stopSmart.lng - 0.004, ele: 790 },
      { lat: rejoinPt.lat, lng: rejoinPt.lng, ele: rejoinPt.ele }
    ];
    const bypassedCut: CutterSplitCut = { pointIndex: 55, label: 'Old Bypassed Cut' };
    const upstreamCut: CutterSplitCut = { pointIndex: 15, label: 'Upstream Town' };
    const downstreamCut: CutterSplitCut = { pointIndex: 95, label: 'Downstream Town' };

    const smartRes = spliceRouteToStop({
      track,
      stop: stopSmart,
      mode: 'smart-rejoin',
      outboundPoints: smartOutbound,
      returnPoints: smartReturn,
      departIndex: smartWin.departIndex,
      rejoinIndex: smartWin.rejoinIndex,
      splitAtStop: true,
      existingSplitCuts: [upstreamCut, bypassedCut, downstreamCut],
      waypoints: []
    });
    assert(
      Boolean(smartRes) &&
        smartRes!.splitCuts.length === 3 &&
        smartRes!.splitCuts[0].pointIndex === 15 &&
        smartRes!.splitCuts[1].stopId === stopSmart.id &&
        smartRes!.splitCuts[1].pointIndex === smartRes!.stopPointIndex &&
        smartRes!.splitCuts[2].label === 'Downstream Town' &&
        !smartRes!.splitCuts.some((c) => c.label === 'Old Bypassed Cut') &&
        smartRes!.waypoints.some((w) => w.name === 'Gasthof Bergblick'),
      'spliceRouteToStop (smart-rejoin) replaces bypassed segment, drops bypassed cuts, splits at stop, shifts downstream cuts, and adds GPX waypoint'
    );

    // 12c. moveSplitCutToIndex magnetic snapping to nearby corridor stop & neighbor clamping
    const initialCuts: CutterSplitCut[] = [
      { pointIndex: 20, label: 'Cut 1' },
      { pointIndex: 85, label: 'Cut 2' }
    ];
    // Target near stops[0] (at pointIndex 30) should magnetically snap to Mittenwald
    const movedSnapped = moveSplitCutToIndex({
      splitCuts: initialCuts,
      cutIndex: 0,
      targetPointIndex: stops[0].nearestPointIndex + 1,
      trackPointCount: track.points.length,
      cumulativeKm: cumKm,
      corridorStops: stops,
      snapStopRadiusKm: 0.45
    });
    assert(
      movedSnapped.movedToIndex === stops[0].nearestPointIndex &&
        movedSnapped.snappedStopName === stops[0].name &&
        movedSnapped.splitCuts[0].pointIndex === stops[0].nearestPointIndex &&
        movedSnapped.splitCuts[0].label === stops[0].name,
      'moveSplitCutToIndex moves split marker and magnetically snaps to nearby Town/Hotel within 0.45 km'
    );

    // Attempting to drag cut 0 past cut 1 (index 85) must clamp strictly below cut 1 (never leap past to 95)
    const movedClamped = moveSplitCutToIndex({
      splitCuts: initialCuts,
      cutIndex: 0,
      targetPointIndex: 95,
      trackPointCount: track.points.length,
      cumulativeKm: cumKm
    });
    assert(
      movedClamped.movedToIndex < 85 &&
        movedClamped.splitCuts[0].pointIndex < 85 &&
        movedClamped.splitCuts[1].pointIndex === 85,
      `moveSplitCutToIndex clamps dragged cut 0 below neighbor cut 1 without crossover (got ${movedClamped.movedToIndex}, cut1=${movedClamped.splitCuts[1].pointIndex})`
    );

    // Pause-point suffix preservation: stationary duplicate points (< 2m) in suffix must not drift downstream split cut coords
    const pausedPoints = track.points.slice();
    // Insert 4 stationary traffic-light pause points at index 80 (before downstream cut at 99)
    pausedPoints.splice(80, 0, pausedPoints[80], pausedPoints[80], pausedPoints[80], pausedPoints[80]);
    const pausedTrack: GPXTrack = { ...track, points: pausedPoints };
    const downstreamPauseCutIdx = 99;
    const expectedDownstreamLat = pausedTrack.points[downstreamPauseCutIdx].lat;
    const pausedSmartRes = spliceRouteToStop({
      track: pausedTrack,
      stop: stopSmart,
      mode: 'smart-rejoin',
      outboundPoints: smartOutbound,
      returnPoints: smartReturn,
      departIndex: smartWin.departIndex,
      rejoinIndex: smartWin.rejoinIndex,
      splitAtStop: true,
      existingSplitCuts: [{ pointIndex: downstreamPauseCutIdx, label: 'Downstream Pause Town' }],
      waypoints: []
    });
    const shiftedDownstreamCut = pausedSmartRes?.splitCuts.find((c) => c.label === 'Downstream Pause Town');
    const actualDownstreamLat =
      shiftedDownstreamCut && pausedSmartRes
        ? pausedSmartRes.track.points[shiftedDownstreamCut.pointIndex]?.lat
        : NaN;
    assert(
      Boolean(shiftedDownstreamCut) && Math.abs(actualDownstreamLat - expectedDownstreamLat) < 1e-6,
      'spliceRouteToStop preserves exact downstream cut coordinates even when suffix contains <2m stationary pause points'
    );

    // 12d. computeLocalReshapeWindow returns bounded window centered around clicked point
    const reshapeWin = computeLocalReshapeWindow(track.points, cumKm, 60);
    assert(
      reshapeWin.startIndex < 60 &&
        reshapeWin.endIndex > 60 &&
        reshapeWin.startIndex >= 0 &&
        reshapeWin.endIndex < track.points.length,
      `computeLocalReshapeWindow frames a local reshape corridor around click index 60 (${reshapeWin.startIndex}..${reshapeWin.endIndex})`
    );

    // 12e. Map-first studio wiring guards
    const scrubberSrc = fs.readFileSync(
      path.join(rootDir, 'components/cutter/CutterElevationScrubber.tsx'),
      'utf8'
    );
    const floatingSrc = fs.readFileSync(
      path.join(rootDir, 'components/cutter/CutterMapFloatingTools.tsx'),
      'utf8'
    );
    const compareSrc = fs.readFileSync(
      path.join(rootDir, 'components/cutter/CutterProfileCompareStrip.tsx'),
      'utf8'
    );
    assert(
      cutterSrc.includes('CutterMapFloatingTools') &&
        cutterSrc.includes('CutterProfileCompareStrip') &&
        cutterSrc.includes('handleMoveSplitCut') &&
        cutterSrc.includes('onDragCutCommit={handleMoveSplitCut}') &&
        cutterSrc.includes('smart-rejoin') &&
        scrubberSrc.includes('onDragCutCommit') &&
        floatingSrc.includes('id="cutter-floating-map-tools"') &&
        compareSrc.includes('id="cutter-profile-compare-grid"'),
      'Map-first Route Cutter studio wires floating map controls, draggable map & profile split markers, 4-profile compare strip, and Smart Rejoin'
    );
  }

  console.log(`Route Cutter, Voice & ClimbPro Tests Completed: ${passed} Passed, ${failed} Failed.\n`);
  return failed === 0;
}
