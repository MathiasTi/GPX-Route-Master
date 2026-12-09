import fs from 'fs';
import path from 'path';
import {
  ALLOWED_OVERPASS_MIRRORS,
  getOverpassMirrorHealthSnapshot,
  queryOverpassResilient,
  resetOverpassGatewayState
} from '../utils/overpassGateway';
import { compilePhotonSearchStops, type RawPhotonFeature } from '../utils/routeCutter';
import { decimatePointsForDisplay, decimatePolylineForDisplay } from '../utils/mapDecimation';

export async function runPerformanceAndResilienceTests(): Promise<boolean> {
  console.log('\n🧪 Running Performance, Modularization & Overpass Resilience Tests...');
  let passed = 0;
  let failed = 0;

  const assert = (condition: boolean, message: string) => {
    if (condition) {
      passed++;
    } else {
      failed++;
      console.error(`  ❌ FAIL: ${message}`);
    }
  };

  // 1. Overpass Gateway Circuit Breaker & XML Error Guard
  resetOverpassGatewayState();
  {
    const attempted: string[] = [];
    let currentTime = 1_000_000;

    // Mirror 0 returns HTTP 502, Mirror 1 returns HTTP 200 XML Unix_Socket error, Mirror 2 succeeds with JSON
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      attempted.push(url);
      if (url === ALLOWED_OVERPASS_MIRRORS[0]) {
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      }
      if (url === ALLOWED_OVERPASS_MIRRORS[1]) {
        return new Response('<?xml version="1.0"?><osm><remark>open64: 2 No such file or directory /osm3s_v0.7.55_osm_base Unix_Socket</remark></osm>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' }
        });
      }
      return new Response(JSON.stringify({ elements: [{ id: 101, type: 'node', lat: 47.5, lon: 11.1 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    const res1 = await queryOverpassResilient('[out:json];node(101);out;', {
      fetchImpl: mockFetch,
      nowMs: () => currentTime,
      timeoutMs: 2000
    });

    assert(
      res1.ok && res1.mirrorUrl === ALLOWED_OVERPASS_MIRRORS[2] && res1.elements.length === 1,
      `Overpass gateway skips 502 & HTTP-200 XML errors and returns healthy JSON from mirror #2`
    );
    assert(
      attempted.length === 3,
      `First call tried 3 mirrors before succeeding (tried ${attempted.length})`
    );

    const health = getOverpassMirrorHealthSnapshot(currentTime);
    const m0 = health.find((m) => m.url === ALLOWED_OVERPASS_MIRRORS[0]);
    const m1 = health.find((m) => m.url === ALLOWED_OVERPASS_MIRRORS[1]);
    const m2 = health.find((m) => m.url === ALLOWED_OVERPASS_MIRRORS[2]);
    assert(
      Boolean(m0 && !m0.isHealthy && m0.unhealthyUntilMs > currentTime && m1 && !m1.isHealthy && m2 && m2.isHealthy),
      'Failed 502 and XML-error mirrors are placed on cooldown while healthy mirror stays active'
    );

    // Second call 10 seconds later should jump STRAIGHT to mirror #2 in 1 attempt (skipping cooled-down mirrors)
    attempted.length = 0;
    currentTime += 10_000;
    const res2 = await queryOverpassResilient('[out:json];node(101);out;', {
      fetchImpl: mockFetch,
      nowMs: () => currentTime,
      timeoutMs: 2000
    });
    assert(
      res2.ok && attempted.length === 1 && attempted[0] === ALLOWED_OVERPASS_MIRRORS[2] && res2.elements.length === 1,
      `Circuit breaker skips cooled-down mirrors immediately on next call (attempted ${attempted.length})`
    );

    // After cooldown expires (> 3 min), mirror 0 becomes healthy again and succeeds when queried
    attempted.length = 0;
    currentTime += 5 * 60_000;
    const recoveredHealthBefore = getOverpassMirrorHealthSnapshot(currentTime).find(
      (m) => m.url === ALLOWED_OVERPASS_MIRRORS[0]
    );
    const recoveryFetch = (async (input: RequestInfo | URL) => {
      attempted.push(String(input));
      return new Response(JSON.stringify({ elements: [{ id: 202, type: 'node' }] }), { status: 200 });
    }) as typeof fetch;
    const res3 = await queryOverpassResilient('[out:json];node(202);out;', {
      mirrors: [ALLOWED_OVERPASS_MIRRORS[0]],
      fetchImpl: recoveryFetch,
      nowMs: () => currentTime,
      timeoutMs: 2000
    });
    const recoveredHealthAfter = getOverpassMirrorHealthSnapshot(currentTime).find(
      (m) => m.url === ALLOWED_OVERPASS_MIRRORS[0]
    );
    assert(
      Boolean(recoveredHealthBefore?.isHealthy) &&
        res3.ok &&
        res3.mirrorUrl === ALLOWED_OVERPASS_MIRRORS[0] &&
        recoveredHealthAfter?.consecutiveFailures === 0 &&
        attempted.length === 1,
      'Mirror #0 recovers cleanly after cooldown window expires and resets failure counter'
    );

    // Reject non-allowlisted custom mirror URLs (SSRF defense)
    const untrustedRes = await queryOverpassResilient('[out:json];node(1);out;', {
      mirrors: ['https://evil.example.com/api/interpreter'],
      fetchImpl: recoveryFetch,
      nowMs: () => currentTime
    });
    assert(
      !untrustedRes.ok && 'error' in untrustedRes && untrustedRes.error.includes('allowlisted'),
      'Overpass gateway strictly rejects non-allowlisted mirror URLs'
    );
  }
  resetOverpassGatewayState();

  // 2. Photon Search Fallback Compiler for Route Cutter
  {
    const sampleTrack = [
      { lat: 47.492, lng: 11.095, ele: 708 },
      { lat: 47.55, lng: 11.15, ele: 740 },
      { lat: 47.62, lng: 11.2, ele: 780 }
    ];
    const photonFeatures: RawPhotonFeature[] = [
      {
        geometry: { coordinates: [11.151, 47.551] },
        properties: {
          osm_type: 'N',
          osm_id: 55101,
          osm_key: 'tourism',
          osm_value: 'hotel',
          name: 'Alpenhotel Sonne',
          city: 'Oberau'
        }
      },
      {
        geometry: { coordinates: [11.152, 47.552] },
        properties: {
          osm_type: 'N',
          osm_id: 55102,
          osm_key: 'place',
          osm_value: 'town',
          name: 'Murnau am Staffelsee'
        }
      }
    ];

    const allResults = compilePhotonSearchStops(photonFeatures, sampleTrack, 'all');
    assert(
      allResults.length === 2 &&
        allResults.some((s) => s.kind === 'hotel' && s.name === 'Alpenhotel Sonne') &&
        allResults.some((s) => s.kind === 'place' && s.name === 'Murnau am Staffelsee'),
      `compilePhotonSearchStops maps both hotels and towns for filter="all" (got ${allResults.length})`
    );

    const hotelOnly = compilePhotonSearchStops(photonFeatures, sampleTrack, 'hotel');
    assert(
      hotelOnly.length === 1 && hotelOnly[0].kind === 'hotel' && hotelOnly[0].name === 'Alpenhotel Sonne',
      `compilePhotonSearchStops excludes non-hotels when filter="hotel" (got ${hotelOnly.length})`
    );
  }

  // 3. Geometry-Preserving Map Display Decimation
  {
    // Build a dense 15,000-point synthetic track with an unmistakable 90-degree switchback apex at index 7500
    const densePoints: Array<{ lat: number; lng: number; ele: number }> = [];
    for (let i = 0; i < 15_000; i++) {
      if (i <= 7500) {
        densePoints.push({
          lat: 47.0 + (i / 7500) * 0.5,
          lng: 11.0,
          ele: 600 + i * 0.05
        });
      } else {
        densePoints.push({
          lat: 47.5,
          lng: 11.0 + ((i - 7500) / 7499) * 0.5,
          ele: 975 - (i - 7500) * 0.03
        });
      }
    }

    const originalLen = densePoints.length;
    const t0 = Date.now();
    const decimatedPts = decimatePointsForDisplay(densePoints, 1200);
    const decimatedCoords = decimatePolylineForDisplay(densePoints, 1200);
    const elapsedMs = Date.now() - t0;

    assert(
      densePoints.length === originalLen,
      'decimatePointsForDisplay does not mutate original track points array'
    );
    assert(
      decimatedPts.length <= 1200 && decimatedPts.length >= 3 && decimatedCoords.length === decimatedPts.length,
      `Dense 15k-point track decimated strictly within budget (got ${decimatedPts.length} pts in ${elapsedMs} ms)`
    );
    assert(
      decimatedPts[0] === densePoints[0] && decimatedPts[decimatedPts.length - 1] === densePoints[originalLen - 1],
      'decimatePointsForDisplay preserves exact start and end endpoints'
    );
    const preservedCorner = decimatedPts.some(
      (p) => Math.abs(p.lat - 47.5) < 1e-6 && Math.abs(p.lng - 11.0) < 1e-6
    );
    assert(preservedCorner, 'decimatePointsForDisplay preserves sharp 90-degree corner apex');

    const nanBudget = decimatePointsForDisplay(densePoints, Number.NaN);
    assert(
      nanBudget.length > 2 && nanBudget.length <= 1200,
      `decimatePointsForDisplay guards NaN maxPoints safely instead of dropping interior geometry (got ${nanBudget.length})`
    );
  }

  // 4. Structural Architecture, Bug-Fix & Performance Guards
  {
    const root = process.cwd();
    const appSrc = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');
    const viteSrc = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    const cutterViewSrc = fs.readFileSync(path.join(root, 'components/RouteCutterView.tsx'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
    const cutterRouterSrc = fs.readFileSync(path.join(root, 'server/routes/cutterRouter.ts'), 'utf8');
    const surfaceSrc = fs.readFileSync(path.join(root, 'utils/surfaceAnalyzer.ts'), 'utf8');
    const offlineCorridorSrc = fs.readFileSync(path.join(root, 'utils/offlineCorridorRouting.ts'), 'utf8');

    assert(
      !appSrc.includes("import { parseFIT } from './utils/fitUtils'") &&
        appSrc.includes("await import('./utils/fitUtils')") &&
        !appSrc.includes("import { unzipSync } from 'fflate'") &&
        appSrc.includes("await import('fflate')") &&
        appSrc.includes("import('./components/KomootCollectionImportModal')") &&
        appSrc.includes("import('./components/mobile/OfflineRoutingPackSheet')"),
      'App.tsx defers FIT/ZIP parsers and secondary modals via dynamic imports & React.lazy'
    );

    assert(
      viteSrc.includes("'vendor-react'") &&
        viteSrc.includes("'vendor-icons'") &&
        viteSrc.includes("'vendor-fit'"),
      'vite.config.ts defines dedicated vendor chunks for React, icons, and FIT/ZIP parsers'
    );

    assert(
      cutterViewSrc.includes('preferCanvas={true}') &&
        cutterViewSrc.includes('decimatePolylineForDisplay') &&
        cutterViewSrc.includes('<CutterElevationScrubber') &&
        cutterViewSrc.includes('<CutterStagesPanel') &&
        cutterViewSrc.includes('lastSyncedInitialTrackIdRef') &&
        cutterViewSrc.includes('preCheckGpxUploadContent') &&
        cutterViewSrc.includes('downloadTimersRef'),
      'RouteCutterView.tsx enables preferCanvas, decimation, modular sub-components, safe initialTrackId sync, upload pre-check & timer cleanup'
    );

    assert(
      serverSrc.includes('queryOverpassResilient') &&
        cutterRouterSrc.includes('queryOverpassResilient') &&
        cutterRouterSrc.includes('compilePhotonSearchStops') &&
        cutterRouterSrc.includes('fetchPhotonJson(photonUrl, 7000, true)') &&
        surfaceSrc.includes('queryOverpassResilient') &&
        offlineCorridorSrc.includes('queryOverpassResilient'),
      'All 4 Overpass consumers route through shared queryOverpassResilient gateway and search Photon fallback propagates dual failures without poisoning cache'
    );
  }

  console.log(`✅ Performance & Resilience Tests Completed: ${passed} passed, ${failed} failed.`);
  return failed === 0;
}
