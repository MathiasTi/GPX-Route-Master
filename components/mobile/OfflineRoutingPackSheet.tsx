import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  HardDrive,
  Loader2,
  Map as MapIcon,
  RefreshCw,
  Trash2,
  WifiOff,
  X
} from 'lucide-react';
import { MAP_LAYERS, MapLayer, type GPXTrack } from '../../types';
import {
  computeCorridorTileCoords,
  simplifyTrackForCorridor,
  type OfflineCorridorGraph,
  type OfflineTrackPackSummary,
  type OfflineTrackRoutingPack
} from '../../utils/offlineCorridorRouting';
import { apiFetch, getApiUrl } from '../../utils/api';
import {
  deleteOfflineTrackPack,
  getOfflineTrackPack,
  prefetchCorridorMapTiles,
  saveOfflineTrackPack,
  toOfflinePackSummary,
  type TilePrefetchProgress
} from '../../utils/offlinePackDb';

interface OfflineRoutingPackSheetProps {
  isOpen: boolean;
  track: GPXTrack | null;
  activeLayer: MapLayer;
  isDark?: boolean;
  language?: 'de' | 'en';
  onClose: () => void;
  onPackChanged?: (trackId: string, summary: OfflineTrackPackSummary | null) => void;
}

type DownloadStage = 'idle' | 'fetching-graph' | 'caching-tiles' | 'saving' | 'done';

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0,1 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}

export const OfflineRoutingPackSheet: React.FC<OfflineRoutingPackSheetProps> = ({
  isOpen,
  track,
  activeLayer,
  isDark = false,
  language = 'de',
  onClose,
  onPackChanged
}) => {
  const isEn = language === 'en';
  const [bufferMeters, setBufferMeters] = useState<1500 | 2500>(1500);
  const [includeTiles, setIncludeTiles] = useState<boolean>(true);
  const [existingPack, setExistingPack] = useState<OfflineTrackPackSummary | null>(null);
  const [isLoadingPack, setIsLoadingPack] = useState<boolean>(false);
  const [stage, setStage] = useState<DownloadStage>('idle');
  const [tileProgress, setTileProgress] = useState<TilePrefetchProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const trackId = track?.id ?? null;

  useEffect(() => {
    if (!isOpen || !trackId) return;
    let cancelled = false;
    setIsLoadingPack(true);
    setErrorMessage(null);
    setStage('idle');
    setTileProgress(null);

    getOfflineTrackPack(trackId)
      .then((pack) => {
        if (cancelled) return;
        if (pack) {
          setExistingPack(toOfflinePackSummary(pack));
          setBufferMeters(pack.bufferMeters >= 2000 ? 2500 : 1500);
        } else {
          setExistingPack(null);
        }
      })
      .catch(() => {
        if (!cancelled) setExistingPack(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPack(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, trackId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const tileEstimate = useMemo(() => {
    if (!track || !track.points || track.points.length < 2) {
      return { tiles: [], truncated: false, estimatedBytes: 0 };
    }
    const result = computeCorridorTileCoords(
      track.points,
      [12, 13, 14, 15],
      bufferMeters,
      450
    );
    // Average raster OSM/Topo tile ~24 KB; corridor graph ~350-950 KB
    const safeDistKm = Number.isFinite(track.distance) ? track.distance : 0;
    const graphEstimateBytes = Math.round(
      Math.max(280_000, Math.min(2_200_000, safeDistKm * (bufferMeters === 2500 ? 32_000 : 18_000)))
    );
    const tilesEstimateBytes = includeTiles ? result.tiles.length * 24_000 : 0;
    return {
      tiles: result.tiles,
      truncated: result.truncated,
      estimatedBytes: graphEstimateBytes + tilesEstimateBytes
    };
  }, [track, bufferMeters, includeTiles]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStage('idle');
    setTileProgress(null);
  }, []);

  const handleDownload = useCallback(async () => {
    if (!track || !track.points || track.points.length < 2) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMessage(
        isEn
          ? 'You are currently offline. Connect briefly to download this track pack.'
          : 'Du bist aktuell offline. Stelle kurz eine Verbindung her, um das Offline-Paket zu laden.'
      );
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorMessage(null);
    setStage('fetching-graph');
    setTileProgress(null);

    try {
      const skeleton = simplifyTrackForCorridor(track.points, 85);
      const res = await apiFetch(getApiUrl('/api/routing/offline-corridor'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
          points: skeleton,
          bufferMeters
        }),
        signal: controller.signal
      });

      const payload = (await res.json().catch(() => null)) as {
        success?: boolean;
        graph?: OfflineCorridorGraph;
        error?: string;
      } | null;

      if (!res.ok || !payload?.success || !payload.graph) {
        throw new Error(
          payload?.error ||
            (isEn
              ? 'Could not download road & trail corridor.'
              : 'Straßen- und Wegenetz konnte nicht geladen werden.')
        );
      }

      const graph = payload.graph;
      if (graph.stats.nodeCount < 2 || graph.stats.edgeCount === 0) {
        throw new Error(
          isEn
            ? 'No routable roads or trails found in this corridor.'
            : 'Keine routingfähigen Straßen oder Wege in diesem Korridor gefunden.'
        );
      }

      let tilesCachedCount = 0;
      let tilesBytes = 0;

      if (includeTiles && tileEstimate.tiles.length > 0) {
        setStage('caching-tiles');
        const layerCfg = MAP_LAYERS[activeLayer] ?? MAP_LAYERS[MapLayer.OSM];
        const tileResult = await prefetchCorridorMapTiles({
          layerId: layerCfg.id,
          urlTemplate: layerCfg.url,
          tiles: tileEstimate.tiles,
          concurrency: 4,
          signal: controller.signal,
          onProgress: (p) => setTileProgress(p)
        });

        if (controller.signal.aborted) return;
        tilesCachedCount = tileResult.cachedHit + tileResult.downloaded;
        tilesBytes = tileResult.bytesDownloaded;
      }

      if (controller.signal.aborted) return;
      setStage('saving');

      const pack: OfflineTrackRoutingPack = {
        trackId: track.id,
        trackName: track.name,
        trackDistanceKm: Number((track.distance || 0).toFixed(2)),
        downloadedAt: new Date().toISOString(),
        bufferMeters,
        graph,
        tilesCachedCount,
        tileLayerId: includeTiles ? activeLayer : undefined,
        tileZoomRange: includeTiles ? [12, 15] : undefined,
        estimatedTotalBytes: graph.stats.estimatedBytes + tilesBytes
      };

      await saveOfflineTrackPack(pack);
      const summary = toOfflinePackSummary(pack);
      setExistingPack(summary);
      setStage('done');
      onPackChanged?.(track.id, summary);
    } catch (err: any) {
      if (controller.signal.aborted) {
        setStage('idle');
        return;
      }
      setStage('idle');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : isEn
          ? 'Download failed.'
          : 'Download fehlgeschlagen.'
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }, [track, bufferMeters, includeTiles, tileEstimate.tiles, activeLayer, isEn, onPackChanged]);

  const handleDelete = useCallback(async () => {
    if (!track) return;
    try {
      await deleteOfflineTrackPack(track.id);
      setExistingPack(null);
      setStage('idle');
      setTileProgress(null);
      setErrorMessage(null);
      onPackChanged?.(track.id, null);
    } catch {
      setErrorMessage(
        isEn ? 'Could not remove offline pack.' : 'Offline-Paket konnte nicht gelöscht werden.'
      );
    }
  }, [track, isEn, onPackChanged]);

  const isBusy = stage === 'fetching-graph' || stage === 'caching-tiles' || stage === 'saving';

  useEffect(() => {
    if (!isOpen || isBusy) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen || !track) return null;

  const tilePct =
    tileProgress && tileProgress.total > 0
      ? Math.round((tileProgress.completed / tileProgress.total) * 100)
      : 0;

  return (
    <div
      id="offline-routing-pack-sheet"
      className="fixed inset-0 z-[1200] flex items-end justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Offline Routing Pack' : 'Offline-Routing-Paket'}
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label={isEn ? 'Close' : 'Schließen'}
        onClick={() => {
          if (!isBusy) onClose();
        }}
        className="absolute inset-0 bg-slate-950/60"
      />

      {/* Bottom Sheet Surface */}
      <div
        className={`relative z-10 w-full max-w-lg rounded-t-3xl border-t px-4 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] max-h-[86dvh] overflow-y-auto shadow-2xl ${
          isDark
            ? 'bg-slate-900 border-slate-700/80 text-slate-100'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        {/* Drag Handle */}
        <div className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-slate-400/50" />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-500">
              <WifiOff className="w-3.5 h-3.5" />
              <span>{isEn ? 'Mobile Offline Routing' : 'Mobiles Offline-Routing'}</span>
            </div>
            <h3 className="text-base font-bold leading-snug truncate mt-0.5">
              {track.name}
            </h3>
            <p className={`text-xs font-mono tabular-nums mt-0.5 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
              {(track.distance || 0).toFixed(1)} km · +{Math.round(track.ascent || 0)} m
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label={isEn ? 'Close sheet' : 'Schließen'}
            className={`min-w-[44px] min-h-[44px] rounded-2xl flex items-center justify-center border transition-colors ${
              isDark
                ? 'border-slate-700 text-slate-300 active:bg-slate-800 disabled:opacity-40'
                : 'border-slate-200 text-slate-600 active:bg-slate-100 disabled:opacity-40'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Existing Pack Status */}
        {isLoadingPack ? (
          <div className={`py-4 flex items-center gap-2 text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isEn ? 'Checking offline storage...' : 'Prüfe Offline-Speicher...'}</span>
          </div>
        ) : existingPack ? (
          <div
            className={`mb-4 rounded-2xl border p-3.5 ${
              isDark
                ? 'bg-emerald-950/35 border-emerald-500/35'
                : 'bg-emerald-50/80 border-emerald-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{isEn ? 'Offline Routing Ready' : 'Offline-Routing bereit'}</span>
              </div>
              <span className="text-xs font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-300">
                {formatBytesMb(existingPack.estimatedTotalBytes)}
              </span>
            </div>
            <div className={`mt-2 grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums ${isDark ? 'text-slate-300' : 'text-slate-700'}`}>
              <div>
                <div className="text-[10px] uppercase tracking-wider opacity-65">
                  {isEn ? 'Corridor' : 'Korridor'}
                </div>
                <div className="font-semibold">{(existingPack.bufferMeters / 1000).toFixed(1)} km</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider opacity-65">
                  {isEn ? 'Road Edges' : 'Wegsegmente'}
                </div>
                <div className="font-semibold">{existingPack.edgeCount.toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider opacity-65">
                  {isEn ? 'Map Tiles' : 'Kacheln'}
                </div>
                <div className="font-semibold">{existingPack.tilesCachedCount}</div>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                id="btn-offline-pack-delete"
                onClick={handleDelete}
                disabled={isBusy}
                className={`min-h-[44px] flex-1 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  isDark
                    ? 'border-rose-500/35 text-rose-300 active:bg-rose-950/60 disabled:opacity-40'
                    : 'border-rose-200 text-rose-700 bg-white active:bg-rose-50 disabled:opacity-40'
                }`}
              >
                <Trash2 className="w-4 h-4" />
                <span>{isEn ? 'Remove Pack' : 'Paket löschen'}</span>
              </button>
            </div>
          </div>
        ) : (
          <p className={`mb-4 text-xs leading-relaxed ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
            {isEn
              ? 'Downloads the OpenStreetMap road & trail network around this GPX track directly to your phone so turn-by-turn approach and automatic off-route rerouting keep working with zero signal.'
              : 'Lädt das OpenStreetMap Straßen- und Wegenetz rund um diesen GPX-Track direkt auf dein Smartphone, sodass Anfahrt und automatisches Rerouting komplett ohne Mobilfunknetz funktionieren.'}
          </p>
        )}

        {/* Corridor Width Selector */}
        <div className="mb-4">
          <div className={`text-[11px] font-bold uppercase tracking-wider mb-2 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
            {isEn ? 'Corridor Width Around Track' : 'Korridorbreite um den Track'}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {([1500, 2500] as const).map((val) => {
              const selected = bufferMeters === val;
              return (
                <button
                  key={val}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setBufferMeters(val)}
                  className={`min-h-[48px] rounded-2xl border px-3 py-2 text-left transition-colors ${
                    selected
                      ? isDark
                        ? 'border-emerald-500 bg-emerald-950/50 text-emerald-200'
                        : 'border-emerald-600 bg-emerald-50 text-emerald-900'
                      : isDark
                      ? 'border-slate-700 bg-slate-800/50 text-slate-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="text-xs font-bold font-mono tabular-nums">
                    {val === 1500 ? '1,5 km' : '2,5 km'}
                  </div>
                  <div className="text-[11px] opacity-75">
                    {val === 1500
                      ? isEn
                        ? 'Standard · Compact'
                        : 'Standard · Kompakt'
                      : isEn
                      ? 'Wide · Extra detours'
                      : 'Breit · Mehr Umwege'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Optional Map Tiles Toggle */}
        <button
          type="button"
          disabled={isBusy}
          onClick={() => setIncludeTiles((prev) => !prev)}
          aria-pressed={includeTiles}
          className={`w-full min-h-[52px] mb-4 rounded-2xl border px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
            isDark
              ? 'border-slate-700 bg-slate-800/40 text-slate-200'
              : 'border-slate-200 bg-slate-50/80 text-slate-800'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <MapIcon className="w-4 h-4 shrink-0 text-sky-500" />
            <div className="min-w-0">
              <div className="text-xs font-bold">
                {isEn ? 'Cache Offline Map Tiles (Z12–15)' : 'Kartenkacheln speichern (Zoom 12–15)'}
              </div>
              <div className={`text-[11px] font-mono tabular-nums truncate ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                {activeLayer} · {tileEstimate.tiles.length} {isEn ? 'tiles' : 'Kacheln'}
                {tileEstimate.truncated ? ' (max)' : ''}
              </div>
            </div>
          </div>
          <span
            className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
              includeTiles ? 'bg-emerald-500 justify-end' : isDark ? 'bg-slate-700 justify-start' : 'bg-slate-300 justify-start'
            }`}
          >
            <span className="w-5 h-5 rounded-full bg-white shadow-sm" />
          </span>
        </button>

        {/* Estimated Size Summary */}
        <div className={`mb-4 flex items-center justify-between text-xs px-1 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
          <span className="flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5" />
            <span>{isEn ? 'Estimated device storage' : 'Geschätzter Speicherbedarf'}</span>
          </span>
          <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
            ~{formatBytesMb(tileEstimate.estimatedBytes)}
          </span>
        </div>

        {/* Live Progress Indicator */}
        {isBusy && (
          <div
            className={`mb-4 rounded-2xl border p-3 ${
              isDark ? 'border-slate-700 bg-slate-800/70' : 'border-slate-200 bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-semibold mb-2">
              <span className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
                {stage === 'fetching-graph'
                  ? isEn
                    ? 'Downloading road & trail graph...'
                    : 'Lade Straßen- & Wegenetz...'
                  : stage === 'caching-tiles'
                  ? isEn
                    ? `Caching map tiles (${tileProgress?.completed ?? 0}/${tileProgress?.total ?? tileEstimate.tiles.length})...`
                    : `Speichere Kartenkacheln (${tileProgress?.completed ?? 0}/${tileProgress?.total ?? tileEstimate.tiles.length})...`
                  : isEn
                  ? 'Saving pack to device...'
                  : 'Speichere Paket auf Gerät...'}
              </span>
              {stage === 'caching-tiles' && (
                <span className="font-mono tabular-nums">{tilePct}%</span>
              )}
            </div>
            <div className="h-2 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-slate-700">
              <div
                className="h-full bg-emerald-500 transition-all duration-200"
                style={{
                  width:
                    stage === 'fetching-graph'
                      ? '25%'
                      : stage === 'caching-tiles'
                      ? `${Math.max(25, Math.min(95, 25 + tilePct * 0.7))}%`
                      : '98%'
                }}
              />
            </div>
          </div>
        )}

        {/* Error Banner */}
        {errorMessage && (
          <div className="mb-4 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-300">
            {errorMessage}
          </div>
        )}

        {/* Primary Action Row */}
        <div className="flex items-center gap-2">
          {isBusy ? (
            <button
              type="button"
              id="btn-offline-pack-cancel"
              onClick={handleCancel}
              className="min-h-[48px] w-full rounded-2xl border border-slate-300 dark:border-slate-600 font-bold text-sm text-slate-700 dark:text-slate-200 active:scale-[0.99] transition-transform"
            >
              {isEn ? 'Cancel Download' : 'Download abbrechen'}
            </button>
          ) : (
            <button
              type="button"
              id="btn-offline-pack-download"
              onClick={handleDownload}
              className="min-h-[48px] w-full rounded-2xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              {existingPack ? (
                <>
                  <RefreshCw className="w-4 h-4" />
                  <span>{isEn ? 'Update Offline Pack' : 'Offline-Paket aktualisieren'}</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>{isEn ? 'Download Offline Pack' : 'Offline-Paket herunterladen'}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
