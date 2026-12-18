import { Router } from "express";
import type { HourlyWeatherSlot } from "../../types.js";
import type { RawCheckpointWeatherPayload, RouteWeatherApiResponse } from "../../utils/routeWeather.js";

interface ValidatedSample {
  index: number;
  lat: number;
  lng: number;
  ele?: number;
  isSummit?: boolean;
}

interface CacheEntry {
  expiresAt: number;
  payload: RouteWeatherApiResponse;
}

const ROUTE_WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
const ROUTE_WEATHER_CACHE_MAX_ENTRIES = 250;
const routeWeatherCache = new Map<string, CacheEntry>();

function pruneCacheIfNeeded() {
  const now = Date.now();
  for (const [k, entry] of routeWeatherCache.entries()) {
    if (entry.expiresAt <= now) routeWeatherCache.delete(k);
  }
  while (routeWeatherCache.size > ROUTE_WEATHER_CACHE_MAX_ENTRIES) {
    const oldestKey = routeWeatherCache.keys().next().value;
    if (!oldestKey) break;
    routeWeatherCache.delete(oldestKey);
  }
}

function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return dt.toISOString().split("T")[0];
}

function parseOpenMeteoHourlyBlock(block: any): {
  gridElevationM?: number;
  sunriseIso?: string;
  sunsetIso?: string;
  hourly: HourlyWeatherSlot[];
} {
  const h = block?.hourly || {};
  const times: string[] = Array.isArray(h.time) ? h.time : [];
  const hourly: HourlyWeatherSlot[] = [];

  for (let i = 0; i < times.length; i++) {
    const timeIso = typeof times[i] === "string" ? times[i] : "";
    if (!timeIso) continue;
    const tempC = Number(h.temperature_2m?.[i] ?? 15);
    const feelsLikeC = Number(h.apparent_temperature?.[i] ?? tempC);
    const windSpeedKmh = Number(h.wind_speed_10m?.[i] ?? 10);
    const windGustKmh = Number(h.wind_gusts_10m?.[i] ?? Math.round(windSpeedKmh * 1.45));
    const windFromDeg = Number(h.wind_direction_10m?.[i] ?? 240);
    const precipMm = Number(h.precipitation?.[i] ?? h.rain?.[i] ?? 0);
    const rawPrecipProb = h.precipitation_probability?.[i];
    const precipProb =
      rawPrecipProb !== undefined && rawPrecipProb !== null && Number.isFinite(Number(rawPrecipProb))
        ? Number(rawPrecipProb)
        : precipMm >= 1.5
          ? 85
          : precipMm >= 0.3
            ? 60
            : precipMm > 0
              ? 35
              : 10;
    const humidity = Number(h.relative_humidity_2m?.[i] ?? 62);
    const uvIndex = Number(h.uv_index?.[i] ?? 2.5);
    const cloudCover = Number(h.cloud_cover?.[i] ?? 35);
    const wmoCode = Number(h.weather_code?.[i] ?? (precipMm > 0.4 ? 61 : 2));

    hourly.push({
      timeIso,
      tempC: Number.isFinite(tempC) ? tempC : 15,
      feelsLikeC: Number.isFinite(feelsLikeC) ? feelsLikeC : 14,
      windSpeedKmh: Number.isFinite(windSpeedKmh) ? Math.max(0, windSpeedKmh) : 10,
      windGustKmh: Number.isFinite(windGustKmh) ? Math.max(windSpeedKmh, windGustKmh) : 15,
      windFromDeg: Number.isFinite(windFromDeg) ? ((windFromDeg % 360) + 360) % 360 : 240,
      precipProb: Math.max(0, Math.min(100, Math.round(precipProb))),
      precipMm: Number.isFinite(precipMm) ? Math.max(0, precipMm) : 0,
      humidity: Math.max(5, Math.min(100, Math.round(humidity))),
      uvIndex: Number.isFinite(uvIndex) ? Math.max(0, uvIndex) : 2,
      cloudCover: Math.max(0, Math.min(100, Math.round(cloudCover))),
      wmoCode: Number.isFinite(wmoCode) ? Math.round(wmoCode) : 2,
    });
  }

  const gridElevationM =
    typeof block?.elevation === "number" && Number.isFinite(block.elevation)
      ? Math.round(block.elevation)
      : undefined;
  const sunriseIso =
    Array.isArray(block?.daily?.sunrise) && typeof block.daily.sunrise[0] === "string"
      ? block.daily.sunrise[0]
      : undefined;
  const sunsetIso =
    Array.isArray(block?.daily?.sunset) && typeof block.daily.sunset[0] === "string"
      ? block.daily.sunset[0]
      : undefined;

  return { gridElevationM, sunriseIso, sunsetIso, hourly };
}

async function reverseGeocodeSafe(lat: number, lng: number, lang: "de" | "en"): Promise<string> {
  const fallback = `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
  try {
    const geoUrl = new URL("https://nominatim.openstreetmap.org/reverse");
    geoUrl.searchParams.set("lat", String(lat));
    geoUrl.searchParams.set("lon", String(lng));
    geoUrl.searchParams.set("format", "json");
    geoUrl.searchParams.set("zoom", "12");
    geoUrl.searchParams.set("accept-language", lang === "en" ? "en" : "de");

    const nominatimContact = (process.env.NOMINATIM_CONTACT_EMAIL || "").trim();
    const res = await fetch(geoUrl.toString(), {
      headers: {
        "User-Agent": nominatimContact ? `GPXRouteMaster/1.0 (${nominatimContact})` : "GPXRouteMaster/1.0",
      },
      signal: AbortSignal.timeout(1800),
    });
    if (!res.ok) return fallback;
    const text = await res.text().catch(() => "");
    if (!text || !text.trim().startsWith("{")) return fallback;
    const geo: any = JSON.parse(text);
    const addr = geo?.address;
    if (addr) {
      const place =
        addr.city ||
        addr.town ||
        addr.village ||
        addr.municipality ||
        addr.hamlet ||
        addr.suburb ||
        addr.county;
      const region = addr.state || addr.country;
      if (place) return region ? `${place}, ${region}` : place;
    }
    if (typeof geo?.display_name === "string" && geo.display_name.trim()) {
      return geo.display_name.split(",").slice(0, 2).join(",").trim();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function buildDeterministicRouteFallback(
  samples: ValidatedSample[],
  targetDate: string,
  locationStart: string,
  locationSummit?: string,
  locationEnd?: string,
  reasonNotice?: string
): RouteWeatherApiResponse {
  const numericDate = Date.parse(`${targetDate}T12:00:00Z`) || Date.now();
  const baseLat = samples[0]?.lat ?? 47.5;
  const baseLng = samples[0]?.lng ?? 11.0;
  const seed = Math.abs(Math.sin(baseLat * 12.9898 + baseLng * 78.233 + (numericDate % 100000)) * 43758.5453);
  const month = new Date(numericDate).getUTCMonth(); // 0..11
  const seasonalWave = Math.cos(((month - 6) / 6) * Math.PI); // +1 in July, -1 in Jan
  const hemiSign = baseLat >= 0 ? 1 : -1;
  const baseMiddayTemp = Math.max(
    -4,
    Math.min(32, 16 + seasonalWave * hemiSign * 10 - Math.max(0, Math.abs(baseLat) - 35) * 0.28 + ((seed % 6) - 3))
  );
  const baseWindFrom = Math.round((seed * 137) % 360);
  const baseWindSpeed = Math.round(9 + (seed % 16));
  const rainyDay = (Math.floor(seed * 10) % 5) === 0;

  const baseEle = samples[0]?.ele ?? 350;
  const checkpoints: RawCheckpointWeatherPayload[] = samples.map((sample) => {
    const eleDelta = (sample.ele ?? baseEle) - baseEle;
    const eleTempOffset = -0.0065 * eleDelta;
    const eleWindBoost = Math.max(0, eleDelta / 250) * 2.5;
    const hourly: HourlyWeatherSlot[] = [];

    for (let hour = 0; hour < 24; hour++) {
      const diurnal = -Math.cos(((hour - 4) / 24) * 2 * Math.PI) * 5.2;
      const tempC = Number((baseMiddayTemp + diurnal + eleTempOffset).toFixed(1));
      const windSpeedKmh = Number(
        Math.max(3, baseWindSpeed + eleWindBoost + Math.sin((hour / 24) * Math.PI) * 5).toFixed(1)
      );
      const windGustKmh = Number((windSpeedKmh * 1.48).toFixed(1));
      const windFromDeg = Math.round((baseWindFrom + hour * 2.5) % 360);
      const feelsLikeC = Number((tempC - Math.max(0, (windSpeedKmh - 8) * 0.14)).toFixed(1));
      const afternoonRainBump = hour >= 13 && hour <= 18 ? 18 : 0;
      const precipProb = Math.min(90, Math.max(5, Math.round((rainyDay ? 52 : 14) + afternoonRainBump)));
      const precipMm = rainyDay && hour >= 13 && hour <= 17 ? Number((0.6 + (hour % 3) * 0.4).toFixed(2)) : 0;
      const uvIndex = hour >= 7 && hour <= 18 ? Number((Math.sin(((hour - 6) / 12) * Math.PI) * (rainyDay ? 3.5 : 6.8)).toFixed(1)) : 0;
      const wmoCode = precipMm >= 1 ? 61 : precipMm > 0 ? 51 : rainyDay ? 3 : hour >= 11 && hour <= 16 ? 1 : 2;

      hourly.push({
        timeIso: `${targetDate}T${String(hour).padStart(2, "0")}:00`,
        tempC,
        feelsLikeC,
        windSpeedKmh,
        windGustKmh,
        windFromDeg,
        precipProb,
        precipMm,
        humidity: rainyDay ? 78 : 58,
        uvIndex: Math.max(0, uvIndex),
        cloudCover: rainyDay ? 80 : 30,
        wmoCode,
      });
    }

    return {
      index: sample.index,
      gridElevationM: sample.ele,
      sunriseIso: `${targetDate}T06:25`,
      sunsetIso: `${targetDate}T19:45`,
      hourly,
    };
  });

  return {
    checkpoints,
    locationStart,
    locationSummit,
    locationEnd,
    sunriseIso: `${targetDate}T06:25`,
    sunsetIso: `${targetDate}T19:45`,
    isFallback: true,
    fallbackNotice:
      reasonNotice ||
      "Topographisches Klimamodell aktiv (Datum außerhalb des 15-Tage-Vorhersagefensters oder Open-Meteo temporär nicht erreichbar).",
  };
}

export function createWeatherRouter(): Router {
  const router = Router();

  router.post("/weather/route", async (req, res) => {
    try {
      const body = req.body || {};
      const rawDate = typeof body.date === "string" ? body.date.split("T")[0] : "";
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : new Date().toISOString().split("T")[0];
      const lang: "de" | "en" = body.lang === "en" ? "en" : "de";

      if (!Array.isArray(body.samples) || body.samples.length === 0 || body.samples.length > 20) {
        return res.status(400).json({
          error: "Expected 1 to 20 route coordinate samples.",
        });
      }

      const samples: ValidatedSample[] = [];
      for (let i = 0; i < body.samples.length; i++) {
        const raw = body.samples[i];
        const lat = Number(raw?.lat);
        const lng = Number(raw?.lng);
        const ele = raw?.ele !== undefined && Number.isFinite(Number(raw.ele)) ? Math.round(Number(raw.ele)) : undefined;
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          return res.status(400).json({ error: `Invalid coordinates at sample index ${i}.` });
        }
        samples.push({
          index: typeof raw?.index === "number" && Number.isFinite(raw.index) ? raw.index : i,
          lat: Number(lat.toFixed(4)),
          lng: Number(lng.toFixed(4)),
          ele,
          isSummit: Boolean(raw?.isSummit),
        });
      }

      const cacheKey = `${targetDate}:${lang}:${samples.map((s) => `${s.lat.toFixed(2)},${s.lng.toFixed(2)}`).join("|")}`;
      const cached = routeWeatherCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json(cached.payload);
      }

      // Resolve start & summit place names concurrently with weather fetch
      const startSample = samples[0];
      const summitSample = samples.find((s) => s.isSummit);
      const endSample = samples.length > 1 ? samples[samples.length - 1] : undefined;
      const endIsDistinct =
        endSample &&
        (Math.abs(endSample.lat - startSample.lat) > 0.015 || Math.abs(endSample.lng - startSample.lng) > 0.015);

      const geoPromise = Promise.all([
        reverseGeocodeSafe(startSample.lat, startSample.lng, lang),
        summitSample ? reverseGeocodeSafe(summitSample.lat, summitSample.lng, lang) : Promise.resolve(undefined),
        endIsDistinct && endSample ? reverseGeocodeSafe(endSample.lat, endSample.lng, lang) : Promise.resolve(undefined),
      ]);

      const specDate = new Date(`${targetDate}T00:00:00Z`);
      const todayUtc = new Date();
      todayUtc.setUTCHours(0, 0, 0, 0);
      const diffDays = Math.round((specDate.getTime() - todayUtc.getTime()) / (1000 * 60 * 60 * 24));

      const latParam = samples.map((s) => s.lat.toFixed(4)).join(",");
      const lngParam = samples.map((s) => s.lng.toFixed(4)).join(",");

      let apiBlocks: any[] | null = null;
      let fallbackNotice: string | undefined;

      if (diffDays >= -2 && diffDays <= 15) {
        try {
          const endDate = diffDays <= 14 ? addDaysIso(targetDate, 1) : targetDate;
          const url = new URL("https://api.open-meteo.com/v1/forecast");
          url.searchParams.set("latitude", latParam);
          url.searchParams.set("longitude", lngParam);
          url.searchParams.set("start_date", targetDate);
          url.searchParams.set("end_date", endDate);
          url.searchParams.set(
            "hourly",
            "temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,relative_humidity_2m,uv_index,cloud_cover"
          );
          url.searchParams.set("daily", "sunrise,sunset");
          url.searchParams.set("wind_speed_unit", "kmh");
          url.searchParams.set("timezone", "auto");

          const response = await fetch(url.toString(), { signal: AbortSignal.timeout(5500) });
          if (!response.ok) throw new Error(`Open-Meteo forecast HTTP ${response.status}`);
          const rawJson: any = await response.json();
          apiBlocks = Array.isArray(rawJson) ? rawJson : [rawJson];
        } catch (err: any) {
          console.log(`[Route Weather] Forecast fetch fell back to topographic model: ${err?.message || err}`);
          fallbackNotice =
            lang === "en"
              ? "Live Open-Meteo forecast temporarily unavailable — showing topographic estimate."
              : "Live Open-Meteo Vorhersage temporär nicht erreichbar — topographische Schätzung aktiv.";
        }
      } else if (diffDays < -2) {
        try {
          const url = new URL("https://archive-api.open-meteo.com/v1/archive");
          url.searchParams.set("latitude", latParam);
          url.searchParams.set("longitude", lngParam);
          url.searchParams.set("start_date", targetDate);
          url.searchParams.set("end_date", targetDate);
          url.searchParams.set(
            "hourly",
            "temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,relative_humidity_2m,cloud_cover"
          );
          url.searchParams.set("daily", "sunrise,sunset");
          url.searchParams.set("wind_speed_unit", "kmh");
          url.searchParams.set("timezone", "auto");

          const response = await fetch(url.toString(), { signal: AbortSignal.timeout(5500) });
          if (!response.ok) throw new Error(`Open-Meteo archive HTTP ${response.status}`);
          const rawJson: any = await response.json();
          apiBlocks = Array.isArray(rawJson) ? rawJson : [rawJson];
        } catch (err: any) {
          console.log(`[Route Weather] Archive fetch fell back to topographic model: ${err?.message || err}`);
          fallbackNotice =
            lang === "en"
              ? "Historical weather archive unavailable for this date — showing topographic estimate."
              : "Historisches Wetterarchiv für dieses Datum nicht verfügbar — topographische Schätzung aktiv.";
        }
      } else {
        fallbackNotice =
          lang === "en"
            ? "Date is more than 15 days ahead — showing seasonal topographic estimate."
            : "Datum liegt mehr als 15 Tage in der Zukunft — saisonale topographische Schätzung aktiv.";
      }

      const [locationStart, locationSummit, locationEnd] = await geoPromise;

      let payload: RouteWeatherApiResponse;
      if (apiBlocks && apiBlocks.length > 0 && apiBlocks[0]?.hourly) {
        const checkpoints: RawCheckpointWeatherPayload[] = samples.map((sample, idx) => {
          const block = apiBlocks![idx] || apiBlocks![apiBlocks!.length - 1];
          const parsed = parseOpenMeteoHourlyBlock(block);
          return {
            index: sample.index,
            locationName:
              idx === 0
                ? locationStart
                : sample.isSummit && locationSummit
                  ? locationSummit
                  : idx === samples.length - 1 && locationEnd
                    ? locationEnd
                    : undefined,
            gridElevationM: parsed.gridElevationM,
            sunriseIso: parsed.sunriseIso,
            sunsetIso: parsed.sunsetIso,
            hourly: parsed.hourly,
          };
        });

        payload = {
          checkpoints,
          locationStart,
          locationSummit,
          locationEnd: locationEnd || locationStart,
          sunriseIso: checkpoints[0]?.sunriseIso,
          sunsetIso: checkpoints[0]?.sunsetIso,
          isFallback: false,
        };
      } else {
        payload = buildDeterministicRouteFallback(
          samples,
          targetDate,
          locationStart,
          locationSummit,
          locationEnd || locationStart,
          fallbackNotice
        );
      }

      pruneCacheIfNeeded();
      routeWeatherCache.set(cacheKey, {
        expiresAt: Date.now() + ROUTE_WEATHER_CACHE_TTL_MS,
        payload,
      });

      return res.json(payload);
    } catch (err: any) {
      console.error("[Route Weather] Unexpected error:", err);
      return res.status(500).json({ error: "Failed to resolve route weather forecast." });
    }
  });

  return router;
}
