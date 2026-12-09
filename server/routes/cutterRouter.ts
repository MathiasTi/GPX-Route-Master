import express from "express";
import {
  validateCorridorStopsRequest,
  buildOverpassCorridorStopsQuery,
  compileOverpassStopsForTrack,
  validateStopSearchRequest,
  computeRouteViewbox,
  compileNominatimStopsForTrack,
  compileNominatimHotelFallbackForTrack,
  sampleRouteAnchorPoints,
  compileFallbackCorridorStops,
  compilePhotonSearchStops,
  type RouteCorridorStop,
  type RawOverpassStopElement,
  type RawNominatimPlace,
  type RawPhotonFeature
} from "../../utils/routeCutter.js";
import { queryOverpassResilient } from "../../utils/overpassGateway.js";

const ALLOWED_PHOTON_API_URL = "https://photon.komoot.io/api/";
const ALLOWED_PHOTON_REVERSE_URL = "https://photon.komoot.io/reverse";
const ALLOWED_NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";

/**
 * Modular Express router for Route Cutter Towns & Hotels discovery and live search.
 * Uses the shared circuit-breaker Overpass gateway with automatic OpenStreetMap Photon + Nominatim fallback.
 * Mounted behind session authentication and rate-limiting middleware in server.ts.
 */
export function createCutterRouter(): express.Router {
  const router = express.Router();

  // Bounded in-memory LRU cache (6h TTL for Overpass, 30m TTL for OSM fallback, max 60 routes)
  const corridorStopsCache = new Map<
    string,
    { expiresAt: number; stops: RouteCorridorStop[]; source: "overpass" | "osm-fallback" }
  >();
  const CORRIDOR_STOPS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const CORRIDOR_STOPS_FALLBACK_TTL_MS = 30 * 60 * 1000;
  const CORRIDOR_STOPS_CACHE_MAX_ENTRIES = 60;

  // Bounded LRU cache for live Hotel & Place search along a GPX route (30 min TTL, max 100 entries)
  const stopSearchCache = new Map<string, { expiresAt: number; stops: RouteCorridorStop[] }>();
  const STOP_SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;
  const STOP_SEARCH_CACHE_MAX_ENTRIES = 100;

  async function fetchPhotonJson(
    url: URL,
    timeoutMs = 7000,
    throwOnError = false
  ): Promise<RawPhotonFeature[]> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const upstream = await fetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "GPX-Route-Master/1.0 (Route Cutter Stops)",
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!upstream.ok) {
        if (throwOnError) {
          throw new Error(`Photon status ${upstream.status}`);
        }
        return [];
      }
      const json = (await upstream.json()) as { features?: RawPhotonFeature[] };
      return Array.isArray(json?.features) ? json.features : [];
    } catch (err) {
      clearTimeout(timeoutId);
      if (throwOnError) {
        throw err;
      }
      return [];
    }
  }

  async function queryNominatimSearch(
    searchText: string,
    viewboxParam: string,
    limit = 16,
    bounded = false
  ): Promise<RawNominatimPlace[]> {
    const url = new URL(ALLOWED_NOMINATIM_SEARCH_URL);
    url.searchParams.set("q", searchText);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("viewbox", viewboxParam);
    url.searchParams.set("bounded", bounded ? "1" : "0");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    try {
      const upstream = await fetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Accept-Language": "de,en;q=0.8",
          "User-Agent": "GPX-Route-Master/1.0 (Route Cutter Stop Search)",
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!upstream.ok) {
        throw new Error(`Nominatim status ${upstream.status}`);
      }
      const json = (await upstream.json()) as RawNominatimPlace[];
      return Array.isArray(json) ? json : [];
    } catch (err) {
      clearTimeout(timeoutId);
      throw err;
    }
  }

  async function fetchFallbackCorridorStops(
    points: readonly { lat: number; lng: number }[],
    bufferMeters: number
  ): Promise<RouteCorridorStop[] | null> {
    const anchors = sampleRouteAnchorPoints(points, 6);
    if (anchors.length === 0) return null;

    const reversePromises = anchors.map(async (anchor) => {
      const url = new URL(ALLOWED_PHOTON_REVERSE_URL);
      url.searchParams.set("lat", anchor.lat.toFixed(5));
      url.searchParams.set("lon", anchor.lng.toFixed(5));
      url.searchParams.set("limit", "2");
      url.searchParams.set("lang", "de");
      const features = await fetchPhotonJson(url, 6500);
      return {
        anchorLat: anchor.lat,
        anchorLng: anchor.lng,
        features,
      };
    });

    const hotelAnchorIndices =
      anchors.length <= 3
        ? anchors.map((_, idx) => idx)
        : [0, Math.floor(anchors.length / 2), anchors.length - 1];
    const photonHotelPromises = hotelAnchorIndices.map(async (idx) => {
      const anchor = anchors[idx];
      const url = new URL(ALLOWED_PHOTON_API_URL);
      url.searchParams.set("q", "hotel");
      url.searchParams.set("lat", anchor.lat.toFixed(5));
      url.searchParams.set("lon", anchor.lng.toFixed(5));
      url.searchParams.set("limit", "15");
      url.searchParams.set("lang", "de");
      url.searchParams.append("osm_tag", "tourism:hotel");
      url.searchParams.append("osm_tag", "tourism:guest_house");
      url.searchParams.append("osm_tag", "tourism:hostel");
      url.searchParams.append("osm_tag", "tourism:alpine_hut");
      url.searchParams.append("osm_tag", "tourism:camp_site");
      return fetchPhotonJson(url, 7000);
    });

    const { viewboxParam } = computeRouteViewbox(points, 0.08);
    const nominatimHotelPromise = queryNominatimSearch("hotel", viewboxParam, 25, true).catch(
      () => [] as RawNominatimPlace[]
    );

    const [reverseAnchors, photonHotelLists, nominatimHotels] = await Promise.all([
      Promise.all(reversePromises),
      Promise.all(photonHotelPromises),
      nominatimHotelPromise,
    ]);

    const hotelFeatures = photonHotelLists.flat();
    const hadAnyUpstreamData =
      reverseAnchors.some((a) => a.features.length > 0) ||
      hotelFeatures.length > 0 ||
      nominatimHotels.length > 0;

    if (!hadAnyUpstreamData) return null;

    return compileFallbackCorridorStops({
      reverseAnchors,
      hotelFeatures,
      nominatimHotels,
      trackPoints: points,
      maxOffTrackMeters: Math.max(bufferMeters + 1400, 3000),
    });
  }

  // Discovers real OpenStreetMap Towns/Villages & Hotels/Accommodations along a GPX route corridor
  router.post("/cutter/stops", async (req, res) => {
    const validated = validateCorridorStopsRequest(req.body);
    if (validated.ok === false) {
      return res.status(400).json({
        success: false,
        error: validated.error,
      });
    }

    const { points, bufferMeters } = validated.data;
    const cacheKey = `${bufferMeters}|${points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(";")}`;
    const now = Date.now();
    const cached = corridorStopsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      corridorStopsCache.delete(cacheKey);
      corridorStopsCache.set(cacheKey, cached);
      return res.json({
        success: true,
        cached: true,
        source: cached.source,
        stops: cached.stops,
      });
    }
    if (cached) {
      corridorStopsCache.delete(cacheKey);
    }

    const query = buildOverpassCorridorStopsQuery(points, bufferMeters);
    const overpassRes = await queryOverpassResilient<RawOverpassStopElement>(query, {
      timeoutMs: 9000,
      userAgent: "GPX-Route-Master/1.0 (Route Cutter Stops)",
    });

    if (overpassRes.ok) {
      const stops = compileOverpassStopsForTrack(
        overpassRes.elements,
        points,
        Math.max(bufferMeters + 1200, 2600)
      );
      if (corridorStopsCache.size >= CORRIDOR_STOPS_CACHE_MAX_ENTRIES) {
        const oldestKey = corridorStopsCache.keys().next().value;
        if (oldestKey !== undefined) corridorStopsCache.delete(oldestKey);
      }
      corridorStopsCache.set(cacheKey, {
        expiresAt: now + CORRIDOR_STOPS_CACHE_TTL_MS,
        source: "overpass",
        stops,
      });
      return res.json({
        success: true,
        cached: false,
        source: "overpass",
        stops,
      });
    }

    // Automatic resilient fallback via OpenStreetMap Photon + Nominatim when Overpass mirrors are overloaded
    try {
      const fallbackStops = await fetchFallbackCorridorStops(points, bufferMeters);
      if (fallbackStops !== null) {
        if (corridorStopsCache.size >= CORRIDOR_STOPS_CACHE_MAX_ENTRIES) {
          const oldestKey = corridorStopsCache.keys().next().value;
          if (oldestKey !== undefined) corridorStopsCache.delete(oldestKey);
        }
        corridorStopsCache.set(cacheKey, {
          expiresAt: now + CORRIDOR_STOPS_FALLBACK_TTL_MS,
          source: "osm-fallback",
          stops: fallbackStops,
        });
        return res.json({
          success: true,
          cached: false,
          source: "osm-fallback",
          stops: fallbackStops,
        });
      }
    } catch (fallbackErr) {
      console.warn("[Route Cutter Stops API] OSM Photon/Nominatim fallback failed:", fallbackErr);
    }

    console.warn(
      "[Route Cutter Stops API] All Overpass mirrors and OSM fallback failed:",
      "error" in overpassRes ? overpassRes.error : "Overpass failed"
    );
    return res.status(502).json({
      success: false,
      error: "Orte und Hotels konnten derzeit nicht von OpenStreetMap geladen werden. Bitte später erneut versuchen.",
    });
  });

  // Live search for specific Hotels, Accommodations, or Towns/Places near a GPX route for split points
  router.post("/cutter/stops/search", async (req, res) => {
    const validated = validateStopSearchRequest(req.body);
    if (validated.ok === false) {
      return res.status(400).json({
        success: false,
        error: validated.error,
      });
    }

    const { query, kind, points } = validated.data;
    const { viewboxParam } = computeRouteViewbox(points, 0.35);
    const cacheKey = `${kind}|${query.toLowerCase()}|${viewboxParam}`;
    const now = Date.now();
    const cached = stopSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      stopSearchCache.delete(cacheKey);
      stopSearchCache.set(cacheKey, cached);
      return res.json({
        success: true,
        cached: true,
        stops: cached.stops,
      });
    }
    if (cached) {
      stopSearchCache.delete(cacheKey);
    }

    const hasHotelKeyword =
      /\b(hotel|pension|gasthof|gasthaus|hostel|h[üu]tte|camping|motel|chalet|unterkunft|lodge)\b/i.test(
        query
      );
    const primaryQuery = kind === "hotel" && !hasHotelKeyword ? `${query} hotel` : query;

    try {
      let rawHits = await queryNominatimSearch(primaryQuery, viewboxParam, 18);
      let stops = compileNominatimStopsForTrack(rawHits, points, kind);

      if (kind === "hotel" && stops.length === 0 && primaryQuery !== query) {
        rawHits = await queryNominatimSearch(query, viewboxParam, 18);
        stops = compileNominatimHotelFallbackForTrack(rawHits, points);
      }

      if (stopSearchCache.size >= STOP_SEARCH_CACHE_MAX_ENTRIES) {
        const oldestKey = stopSearchCache.keys().next().value;
        if (oldestKey !== undefined) stopSearchCache.delete(oldestKey);
      }
      stopSearchCache.set(cacheKey, {
        expiresAt: now + STOP_SEARCH_CACHE_TTL_MS,
        stops,
      });

      return res.json({
        success: true,
        cached: false,
        stops,
      });
    } catch (nomErr) {
      // Seamless fallback to OpenStreetMap Photon search when Nominatim rate-limits (429) or times out
      try {
        const midPt = points[Math.floor(points.length / 2)] ?? points[0];
        const photonUrl = new URL(ALLOWED_PHOTON_API_URL);
        photonUrl.searchParams.set("q", primaryQuery);
        photonUrl.searchParams.set("lat", midPt.lat.toFixed(5));
        photonUrl.searchParams.set("lon", midPt.lng.toFixed(5));
        photonUrl.searchParams.set("limit", "16");
        photonUrl.searchParams.set("lang", "de");
        let features = await fetchPhotonJson(photonUrl, 7000, true);
        let stops = compilePhotonSearchStops(features, points, kind);

        if (kind === "hotel" && stops.length === 0 && primaryQuery !== query) {
          photonUrl.searchParams.set("q", query);
          features = await fetchPhotonJson(photonUrl, 7000, true);
          stops = compilePhotonSearchStops(features, points, "hotel");
        }

        if (stopSearchCache.size >= STOP_SEARCH_CACHE_MAX_ENTRIES) {
          const oldestKey = stopSearchCache.keys().next().value;
          if (oldestKey !== undefined) stopSearchCache.delete(oldestKey);
        }
        stopSearchCache.set(cacheKey, {
          expiresAt: now + STOP_SEARCH_CACHE_TTL_MS,
          stops,
        });

        return res.json({
          success: true,
          cached: false,
          source: "photon-fallback",
          stops,
        });
      } catch (photonErr) {
        console.warn("[Route Cutter Stop Search API] Both Nominatim and Photon search failed:", nomErr, photonErr);
        return res.status(502).json({
          success: false,
          error: "Die Orts- und Hotelsuche über OpenStreetMap ist derzeit nicht erreichbar. Bitte später erneut versuchen.",
        });
      }
    }
  });

  return router;
}
