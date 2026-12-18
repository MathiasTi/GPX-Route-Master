import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Bar,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import {
  CloudSun,
  Sun,
  Cloud,
  CloudRain,
  CloudSnow,
  Wind,
  CloudLightning,
  RefreshCw,
  Check,
  AlertTriangle,
  Sunset,
  Navigation2,
  Clock,
  Layers,
  Gauge,
  X,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
} from 'lucide-react';
import type {
  GPXPoint,
  GPXTrack,
  RouteWeatherAnalysis,
  RouteWeatherCheckpoint,
  WeatherOverlayMode,
} from '../types';
import { getApiUrl, apiFetch } from '../utils/api';
import { tr, useAppPreferences } from '../utils/appSettings';
import {
  formatDistance,
  formatElevation,
  formatSpeed,
  formatTemp,
  speedUnit,
} from '../utils/units';
import {
  buildRouteWeatherAnalysis,
  formatTimeDeltaMinutes,
  sampleRouteForWeather,
  windDirectionToCardinal,
  type RouteWeatherApiResponse,
} from '../utils/routeWeather';

export interface WeatherOverlayProps {
  track: GPXTrack | undefined;
  allTracks?: GPXTrack[];
  onSelectTrack?: (trackId: string) => void;
  selectedDate: string;
  setSelectedDate: (date: string) => void;
  selectedTime: string;
  setSelectedTime: (time: string) => void;
  estimatedSpeed?: number;
  overlayEnabled: boolean;
  setOverlayEnabled: (enabled: boolean) => void;
  overlayMode: WeatherOverlayMode;
  setOverlayMode: (mode: WeatherOverlayMode) => void;
  analysis: RouteWeatherAnalysis | null;
  onAnalysisChange: (analysis: RouteWeatherAnalysis | null) => void;
  focusedCheckpointIndex: number | null;
  onFocusCheckpoint: (checkpoint: RouteWeatherCheckpoint | null, panToMap?: boolean) => void;
  onHoverPoint?: (point: GPXPoint | null) => void;
  onApplyWindToPacing?: (netHeadwindKmh: number) => void;
  onClose?: () => void;
  hide?: boolean;
}

type WeatherPanelTab = 'timeline' | 'kit' | 'wind';

function safeConvertTemp(celsius: number, unitSystem: 'metric' | 'imperial'): number {
  if (unitSystem === 'imperial') return Math.round((celsius * 9) / 5 + 32);
  return Math.round(celsius);
}

function nudgeTimeHours(timeStr: string, deltaHours: number): string {
  const safe = /^\d{2}:\d{2}/.test(timeStr) ? timeStr.slice(0, 5) : '08:00';
  const [hh, mm] = safe.split(':').map(Number);
  const totalMin = ((hh || 8) * 60 + (mm || 0) + deltaHours * 60 + 24 * 60) % (24 * 60);
  const newH = Math.floor(totalMin / 60);
  const newM = totalMin % 60;
  return `${String(newH).padStart(2, '0')}:${String(newM).padStart(2, '0')}`;
}

export const WeatherOverlay: React.FC<WeatherOverlayProps> = ({
  track: propTrack,
  allTracks = [],
  onSelectTrack,
  selectedDate,
  setSelectedDate,
  selectedTime,
  setSelectedTime,
  estimatedSpeed = 24,
  overlayEnabled,
  setOverlayEnabled,
  overlayMode,
  setOverlayMode,
  analysis,
  onAnalysisChange,
  focusedCheckpointIndex,
  onFocusCheckpoint,
  onHoverPoint,
  onApplyWindToPacing,
  onClose,
  hide,
}) => {
  const appPrefs = useAppPreferences();
  const unitSystem = appPrefs.unitSystem;
  const lang = appPrefs.language;

  const effectiveTrack = useMemo(() => {
    if (propTrack) return propTrack;
    if (allTracks && allTracks.length > 0) {
      return allTracks.find((t) => t.visible && t.points && t.points.length > 0) || allTracks[0];
    }
    return undefined;
  }, [propTrack, allTracks]);

  const [sport, setSport] = useState<'cycling' | 'running'>(() =>
    effectiveTrack?.activityType === 'running' ? 'running' : 'cycling'
  );
  const [speedKmh, setSpeedKmh] = useState<number>(() => {
    if (effectiveTrack?.activityType === 'running') return 10.5;
    return Math.max(12, Math.min(42, Math.round(estimatedSpeed || 24)));
  });
  const [activeTab, setActiveTab] = useState<WeatherPanelTab>('timeline');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawApiData, setRawApiData] = useState<{
    key: string;
    response: RouteWeatherApiResponse;
  } | null>(null);
  const [checkedKitIds, setCheckedKitIds] = useState<Record<string, boolean>>({});
  const [pacingAppliedFeedback, setPacingAppliedFeedback] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  // Sync sport when active track changes
  useEffect(() => {
    if (!effectiveTrack) return;
    const nextSport: 'cycling' | 'running' =
      effectiveTrack.activityType === 'running' ? 'running' : 'cycling';
    setSport(nextSport);
    setSpeedKmh(
      nextSport === 'running'
        ? 10.5
        : Math.max(12, Math.min(42, Math.round(estimatedSpeed || 24)))
    );
  }, [effectiveTrack?.id]);

  // Load persisted packing checklist state per track + date
  const checklistStorageKey = useMemo(() => {
    if (!effectiveTrack) return null;
    return `route_weather_kit_${effectiveTrack.id}_${selectedDate}`;
  }, [effectiveTrack?.id, selectedDate]);

  useEffect(() => {
    if (!checklistStorageKey) {
      setCheckedKitIds({});
      return;
    }
    try {
      const saved = localStorage.getItem(checklistStorageKey);
      setCheckedKitIds(saved ? JSON.parse(saved) : {});
    } catch {
      setCheckedKitIds({});
    }
  }, [checklistStorageKey]);

  const toggleKitItem = (id: string) => {
    setCheckedKitIds((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (checklistStorageKey) {
        try {
          localStorage.setItem(checklistStorageKey, JSON.stringify(next));
        } catch {}
      }
      return next;
    });
  };

  const resetKitChecklist = () => {
    setCheckedKitIds({});
    if (checklistStorageKey) {
      try {
        localStorage.removeItem(checklistStorageKey);
      } catch {}
    }
  };

  const originalTrackDate = useMemo(() => {
    if (!effectiveTrack) return null;
    const firstTime = effectiveTrack.points?.[0]?.time;
    if (firstTime) {
      const d = new Date(firstTime);
      if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
    }
    return null;
  }, [effectiveTrack]);

  // Sample route coordinates + bearings + elevation-adjusted arrival times
  const samples = useMemo(() => {
    if (!effectiveTrack) return [];
    return sampleRouteForWeather(effectiveTrack, selectedDate, selectedTime, speedKmh, sport);
  }, [effectiveTrack, selectedDate, selectedTime, speedKmh, sport]);

  const safeDate = useMemo(() => {
    return selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
      ? selectedDate
      : new Date().toISOString().split('T')[0];
  }, [selectedDate]);

  // Fetch key depends ONLY on track + date + language (changing start time or speed re-projects locally with 0 latency!)
  const fetchKey = useMemo(() => {
    if (!effectiveTrack || samples.length === 0) return '';
    return `${effectiveTrack.id}:${safeDate}:${lang}:${samples.length}`;
  }, [effectiveTrack?.id, safeDate, lang, samples.length]);

  const fetchRouteWeather = useCallback(
    async (forceRefresh = false) => {
      if (!effectiveTrack || samples.length === 0 || !fetchKey) {
        onAnalysisChange(null);
        return;
      }

      if (!forceRefresh && rawApiData && rawApiData.key === fetchKey) {
        return;
      }

      const localCacheKey = `route_weather_v2_${fetchKey}`;
      if (!forceRefresh) {
        try {
          const cachedRaw = sessionStorage.getItem(localCacheKey);
          if (cachedRaw) {
            const parsed = JSON.parse(cachedRaw) as {
              expiresAt: number;
              response: RouteWeatherApiResponse;
            };
            if (parsed.expiresAt > Date.now() && parsed.response?.checkpoints?.length) {
              setRawApiData({ key: fetchKey, response: parsed.response });
              setError(null);
              return;
            }
          }
        } catch {}
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch(getApiUrl('/api/weather/route'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            date: safeDate,
            lang,
            samples: samples.map((s) => ({
              index: s.index,
              lat: s.lat,
              lng: s.lng,
              ele: s.ele,
              isSummit: s.isSummit,
            })),
          }),
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(
            errBody.error ||
              tr(
                lang,
                'Streckenwetter konnte nicht geladen werden.',
                'Could not load route weather forecast.'
              )
          );
        }

        const data: RouteWeatherApiResponse = await res.json();
        setRawApiData({ key: fetchKey, response: data });
        try {
          sessionStorage.setItem(
            localCacheKey,
            JSON.stringify({ expiresAt: Date.now() + 10 * 60 * 1000, response: data })
          );
        } catch {}
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setError(
          err?.message ||
            tr(lang, 'Fehler beim Abrufen der Wetterdaten.', 'Failed to fetch weather forecast.')
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [effectiveTrack, samples, fetchKey, safeDate, lang, rawApiData, onAnalysisChange]
  );

  useEffect(() => {
    fetchRouteWeather(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchKey]);

  // Re-compute full wind vector / departure window / kit analysis whenever raw data, start time, speed, or sport changes
  useEffect(() => {
    if (!effectiveTrack || samples.length === 0 || !rawApiData || rawApiData.key !== fetchKey) {
      return;
    }
    const computed = buildRouteWeatherAnalysis({
      trackId: effectiveTrack.id,
      date: safeDate,
      startTime: selectedTime,
      avgSpeedKmh: speedKmh,
      sport,
      lang,
      samples,
      apiResponse: rawApiData.response,
    });
    onAnalysisChange(computed);
  }, [
    effectiveTrack?.id,
    safeDate,
    selectedTime,
    speedKmh,
    sport,
    lang,
    samples,
    rawApiData,
    fetchKey,
    onAnalysisChange,
  ]);

  const setDatePreset = (daysOffset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + daysOffset);
    setSelectedDate(d.toISOString().split('T')[0]);
  };

  const renderConditionIcon = (cond: string, size = 15) => {
    const c = (cond || '').toLowerCase();
    if (c.includes('sun') || c.includes('clear')) {
      return <Sun className="text-amber-500 shrink-0" size={size} />;
    }
    if (c.includes('storm') || c.includes('thunder')) {
      return <CloudLightning className="text-amber-600 dark:text-amber-400 shrink-0" size={size} />;
    }
    if (c.includes('snow')) {
      return <CloudSnow className="text-sky-500 shrink-0" size={size} />;
    }
    if (c.includes('rain') || c.includes('drizzle')) {
      return <CloudRain className="text-blue-600 dark:text-blue-400 shrink-0" size={size} />;
    }
    if (c.includes('part')) {
      return <CloudSun className="text-indigo-500 dark:text-indigo-400 shrink-0" size={size} />;
    }
    return <Cloud className="text-slate-400 shrink-0" size={size} />;
  };

  const chartData = useMemo(() => {
    if (!analysis) return [];
    return analysis.checkpoints.map((cp) => ({
      index: cp.index,
      distLabel: `${cp.distKm.toFixed(0)}`,
      distKm: cp.distKm,
      arrivalLabel: cp.arrivalLabel,
      tempDisplay: safeConvertTemp(cp.tempC, unitSystem),
      tempC: cp.tempC,
      feelsLikeC: cp.feelsLikeC,
      headwindKmh: cp.headwindKmh,
      windSpeedKmh: cp.windSpeedKmh,
      precipProb: cp.precipProb,
      precipMm: cp.precipMm,
      cp,
    }));
  }, [analysis, unitSystem]);

  const bestWindowOffset = useMemo(() => {
    if (!analysis?.departureWindows.length) return 0;
    let best = analysis.departureWindows[0];
    for (const w of analysis.departureWindows) {
      if (w.score > best.score) best = w;
    }
    return best.offsetHours;
  }, [analysis]);

  const handleChartHover = (state: any) => {
    if (!effectiveTrack || !onHoverPoint) return;
    const payload = state?.activePayload?.[0]?.payload;
    if (payload?.cp) {
      const pt = effectiveTrack.points[payload.cp.pointIndex];
      if (pt) onHoverPoint(pt);
    }
  };

  const handleChartLeave = () => {
    onHoverPoint?.(null);
  };

  if (hide) return null;

  const summary = analysis?.summary;
  const checkedCount = analysis
    ? analysis.kitItems.filter((item) => checkedKitIds[item.id]).length
    : 0;

  return (
    <div className="flex flex-col h-full w-full bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 select-none">
      {/* Sticky Panel Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Wind size={16} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h2 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {tr(lang, 'Streckenwetter & Wind', 'Route Weather & Wind')}
            </h2>
          </div>
          {effectiveTrack && (
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {effectiveTrack.name}
              {summary?.locationStart ? ` · ${summary.locationStart}` : ''}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => fetchRouteWeather(true)}
            disabled={loading || !effectiveTrack}
            title={tr(lang, 'Prognose aktualisieren', 'Refresh forecast')}
            aria-label={tr(lang, 'Prognose aktualisieren', 'Refresh forecast')}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer disabled:opacity-40"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin text-indigo-600' : ''} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={tr(lang, 'Schließen', 'Close')}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
        {!effectiveTrack ? (
          <div className="py-10 px-4 text-center border border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
            <CloudSun size={28} className="mx-auto text-slate-400 dark:text-slate-500" />
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              {tr(lang, 'Keine Route geladen', 'No route loaded')}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
              {tr(
                lang,
                'Lade oder plane eine GPX-Route, um zeitversetzte Windvektoren, Regenrisiko und Bekleidungstipps entlang der Strecke anzuzeigen.',
                'Load or plan a GPX route to inspect time-shifted wind vectors, rain risk, and tailored kit recommendations along the course.'
              )}
            </p>
          </div>
        ) : (
          <>
            {/* Multi-Track Quick Selector */}
            {allTracks.length > 1 && onSelectTrack && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
                <Layers size={13} className="text-slate-400 shrink-0" />
                {allTracks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTrack(t.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      t.id === effectiveTrack.id
                        ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
            )}

            {/* Map Overlay Mode Control (Synced Directly With Map) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  {tr(lang, 'Karten-Overlay', 'Map Overlay')}
                </span>
                <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums text-[11px]">
                  {overlayEnabled
                    ? tr(lang, 'Auf Karte sichtbar', 'Active on map')
                    : tr(lang, 'Ausgeblendet', 'Hidden')}
                </span>
              </div>
              <div
                className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70"
                role="group"
                aria-label={tr(lang, 'Wetter-Kartenoverlay wählen', 'Select weather map overlay')}
              >
                {(
                  [
                    { id: 'off', label: tr(lang, 'Aus', 'Off') },
                    { id: 'wind', label: tr(lang, 'Wind', 'Wind') },
                    { id: 'rain', label: tr(lang, 'Regen', 'Rain') },
                    { id: 'temp', label: tr(lang, 'Temp', 'Temp') },
                  ] as const
                ).map((item) => {
                  const isActive =
                    item.id === 'off' ? !overlayEnabled : overlayEnabled && overlayMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (item.id === 'off') {
                          setOverlayEnabled(false);
                        } else {
                          setOverlayMode(item.id);
                          setOverlayEnabled(true);
                        }
                      }}
                      className={`min-h-[36px] px-2 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Departure Date, Time & Pace Controls */}
            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {tr(lang, 'Startzeit & Tempo', 'Departure & Pace')}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setDatePreset(0)}
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {tr(lang, 'Heute', 'Today')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDatePreset(1)}
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {tr(lang, 'Morgen', 'Tomorrow')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDatePreset(2)}
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    +2d
                  </button>
                  {originalTrackDate && (
                    <button
                      type="button"
                      onClick={() => setSelectedDate(originalTrackDate)}
                      title={originalTrackDate}
                      className="px-2 py-1 rounded-md text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      GPX
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-12 gap-2">
                <div className="col-span-5">
                  <input
                    type="date"
                    aria-label={tr(lang, 'Datum', 'Date')}
                    value={safeDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="w-full min-h-[38px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="col-span-4 flex items-center border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-950 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setSelectedTime(nudgeTimeHours(selectedTime, -1))}
                    aria-label={tr(lang, '1 Stunde früher', '1 hour earlier')}
                    className="px-1.5 min-h-[36px] text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <input
                    type="time"
                    aria-label={tr(lang, 'Startzeit', 'Departure time')}
                    value={selectedTime}
                    onChange={(e) => setSelectedTime(e.target.value)}
                    className="w-full min-w-0 bg-transparent text-center text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setSelectedTime(nudgeTimeHours(selectedTime, 1))}
                    aria-label={tr(lang, '1 Stunde später', '1 hour later')}
                    className="px-1.5 min-h-[36px] text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
                <div className="col-span-3 relative">
                  <input
                    type="number"
                    min={sport === 'running' ? 5 : 10}
                    max={sport === 'running' ? 22 : 48}
                    step={1}
                    aria-label={tr(lang, 'Durchschnittsgeschwindigkeit', 'Average speed')}
                    value={speedKmh}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) setSpeedKmh(Math.max(4, Math.min(50, val)));
                    }}
                    className="w-full min-h-[38px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg pl-2 pr-7 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                    {unitSystem === 'imperial' ? 'mph' : 'km/h'}
                  </span>
                </div>
              </div>

              {/* Quiet Arrival & Sunset Metadata Line */}
              {summary && (
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  <div className="flex items-center gap-1.5 truncate">
                    <Clock size={12} className="shrink-0" />
                    <span>
                      {summary.startTimeLabel} → {summary.finishTimeLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDistance(effectiveTrack.distance, unitSystem, lang, 1)}</span>
                  </div>
                  {summary.sunsetIso && (
                    <div
                      className={`flex items-center gap-1 shrink-0 ${
                        summary.minutesBeforeSunset !== undefined && summary.minutesBeforeSunset < 30
                          ? 'text-amber-600 dark:text-amber-400 font-semibold'
                          : ''
                      }`}
                    >
                      <Sunset size={12} />
                      <span>{summary.sunsetIso.slice(11, 16)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Loading Skeleton */}
            {loading && (
              <div className="space-y-3 py-2" aria-busy="true">
                <div className="grid grid-cols-2 gap-2">
                  {[0, 1, 2, 3].map((k) => (
                    <div
                      key={k}
                      className="h-16 rounded-lg bg-slate-100 dark:bg-slate-800/70 animate-pulse"
                    />
                  ))}
                </div>
                <div className="h-32 rounded-lg bg-slate-100 dark:bg-slate-800/70 animate-pulse" />
                <div className="h-24 rounded-lg bg-slate-100 dark:bg-slate-800/70 animate-pulse" />
              </div>
            )}

            {/* Error State */}
            {error && !loading && (
              <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-red-700 dark:text-red-400">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>{tr(lang, 'Wetterabruf fehlgeschlagen', 'Weather request failed')}</span>
                </div>
                <p className="text-xs text-red-600 dark:text-red-300">{error}</p>
                <button
                  type="button"
                  onClick={() => fetchRouteWeather(true)}
                  className="px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                >
                  {tr(lang, 'Erneut versuchen', 'Retry')}
                </button>
              </div>
            )}

            {/* Populated Route Weather Intelligence */}
            {!loading && !error && analysis && summary && (
              <div className="space-y-4">
                {/* Fallback or Severe Hazard Banner */}
                {summary.advisoryLevel === 'severe' && (
                  <div className="p-3 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-xs text-red-800 dark:text-red-200 flex items-start gap-2">
                    <AlertTriangle size={15} className="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">
                        {tr(lang, 'Unwetter- oder Starkwindwarnung', 'Severe weather or wind alert')}
                      </p>
                      <p className="text-red-700 dark:text-red-300 mt-0.5">
                        {tr(
                          lang,
                          `Böen bis ${formatSpeed(summary.maxGustKmh, unitSystem, 0)} oder extreme Temperaturen entlang der Strecke. Startzeit verschieben empfohlen.`,
                          `Gusts up to ${formatSpeed(summary.maxGustKmh, unitSystem, 0)} or hazardous conditions detected along the route. Consider shifting departure.`
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {summary.isFallback && (
                  <div className="px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300">
                    {summary.fallbackNotice}
                  </div>
                )}

                {/* 4-Metric Calm Precision KPI Grid (1px Hairlines, Tabular Numerals) */}
                <div className="grid grid-cols-2 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-x divide-y divide-slate-200 dark:divide-slate-800">
                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, 'Temperatur', 'Temperature')}
                    </div>
                    <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {Math.round(safeConvertTemp(summary.minTempC, unitSystem))}–
                      {formatTemp(summary.maxTempC, unitSystem)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                      {summary.summitTempC !== undefined
                        ? `${tr(lang, 'Gipfel', 'Summit')} ${formatTemp(summary.summitTempC, unitSystem)}`
                        : `${tr(lang, 'Gefühlt', 'Feels')} ${formatTemp(summary.minFeelsLikeC, unitSystem)}`}
                    </div>
                  </div>

                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, 'Netto-Wind', 'Net Wind')} · {summary.dominantWindCardinal}
                    </div>
                    <div
                      className={`text-base font-bold font-mono tabular-nums mt-0.5 ${
                        summary.netHeadwindKmh >= 4
                          ? 'text-red-600 dark:text-red-400'
                          : summary.netHeadwindKmh <= -4
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {summary.netHeadwindKmh > 0 ? '+' : ''}
                      {formatSpeed(summary.netHeadwindKmh, unitSystem, 1)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {summary.netHeadwindKmh >= 4
                        ? tr(lang, 'Gegenwind', 'Headwind')
                        : summary.netHeadwindKmh <= -4
                          ? tr(lang, 'Rückenwind', 'Tailwind')
                          : tr(lang, 'Seiten-/Ausgleich', 'Cross / Balanced')}
                      {' · '}
                      <span className="font-mono tabular-nums">
                        {tr(lang, 'Böen', 'Gust')} {formatSpeed(summary.maxGustKmh, unitSystem, 0)}
                      </span>
                    </div>
                  </div>

                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr(lang, 'Regenrisiko', 'Rain Risk')}
                    </div>
                    <div
                      className={`text-base font-bold font-mono tabular-nums mt-0.5 ${
                        summary.maxPrecipProb >= 60
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {summary.maxPrecipProb}% · {summary.totalPrecipMm.toFixed(1)} mm
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                      {summary.maxPrecipProb >= 25
                        ? `${tr(lang, 'Peak', 'Peak')} km ${summary.wettestDistKm.toFixed(0)} (${summary.wettestTimeLabel})`
                        : tr(lang, 'Überwiegend trocken', 'Mostly dry')}
                    </div>
                  </div>

                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {sport === 'cycling'
                        ? tr(lang, 'Wind-Leistung', 'Aero Impact')
                        : tr(lang, 'Wind-Pace', 'Wind Pace')}
                    </div>
                    <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {sport === 'cycling'
                        ? `${summary.estimatedAeroDeltaWatts > 0 ? '+' : ''}${summary.estimatedAeroDeltaWatts} W`
                        : `${formatTimeDeltaMinutes(summary.estimatedTimeImpactSec)}`}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                      {tr(lang, 'Zeit', 'Time')} {formatTimeDeltaMinutes(summary.estimatedTimeImpactSec)} · UV{' '}
                      {summary.maxUvIndex.toFixed(0)}
                    </div>
                  </div>
                </div>

                {/* Headwind / Crosswind / Tailwind Exposure Split Bar */}
                <div className="space-y-1.5">
                  <div className="h-2 w-full rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800">
                    {summary.headwindPct > 0 && (
                      <div
                        style={{ width: `${summary.headwindPct}%` }}
                        className="bg-red-500 h-full"
                        title={`${tr(lang, 'Gegenwind', 'Headwind')}: ${summary.headwindPct}%`}
                      />
                    )}
                    {summary.crosswindPct > 0 && (
                      <div
                        style={{ width: `${summary.crosswindPct}%` }}
                        className="bg-amber-500 h-full"
                        title={`${tr(lang, 'Seitenwind', 'Crosswind')}: ${summary.crosswindPct}%`}
                      />
                    )}
                    {summary.tailwindPct > 0 && (
                      <div
                        style={{ width: `${summary.tailwindPct}%` }}
                        className="bg-emerald-600 h-full"
                        title={`${tr(lang, 'Rückenwind', 'Tailwind')}: ${summary.tailwindPct}%`}
                      />
                    )}
                    {summary.calmPct > 0 && (
                      <div
                        style={{ width: `${summary.calmPct}%` }}
                        className="bg-slate-400 h-full"
                        title={`${tr(lang, 'Windstill', 'Calm')}: ${summary.calmPct}%`}
                      />
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span className="text-red-600 dark:text-red-400">
                      {tr(lang, 'Gegen', 'Head')} {summary.headwindPct}%
                    </span>
                    <span className="text-amber-600 dark:text-amber-400">
                      {tr(lang, 'Seite', 'Cross')} {summary.crosswindPct}%
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {tr(lang, 'Rücken', 'Tail')} {summary.tailwindPct}%
                    </span>
                    <span>
                      {tr(lang, 'Ruhig', 'Calm')} {summary.calmPct}%
                    </span>
                  </div>
                </div>

                {/* Best Departure Window Optimizer (-2h to +3h, 0 Extra API Calls) */}
                {analysis.departureWindows.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {tr(lang, 'Startfenster vergleichen', 'Departure Window Comparison')}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, 'Klick verschiebt Start', 'Click shifts start')}
                      </span>
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {analysis.departureWindows.map((win) => {
                        const isSelected = win.offsetHours === 0;
                        const isBest = win.offsetHours === bestWindowOffset;
                        return (
                          <button
                            key={win.offsetHours}
                            type="button"
                            onClick={() => {
                              if (win.offsetHours !== 0) {
                                setSelectedTime(win.startTimeLabel);
                              }
                            }}
                            title={`${win.startTimeLabel} → ${win.finishTimeLabel} · ${formatTemp(win.avgTempC, unitSystem)} · ${win.maxPrecipProb}% rain`}
                            className={`py-2 px-1 rounded-lg border text-center transition-colors cursor-pointer ${
                              isSelected
                                ? 'border-indigo-600 dark:border-indigo-400 bg-indigo-50/80 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200'
                                : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/70 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            <div className="text-[11px] font-bold font-mono tabular-nums">
                              {win.startTimeLabel}
                            </div>
                            <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                              {safeConvertTemp(win.avgTempC, unitSystem)}°
                            </div>
                            <div
                              className={`text-[10px] font-mono tabular-nums ${
                                win.maxPrecipProb >= 55
                                  ? 'text-blue-600 dark:text-blue-400 font-semibold'
                                  : isBest
                                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                    : 'text-slate-400 dark:text-slate-500'
                              }`}
                            >
                              {isBest && win.maxPrecipProb < 45
                                ? tr(lang, 'Top', 'Best')
                                : `${win.maxPrecipProb}%`}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Route Distance Chart (Synced Hover With Map) */}
                {chartData.length > 1 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {overlayMode === 'rain'
                          ? tr(lang, 'Temperatur & Regenrisiko (km)', 'Temp & Rain Probability (km)')
                          : tr(lang, 'Temperatur & Gegen-/Rückenwind (km)', 'Temp & Head/Tailwind (km)')}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(lang, 'Hover zeigt Kartenpunkt', 'Hover syncs map')}
                      </span>
                    </div>
                    <div className="h-36 w-full">
                      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                        <ComposedChart
                          data={chartData}
                          margin={{ top: 6, right: 4, left: -24, bottom: 0 }}
                          onMouseMove={handleChartHover}
                          onMouseLeave={handleChartLeave}
                        >
                          <CartesianGrid
                            strokeDasharray="3 3"
                            vertical={false}
                            stroke="currentColor"
                            className="text-slate-200 dark:text-slate-800"
                          />
                          <XAxis
                            dataKey="distLabel"
                            tick={{ fontSize: 10 }}
                            stroke="#94a3b8"
                            tickLine={false}
                            axisLine={false}
                          />
                          <YAxis
                            yAxisId="left"
                            tick={{ fontSize: 10 }}
                            stroke="#94a3b8"
                            tickLine={false}
                            axisLine={false}
                          />
                          <YAxis
                            yAxisId="right"
                            orientation="right"
                            hide
                            domain={overlayMode === 'rain' ? [0, 100] : ['auto', 'auto']}
                          />
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || !payload.length) return null;
                              const cp: RouteWeatherCheckpoint = payload[0].payload.cp;
                              return (
                                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 shadow-md text-[11px] space-y-0.5">
                                  <div className="font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                                    km {cp.distKm.toFixed(1)} · {cp.arrivalLabel}
                                  </div>
                                  <div className="text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                                    {formatTemp(cp.tempC, unitSystem)} ({tr(lang, 'gefühlt', 'feels')}{' '}
                                    {formatTemp(cp.feelsLikeC, unitSystem)})
                                  </div>
                                  <div className="text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                                    {tr(lang, 'Wind', 'Wind')}: {formatSpeed(cp.windSpeedKmh, unitSystem, 0)}{' '}
                                    {windDirectionToCardinal(cp.windFromDeg)} (
                                    {cp.headwindKmh >= 0 ? '+' : ''}
                                    {cp.headwindKmh} {speedUnit(unitSystem)})
                                  </div>
                                  <div className="text-blue-600 dark:text-blue-400 font-mono tabular-nums">
                                    {tr(lang, 'Regen', 'Rain')}: {cp.precipProb}% · {cp.precipMm.toFixed(1)} mm
                                  </div>
                                </div>
                              );
                            }}
                          />
                          {overlayMode === 'rain' ? (
                            <Area
                              yAxisId="right"
                              type="monotone"
                              dataKey="precipProb"
                              fill="#3b82f6"
                              fillOpacity={0.18}
                              stroke="#2563eb"
                              strokeWidth={1.5}
                              isAnimationActive={false}
                            />
                          ) : (
                            <>
                              <ReferenceLine yAxisId="right" y={0} stroke="#94a3b8" strokeDasharray="2 2" />
                              <Bar
                                yAxisId="right"
                                dataKey="headwindKmh"
                                fill="#6366f1"
                                fillOpacity={0.32}
                                radius={[2, 2, 0, 0]}
                                barSize={12}
                                isAnimationActive={false}
                              />
                            </>
                          )}
                          <Line
                            yAxisId="left"
                            type="monotone"
                            dataKey="tempDisplay"
                            stroke="#d97706"
                            strokeWidth={2}
                            dot={{ r: 2.5, fill: '#d97706' }}
                            isAnimationActive={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* Deep-Dive Segmented Tabs: Timeline | Kit & Packing | Wind Physics */}
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70">
                    {(
                      [
                        { id: 'timeline', label: tr(lang, 'Etappen', 'Timeline') },
                        {
                          id: 'kit',
                          label: `${tr(lang, 'Kit', 'Kit')} (${checkedCount}/${analysis.kitItems.length})`,
                        },
                        { id: 'wind', label: tr(lang, 'Wind-Taktik', 'Wind') },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={`min-h-[36px] px-2 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                          activeTab === tab.id
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {/* TAB 1: Checkpoint Timeline Table */}
                  {activeTab === 'timeline' && (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
                      {analysis.checkpoints.map((cp) => {
                        const isFocused = focusedCheckpointIndex === cp.index;
                        const windSign = cp.headwindKmh >= 0 ? '+' : '';
                        return (
                          <button
                            key={cp.index}
                            type="button"
                            onClick={() => onFocusCheckpoint(isFocused ? null : cp, true)}
                            onMouseEnter={() => {
                              const pt = effectiveTrack.points[cp.pointIndex];
                              if (pt) onHoverPoint?.(pt);
                            }}
                            onMouseLeave={() => onHoverPoint?.(null)}
                            className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                              isFocused
                                ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              {renderConditionIcon(cp.condition, 15)}
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                                  <span className="font-mono tabular-nums">
                                    km {cp.distKm.toFixed(1)}
                                  </span>
                                  <span className="text-slate-400" aria-hidden="true">
                                    ·
                                  </span>
                                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                    {cp.arrivalLabel}
                                  </span>
                                  {cp.isSummit && (
                                    <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                                      {tr(lang, 'Gipfel', 'Summit')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  {cp.conditionDetail}
                                  {cp.ele !== undefined
                                    ? ` · ${formatElevation(cp.ele, unitSystem, lang, false)}`
                                    : ''}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                              <div className="text-right">
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {formatTemp(cp.tempC, unitSystem)}
                                </div>
                                {cp.precipProb >= 20 && (
                                  <div className="text-[10px] text-blue-600 dark:text-blue-400">
                                    {cp.precipProb}%
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center gap-1 min-w-[66px] justify-end">
                                <Navigation2
                                  size={13}
                                  style={{
                                    transform: `rotate(${cp.windFlowDeg}deg)`,
                                    color: cp.windColor,
                                  }}
                                  className="shrink-0"
                                />
                                <span
                                  className="font-semibold text-[11px]"
                                  style={{ color: cp.windColor }}
                                >
                                  {windSign}
                                  {Math.round(cp.headwindKmh)}
                                </span>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* TAB 2: Smart Kit & Packing Advisor */}
                  {activeTab === 'kit' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                          <button
                            type="button"
                            onClick={() => setSport('cycling')}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                              sport === 'cycling'
                                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {tr(lang, 'Radfahren', 'Cycling')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSport('running')}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                              sport === 'running'
                                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {tr(lang, 'Laufen', 'Running')}
                          </button>
                        </div>

                        {checkedCount > 0 && (
                          <button
                            type="button"
                            onClick={resetKitChecklist}
                            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white underline cursor-pointer"
                          >
                            {tr(lang, 'Zurücksetzen', 'Reset')}
                          </button>
                        )}
                      </div>

                      <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
                        {analysis.kitItems.map((item) => {
                          const isChecked = Boolean(checkedKitIds[item.id]);
                          const priorityLabel =
                            item.priority === 'essential'
                              ? tr(lang, 'Pflicht', 'Essential')
                              : item.priority === 'packable'
                                ? tr(lang, 'Einpacken', 'Packable')
                                : tr(lang, 'Empfohlen', 'Recommended');
                          const priorityClass =
                            item.priority === 'essential'
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : item.priority === 'packable'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400';

                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => toggleKitItem(item.id)}
                              className={`w-full px-3 py-2.5 flex items-start gap-2.5 text-left transition-colors cursor-pointer ${
                                isChecked
                                  ? 'bg-slate-50/80 dark:bg-slate-900/40 opacity-65'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                              }`}
                            >
                              <span
                                className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                                  isChecked
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : 'border-slate-300 dark:border-slate-600'
                                }`}
                              >
                                {isChecked && <Check size={11} strokeWidth={3} />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-2">
                                  <span
                                    className={`text-xs font-semibold ${
                                      isChecked
                                        ? 'line-through text-slate-500'
                                        : 'text-slate-900 dark:text-white'
                                    }`}
                                  >
                                    {lang === 'en' ? item.titleEn : item.titleDe}
                                  </span>
                                  <span className={`text-[10px] font-semibold shrink-0 ${priorityClass}`}>
                                    {priorityLabel}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                                  {lang === 'en' ? item.reasonEn : item.reasonDe}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* TAB 3: Wind Physics & Tactical Summary */}
                  {activeTab === 'wind' && (
                    <div className="space-y-3">
                      <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                        <div className="px-3 py-2.5 flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">
                            {tr(lang, 'Hauptwindrichtung', 'Prevailing wind')}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {summary.dominantWindCardinal} · {formatSpeed(summary.avgWindSpeedKmh, unitSystem, 1)}
                          </span>
                        </div>
                        <div className="px-3 py-2.5 flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">
                            {tr(lang, 'Stärkste Böe', 'Peak gust')}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {formatSpeed(summary.maxGustKmh, unitSystem, 0)} @ km{' '}
                            {summary.maxGustDistKm.toFixed(1)}
                          </span>
                        </div>
                        <div className="px-3 py-2.5 flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">
                            {tr(lang, 'Max. Seitenwind', 'Peak crosswind')}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                            {formatSpeed(summary.maxCrosswindKmh, unitSystem, 0)} @ km{' '}
                            {summary.maxCrosswindDistKm.toFixed(1)}
                          </span>
                        </div>
                        <div className="px-3 py-2.5 flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">
                            {tr(lang, 'Trinkempfehlung', 'Hydration target')}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {summary.fluidMlPerHour} ml/h · {summary.avgHumidity}% RH
                          </span>
                        </div>
                        {summary.sunriseIso && summary.sunsetIso && (
                          <div className="px-3 py-2.5 flex items-center justify-between">
                            <span className="text-slate-500 dark:text-slate-400">
                              {tr(lang, 'Tageslicht', 'Daylight window')}
                            </span>
                            <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                              {summary.sunriseIso.slice(11, 16)} – {summary.sunsetIso.slice(11, 16)}
                            </span>
                          </div>
                        )}
                      </div>

                      {onApplyWindToPacing && (
                        <button
                          type="button"
                          onClick={() => {
                            onApplyWindToPacing(summary.netHeadwindKmh);
                            setPacingAppliedFeedback(true);
                            setTimeout(() => setPacingAppliedFeedback(false), 2400);
                          }}
                          className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <Gauge size={14} />
                          <span>
                            {pacingAppliedFeedback
                              ? tr(lang, 'Wind in Pacing-Simulator übernommen', 'Applied to Pacing Simulator')
                              : tr(
                                  lang,
                                  `Netto-Wind (${summary.netHeadwindKmh > 0 ? '+' : ''}${summary.netHeadwindKmh} km/h) im Pacing öffnen`,
                                  `Open Pacing Simulator with ${summary.netHeadwindKmh > 0 ? '+' : ''}${summary.netHeadwindKmh} km/h wind`
                                )}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Source Attribution Footer */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
                  <span>Open-Meteo Hourly · OSM Nominatim</span>
                  {analysis.checkpoints[0] && (
                    <a
                      href={`https://open-meteo.com/en/forecast?latitude=${analysis.checkpoints[0].lat.toFixed(3)}&longitude=${analysis.checkpoints[0].lng.toFixed(3)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      <span>Open-Meteo</span>
                      <ExternalLink size={10} />
                    </a>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
