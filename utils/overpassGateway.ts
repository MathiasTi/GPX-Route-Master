/**
 * Shared Resilient OpenStreetMap Overpass Gateway
 *
 * Centralizes all Overpass API calls across Route Cutter, Surface Analysis,
 * Offline Corridor Routing, and Intensive Analysis POIs with:
 * - Hardcoded allowlist of trusted public Overpass mirrors (no SSRF).
 * - In-memory per-mirror circuit breaker (3-minute cooldown after 502/504/429 or XML socket errors)
 *   so degraded mirrors are skipped in 0 ms across every feature.
 * - Strict JSON response validation (rejects HTTP 200 HTML/XML error pages).
 * - Automatic probe of the soonest-expiring mirror when all mirrors are in cooldown so recovery is seamless.
 */

export const ALLOWED_OVERPASS_MIRRORS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
] as const;

export type AllowedOverpassMirror = (typeof ALLOWED_OVERPASS_MIRRORS)[number];

export interface OverpassMirrorHealth {
  url: string;
  unhealthyUntilMs: number;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface OverpassQueryOptions {
  timeoutMs?: number;
  userAgent?: string;
  cooldownMs?: number;
  mirrors?: readonly string[];
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export type OverpassQueryResult<T = any> =
  | {
      ok: true;
      elements: T[];
      mirrorUrl: string;
      attempts: number;
    }
  | {
      ok: false;
      error: string;
      attempts: number;
    };

const DEFAULT_COOLDOWN_MS = 3 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 9000;
const ALLOWED_MIRROR_SET = new Set<string>(ALLOWED_OVERPASS_MIRRORS);

const mirrorHealthMap = new Map<string, OverpassMirrorHealth>();

function getOrInitHealth(url: string): OverpassMirrorHealth {
  let entry = mirrorHealthMap.get(url);
  if (!entry) {
    entry = {
      url,
      unhealthyUntilMs: 0,
      consecutiveFailures: 0,
      lastError: null,
    };
    mirrorHealthMap.set(url, entry);
  }
  return entry;
}

export function resetOverpassGatewayState(): void {
  mirrorHealthMap.clear();
}

export function getOverpassMirrorHealthSnapshot(now = Date.now()): Array<OverpassMirrorHealth & { isHealthy: boolean }> {
  return ALLOWED_OVERPASS_MIRRORS.map((url) => {
    const h = getOrInitHealth(url);
    return {
      ...h,
      isHealthy: now >= h.unhealthyUntilMs,
    };
  });
}

function recordMirrorFailure(url: string, errorMessage: string, now: number, baseCooldownMs: number): void {
  const h = getOrInitHealth(url);
  h.consecutiveFailures += 1;
  // Back off up to 2x base cooldown on repeated consecutive failures (capped at 6 minutes)
  const multiplier = Math.min(2, h.consecutiveFailures);
  h.unhealthyUntilMs = now + Math.min(6 * 60 * 1000, baseCooldownMs * multiplier);
  h.lastError = errorMessage;
}

function recordMirrorSuccess(url: string): void {
  const h = getOrInitHealth(url);
  h.consecutiveFailures = 0;
  h.unhealthyUntilMs = 0;
  h.lastError = null;
}

/**
 * Executes an Overpass QL query against allowlisted mirrors with circuit-breaker failover
 * and strict JSON payload validation.
 */
export async function queryOverpassResilient<T = any>(
  query: string,
  options: OverpassQueryOptions = {}
): Promise<OverpassQueryResult<T>> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    userAgent = 'GPX-Route-Master/2.0 (OSM Overpass Gateway)',
    cooldownMs = DEFAULT_COOLDOWN_MS,
    mirrors = ALLOWED_OVERPASS_MIRRORS,
    fetchImpl = fetch,
    nowMs = Date.now,
  } = options;

  const trimmedQuery = String(query || '').trim();
  if (!trimmedQuery) {
    return { ok: false, error: 'Empty Overpass query.', attempts: 0 };
  }

  // Enforce strict mirror allowlist (blocks arbitrary URLs / SSRF)
  const validMirrors = mirrors.filter((m) => ALLOWED_MIRROR_SET.has(m));
  if (validMirrors.length === 0) {
    return { ok: false, error: 'No allowlisted Overpass mirrors configured.', attempts: 0 };
  }

  const now = nowMs();
  const healthy: string[] = [];
  const coolingDown: Array<{ url: string; unhealthyUntilMs: number }> = [];

  for (const url of validMirrors) {
    const h = getOrInitHealth(url);
    if (now >= h.unhealthyUntilMs) {
      healthy.push(url);
    } else {
      coolingDown.push({ url, unhealthyUntilMs: h.unhealthyUntilMs });
    }
  }

  // Prefer healthy mirrors with fewest prior failures; if all are cooling down, probe the soonest-expiring mirror once
  healthy.sort((a, b) => getOrInitHealth(a).consecutiveFailures - getOrInitHealth(b).consecutiveFailures);
  coolingDown.sort((a, b) => a.unhealthyUntilMs - b.unhealthyUntilMs);

  const candidates =
    healthy.length > 0
      ? healthy
      : coolingDown.length > 0
      ? [coolingDown[0].url]
      : [];

  let attempts = 0;
  let lastError = 'All Overpass mirrors failed.';

  for (const endpoint of candidates) {
    attempts += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(2000, Math.min(25000, timeoutMs)));

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': userAgent,
        },
        body: `data=${encodeURIComponent(trimmedQuery)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!response.ok) {
        const msg = `Overpass status ${response.status}`;
        lastError = msg;
        recordMirrorFailure(endpoint, msg, nowMs(), cooldownMs);
        continue;
      }

      const rawText = (await response.text()).trim();
      if (!rawText.startsWith('{')) {
        const msg = 'Overpass returned non-JSON error payload';
        lastError = msg;
        recordMirrorFailure(endpoint, msg, nowMs(), cooldownMs);
        continue;
      }

      let parsed: { elements?: T[] };
      try {
        parsed = JSON.parse(rawText) as { elements?: T[] };
      } catch {
        const msg = 'Overpass returned malformed JSON';
        lastError = msg;
        recordMirrorFailure(endpoint, msg, nowMs(), cooldownMs);
        continue;
      }

      if (!Array.isArray(parsed?.elements)) {
        const msg = 'Overpass JSON missing elements array';
        lastError = msg;
        recordMirrorFailure(endpoint, msg, nowMs(), cooldownMs);
        continue;
      }

      recordMirrorSuccess(endpoint);
      return {
        ok: true,
        elements: parsed.elements,
        mirrorUrl: endpoint,
        attempts,
      };
    } catch (err: any) {
      clearTimeout(timer);
      const msg = err?.name === 'AbortError' ? `Overpass timeout (${timeoutMs}ms)` : err?.message || 'Overpass network error';
      lastError = msg;
      recordMirrorFailure(endpoint, msg, nowMs(), cooldownMs);
    }
  }

  return {
    ok: false,
    error: lastError,
    attempts,
  };
}
