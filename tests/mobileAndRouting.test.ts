import fs from 'node:fs';
import path from 'node:path';
import {
  DirectWaypointRouteEngine,
  addRouteWaypoint,
  buildGpxTrackFromPlannedRoute,
  closeRouteLoop,
  formatRouteDuration,
  formatRoutePacePerKm,
  haversineDistanceKm,
  moveRouteWaypoint,
  removeRouteWaypoint,
  reverseRouteWaypoints
} from '../utils/routePlanner';
import {
  buildValhallaRoutePayload,
  computeRouteElevationMetrics,
  decodePolyline6,
  mapValhallaManeuverType,
  validateValhallaRouteRequest
} from '../utils/valhallaRouting';
import {
  AUTO_REROUTE_COOLDOWN_MS,
  OFF_ROUTE_ENTER_METERS,
  OFF_ROUTE_EXIT_METERS,
  buildDirectBearingFallbackRoute,
  computeLiveDetourProgress,
  computeLiveTrackProgress,
  extractGeometricTurnCues,
  formatTurnDistance,
  isMobileRoutingViewport,
  resolveTrackRoutingProfile,
  resolveTrackTurnCues,
  selectRejoinTargetPoint,
  shouldTriggerAutoReroute
} from '../utils/liveNavigation';
import {
  compileOverpassToCorridorGraph,
  computeCorridorTileCoords,
  formatTileUrl,
  routeOnOfflineCorridorGraph,
  validateOfflineCorridorRequest
} from '../utils/offlineCorridorRouting';
import { resolveBottomSheetSnap } from '../utils/mobileSheet';
import type { GPXTrack } from '../types';

export function runMobileAndRoutingTests(): boolean {
  console.log('📱 Running Mobile UI, OSM Valhalla Routing & Live GPS Test Suite...\n');
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, name: string) {
    if (condition) {
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${name}`);
      failed++;
    }
  }

  // 1. Route Planner pure waypoint operations
  let wps = addRouteWaypoint([], 48.1351, 11.582); // Munich Marienplatz
  wps = addRouteWaypoint(wps, 48.1642, 11.6056); // Englischer Garten North (~3.7 km)
  wps = addRouteWaypoint(wps, 48.1755, 11.5518); // Olympiapark (~4.2 km)
  assert(wps.length === 3, 'addRouteWaypoint appends 3 valid waypoints');

  const moved = moveRouteWaypoint(wps, wps[1].id, 48.165, 11.606);
  assert(
    moved[1].lat === 48.165 && moved[1].lng === 11.606,
    'moveRouteWaypoint updates target waypoint coordinates cleanly'
  );

  const removed = removeRouteWaypoint(moved, moved[1].id);
  assert(removed.length === 2 && removed[1].id === wps[2].id, 'removeRouteWaypoint removes middle waypoint');

  const reversed = reverseRouteWaypoints(wps);
  assert(
    reversed[0].id === wps[2].id && reversed[2].id === wps[0].id,
    'reverseRouteWaypoints reverses waypoint order without mutating original'
  );

  const looped = closeRouteLoop(wps);
  assert(
    looped.length === 4 &&
      haversineDistanceKm(looped[0], looped[looped.length - 1]) < 0.001,
    'closeRouteLoop appends closing waypoint matching start'
  );
  const loopedAgain = closeRouteLoop(looped);
  assert(loopedAgain.length === 4, 'closeRouteLoop is idempotent when route is already closed');

  // 2. DirectWaypointRouteEngine cycling vs running profiles & densification
  const cyclingPreview = DirectWaypointRouteEngine.computeRoute(wps, 'cycling', {
    cyclingSpeedKmh: 25
  });
  const runningPreview = DirectWaypointRouteEngine.computeRoute(wps, 'running', {
    runningSpeedKmh: 10
  });
  const gravelPreview = DirectWaypointRouteEngine.computeRoute(wps, 'gravel');
  const mtbPreview = DirectWaypointRouteEngine.computeRoute(wps, 'mtb');

  assert(
    cyclingPreview.totalDistanceKm > 6 && cyclingPreview.totalDistanceKm < 10,
    `DirectWaypointRouteEngine calculates realistic Munich distance (${cyclingPreview.totalDistanceKm} km)`
  );
  assert(
    cyclingPreview.totalDistanceKm === runningPreview.totalDistanceKm &&
      gravelPreview.estimatedSpeedKmh === 20 &&
      mtbPreview.estimatedSpeedKmh === 16,
    'All 4 profiles share route distance and apply profile-specific speeds'
  );
  assert(
    runningPreview.estimatedDurationSec > cyclingPreview.estimatedDurationSec * 2,
    'Running profile estimates longer duration than cycling profile'
  );
  assert(
    runningPreview.pacePerKmFormatted === '6:00 /km',
    `formatRoutePacePerKm computes 6:00 /km for 10 km/h (got ${runningPreview.pacePerKmFormatted})`
  );
  assert(
    cyclingPreview.points.length > wps.length &&
      cyclingPreview.points[0].dist === 0 &&
      (cyclingPreview.points[cyclingPreview.points.length - 1].dist ?? 0) > 6000,
    'DirectWaypointRouteEngine densifies segments with monotonic cumulative meters'
  );
  assert(
    formatRoutePacePerKm(12) === '5:00 /km' && formatRouteDuration(3900) === '1h 05m',
    'Route pace & duration formatters format cleanly'
  );

  // 3. GPXTrack synthesis from planned route
  const cyclingTrack = buildGpxTrackFromPlannedRoute({
    waypoints: wps,
    profile: 'cycling',
    customName: 'Isar Feierabendrunde',
    language: 'de',
    options: { cyclingSpeedKmh: 26 }
  });
  assert(
    cyclingTrack !== null &&
      cyclingTrack.name === 'Isar Feierabendrunde' &&
      cyclingTrack.activityType === 'cycling' &&
      cyclingTrack.visible === true &&
      cyclingTrack.distance > 6 &&
      cyclingTrack.points.length > 10,
    'buildGpxTrackFromPlannedRoute builds valid cycling GPXTrack'
  );

  const runningTrack = buildGpxTrackFromPlannedRoute({
    waypoints: wps,
    profile: 'running',
    language: 'en'
  });
  assert(
    runningTrack !== null &&
      runningTrack.activityType === 'running' &&
      runningTrack.name.startsWith('Planned Run'),
    'buildGpxTrackFromPlannedRoute generates localized running fallback title'
  );

  assert(
    buildGpxTrackFromPlannedRoute({ waypoints: [wps[0]], profile: 'cycling' }) === null,
    'buildGpxTrackFromPlannedRoute returns null with fewer than 2 waypoints'
  );

  // 4. OSM Valhalla request validation, payload profiles, polyline6 & elevation math
  const validReq = validateValhallaRouteRequest({
    waypoints: [
      { lat: 48.1351, lng: 11.582 },
      { lat: 48.1642, lng: 11.6056 }
    ],
    profile: 'gravel',
    language: 'en-US'
  });
  assert(
    validReq.ok && validReq.data.profile === 'gravel' && validReq.data.language === 'en-US',
    'validateValhallaRouteRequest accepts valid waypoints, gravel profile, and language'
  );
  assert(
    !validateValhallaRouteRequest({ waypoints: [{ lat: 48.1, lng: 11.5 }], profile: 'road' }).ok,
    'validateValhallaRouteRequest rejects fewer than 2 waypoints'
  );
  assert(
    !validateValhallaRouteRequest({
      waypoints: Array.from({ length: 26 }, (_, i) => ({ lat: 48 + i * 0.001, lng: 11.5 })),
      profile: 'road'
    }).ok,
    'validateValhallaRouteRequest rejects more than 25 waypoints'
  );
  assert(
    !validateValhallaRouteRequest({
      waypoints: [
        { lat: 95, lng: 11.5 },
        { lat: 48.1, lng: 11.6 }
      ],
      profile: 'mtb'
    }).ok,
    'validateValhallaRouteRequest rejects out-of-bounds coordinates'
  );
  assert(
    !validateValhallaRouteRequest({
      waypoints: [
        { lat: 48.1, lng: 11.5 },
        { lat: 48.2, lng: 11.6 }
      ],
      profile: 'helicopter'
    }).ok,
    'validateValhallaRouteRequest rejects unsupported profiles'
  );

  const roadPayload = buildValhallaRoutePayload(wps, 'road', 'de-DE') as any;
  const gravelPayload = buildValhallaRoutePayload(wps, 'gravel', 'de-DE') as any;
  const mtbPayload = buildValhallaRoutePayload(wps, 'mtb', 'de-DE') as any;
  const runPayload = buildValhallaRoutePayload(wps, 'running', 'en-US') as any;
  assert(
    roadPayload.costing === 'bicycle' &&
      roadPayload.costing_options.bicycle.bicycle_type === 'Road' &&
      gravelPayload.costing_options.bicycle.bicycle_type === 'Cross' &&
      mtbPayload.costing_options.bicycle.bicycle_type === 'Mountain' &&
      runPayload.costing === 'pedestrian' &&
      roadPayload.locations[1].type === 'through',
    'buildValhallaRoutePayload maps Road, Gravel, MTB, and Running to exact Valhalla costings'
  );

  // Polyline6 roundtrip check (encode [48.135100, 11.582000] & [48.136100, 11.583000])
  const encodeSigned6 = (val: number) => {
    let v = val < 0 ? ~(val << 1) : val << 1;
    let out = '';
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
    return out;
  };
  const encodedSample =
    encodeSigned6(48135100) +
    encodeSigned6(11582000) +
    encodeSigned6(1000) +
    encodeSigned6(1000);
  const decodedSample = decodePolyline6(encodedSample);
  assert(
    decodedSample.length === 2 &&
      Math.abs(decodedSample[0].lat - 48.1351) < 1e-6 &&
      Math.abs(decodedSample[1].lng - 11.583) < 1e-6,
    'decodePolyline6 accurately decodes precision-6 Valhalla polylines'
  );
  assert(
    mapValhallaManeuverType(15) === 'left' &&
      mapValhallaManeuverType(10) === 'right' &&
      mapValhallaManeuverType(4) === 'arrive',
    'mapValhallaManeuverType maps Valhalla maneuver codes to semantic turn directions'
  );

  const eleMetrics = computeRouteElevationMetrics([
    { lat: 48.135, lng: 11.58, ele: 500 },
    { lat: 48.136, lng: 11.58, ele: 512 },
    { lat: 48.137, lng: 11.58, ele: 518 },
    { lat: 48.138, lng: 11.58, ele: 505 }
  ]);
  assert(
    eleMetrics.ascentM === 18 && eleMetrics.descentM === 13 && eleMetrics.maxSlope > 5,
    `computeRouteElevationMetrics computes realistic ascent (+${eleMetrics.ascentM}m), descent (-${eleMetrics.descentM}m), and slope`
  );

  // 5. Live GPS Follow-Track math, turn cues & off-route hysteresis
  const lTrackPoints = [
    { lat: 48.135, lng: 11.58, ele: 500 },
    { lat: 48.136, lng: 11.58, ele: 506 },
    { lat: 48.137, lng: 11.58, ele: 512 },
    { lat: 48.138, lng: 11.58, ele: 518 }, // 90 deg right turn here (North -> East)
    { lat: 48.138, lng: 11.582, ele: 525 },
    { lat: 48.138, lng: 11.584, ele: 532 }
  ];
  const syntheticTrack: GPXTrack = {
    id: 'test-live-track',
    name: 'Test L-Route',
    points: lTrackPoints,
    color: '#4f46e5',
    visible: true,
    distance: 0.63,
    ascent: 32,
    descent: 0,
    maxSlope: 6,
    activityType: 'cycling'
  };

  const geoCues = extractGeometricTurnCues(lTrackPoints, 'en');
  assert(
    geoCues.some((c) => c.direction === 'right') &&
      geoCues[geoCues.length - 1]?.direction === 'arrive',
    'extractGeometricTurnCues detects 90-degree right turn and finish arrival cue'
  );
  assert(
    resolveTrackTurnCues(syntheticTrack, 'en').length === geoCues.length &&
      formatTurnDistance(182) === '180 m' &&
      formatTurnDistance(1450) === '1.5 km',
    'resolveTrackTurnCues falls back to geometric cues and formatTurnDistance formats cleanly'
  );

  const onRouteProgress = computeLiveTrackProgress(
    { lat: 48.1355, lng: 11.58, accuracyM: 8, speedKmh: 22 },
    syntheticTrack,
    geoCues,
    { wasOffRoute: false }
  );
  assert(
    onRouteProgress !== null &&
      !onRouteProgress.isOffRoute &&
      onRouteProgress.distanceToTrackM < 5 &&
      onRouteProgress.distanceRemainingKm > 0.5 &&
      onRouteProgress.ascentRemainingM >= 20 &&
      onRouteProgress.nextTurn?.cue.direction === 'right',
    'computeLiveTrackProgress reports on-route remaining distance, ascent, and upcoming right turn'
  );

  const offRouteEnter = computeLiveTrackProgress(
    { lat: 48.1355, lng: 11.581, accuracyM: 10 }, // ~74m East of track (> 45m)
    syntheticTrack,
    geoCues,
    { wasOffRoute: false }
  );
  const offRouteHold = computeLiveTrackProgress(
    { lat: 48.1355, lng: 11.5805, accuracyM: 10 }, // ~37m East of track (between 30m and 45m)
    syntheticTrack,
    geoCues,
    { wasOffRoute: true }
  );
  const offRouteExit = computeLiveTrackProgress(
    { lat: 48.1355, lng: 11.5802, accuracyM: 10 }, // ~15m East of track (< 30m)
    syntheticTrack,
    geoCues,
    { wasOffRoute: true }
  );
  assert(
    OFF_ROUTE_ENTER_METERS === 45 &&
      OFF_ROUTE_EXIT_METERS === 30 &&
      Boolean(offRouteEnter?.isOffRoute) &&
      Boolean(offRouteHold?.isOffRoute) &&
      offRouteExit?.isOffRoute === false,
    'computeLiveTrackProgress enforces off-route enter (>45m) and exit (<30m) hysteresis'
  );

  // 6. Draggable Elevation Bottom Sheet snap math
  assert(
    resolveBottomSheetSnap({ currentSnap: 'standard', deltaY: 10, velocityY: 0.05 }) === 'standard',
    'Small jitter within deadzone preserves current bottom sheet snap'
  );
  assert(
    resolveBottomSheetSnap({ currentSnap: 'mini', deltaY: -80, velocityY: -0.2, viewportHeight: 800 }) ===
      'standard',
    'Upward drag from mini steps cleanly to standard'
  );
  assert(
    resolveBottomSheetSnap({ currentSnap: 'mini', deltaY: -70, velocityY: -0.8, viewportHeight: 800 }) ===
      'expanded',
    'Fast upward flick jumps directly to expanded'
  );
  assert(
    resolveBottomSheetSnap({ currentSnap: 'expanded', deltaY: 85, velocityY: 0.2, viewportHeight: 800 }) ===
      'standard',
    'Moderate downward drag from expanded steps down to standard'
  );
  assert(
    resolveBottomSheetSnap({ currentSnap: 'mini', deltaY: 75, velocityY: 0.25, viewportHeight: 800 }) ===
      'collapsed',
    'Downward drag from mini collapses the bottom sheet'
  );

  // 7. Structural & regression checks for Mobile UI, Valhalla Routing & Live Navigation
  const root = process.cwd();
  const bottomNavSrc = fs.readFileSync(path.join(root, 'components/mobile/MobileBottomNav.tsx'), 'utf8');
  assert(
    bottomNavSrc.includes('mobile-nav-tab-map') &&
      bottomNavSrc.includes('mobile-nav-tab-planned') &&
      bottomNavSrc.includes('mobile-nav-tab-activities') &&
      bottomNavSrc.includes('mobile-nav-tab-dashboard') &&
      bottomNavSrc.includes('mobile-nav-tab-fitness') &&
      bottomNavSrc.includes('min-h-[48px]') &&
      bottomNavSrc.includes('env(safe-area-inset-bottom'),
    'MobileBottomNav renders all 5 primary views with 48px touch targets and safe-area padding'
  );

  const appSrc = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');
  assert(
    appSrc.includes('<MobileBottomNav') &&
      !appSrc.includes('btn-mobile-nav-switcher') &&
      appSrc.includes('onMobileSheetDragOffset') &&
      appSrc.includes('onSavePlannedRoute={handleSavePlannedRoute}') &&
      appSrc.includes('isLiveNavActive={isLiveNavActive}'),
    'App.tsx wires persistent MobileBottomNav, draggable elevation sheet, Tap-to-Route, and Live GPS Nav'
  );

  const elevationSrc = fs.readFileSync(path.join(root, 'components/ElevationProfile.tsx'), 'utf8');
  assert(
    elevationSrc.includes('id="mobile-elevation-drag-handle"') &&
      elevationSrc.includes('touch-none') &&
      elevationSrc.includes('resolveBottomSheetSnap'),
    'ElevationProfile.tsx provides touch-none pointer-draggable bottom sheet grab handle'
  );

  const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const routingRouterSrc = fs.readFileSync(path.join(root, 'server/routes/routingCacheRouter.ts'), 'utf8');
  assert(
    serverSrc.includes('createRoutingCacheRouter') &&
      routingRouterSrc.includes('router.post("/routing/valhalla"') &&
      routingRouterSrc.includes('validateValhallaRouteRequest') &&
      routingRouterSrc.includes('fetchValhallaSnappedRoute'),
    'server.ts mounts routingCacheRouter exposing validated POST /api/routing/valhalla proxy route'
  );

  const dockSrc = fs.readFileSync(path.join(root, 'components/RoutePlannerDock.tsx'), 'utf8');
  assert(
    dockSrc.includes('btn-route-snap-toggle') &&
      dockSrc.includes("id: 'road'") &&
      dockSrc.includes("id: 'gravel'") &&
      dockSrc.includes("id: 'mtb'") &&
      dockSrc.includes("id: 'running'"),
    'RoutePlannerDock renders 4 sport profiles and Road Snap vs Direct toggle'
  );

  const mapSrc = fs.readFileSync(path.join(root, 'components/Map.tsx'), 'utf8');
  assert(
    mapSrc.includes('RoutePlannerClickBridge') &&
      mapSrc.includes('<RoutePlannerDock') &&
      mapSrc.includes('id="btn-map-route-planner"') &&
      mapSrc.includes('/api/routing/valhalla') &&
      mapSrc.includes('<LiveNavigationHUD') &&
      mapSrc.includes('watchPosition') &&
      mapSrc.includes('wakeLock'),
    'Map.tsx integrates Valhalla road snapping, Live GPS watchPosition, Wake Lock, and LiveNavigationHUD'
  );

  const hudSrc = fs.readFileSync(path.join(root, 'components/mobile/LiveNavigationHUD.tsx'), 'utf8');
  assert(
    hudSrc.includes('live-nav-top-banner') &&
      hudSrc.includes('live-nav-off-route-banner') &&
      hudSrc.includes('btn-live-nav-autocenter') &&
      hudSrc.includes('btn-live-nav-stop') &&
      !hudSrc.includes('dangerouslySetInnerHTML'),
    'LiveNavigationHUD renders turn cues, off-route alert, auto-center, and stop controls safely without raw HTML injection'
  );

  const thumbBarSrc = fs.readFileSync(path.join(root, 'components/mobile/MobileThumbBar.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.join(root, 'components/Sidebar.tsx'), 'utf8');
  assert(
    appSrc.includes('mobileSheetContainerRef') &&
      appSrc.includes('translate3d(0,') &&
      !appSrc.includes('setMobileSheetDragOffset'),
    'App.tsx drives mobile bottom-sheet drag via direct GPU translate3d ref without triggering React re-renders'
  );
  assert(
    mapSrc.includes('React.memo(Map)') &&
      elevationSrc.includes('React.memo(ElevationProfile)') &&
      sidebarSrc.includes('React.memo(Sidebar)') &&
      !mapSrc.includes('animate-ping'),
    'Heavy map/elevation/sidebar views are memoized and map start marker avoids infinite animate-ping GPU burn'
  );
  assert(
    !bottomNavSrc.includes('backdrop-blur-xl') &&
      !thumbBarSrc.includes('backdrop-blur-xl') &&
      !sidebarSrc.includes('backdrop-blur-sm'),
    'Mobile navigation bars and sidebar scrim avoid heavy GPU backdrop-blur readbacks'
  );

  const cssSrc = fs.readFileSync(path.join(root, 'index.css'), 'utf8');
  assert(
    cssSrc.includes('.map-overlay-layer') &&
      cssSrc.includes('will-change: transform, opacity') &&
      cssSrc.includes('translate3d(0, 0, 0)') &&
      cssSrc.includes('.map-gpu-host.map-interacting') &&
      mapSrc.includes('MapInteractionCompositorBridge') &&
      mapSrc.includes('map-gpu-host') &&
      mapSrc.includes('map-overlay-layer') &&
      dockSrc.includes('map-overlay-layer') &&
      hudSrc.includes('map-overlay-layer'),
    'Map overlays use CSS will-change, GPU translate3d transforms, and non-blocking interaction compositing'
  );

  // 8. Strictly Mobile-Only GPS Routing, Auto-Profile Matching & Auto-Rerouting Logic
  assert(
    isMobileRoutingViewport(390, true) === true &&
      isMobileRoutingViewport(768, false) === true &&
      isMobileRoutingViewport(1180, true) === true &&
      isMobileRoutingViewport(1024, false) === false &&
      isMobileRoutingViewport(1440, false) === false,
    'isMobileRoutingViewport enables mobile/touch viewports and blocks desktop viewports (>= 1024px fine pointer)'
  );

  const runTrack: GPXTrack = {
    id: 't-run',
    name: 'Morgenlauf im Park',
    points: [
      { lat: 48.135, lng: 11.58, ele: 520 },
      { lat: 48.138, lng: 11.58, ele: 522 }
    ],
    color: '#10b981',
    distance: 0.33,
    ascent: 2,
    descent: 0,
    maxSlope: 1,
    visible: true,
    activityType: 'running'
  };
  const gravelTrack: GPXTrack = {
    ...runTrack,
    id: 't-gravel',
    name: 'Isar Gravel Tour',
    activityType: 'cycling'
  };
  const mtbSurfaceTrack: GPXTrack = {
    ...runTrack,
    id: 't-mtb',
    name: 'Hausrunde',
    activityType: 'cycling',
    surfaceStats: [
      { type: 'Singletrail', distance: 6.2 },
      { type: 'Asphalt', distance: 3.8 }
    ]
  };
  const roadTrack: GPXTrack = {
    ...runTrack,
    id: 't-road',
    name: 'Starnberger See Runde',
    activityType: 'cycling',
    surfaceStats: [{ type: 'Asphalt', distance: 45 }]
  };

  assert(
    resolveTrackRoutingProfile(runTrack) === 'running' &&
      resolveTrackRoutingProfile(gravelTrack) === 'gravel' &&
      resolveTrackRoutingProfile(mtbSurfaceTrack) === 'mtb' &&
      resolveTrackRoutingProfile(roadTrack) === 'road',
    'resolveTrackRoutingProfile auto-matches Running, Gravel, MTB (by surfaceStats), and Road'
  );

  const straightLongTrack: GPXTrack = {
    ...roadTrack,
    id: 't-rejoin',
    points: Array.from({ length: 12 }, (_, idx) => ({
      lat: 48.13 + idx * 0.0008, // ~89m per point
      lng: 11.58,
      ele: 520
    }))
  };
  const rejoinTarget = selectRejoinTargetPoint(straightLongTrack, 2, 0.178, 220);
  assert(
    rejoinTarget.index > 2 && rejoinTarget.index < straightLongTrack.points.length && rejoinTarget.distFromStartKm >= 0.35,
    'selectRejoinTargetPoint picks a forward lookahead rejoin point along the remaining track'
  );
  const clampedRejoin = selectRejoinTargetPoint(straightLongTrack, 10, 0.95, 300);
  assert(
    clampedRejoin.index === straightLongTrack.points.length - 1,
    'selectRejoinTargetPoint clamps cleanly to finish near end of track'
  );

  const nowMs = 1_700_000_000_000;
  assert(
    shouldTriggerAutoReroute({
      isOffRoute: true,
      autoRerouteEnabled: true,
      isCalculating: false,
      nowMs,
      lastAttemptMs: 0,
      currentFix: { lat: 48.135, lng: 11.585 },
      lastAttemptFix: null,
      activeDetour: null,
      detourProgress: null
    }) === true,
    'shouldTriggerAutoReroute triggers immediately on first off-route excursion'
  );
  assert(
    shouldTriggerAutoReroute({
      isOffRoute: true,
      autoRerouteEnabled: true,
      isCalculating: false,
      nowMs: nowMs + 5000,
      lastAttemptMs: nowMs,
      currentFix: { lat: 48.136, lng: 11.585 },
      lastAttemptFix: { lat: 48.135, lng: 11.585 },
      activeDetour: null,
      detourProgress: null
    }) === false,
    'shouldTriggerAutoReroute respects 15s cooldown window'
  );
  assert(
    shouldTriggerAutoReroute({
      isOffRoute: true,
      autoRerouteEnabled: true,
      isCalculating: false,
      nowMs: nowMs + AUTO_REROUTE_COOLDOWN_MS + 1000,
      lastAttemptMs: nowMs,
      currentFix: { lat: 48.13505, lng: 11.585 }, // ~5.5m moved (< 35m guard)
      lastAttemptFix: { lat: 48.135, lng: 11.585 },
      activeDetour: null,
      detourProgress: null
    }) === false,
    'shouldTriggerAutoReroute blocks re-trigger when stationary (< 35m movement)'
  );

  const directFallback = buildDirectBearingFallbackRoute(
    { lat: 48.13, lng: 11.58 },
    { lat: 48.133, lng: 11.583 },
    0,
    'approach-start',
    'gravel',
    'de'
  );
  const directProgress = computeLiveDetourProgress(
    { lat: 48.1315, lng: 11.5815, accuracyM: 8 },
    directFallback
  );
  assert(
    directFallback.source === 'direct-fallback' &&
      directFallback.maneuvers.length >= 2 &&
      directProgress !== null &&
      directProgress.distanceRemainingM > 150 &&
      directProgress.isOffDetour === false,
    'buildDirectBearingFallbackRoute and computeLiveDetourProgress compute remaining distance & bearing'
  );

  // 9. Downloadable Offline Corridor Graph Compiler, Client-Side A* Router & Tile Calculator
  assert(
    validateOfflineCorridorRequest({
      points: [
        { lat: 48.135, lng: 11.58 },
        { lat: 48.145, lng: 11.59 }
      ],
      bufferMeters: 1500
    }).ok === true &&
      validateOfflineCorridorRequest({ points: [{ lat: 48.135, lng: 11.58 }], bufferMeters: 1500 }).ok === false &&
      validateOfflineCorridorRequest({
        points: [
          { lat: 48.135, lng: 11.58 },
          { lat: 48.145, lng: 11.59 }
        ],
        bufferMeters: 9000
      }).ok === false,
    'validateOfflineCorridorRequest validates point bounds and corridor buffer range (500–3000 m)'
  );

  // Synthetic OSM street & trail network for deterministic offline A* testing:
  // A(48.130, 11.580) -> B(48.130, 11.583) [Paved Road] -> C(48.133, 11.583) [Paved Road]
  // A(48.130, 11.580) -> C(48.133, 11.583) [Direct Unpaved Singletrail]
  // C(48.133, 11.583) -> D(48.133, 11.586) [One-way street forward only: C->D]
  const syntheticGraph = compileOverpassToCorridorGraph(
    [
      {
        type: 'way',
        id: 101,
        tags: { highway: 'residential', surface: 'asphalt', name: 'Hauptstraße' },
        geometry: [
          { lat: 48.13, lon: 11.58 },
          { lat: 48.13, lon: 11.583 }
        ]
      },
      {
        type: 'way',
        id: 102,
        tags: { highway: 'residential', surface: 'asphalt', name: 'Bergstraße' },
        geometry: [
          { lat: 48.13, lon: 11.583 },
          { lat: 48.133, lon: 11.583 }
        ]
      },
      {
        type: 'way',
        id: 103,
        tags: { highway: 'path', surface: 'dirt', name: 'Waldtrail' },
        geometry: [
          { lat: 48.13, lon: 11.58 },
          { lat: 48.133, lon: 11.583 }
        ]
      },
      {
        type: 'way',
        id: 104,
        tags: { highway: 'residential', surface: 'asphalt', oneway: 'yes', name: 'Einbahnweg' },
        geometry: [
          { lat: 48.133, lon: 11.583 },
          { lat: 48.133, lon: 11.586 }
        ]
      }
    ],
    1500
  );

  const roadOfflineSol = routeOnOfflineCorridorGraph(
    syntheticGraph,
    { lat: 48.13, lng: 11.58 },
    { lat: 48.133, lng: 11.583 },
    'road',
    'de-DE'
  );
  const mtbOfflineSol = routeOnOfflineCorridorGraph(
    syntheticGraph,
    { lat: 48.13, lng: 11.58 },
    { lat: 48.133, lng: 11.583 },
    'mtb',
    'de-DE'
  );
  const roadCounterOneWay = routeOnOfflineCorridorGraph(
    syntheticGraph,
    { lat: 48.133, lng: 11.586 },
    { lat: 48.133, lng: 11.583 },
    'road',
    'de-DE'
  );
  const runCounterOneWay = routeOnOfflineCorridorGraph(
    syntheticGraph,
    { lat: 48.133, lng: 11.586 },
    { lat: 48.133, lng: 11.583 },
    'running',
    'de-DE'
  );
  const outsideCorridorSol = routeOnOfflineCorridorGraph(
    syntheticGraph,
    { lat: 49.0, lng: 12.0 },
    { lat: 48.133, lng: 11.583 },
    'road',
    'de-DE'
  );

  assert(
    syntheticGraph.stats.nodeCount === 4 &&
      syntheticGraph.stats.edgeCount === 4 &&
      roadOfflineSol !== null &&
      roadOfflineSol.points.length === 3 &&
      roadOfflineSol.maneuvers.some((m) => m.streetName === 'Bergstraße'),
    'Offline A* Road profile stays on paved streets (A->B->C) and emits street-named turn cues'
  );
  assert(
    mtbOfflineSol !== null &&
      mtbOfflineSol.points.length === 2 &&
      mtbOfflineSol.totalDistanceKm < (roadOfflineSol?.totalDistanceKm ?? 99),
    'Offline A* MTB profile prefers direct dirt singletrail shortcut (A->C)'
  );
  assert(
    roadCounterOneWay === null && runCounterOneWay !== null && outsideCorridorSol === null,
    'Offline A* enforces vehicular one-ways for cycling, allows counterflow for running, and rejects out-of-corridor origins'
  );

  const corridorTiles = computeCorridorTileCoords(
    [
      { lat: 48.13, lng: 11.58 },
      { lat: 48.15, lng: 11.6 }
    ],
    [12, 13, 14, 15],
    1500,
    40
  );
  const sampleTileUrl = formatTileUrl('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', 14, 8719, 5690);
  assert(
    corridorTiles.tiles.length > 0 &&
      corridorTiles.tiles.length <= 40 &&
      corridorTiles.truncated === true &&
      sampleTileUrl === 'https://a.tile.openstreetmap.org/14/8719/5690.png',
    'computeCorridorTileCoords deduplicates, enforces tile cap, and formatTileUrl matches Leaflet subdomain selection'
  );

  // Structural checks for strictly mobile-only GPS routing & offline pack UI
  const offlineSheetSrc = fs.readFileSync(
    path.join(root, 'components/mobile/OfflineRoutingPackSheet.tsx'),
    'utf8'
  );
  assert(
    !mapSrc.includes('id="btn-map-live-nav"') &&
      mapSrc.includes('useIsMobileRoutingDevice') &&
      mapSrc.includes('effectiveLiveNavActive') &&
      mapSrc.includes('routeOnOfflineCorridorGraph') &&
      mapSrc.includes('hasJoinedTrackRef') &&
      routingRouterSrc.includes('router.post("/routing/offline-corridor"') &&
      appSrc.includes('useIsMobileRoutingDevice') &&
      appSrc.includes('<OfflineRoutingPackSheet') &&
      hudSrc.includes('btn-live-nav-route-start') &&
      hudSrc.includes('btn-live-nav-route-nearest') &&
      hudSrc.includes('btn-live-nav-auto-reroute') &&
      hudSrc.includes('btn-live-nav-offline-pack') &&
      offlineSheetSrc.includes("apiFetch(getApiUrl('/api/routing/offline-corridor')") &&
      !offlineSheetSrc.includes('lg:hidden') &&
      offlineSheetSrc.includes('prefetchCorridorMapTiles'),
    'Live GPS routing and Offline Routing Packs are strictly mobile-only, auth-aware, and wired end-to-end'
  );

  // 10. Regression tests for deep bug audit fixes
  assert(
    validateOfflineCorridorRequest({
      points: [
        { lat: null, lng: '' },
        { lat: 48.145, lng: 11.59 }
      ],
      bufferMeters: 1500
    }).ok === false &&
      validateOfflineCorridorRequest({
        points: [
          { lat: true, lng: false },
          { lat: 48.145, lng: 11.59 }
        ],
        bufferMeters: 1500
      }).ok === false,
    'validateOfflineCorridorRequest rejects null/empty/boolean coordinates instead of coercing to Null Island (0,0)'
  );

  const restrictedGraph = compileOverpassToCorridorGraph(
    [
      {
        type: 'way',
        id: 201,
        tags: { highway: 'service', access: 'no', name: 'Sperrzone' },
        geometry: [
          { lat: 48.14, lon: 11.58 },
          { lat: 48.143, lon: 11.58 }
        ]
      },
      {
        type: 'way',
        id: 202,
        tags: { highway: 'service', access: 'no', bicycle: 'yes', name: 'Rad-Durchfahrt' },
        geometry: [
          { lat: 48.14, lon: 11.61 },
          { lat: 48.143, lon: 11.61 }
        ]
      }
    ],
    1500
  );
  assert(
    restrictedGraph.stats.edgeCount === 1 &&
      routeOnOfflineCorridorGraph(
        restrictedGraph,
        { lat: 48.14, lng: 11.58 },
        { lat: 48.143, lng: 11.58 },
        'road',
        'de-DE'
      ) === null &&
      routeOnOfflineCorridorGraph(
        restrictedGraph,
        { lat: 48.14, lng: 11.61 },
        { lat: 48.143, lng: 11.61 },
        'running',
        'de-DE'
      ) === null &&
      routeOnOfflineCorridorGraph(
        restrictedGraph,
        { lat: 48.14, lng: 11.61 },
        { lat: 48.143, lng: 11.61 },
        'road',
        'de-DE'
      ) !== null,
    'Offline A* blocks access=no ways for cycling & running unless explicitly overridden (e.g. bicycle=yes)'
  );

  const radMarathonTrack: GPXTrack = {
    ...roadTrack,
    id: 't-rad-marathon',
    name: 'Ötztaler Rad-Marathon',
    activityType: 'cycling'
  };
  assert(
    resolveTrackRoutingProfile(radMarathonTrack) === 'road',
    'resolveTrackRoutingProfile keeps explicit cycling Rad-Marathon tracks on road profile (not running)'
  );

  assert(
    shouldTriggerAutoReroute({
      isOffRoute: true,
      autoRerouteEnabled: true,
      isCalculating: false,
      nowMs,
      lastAttemptMs: 0,
      currentFix: { lat: 48.135, lng: 11.585 },
      lastAttemptFix: null,
      activeDetour: null,
      detourProgress: null,
      hasJoinedTrack: false
    }) === false &&
      shouldTriggerAutoReroute({
        isOffRoute: true,
        autoRerouteEnabled: true,
        isCalculating: false,
        nowMs,
        lastAttemptMs: 0,
        currentFix: { lat: 48.135, lng: 11.585 },
        lastAttemptFix: null,
        activeDetour: null,
        detourProgress: null,
        hasJoinedTrack: true
      }) === true &&
      shouldTriggerAutoReroute({
        isOffRoute: true,
        autoRerouteEnabled: true,
        isCalculating: false,
        nowMs,
        lastAttemptMs: 0,
        currentFix: { lat: 48.135, lng: 11.585 },
        lastAttemptFix: null,
        activeDetour: directFallback,
        detourProgress: {
          distanceOffDetourM: 75,
          distanceRemainingM: 400,
          isOffDetour: true,
          nextTurn: null
        },
        hasJoinedTrack: false
      }) === true,
    'shouldTriggerAutoReroute waits for track join before hijacking approach buttons, while still rerouting off active detours'
  );

  console.log(`\n📊 Mobile UI, Routing & Live GPS Results: ${passed} passed, ${failed} failed\n`);
  return failed === 0;
}

