import express from "express";
import { validateValhallaRouteRequest, fetchValhallaSnappedRoute } from "../../utils/valhallaRouting.js";
import { validateOfflineCorridorRequest, fetchOfflineCorridorGraph } from "../../utils/offlineCorridorRouting.js";
import {
  saveSurfaceCacheConfig,
  getSurfaceCacheStats,
  clearSurfaceAnalysisCache
} from "../../utils/db.js";

export interface RoutingCacheRouterDeps {
  safeServerError: (err: any, fallbackMessage?: string) => string;
  onClearSurfaceCache?: () => void;
}

/**
 * Modular Express router for OSM/Valhalla routing proxies, offline corridor graph downloads,
 * and configurable Surface Analysis cache management.
 * Mounted behind session authentication and rate-limiting middleware in server.ts.
 */
export function createRoutingCacheRouter(deps: RoutingCacheRouterDeps): express.Router {
  const router = express.Router();
  const { safeServerError, onClearSurfaceCache } = deps;

  // Bounded in-memory LRU cache (15 min TTL, max 120 routes) for fast profile toggling & undo
  const valhallaRouteCache = new Map<
    string,
    { expiresAt: number; result: Awaited<ReturnType<typeof fetchValhallaSnappedRoute>> }
  >();
  const VALHALLA_CACHE_TTL_MS = 15 * 60 * 1000;
  const VALHALLA_CACHE_MAX_ENTRIES = 120;

  // OSM Valhalla road & trail snapping proxy (fixed FOSSGIS endpoints, strict coordinate & profile validation)
  router.post("/routing/valhalla", async (req, res) => {
    const validated = validateValhallaRouteRequest(req.body);
    if (validated.ok === false) {
      return res.status(400).json({
        success: false,
        error: validated.error,
      });
    }

    const { waypoints, profile, language, heading } = validated.data;
    const headingBucket =
      typeof heading === "number" ? `h${Math.round(heading / 30) * 30}` : "hnone";
    const cacheKey = `${profile}|${language}|${headingBucket}|${waypoints.map((w) => `${w.lat},${w.lng}`).join(";")}`;
    const now = Date.now();
    const cached = valhallaRouteCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      valhallaRouteCache.delete(cacheKey);
      valhallaRouteCache.set(cacheKey, cached);
      return res.json({
        success: true,
        cached: true,
        ...cached.result,
      });
    }
    if (cached) {
      valhallaRouteCache.delete(cacheKey);
    }

    try {
      const result = await fetchValhallaSnappedRoute(waypoints, profile, language, heading);
      if (valhallaRouteCache.size >= VALHALLA_CACHE_MAX_ENTRIES) {
        const oldestKey = valhallaRouteCache.keys().next().value;
        if (oldestKey !== undefined) valhallaRouteCache.delete(oldestKey);
      }
      valhallaRouteCache.set(cacheKey, {
        expiresAt: now + VALHALLA_CACHE_TTL_MS,
        result,
      });
      return res.json({
        success: true,
        cached: false,
        ...result,
      });
    } catch (err: any) {
      console.warn("[Valhalla Routing API] Upstream route calculation failed:", err?.message || err);
      return res.status(502).json({
        success: false,
        fallbackSuggested: true,
        error: "Routing service temporarily unavailable. Using direct route fallback.",
      });
    }
  });

  // Bounded in-memory LRU cache (30 min TTL, max 40 corridors) for downloadable offline routing packs
  const offlineCorridorCache = new Map<
    string,
    { expiresAt: number; graph: Awaited<ReturnType<typeof fetchOfflineCorridorGraph>> }
  >();
  const OFFLINE_CORRIDOR_CACHE_TTL_MS = 30 * 60 * 1000;
  const OFFLINE_CORRIDOR_CACHE_MAX_ENTRIES = 40;

  // Compiles an OpenStreetMap road & trail corridor graph around a GPX track for offline mobile A* routing
  router.post("/routing/offline-corridor", async (req, res) => {
    const validated = validateOfflineCorridorRequest(req.body);
    if (validated.ok === false) {
      return res.status(400).json({
        success: false,
        error: validated.error,
      });
    }

    const { points, bufferMeters } = validated.data;
    const cacheKey = `${bufferMeters}|${points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(";")}`;
    const now = Date.now();
    const cached = offlineCorridorCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      offlineCorridorCache.delete(cacheKey);
      offlineCorridorCache.set(cacheKey, cached);
      return res.json({
        success: true,
        cached: true,
        graph: cached.graph,
      });
    }
    if (cached) {
      offlineCorridorCache.delete(cacheKey);
    }

    try {
      const graph = await fetchOfflineCorridorGraph(points, bufferMeters);
      if (offlineCorridorCache.size >= OFFLINE_CORRIDOR_CACHE_MAX_ENTRIES) {
        const oldestKey = offlineCorridorCache.keys().next().value;
        if (oldestKey !== undefined) offlineCorridorCache.delete(oldestKey);
      }
      offlineCorridorCache.set(cacheKey, {
        expiresAt: now + OFFLINE_CORRIDOR_CACHE_TTL_MS,
        graph,
      });
      return res.json({
        success: true,
        cached: false,
        graph,
      });
    } catch (err: any) {
      console.warn("[Offline Corridor API] Failed to compile corridor graph:", err?.message || err);
      return res.status(502).json({
        success: false,
        error: "Offline-Korridordaten konnten derzeit nicht von OpenStreetMap geladen werden. Bitte später erneut versuchen.",
      });
    }
  });

  // Configurable Surface Analysis Cache endpoints
  router.get("/cache/surface", (_req, res) => {
    try {
      res.json({ success: true, stats: getSurfaceCacheStats() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: safeServerError(err, "Failed to read surface cache stats") });
    }
  });

  router.put("/cache/surface/config", (req, res) => {
    try {
      const { enabled, ttlDays, maxEntries } = req.body || {};
      const stats = saveSurfaceCacheConfig({
        ...(typeof enabled === "boolean" ? { enabled } : {}),
        ...(ttlDays !== undefined ? { ttlDays: Number(ttlDays) } : {}),
        ...(maxEntries !== undefined ? { maxEntries: Number(maxEntries) } : {}),
      });
      res.json({ success: true, stats });
    } catch (err: any) {
      res.status(500).json({ success: false, error: safeServerError(err, "Failed to update surface cache config") });
    }
  });

  router.delete("/cache/surface", (_req, res) => {
    try {
      const deletedCount = clearSurfaceAnalysisCache();
      onClearSurfaceCache?.();
      res.json({ success: true, deletedCount, stats: getSurfaceCacheStats() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: safeServerError(err, "Failed to clear surface cache") });
    }
  });

  return router;
}
