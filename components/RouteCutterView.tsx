import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents
} from 'react-leaflet';
import L from 'leaflet';

const LeafletMapContainer = MapContainer as any;
const LeafletTileLayer = TileLayer as any;
const LeafletMarker = Marker as any;
const LeafletPolyline = Polyline as any;
import {
  ArrowLeftRight,
  BedDouble,
  Building2,
  Check,
  Compass,
  Crosshair,
  Download,
  Flag,
  Loader2,
  Map as MapIcon,
  MapPin,
  Mountain,
  Navigation,
  Plus,
  Redo2,
  RotateCcw,
  Route,
  Save,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Undo2,
  Upload,
  Wand2,
  X
} from 'lucide-react';
import {
  MAP_LAYERS,
  MapLayer,
  type GPXPoint,
  type GPXTrack,
  type TrackWaypoint,
  type TrackWaypointCategory
} from '../types';
import { apiFetch, getApiUrl } from '../utils/api';
import {
  calculatePowerStats,
  downloadTrackAsGPX,
  hasRealGpsData,
  parseGPX,
  preCheckGpxUploadContent,
  reverseTrack,
  sanitizePlainText,
  sanitizeTrackMetadata,
  shiftLoopStartTrack
} from '../utils/gpxUtils';
import { triggerHaptic } from '../utils/haptics';
import { resolveTrackRoutingProfile } from '../utils/liveNavigation';
import { simplifyTrackForCorridor } from '../utils/offlineCorridorRouting';
import {
  WAYPOINT_CATEGORY_META,
  computeAutoSplitCuts,
  computeCumulativeDistancesKm,
  computeCutterStageSegments,
  computeLocalReshapeWindow,
  computeSmartRejoinWindow,
  createWaypointFromCorridorStop,
  estimateStageDurationSeconds,
  exciseAndSpliceTrack,
  findNearestPointIndexOnTrack,
  formatStageDuration,
  formatStopSubTypeLabel,
  moveSplitCutToIndex,
  normalizeSplitCuts,
  projectWaypointToTrack,
  spliceRouteToStop,
  splitDetourPolylineAtStop,
  trimTrackToRange,
  type CorridorStopKind,
  type CutterSplitCut,
  type CutterStageSegment,
  type RouteCorridorStop,
  type StopRouteMode
} from '../utils/routeCutter';
import type { ValhallaRouteProfile } from '../utils/valhallaRouting';
import { decimatePolylineForDisplay } from '../utils/mapDecimation';
import { CutterElevationScrubber } from './cutter/CutterElevationScrubber';
import { CutterMapFloatingTools } from './cutter/CutterMapFloatingTools';
import {
  ALL_VALHALLA_PROFILES,
  CutterProfileCompareStrip,
  PROFILE_META,
  type ProfileCompareMap
} from './cutter/CutterProfileCompareStrip';
import { CutterStagesPanel } from './cutter/CutterStagesPanel';
import {
  CutterStopRoutePreviewCard,
  type StopRoutePreviewData
} from './cutter/CutterStopRoutePreviewCard';

type CutterMode = 'trim' | 'split' | 'excise' | 'waypoints';

interface ShapingViaPoint {
  id: string;
  lat: number;
  lng: number;
}

interface CutterHistorySnapshot {
  workingTrack: GPXTrack;
  splitCuts: CutterSplitCut[];
  waypoints: TrackWaypoint[];
  stageTitleOverrides: Record<number, string>;
}

interface BridgePreview {
  startIndex: number;
  endIndex: number;
  profile: ValhallaRouteProfile | 'direct';
  viaSignature: string;
  points: GPXPoint[];
  distanceKm: number;
  ascentM: number;
}

export interface RouteCutterViewProps {
  tracks: GPXTrack[];
  initialTrackId?: string | null;
  activeLayer: MapLayer;
  isDark?: boolean;
  language?: 'de' | 'en';
  ftp: number;
  userWeight: number;
  estimatedSpeed: number;
  onApplyTrackToWorkspace: (track: GPXTrack, replaceExisting?: boolean) => void;
  onSaveTrackToPlannedTours: (track: GPXTrack) => Promise<boolean>;
  onNavigateToMap?: () => void;
}

function escapePinHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createPinIcon(bgHex: string, labelText: string, size = 26): L.DivIcon {
  const safeBg = /^#[0-9a-fA-F]{3,8}$/.test(bgHex) ? bgHex : '#4f46e5';
  const safeLabel = escapePinHtml(sanitizePlainText(labelText, 4));
  const safeSize = Math.max(12, Math.min(44, Math.round(size)));
  return L.divIcon({
    className: 'route-cutter-pin',
    html: `<div style="width:${safeSize}px;height:${safeSize}px;border-radius:9999px;background:${safeBg};color:#ffffff;border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:${safeSize >= 26 ? 11 : 10}px;font-weight:800;line-height:1;">${safeLabel}</div>`,
    iconSize: [safeSize, safeSize],
    iconAnchor: [safeSize / 2, safeSize / 2]
  });
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

const CutterMapBoundsController: React.FC<{
  boundsPoints: readonly GPXPoint[];
  fitVersion: number;
  mapRef: React.MutableRefObject<L.Map | null>;
  layoutKey: string;
}> = ({ boundsPoints, fitVersion, mapRef, layoutKey }) => {
  const map = useMap();

  useEffect(() => {
    mapRef.current = map;
    return () => {
      if (mapRef.current === map) {
        mapRef.current = null;
      }
    };
  }, [map, mapRef]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      map.invalidateSize({ animate: false });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [map, layoutKey]);

  useEffect(() => {
    if (!boundsPoints || boundsPoints.length < 2) return;
    const latLngs = boundsPoints
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
      .map((p) => [p.lat, p.lng] as [number, number]);
    if (latLngs.length < 2) return;
    const bounds = L.latLngBounds(latLngs);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15, animate: true });
    }
  }, [map, boundsPoints, fitVersion]);
  return null;
};

const CutterMapClickBridge: React.FC<{
  onMapClick: (lat: number, lng: number) => void;
}> = ({ onMapClick }) => {
  useMapEvents({
    click(e) {
      onMapClick(e.latlng.lat, e.latlng.lng);
    }
  });
  return null;
};

export const RouteCutterView: React.FC<RouteCutterViewProps> = ({
  tracks,
  initialTrackId = null,
  activeLayer,
  isDark = false,
  language = 'de',
  ftp,
  userWeight,
  estimatedSpeed,
  onApplyTrackToWorkspace,
  onSaveTrackToPlannedTours,
  onNavigateToMap
}) => {
  const isEn = language === 'en';
  const t = useCallback((de: string, en: string) => (isEn ? en : de), [isEn]);

  const gpsTracks = useMemo(
    () => tracks.filter((tr) => tr && hasRealGpsData(tr) && tr.points.length >= 2),
    [tracks]
  );

  const [selectedSourceId, setSelectedSourceId] = useState<string>(() => {
    if (initialTrackId && gpsTracks.some((tr) => tr.id === initialTrackId)) {
      return initialTrackId;
    }
    return gpsTracks[0]?.id || '';
  });

  const [sourceTrack, setSourceTrack] = useState<GPXTrack | null>(() => {
    if (initialTrackId) {
      const match = gpsTracks.find((tr) => tr.id === initialTrackId);
      if (match) return match;
    }
    return gpsTracks[0] ?? null;
  });

  const [workingTrack, setWorkingTrack] = useState<GPXTrack | null>(() => sourceTrack);
  const [historyPast, setHistoryPast] = useState<CutterHistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<CutterHistorySnapshot[]>([]);

  const [mode, setMode] = useState<CutterMode>('split');
  const [rangeStartIdx, setRangeStartIdx] = useState<number>(0);
  const [rangeEndIdx, setRangeEndIdx] = useState<number>(() =>
    sourceTrack ? Math.max(1, sourceTrack.points.length - 1) : 0
  );
  const [splitCuts, setSplitCuts] = useState<CutterSplitCut[]>([]);
  const [stageTitleOverrides, setStageTitleOverrides] = useState<Record<number, string>>({});
  const [waypoints, setWaypoints] = useState<TrackWaypoint[]>(
    () => sourceTrack?.waypoints || []
  );

  // Corridor Stops (Towns & Hotels) + Live OSM Search
  const [corridorStops, setCorridorStops] = useState<RouteCorridorStop[]>([]);
  const [searchStops, setSearchStops] = useState<RouteCorridorStop[]>([]);
  const [stopsBufferMeters, setStopsBufferMeters] = useState<1500 | 2500>(1500);
  const [isLoadingStops, setIsLoadingStops] = useState<boolean>(false);
  const [isSearchingStops, setIsSearchingStops] = useState<boolean>(false);
  const [stopsError, setStopsError] = useState<string | null>(null);
  const [stopSearchError, setStopSearchError] = useState<string | null>(null);
  const [hasSubmittedStopSearch, setHasSubmittedStopSearch] = useState<boolean>(false);
  const [stopFilter, setStopFilter] = useState<'all' | CorridorStopKind>('all');
  const [stopSearch, setStopSearch] = useState<string>('');
  const stopsAbortRef = useRef<AbortController | null>(null);
  const stopSearchAbortRef = useRef<AbortController | null>(null);

  // Auto-Split controls
  const [autoSplitMode, setAutoSplitMode] = useState<'by-distance' | 'by-count'>('by-distance');
  const [autoSplitKm, setAutoSplitKm] = useState<number>(70);
  const [autoSplitCount, setAutoSplitCount] = useState<number>(3);
  const [autoSnapToStops, setAutoSnapToStops] = useState<boolean>(true);
  const [autoPreferHotels, setAutoPreferHotels] = useState<boolean>(false);

  // Excise & Valhalla Bridge / Reshape state
  const [bridgeProfile, setBridgeProfile] = useState<ValhallaRouteProfile>('road');
  const [bridgePreview, setBridgePreview] = useState<BridgePreview | null>(null);
  const [bridgeViaPoints, setBridgeViaPoints] = useState<ShapingViaPoint[]>([]);
  const [bridgeCompareMap, setBridgeCompareMap] = useState<ProfileCompareMap>({});
  const [hoveredBridgeCompareProfile, setHoveredBridgeCompareProfile] =
    useState<ValhallaRouteProfile | null>(null);
  const [isComparingBridgeProfiles, setIsComparingBridgeProfiles] = useState<boolean>(false);
  const [isCalculatingBridge, setIsCalculatingBridge] = useState<boolean>(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const bridgeAbortRef = useRef<AbortController | null>(null);
  const bridgeCompareAbortRef = useRef<AbortController | null>(null);
  const bridgeAutoSnapTimerRef = useRef<number | null>(null);

  // Route-to-Stop (Town / Hotel) state including Smart Rejoin & Profile Comparison
  const [stopRouteTarget, setStopRouteTarget] = useState<RouteCorridorStop | null>(null);
  const [stopRouteMode, setStopRouteMode] = useState<StopRouteMode>('smart-rejoin');
  const [stopRouteProfile, setStopRouteProfile] = useState<ValhallaRouteProfile>(() =>
    sourceTrack ? resolveTrackRoutingProfile(sourceTrack) : 'road'
  );
  const [stopRouteDepartIdx, setStopRouteDepartIdx] = useState<number | null>(null);
  const [stopRouteRejoinIdx, setStopRouteRejoinIdx] = useState<number | null>(null);
  const [smartRejoinSplit, setSmartRejoinSplit] = useState<boolean>(true);
  const [stopRouteViaPoints, setStopRouteViaPoints] = useState<ShapingViaPoint[]>([]);
  const [stopCompareMap, setStopCompareMap] = useState<ProfileCompareMap>({});
  const [hoveredStopCompareProfile, setHoveredStopCompareProfile] =
    useState<ValhallaRouteProfile | null>(null);
  const [isComparingStopProfiles, setIsComparingStopProfiles] = useState<boolean>(false);
  const [stopRoutePreview, setStopRoutePreview] = useState<StopRoutePreviewData | null>(null);
  const [isCalculatingStopRoute, setIsCalculatingStopRoute] = useState<boolean>(false);
  const [stopRouteError, setStopRouteError] = useState<string | null>(null);
  const stopRouteAbortRef = useRef<AbortController | null>(null);
  const stopCompareAbortRef = useRef<AbortController | null>(null);

  // Map-First Studio Layout & Ergonomics state
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(true);
  const [isElevationExpanded, setIsElevationExpanded] = useState<boolean>(true);
  const [autoSnapEnabled, setAutoSnapEnabled] = useState<boolean>(true);
  const [showShortcutHelp, setShowShortcutHelp] = useState<boolean>(false);
  const mapInstanceRef = useRef<L.Map | null>(null);

  // Waypoint composer state
  const [draftWptLatLng, setDraftWptLatLng] = useState<{
    lat: number;
    lng: number;
    ele?: number;
    km?: number;
  } | null>(null);
  const [draftWptName, setDraftWptName] = useState<string>('');
  const [draftWptCategory, setDraftWptCategory] = useState<TrackWaypointCategory>('hotel');
  const [draftWptNote, setDraftWptNote] = useState<string>('');
  const [editingWptId, setEditingWptId] = useState<string | null>(null);

  // Focused stage / hover sync / save feedback
  const [focusedStageIdx, setFocusedStageIdx] = useState<number | null>(null);
  const [fitVersion, setFitVersion] = useState<number>(1);
  const [fitPointsOverride, setFitPointsOverride] = useState<readonly GPXPoint[] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [stageSaveStatus, setStageSaveStatus] = useState<Record<string, 'saving' | 'saved'>>({});
  const [isBatchSaving, setIsBatchSaving] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSyncedInitialTrackIdRef = useRef<string | null>(
    initialTrackId && gpsTracks.some((tr) => tr.id === initialTrackId) ? initialTrackId : null
  );
  const downloadTimersRef = useRef<number[]>([]);

  const clearTransientRoutingPreviews = useCallback(() => {
    bridgeAbortRef.current?.abort();
    bridgeCompareAbortRef.current?.abort();
    stopRouteAbortRef.current?.abort();
    stopCompareAbortRef.current?.abort();
    if (bridgeAutoSnapTimerRef.current !== null) {
      window.clearTimeout(bridgeAutoSnapTimerRef.current);
      bridgeAutoSnapTimerRef.current = null;
    }
    setIsCalculatingBridge(false);
    setIsComparingBridgeProfiles(false);
    setIsCalculatingStopRoute(false);
    setIsComparingStopProfiles(false);
    setBridgePreview(null);
    setBridgeError(null);
    setBridgeViaPoints([]);
    setBridgeCompareMap({});
    setHoveredBridgeCompareProfile(null);
    setStopRouteTarget(null);
    setStopRoutePreview(null);
    setStopRouteError(null);
    setStopRouteDepartIdx(null);
    setStopRouteRejoinIdx(null);
    setStopRouteViaPoints([]);
    setStopCompareMap({});
    setHoveredStopCompareProfile(null);
  }, []);

  const loadTrackIntoCutter = useCallback(
    (track: GPXTrack) => {
      stopsAbortRef.current?.abort();
      stopSearchAbortRef.current?.abort();
      clearTransientRoutingPreviews();
      setIsLoadingStops(false);
      setIsSearchingStops(false);
      setSelectedSourceId(track.id);
      setSourceTrack(track);
      setWorkingTrack(track);
      setHistoryPast([]);
      setHistoryFuture([]);
      setRangeStartIdx(0);
      setRangeEndIdx(Math.max(1, track.points.length - 1));
      setSplitCuts([]);
      setStageTitleOverrides({});
      setWaypoints(track.waypoints || []);
      setCorridorStops([]);
      setSearchStops([]);
      setStopsError(null);
      setStopSearchError(null);
      setHasSubmittedStopSearch(false);
      setStopSearch('');
      const defaultProf = resolveTrackRoutingProfile(track);
      setBridgeProfile(defaultProf);
      setStopRouteProfile(defaultProf);
      setFocusedStageIdx(null);
      setHoverIdx(null);
      setStageSaveStatus({});
      setDraftWptLatLng(null);
      setEditingWptId(null);
      setFitPointsOverride(track.points);
      setFitVersion((v) => v + 1);
      setStatusBanner(null);
    },
    [clearTransientRoutingPreviews]
  );

  // Sync only when initialTrackId itself changes (never overwrite manual dropdown selection or local GPX uploads)
  useEffect(() => {
    if (!initialTrackId) {
      lastSyncedInitialTrackIdRef.current = null;
      return;
    }
    if (lastSyncedInitialTrackIdRef.current === initialTrackId) return;
    const match = gpsTracks.find((tr) => tr.id === initialTrackId);
    if (match) {
      lastSyncedInitialTrackIdRef.current = initialTrackId;
      loadTrackIntoCutter(match);
    }
  }, [initialTrackId, gpsTracks, loadTrackIntoCutter]);

  // If no track was initially loaded and one arrives in workspace
  useEffect(() => {
    if (!workingTrack && gpsTracks.length > 0) {
      loadTrackIntoCutter(gpsTracks[0]);
    }
  }, [workingTrack, gpsTracks, loadTrackIntoCutter]);

  useEffect(() => {
    return () => {
      stopsAbortRef.current?.abort();
      stopSearchAbortRef.current?.abort();
      bridgeAbortRef.current?.abort();
      bridgeCompareAbortRef.current?.abort();
      stopRouteAbortRef.current?.abort();
      stopCompareAbortRef.current?.abort();
      if (bridgeAutoSnapTimerRef.current !== null) {
        window.clearTimeout(bridgeAutoSnapTimerRef.current);
      }
      for (const timerId of downloadTimersRef.current) {
        window.clearTimeout(timerId);
      }
      downloadTimersRef.current = [];
    };
  }, []);

  const pushHistory = useCallback(() => {
    if (!workingTrack) return;
    setHistoryPast((prev) => [
      ...prev.slice(-29),
      {
        workingTrack,
        splitCuts,
        waypoints,
        stageTitleOverrides
      }
    ]);
    setHistoryFuture([]);
  }, [workingTrack, splitCuts, waypoints, stageTitleOverrides]);

  const handleUndo = useCallback(() => {
    if (!workingTrack || historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    setHistoryFuture((f) => [
      { workingTrack, splitCuts, waypoints, stageTitleOverrides },
      ...f.slice(0, 29)
    ]);
    setHistoryPast((p) => p.slice(0, -1));
    setWorkingTrack(previous.workingTrack);
    setSplitCuts(previous.splitCuts);
    setWaypoints(previous.waypoints);
    setStageTitleOverrides(previous.stageTitleOverrides);
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, previous.workingTrack.points.length - 1));
    clearTransientRoutingPreviews();
    setFocusedStageIdx(null);
    setHoverIdx(null);
    setStageSaveStatus({});
    triggerHaptic('light');
  }, [workingTrack, historyPast, splitCuts, waypoints, stageTitleOverrides, clearTransientRoutingPreviews]);

  const handleRedo = useCallback(() => {
    if (!workingTrack || historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryPast((p) => [
      ...p.slice(-29),
      { workingTrack, splitCuts, waypoints, stageTitleOverrides }
    ]);
    setHistoryFuture((f) => f.slice(1));
    setWorkingTrack(next.workingTrack);
    setSplitCuts(next.splitCuts);
    setWaypoints(next.waypoints);
    setStageTitleOverrides(next.stageTitleOverrides);
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, next.workingTrack.points.length - 1));
    clearTransientRoutingPreviews();
    setFocusedStageIdx(null);
    setHoverIdx(null);
    setStageSaveStatus({});
    triggerHaptic('light');
  }, [workingTrack, historyFuture, splitCuts, waypoints, stageTitleOverrides, clearTransientRoutingPreviews]);

  const handleResetToSource = useCallback(() => {
    if (!sourceTrack) return;
    pushHistory();
    setWorkingTrack(sourceTrack);
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, sourceTrack.points.length - 1));
    setSplitCuts([]);
    setStageTitleOverrides({});
    setWaypoints(sourceTrack.waypoints || []);
    clearTransientRoutingPreviews();
    setStageSaveStatus({});
    setFocusedStageIdx(null);
    setHoverIdx(null);
    setFitPointsOverride(sourceTrack.points);
    setFitVersion((v) => v + 1);
    setStatusBanner({
      tone: 'info',
      text: t('Auf Original-Track zurückgesetzt.', 'Reset to original track.')
    });
  }, [sourceTrack, pushHistory, clearTransientRoutingPreviews, t]);

  const points = workingTrack?.points ?? [];
  const maxIdx = Math.max(0, points.length - 1);

  const cumulativeKm = useMemo(() => computeCumulativeDistancesKm(points), [points]);
  const totalKm = cumulativeKm[cumulativeKm.length - 1] ?? 0;

  // Keep range indices safely clamped whenever workingTrack changes
  const safeStartIdx = Math.max(0, Math.min(Math.max(0, maxIdx - 1), rangeStartIdx));
  const safeEndIdx = Math.max(safeStartIdx + 1, Math.min(maxIdx, rangeEndIdx || maxIdx));

  // Re-snap discovered corridor stops onto full-resolution workingTrack points
  const snappedCorridorStops = useMemo<RouteCorridorStop[]>(() => {
    if (corridorStops.length === 0 || points.length < 2) return [];
    return corridorStops
      .map((s) => {
        const proj = findNearestPointIndexOnTrack(points, s.lat, s.lng, cumulativeKm);
        return {
          ...s,
          nearestPointIndex: proj.index,
          distanceAlongTrackKm: proj.distanceAlongTrackKm,
          distanceOffTrackM: proj.distanceOffTrackM
        };
      })
      .sort((a, b) => a.distanceAlongTrackKm - b.distanceAlongTrackKm);
  }, [corridorStops, points, cumulativeKm]);

  const snappedSearchStops = useMemo<RouteCorridorStop[]>(() => {
    if (searchStops.length === 0 || points.length < 2) return [];
    return searchStops.map((s) => {
      const proj = findNearestPointIndexOnTrack(points, s.lat, s.lng, cumulativeKm);
      return {
        ...s,
        nearestPointIndex: proj.index,
        distanceAlongTrackKm: proj.distanceAlongTrackKm,
        distanceOffTrackM: proj.distanceOffTrackM
      };
    });
  }, [searchStops, points, cumulativeKm]);

  const filteredCorridorStops = useMemo(() => {
    const q = stopSearch.trim().toLowerCase();
    return snappedCorridorStops.filter((s) => {
      if (stopFilter !== 'all' && s.kind !== stopFilter) return false;
      if (q && !s.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [snappedCorridorStops, stopFilter, stopSearch]);

  const mapVisibleStops = useMemo(() => {
    const byId = new Map<string, RouteCorridorStop>();
    for (const s of filteredCorridorStops) byId.set(s.id, s);
    for (const s of snappedSearchStops) byId.set(s.id, s);
    return Array.from(byId.values());
  }, [filteredCorridorStops, snappedSearchStops]);

  const placeCount = useMemo(
    () => snappedCorridorStops.filter((s) => s.kind === 'place').length,
    [snappedCorridorStops]
  );
  const hotelCount = useMemo(
    () => snappedCorridorStops.filter((s) => s.kind === 'hotel').length,
    [snappedCorridorStops]
  );

  // Live computed per-stage segments & full statistics
  const stageSegments = useMemo<CutterStageSegment[]>(() => {
    if (!workingTrack) return [];
    return computeCutterStageSegments({
      track: workingTrack,
      splitCuts,
      stageTitleOverrides,
      waypoints,
      corridorStops: snappedCorridorStops,
      ftp,
      userWeight,
      estimatedSpeed,
      language
    });
  }, [
    workingTrack,
    splitCuts,
    stageTitleOverrides,
    waypoints,
    snappedCorridorStops,
    ftp,
    userWeight,
    estimatedSpeed,
    language
  ]);

  const stagesOverview = useMemo(() => {
    if (stageSegments.length === 0) return null;
    let totalDist = 0;
    let totalAsc = 0;
    let totalDesc = 0;
    let longest = stageSegments[0];
    let steepest = stageSegments[0];
    let hardestAscent = stageSegments[0];
    for (const s of stageSegments) {
      totalDist += s.distanceKm;
      totalAsc += s.ascentM;
      totalDesc += s.descentM;
      if (s.distanceKm > longest.distanceKm) longest = s;
      if (s.maxSlopePct > steepest.maxSlopePct) steepest = s;
      if (s.ascentM > hardestAscent.ascentM) hardestAscent = s;
    }
    return {
      count: stageSegments.length,
      totalDist,
      totalAsc,
      totalDesc,
      longest,
      steepest,
      hardestAscent
    };
  }, [stageSegments]);

  // Trim live preview delta
  const trimPreviewStats = useMemo(() => {
    if (!workingTrack || points.length < 3) return null;
    const keptDistKm = Math.max(0, (cumulativeKm[safeEndIdx] ?? 0) - (cumulativeKm[safeStartIdx] ?? 0));
    const cutDistKm = Math.max(0, totalKm - keptDistKm);
    let keptAscent = 0;
    let keptDescent = 0;
    for (let i = safeStartIdx + 1; i <= safeEndIdx; i++) {
      const prevEle = points[i - 1]?.ele;
      const currEle = points[i]?.ele;
      if (typeof prevEle === 'number' && typeof currEle === 'number') {
        const diff = currEle - prevEle;
        if (diff > 0) keptAscent += diff;
        else keptDescent += -diff;
      }
    }
    const estDurationSec = estimateStageDurationSeconds(
      keptDistKm,
      keptAscent,
      workingTrack.activityType || 'cycling',
      estimatedSpeed
    );
    return {
      keptDistKm,
      cutDistKm,
      keptAscent: Math.round(keptAscent),
      keptDescent: Math.round(keptDescent),
      estDurationSec
    };
  }, [workingTrack, points, cumulativeKm, safeStartIdx, safeEndIdx, totalKm, estimatedSpeed]);

  // Load real OSM Towns & Hotels along corridor via authenticated server endpoint
  const handleLoadCorridorStops = useCallback(async () => {
    if (!workingTrack || workingTrack.points.length < 2) return;
    stopsAbortRef.current?.abort();
    const controller = new AbortController();
    stopsAbortRef.current = controller;

    setIsLoadingStops(true);
    setStopsError(null);

    try {
      const skeleton = simplifyTrackForCorridor(workingTrack.points, 85);
      const res = await apiFetch(getApiUrl('/api/cutter/stops'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({
          points: skeleton,
          bufferMeters: stopsBufferMeters
        }),
        signal: controller.signal
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        stops?: RouteCorridorStop[];
        error?: string;
      } | null;

      if (controller.signal.aborted) return;
      if (!res.ok || !data?.success || !Array.isArray(data.stops)) {
        throw new Error(
          data?.error ||
            t(
              'Orte und Hotels konnten nicht geladen werden.',
              'Could not load towns and hotels along the route.'
            )
        );
      }

      setCorridorStops(data.stops);
      setStatusBanner({
        tone: 'success',
        text: t(
          `${data.stops.length} Orte & Unterkünfte entlang der Strecke gefunden.`,
          `Found ${data.stops.length} towns & accommodations along the route.`
        )
      });
    } catch (err: any) {
      if (controller.signal.aborted) return;
      setStopsError(
        err instanceof Error
          ? err.message
          : t('Verbindungsfehler bei der Ortssuche.', 'Network error while fetching stops.')
      );
    } finally {
      if (stopsAbortRef.current === controller) {
        setIsLoadingStops(false);
      }
    }
  }, [workingTrack, stopsBufferMeters, t]);

  // Toggle a split cut point (either from map click, elevation click, or a discovered Town/Hotel)
  const handleToggleSplitCut = useCallback(
    (cut: CutterSplitCut) => {
      if (!workingTrack || workingTrack.points.length < 4) return;
      const proximityIdx = Math.max(2, Math.floor(points.length * 0.004));
      const existingIdx = splitCuts.findIndex(
        (c) =>
          (cut.stopId && c.stopId === cut.stopId) ||
          Math.abs(c.pointIndex - cut.pointIndex) <= proximityIdx
      );
      if (existingIdx < 0 && (cut.pointIndex <= 1 || cut.pointIndex >= workingTrack.points.length - 2)) {
        setStatusBanner({
          tone: 'info',
          text: t(
            'Dieser Punkt liegt zu nah am Start oder Ziel der Strecke für einen Schnitt.',
            'This point is too close to the route start or finish to create a split.'
          )
        });
        return;
      }
      pushHistory();
      setSplitCuts((prev) => {
        const idx = prev.findIndex(
          (c) =>
            (cut.stopId && c.stopId === cut.stopId) ||
            Math.abs(c.pointIndex - cut.pointIndex) <= proximityIdx
        );
        if (idx >= 0) {
          return prev.filter((_, i) => i !== idx);
        }
        return normalizeSplitCuts([...prev, cut], workingTrack.points.length);
      });
      setFocusedStageIdx(null);
      setStageTitleOverrides({});
      setStageSaveStatus({});
      triggerHaptic('light');
    },
    [workingTrack, points.length, splitCuts, pushHistory, t]
  );

  // Drag an existing split marker (on the map OR elevation scrubber) to a new track point
  const handleMoveSplitCut = useCallback(
    (cutIndex: number, targetPointIndex: number): number => {
      if (!workingTrack || points.length < 4) return targetPointIndex;
      const existing = splitCuts[cutIndex];
      if (!existing) return targetPointIndex;
      if (existing.pointIndex === targetPointIndex) return existing.pointIndex;
      const moved = moveSplitCutToIndex({
        splitCuts,
        cutIndex,
        targetPointIndex,
        trackPointCount: points.length,
        cumulativeKm,
        corridorStops: snappedCorridorStops,
        snapStopRadiusKm: 0.4
      });
      if (moved.movedToIndex === existing.pointIndex && moved.snappedStopName === existing.label) {
        return existing.pointIndex;
      }
      pushHistory();
      setSplitCuts(moved.splitCuts);
      setStageTitleOverrides({});
      setStageSaveStatus({});
      setFocusedStageIdx(null);
      setHoverIdx(moved.movedToIndex);
      triggerHaptic('light');
      if (moved.snappedStopName) {
        setStatusBanner({
          tone: 'info',
          text: t(
            `Schnittpunkt #${cutIndex + 1} an „${moved.snappedStopName}“ eingerastet.`,
            `Snapped split #${cutIndex + 1} to "${moved.snappedStopName}".`
          )
        });
      }
      return moved.movedToIndex;
    },
    [workingTrack, points.length, splitCuts, cumulativeKm, snappedCorridorStops, pushHistory, t]
  );

  // Live OpenStreetMap search for any Hotel, Accommodation, or Town/Place near the route
  const handleSearchStops = useCallback(
    async (e?: React.FormEvent, kindOverride?: 'all' | CorridorStopKind) => {
      if (e) e.preventDefault();
      if (!workingTrack || workingTrack.points.length < 2) return;
      const trimmed = stopSearch.trim();
      if (trimmed.length < 2) {
        setStopSearchError(
          t('Bitte mindestens 2 Zeichen eingeben.', 'Please enter at least 2 characters.')
        );
        return;
      }

      stopSearchAbortRef.current?.abort();
      const controller = new AbortController();
      stopSearchAbortRef.current = controller;

      setIsSearchingStops(true);
      setStopSearchError(null);
      setHasSubmittedStopSearch(true);

      try {
        const skeleton = simplifyTrackForCorridor(workingTrack.points, 85);
        const activeKind = kindOverride ?? stopFilter;
        const res = await apiFetch(getApiUrl('/api/cutter/stops/search'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            query: trimmed,
            kind: activeKind,
            points: skeleton
          }),
          signal: controller.signal
        });
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          stops?: RouteCorridorStop[];
          error?: string;
        } | null;

        if (controller.signal.aborted) return;
        if (!res.ok || !data?.success || !Array.isArray(data.stops)) {
          throw new Error(
            data?.error ||
              t(
                'Suche nach Orten & Hotels fehlgeschlagen.',
                'Search for towns & hotels failed.'
              )
          );
        }

        setSearchStops(data.stops);
        if (data.stops.length > 0) {
          const top = data.stops[0];
          const proj = findNearestPointIndexOnTrack(workingTrack.points, top.lat, top.lng, cumulativeKm);
          const snappedPt = workingTrack.points[proj.index] ?? workingTrack.points[0];
          setHoverIdx(proj.index);
          if (snappedPt) {
            setFitPointsOverride([
              { lat: top.lat, lng: top.lng },
              { lat: snappedPt.lat, lng: snappedPt.lng }
            ]);
            setFitVersion((v) => v + 1);
          }
        }
      } catch (err: any) {
        if (controller.signal.aborted) return;
        setStopSearchError(
          err instanceof Error
            ? err.message
            : t('Verbindungsfehler bei der Suche.', 'Network error while searching.')
        );
      } finally {
        if (stopSearchAbortRef.current === controller) {
          setIsSearchingStops(false);
        }
      }
    },
    [workingTrack, stopSearch, stopFilter, cumulativeKm, t]
  );

  const handleFocusStopOnMap = useCallback(
    (stop: RouteCorridorStop) => {
      if (!workingTrack) return;
      const snappedPt = workingTrack.points[stop.nearestPointIndex] ?? workingTrack.points[0];
      setHoverIdx(stop.nearestPointIndex);
      if (snappedPt) {
        setFitPointsOverride([
          { lat: stop.lat, lng: stop.lng },
          { lat: snappedPt.lat, lng: snappedPt.lng }
        ]);
        setFitVersion((v) => v + 1);
      }
    },
    [workingTrack]
  );

  const handleUseStopAsCut = useCallback(
    (stop: RouteCorridorStop) => {
      setCorridorStops((prev) => (prev.some((s) => s.id === stop.id) ? prev : [...prev, stop]));
      handleToggleSplitCut({
        pointIndex: stop.nearestPointIndex,
        label: stop.name,
        stopId: stop.id,
        stopKind: stop.kind
      });
    },
    [handleToggleSplitCut]
  );

  // Build Valhalla request waypoints for Stop Routing (supports smart-rejoin, out-and-back, extend-end & via-points)
  const buildStopRouteRequest = useCallback(
    (
      stop: RouteCorridorStop,
      activeMode: StopRouteMode,
      departOverride?: number | null,
      rejoinOverride?: number | null,
      viaOverride?: readonly ShapingViaPoint[]
    ) => {
      const anchorIdx =
        activeMode === 'extend-end'
          ? points.length - 1
          : Math.max(0, Math.min(points.length - 1, Math.round(stop.nearestPointIndex)));
      const defaultWin = computeSmartRejoinWindow(
        points,
        cumulativeKm,
        anchorIdx,
        stop.distanceOffTrackM
      );
      const departIdx =
        activeMode === 'smart-rejoin'
          ? Math.max(0, Math.min(points.length - 2, departOverride ?? defaultWin.departIndex))
          : anchorIdx;
      const rejoinIdx =
        activeMode === 'smart-rejoin'
          ? Math.max(departIdx + 1, Math.min(points.length - 1, rejoinOverride ?? defaultWin.rejoinIndex))
          : anchorIdx;

      const departPt = points[departIdx] ?? points[points.length - 1];
      const rejoinPt = points[rejoinIdx] ?? departPt;
      const viaList = (viaOverride ?? stopRouteViaPoints).map((v) => ({ lat: v.lat, lng: v.lng }));

      const isOneWay =
        activeMode === 'extend-end' ||
        (activeMode !== 'smart-rejoin' && anchorIdx >= points.length - 1);

      const reqWaypoints = isOneWay
        ? [{ lat: departPt.lat, lng: departPt.lng }, ...viaList, { lat: stop.lat, lng: stop.lng }]
        : [
            { lat: departPt.lat, lng: departPt.lng },
            ...viaList,
            { lat: stop.lat, lng: stop.lng },
            { lat: rejoinPt.lat, lng: rejoinPt.lng }
          ];

      return { reqWaypoints, isOneWay, anchorIdx, departIdx, rejoinIdx };
    },
    [points, cumulativeKm, stopRouteViaPoints]
  );

  // Calculate live OpenStreetMap Valhalla road/trail routing from track to any discovered/searched Town or Hotel
  const handleRouteToStop = useCallback(
    async (
      stop: RouteCorridorStop,
      modeOverride?: StopRouteMode,
      profileOverride?: ValhallaRouteProfile,
      options?: {
        departIdx?: number | null;
        rejoinIdx?: number | null;
        viaPoints?: ShapingViaPoint[];
        keepCompare?: boolean;
      }
    ) => {
      if (!workingTrack || points.length < 2) return;
      const isNewTarget = stopRouteTarget?.id !== stop.id;
      const activeMode = modeOverride ?? (isNewTarget ? 'smart-rejoin' : stopRouteMode);
      const activeProfile = profileOverride ?? stopRouteProfile;
      const nextVia = options?.viaPoints ?? (isNewTarget ? [] : stopRouteViaPoints);

      const { reqWaypoints, isOneWay, anchorIdx, departIdx, rejoinIdx } = buildStopRouteRequest(
        stop,
        activeMode,
        options?.departIdx !== undefined ? options.departIdx : isNewTarget ? null : stopRouteDepartIdx,
        options?.rejoinIdx !== undefined ? options.rejoinIdx : isNewTarget ? null : stopRouteRejoinIdx,
        nextVia
      );

      stopRouteAbortRef.current?.abort();
      const controller = new AbortController();
      stopRouteAbortRef.current = controller;

      setStopRouteTarget(stop);
      setStopRouteMode(activeMode);
      setStopRouteProfile(activeProfile);
      setStopRouteDepartIdx(departIdx);
      setStopRouteRejoinIdx(rejoinIdx);
      if (isNewTarget || options?.viaPoints) {
        setStopRouteViaPoints(nextVia);
      }
      if (!options?.keepCompare) {
        stopCompareAbortRef.current?.abort();
        setStopCompareMap({});
        setHoveredStopCompareProfile(null);
        setIsComparingStopProfiles(false);
      }

      // If switching to an already-computed profile inside stopCompareMap, adopt instantly with zero wait!
      const cachedComp = options?.keepCompare ? stopCompareMap[activeProfile] : undefined;
      if (
        cachedComp &&
        cachedComp.status === 'ready' &&
        cachedComp.points &&
        cachedComp.points.length >= 2
      ) {
        setIsCalculatingStopRoute(false);
        setStopRouteError(null);
        setStopRoutePreview({
          stop,
          mode: activeMode,
          profile: activeProfile,
          outboundPoints: cachedComp.outboundPoints ?? cachedComp.points,
          returnPoints: cachedComp.returnPoints ?? [],
          previewPoints: cachedComp.points,
          distanceKm: cachedComp.distanceKm ?? 0,
          ascentM: cachedComp.ascentM ?? 0,
          departIndex: departIdx,
          rejoinIndex: rejoinIdx
        });
        setHoverIdx(anchorIdx);
        triggerHaptic('light');
        return;
      }

      setIsCalculatingStopRoute(true);
      setStopRouteError(null);
      setStopRoutePreview(null);
      if (mode !== 'split') {
        setMode('split');
      }
      if (!isDrawerOpen) {
        setIsDrawerOpen(true);
      }

      try {
        const res = await apiFetch(getApiUrl('/api/routing/valhalla'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            waypoints: reqWaypoints,
            profile: activeProfile,
            language: isEn ? 'en-US' : 'de-DE'
          }),
          signal: controller.signal
        });
        const data = await res.json().catch(() => null);
        if (controller.signal.aborted) return;

        if (!res.ok || !data?.success || !Array.isArray(data.points) || data.points.length < 2) {
          throw new Error(
            data?.error ||
              t(
                'Straßen-Routing über Valhalla derzeit nicht erreichbar. Du kannst stattdessen eine Direktlinie übernehmen.',
                'Valhalla road routing is currently unavailable. You can apply a direct line instead.'
              )
          );
        }

        const routedPoints = data.points as GPXPoint[];
        const { outbound, returnLeg } = isOneWay
          ? { outbound: routedPoints, returnLeg: [] as GPXPoint[] }
          : splitDetourPolylineAtStop(routedPoints, stop);

        const nextPreview: StopRoutePreviewData = {
          stop,
          mode: activeMode,
          profile: activeProfile,
          outboundPoints: outbound,
          returnPoints: returnLeg,
          previewPoints: routedPoints,
          distanceKm: Number(data.totalDistanceKm || 0),
          ascentM: Number(data.ascentM || 0),
          departIndex: departIdx,
          rejoinIndex: rejoinIdx
        };
        setStopRoutePreview(nextPreview);
        setStopCompareMap((prev) => ({
          ...prev,
          [activeProfile]: {
            status: 'ready',
            points: routedPoints,
            outboundPoints: outbound,
            returnPoints: returnLeg,
            distanceKm: nextPreview.distanceKm,
            ascentM: nextPreview.ascentM
          }
        }));
        setHoverIdx(anchorIdx);
        setFitPointsOverride(routedPoints);
        setFitVersion((v) => v + 1);
        triggerHaptic('light');
      } catch (err: any) {
        if (controller.signal.aborted) return;
        setStopRouteError(
          err instanceof Error
            ? err.message
            : t('Verbindungsfehler beim Routing zum Ziel.', 'Network error while routing to destination.')
        );
      } finally {
        if (stopRouteAbortRef.current === controller) {
          setIsCalculatingStopRoute(false);
        }
      }
    },
    [
      workingTrack,
      points.length,
      stopRouteTarget,
      stopRouteMode,
      stopRouteProfile,
      stopRouteViaPoints,
      stopRouteDepartIdx,
      stopRouteRejoinIdx,
      stopCompareMap,
      buildStopRouteRequest,
      mode,
      isDrawerOpen,
      isEn,
      t
    ]
  );

  // Compare all 4 sport profiles in parallel for the active Town/Hotel destination
  const handleCompareStopProfiles = useCallback(async () => {
    if (!workingTrack || !stopRouteTarget || points.length < 2) return;
    stopCompareAbortRef.current?.abort();
    const controller = new AbortController();
    stopCompareAbortRef.current = controller;

    const { reqWaypoints, isOneWay } = buildStopRouteRequest(
      stopRouteTarget,
      stopRouteMode,
      stopRouteDepartIdx,
      stopRouteRejoinIdx,
      stopRouteViaPoints
    );

    setIsComparingStopProfiles(true);
    setStopCompareMap((prev) => {
      const next: ProfileCompareMap = { ...prev };
      for (const p of ALL_VALHALLA_PROFILES) {
        if (next[p]?.status !== 'ready') {
          next[p] = { status: 'loading' };
        }
      }
      return next;
    });

    await Promise.all(
      ALL_VALHALLA_PROFILES.map(async (prof) => {
        try {
          const res = await apiFetch(getApiUrl('/api/routing/valhalla'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({
              waypoints: reqWaypoints,
              profile: prof,
              language: isEn ? 'en-US' : 'de-DE'
            }),
            signal: controller.signal
          });
          const data = await res.json().catch(() => null);
          if (controller.signal.aborted) return;
          if (!res.ok || !data?.success || !Array.isArray(data.points) || data.points.length < 2) {
            throw new Error(data?.error || 'Unavailable');
          }
          const routedPoints = data.points as GPXPoint[];
          const { outbound, returnLeg } = isOneWay
            ? { outbound: routedPoints, returnLeg: [] as GPXPoint[] }
            : splitDetourPolylineAtStop(routedPoints, stopRouteTarget);

          setStopCompareMap((prev) => ({
            ...prev,
            [prof]: {
              status: 'ready',
              points: routedPoints,
              outboundPoints: outbound,
              returnPoints: returnLeg,
              distanceKm: Number(data.totalDistanceKm || 0),
              ascentM: Number(data.ascentM || 0)
            }
          }));
        } catch (err: any) {
          if (controller.signal.aborted) return;
          setStopCompareMap((prev) => ({
            ...prev,
            [prof]: {
              status: 'error',
              error: err instanceof Error ? err.message : 'Error'
            }
          }));
        }
      })
    );

    if (stopCompareAbortRef.current === controller) {
      setIsComparingStopProfiles(false);
    }
  }, [
    workingTrack,
    stopRouteTarget,
    points.length,
    buildStopRouteRequest,
    stopRouteMode,
    stopRouteDepartIdx,
    stopRouteRejoinIdx,
    stopRouteViaPoints,
    isEn
  ]);

  const handleCloseStopRoute = useCallback(() => {
    stopRouteAbortRef.current?.abort();
    stopCompareAbortRef.current?.abort();
    setIsCalculatingStopRoute(false);
    setIsComparingStopProfiles(false);
    setStopRouteTarget(null);
    setStopRoutePreview(null);
    setStopRouteError(null);
    setStopRouteDepartIdx(null);
    setStopRouteRejoinIdx(null);
    setStopRouteViaPoints([]);
    setStopCompareMap({});
    setHoveredStopCompareProfile(null);
  }, []);

  const handleCommitStopRoute = useCallback(
    (useDirectFallback = false) => {
      if (!workingTrack || !stopRouteTarget) return;
      const activeMode = stopRoutePreview?.mode ?? stopRouteMode;
      const outbound = !useDirectFallback && stopRoutePreview ? stopRoutePreview.outboundPoints : [];
      const returnLeg =
        !useDirectFallback && stopRoutePreview && stopRoutePreview.returnPoints.length >= 2
          ? stopRoutePreview.returnPoints
          : undefined;

      const spliced = spliceRouteToStop({
        track: workingTrack,
        stop: stopRouteTarget,
        mode: activeMode,
        outboundPoints: outbound,
        returnPoints: returnLeg,
        departIndex: stopRoutePreview?.departIndex ?? stopRouteDepartIdx ?? undefined,
        rejoinIndex: stopRoutePreview?.rejoinIndex ?? stopRouteRejoinIdx ?? undefined,
        splitAtStop: activeMode === 'smart-rejoin' ? smartRejoinSplit : undefined,
        existingSplitCuts: splitCuts,
        waypoints,
        ftp,
        userWeight,
        estimatedSpeed
      });
      if (!spliced) return;

      pushHistory();
      setCorridorStops((prev) =>
        prev.some((s) => s.id === stopRouteTarget.id) ? prev : [...prev, stopRouteTarget]
      );
      setWorkingTrack(spliced.track);
      setSplitCuts(spliced.splitCuts);
      setWaypoints(spliced.waypoints);
      setRangeStartIdx(0);
      setRangeEndIdx(Math.max(1, spliced.track.points.length - 1));
      setStageTitleOverrides({});
      setStageSaveStatus({});
      setFocusedStageIdx(null);
      setHoverIdx(null);
      clearTransientRoutingPreviews();
      setFitPointsOverride(spliced.track.points);
      setFitVersion((v) => v + 1);
      triggerHaptic('medium');

      const actionLabel =
        activeMode === 'extend-end'
          ? t('Route verlängert bis', 'Extended route to')
          : activeMode === 'smart-rejoin'
          ? t('Smart-Umleitung über', 'Smart rejoin detour via')
          : activeMode === 'detour-split'
          ? t('Abstecher & Schnittpunkt bei', 'Routed detour & split at')
          : t('Abstecher eingebunden nach', 'Added detour to');

      const deltaText =
        spliced.deltaDistanceKm >= 0
          ? `+${spliced.deltaDistanceKm.toFixed(1)} km`
          : `${spliced.deltaDistanceKm.toFixed(1)} km`;

      setStatusBanner({
        tone: 'success',
        text: `${actionLabel} „${stopRouteTarget.name}“ (${deltaText} · ${spliced.track.distance.toFixed(1)} km).`
      });
    },
    [
      workingTrack,
      stopRouteTarget,
      stopRoutePreview,
      stopRouteMode,
      stopRouteDepartIdx,
      stopRouteRejoinIdx,
      smartRejoinSplit,
      splitCuts,
      waypoints,
      ftp,
      userWeight,
      estimatedSpeed,
      pushHistory,
      clearTransientRoutingPreviews,
      t
    ]
  );

  // Auto-Split handler
  const handleApplyAutoSplit = useCallback(() => {
    if (!workingTrack) return;
    pushHistory();
    const generated = computeAutoSplitCuts({
      track: workingTrack,
      mode: autoSplitMode,
      targetKm: autoSplitKm,
      stageCount: autoSplitCount,
      stops: snappedCorridorStops,
      snapToStops: autoSnapToStops && snappedCorridorStops.length > 0,
      snapToStopRadiusKm: 15,
      preferHotels: autoPreferHotels
    });
    setSplitCuts(generated);
    setStageTitleOverrides({});
    setStageSaveStatus({});
    setFocusedStageIdx(null);
    triggerHaptic('medium');
    setStatusBanner({
      tone: 'success',
      text: t(
        `Route in ${generated.length + 1} Teilstücke aufgeteilt${
          autoSnapToStops && snappedCorridorStops.length > 0 ? ' (an Orten/Hotels eingerastet)' : ''
        }.`,
        `Split route into ${generated.length + 1} stages${
          autoSnapToStops && snappedCorridorStops.length > 0 ? ' (snapped to towns/hotels)' : ''
        }.`
      )
    });
  }, [
    workingTrack,
    pushHistory,
    autoSplitMode,
    autoSplitKm,
    autoSplitCount,
    snappedCorridorStops,
    autoSnapToStops,
    autoPreferHotels,
    t
  ]);

  // Apply Trim to working track
  const handleCommitTrim = useCallback(() => {
    if (!workingTrack) return;
    const trimmed = trimTrackToRange({
      track: workingTrack,
      startIndex: safeStartIdx,
      endIndex: safeEndIdx,
      waypoints,
      ftp,
      userWeight,
      estimatedSpeed
    });
    if (!trimmed) return;
    pushHistory();
    setWorkingTrack(trimmed.track);
    setWaypoints(trimmed.waypoints);
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, trimmed.track.points.length - 1));
    setSplitCuts([]);
    setStageTitleOverrides({});
    setStageSaveStatus({});
    setFocusedStageIdx(null);
    setHoverIdx(null);
    setFitPointsOverride(trimmed.track.points);
    setFitVersion((v) => v + 1);
    triggerHaptic('medium');
    setStatusBanner({
      tone: 'success',
      text: t(
        `Strecke auf ${trimmed.track.distance.toFixed(1)} km zugeschnitten${
          trimmed.removedWaypointCount > 0
            ? ` (${trimmed.removedWaypointCount} Wegpunkte außerhalb entfernt)`
            : ''
        }.`,
        `Trimmed route to ${trimmed.track.distance.toFixed(1)} km${
          trimmed.removedWaypointCount > 0
            ? ` (${trimmed.removedWaypointCount} out-of-range waypoints removed)`
            : ''
        }.`
      )
    });
  }, [workingTrack, safeStartIdx, safeEndIdx, waypoints, ftp, userWeight, estimatedSpeed, pushHistory, t]);

  // Reverse working track
  const handleReverseWorkingTrack = useCallback(() => {
    if (!workingTrack) return;
    pushHistory();
    const reversed = reverseTrack(workingTrack, ftp, userWeight, estimatedSpeed);
    const reversedClean: GPXTrack = {
      ...reversed,
      name: workingTrack.name,
      waypoints: waypoints.map((w) => projectWaypointToTrack(w, reversed.points))
    };
    setWorkingTrack(reversedClean);
    setWaypoints(reversedClean.waypoints || []);
    setSplitCuts([]);
    setStageTitleOverrides({});
    setStageSaveStatus({});
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, reversedClean.points.length - 1));
    setBridgePreview(null);
    setFocusedStageIdx(null);
    setHoverIdx(null);
    triggerHaptic('light');
    setStatusBanner({
      tone: 'info',
      text: t('Streckenrichtung umgekehrt.', 'Route direction reversed.')
    });
  }, [workingTrack, pushHistory, ftp, userWeight, estimatedSpeed, waypoints, t]);

  // Shift loop start to current Start slider index
  const handleShiftLoopStart = useCallback(() => {
    if (!workingTrack || safeStartIdx <= 0 || safeStartIdx >= points.length - 1) return;
    pushHistory();
    const shifted = shiftLoopStartTrack(workingTrack, safeStartIdx, ftp, userWeight, estimatedSpeed);
    const shiftedClean: GPXTrack = {
      ...shifted,
      name: workingTrack.name,
      waypoints: waypoints.map((w) => projectWaypointToTrack(w, shifted.points))
    };
    setWorkingTrack(shiftedClean);
    setWaypoints(shiftedClean.waypoints || []);
    setSplitCuts([]);
    setStageTitleOverrides({});
    setStageSaveStatus({});
    setRangeStartIdx(0);
    setRangeEndIdx(Math.max(1, shiftedClean.points.length - 1));
    setFocusedStageIdx(null);
    setHoverIdx(null);
    triggerHaptic('medium');
    setStatusBanner({
      tone: 'success',
      text: t(
        `Neuer Startpunkt bei km ${(cumulativeKm[safeStartIdx] ?? 0).toFixed(1)} gesetzt.`,
        `Shifted loop start to km ${(cumulativeKm[safeStartIdx] ?? 0).toFixed(1)}.`
      )
    });
  }, [workingTrack, safeStartIdx, points.length, pushHistory, ftp, userWeight, estimatedSpeed, waypoints, cumulativeKm, t]);

  // Compute Valhalla Road/Trail Bridge across excised range [safeStartIdx..safeEndIdx] with multi-via-points
  const handleComputeValhallaBridge = useCallback(
    async (profileOverride?: ValhallaRouteProfile, viaOverride?: readonly ShapingViaPoint[]) => {
      if (!workingTrack || safeEndIdx - safeStartIdx < 2) return;
      const fromPt = points[safeStartIdx];
      const toPt = points[safeEndIdx];
      if (!fromPt || !toPt) return;

      const activeProfile = profileOverride ?? bridgeProfile;
      const activeVia = viaOverride ?? bridgeViaPoints;

      bridgeAbortRef.current?.abort();
      const controller = new AbortController();
      bridgeAbortRef.current = controller;

      setIsCalculatingBridge(true);
      setBridgeError(null);

      try {
        const waypointsPayload = [
          { lat: fromPt.lat, lng: fromPt.lng },
          ...activeVia.map((v) => ({ lat: v.lat, lng: v.lng })),
          { lat: toPt.lat, lng: toPt.lng }
        ];
        const res = await apiFetch(getApiUrl('/api/routing/valhalla'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            waypoints: waypointsPayload,
            profile: activeProfile,
            language: isEn ? 'en-US' : 'de-DE'
          }),
          signal: controller.signal
        });
        const data = await res.json().catch(() => null);
        if (controller.signal.aborted) return;

        if (!res.ok || !data?.success || !Array.isArray(data.points) || data.points.length < 2) {
          throw new Error(
            data?.error ||
              t(
                'Valhalla-Brücke konnte nicht berechnet werden. Nutze alternativ „Direkt verbinden“.',
                'Valhalla bridge failed. You can use Direct Stitch instead.'
              )
          );
        }

        const viaSignature = activeVia
          .map((v) => `${v.lat.toFixed(5)},${v.lng.toFixed(5)}`)
          .join('|');
        const nextBridge: BridgePreview = {
          startIndex: safeStartIdx,
          endIndex: safeEndIdx,
          profile: activeProfile,
          viaSignature,
          points: data.points,
          distanceKm: Number(data.totalDistanceKm || 0),
          ascentM: Number(data.ascentM || 0)
        };
        setBridgePreview(nextBridge);
        setBridgeCompareMap((prev) => ({
          ...prev,
          [activeProfile]: {
            status: 'ready',
            points: data.points,
            distanceKm: nextBridge.distanceKm,
            ascentM: nextBridge.ascentM
          }
        }));
        triggerHaptic('light');
      } catch (err: any) {
        if (controller.signal.aborted) return;
        setBridgeError(
          err instanceof Error
            ? err.message
            : t('Verbindungsfehler bei Valhalla-Routing.', 'Network error calling Valhalla.')
        );
      } finally {
        if (bridgeAbortRef.current === controller) {
          setIsCalculatingBridge(false);
        }
      }
    },
    [workingTrack, points, safeStartIdx, safeEndIdx, bridgeProfile, bridgeViaPoints, isEn, t]
  );

  // Side-by-side 4-profile comparison for Cut & Bridge / Reshape
  const handleCompareBridgeProfiles = useCallback(async () => {
    if (!workingTrack || safeEndIdx - safeStartIdx < 2) return;
    const fromPt = points[safeStartIdx];
    const toPt = points[safeEndIdx];
    if (!fromPt || !toPt) return;

    bridgeCompareAbortRef.current?.abort();
    const controller = new AbortController();
    bridgeCompareAbortRef.current = controller;

    const waypointsPayload = [
      { lat: fromPt.lat, lng: fromPt.lng },
      ...bridgeViaPoints.map((v) => ({ lat: v.lat, lng: v.lng })),
      { lat: toPt.lat, lng: toPt.lng }
    ];

    setIsComparingBridgeProfiles(true);
    setBridgeCompareMap((prev) => {
      const next: ProfileCompareMap = { ...prev };
      for (const p of ALL_VALHALLA_PROFILES) {
        if (next[p]?.status !== 'ready') {
          next[p] = { status: 'loading' };
        }
      }
      return next;
    });

    await Promise.all(
      ALL_VALHALLA_PROFILES.map(async (prof) => {
        try {
          const res = await apiFetch(getApiUrl('/api/routing/valhalla'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({
              waypoints: waypointsPayload,
              profile: prof,
              language: isEn ? 'en-US' : 'de-DE'
            }),
            signal: controller.signal
          });
          const data = await res.json().catch(() => null);
          if (controller.signal.aborted) return;
          if (!res.ok || !data?.success || !Array.isArray(data.points) || data.points.length < 2) {
            throw new Error(data?.error || 'Unavailable');
          }
          setBridgeCompareMap((prev) => ({
            ...prev,
            [prof]: {
              status: 'ready',
              points: data.points,
              distanceKm: Number(data.totalDistanceKm || 0),
              ascentM: Number(data.ascentM || 0)
            }
          }));
        } catch (err: any) {
          if (controller.signal.aborted) return;
          setBridgeCompareMap((prev) => ({
            ...prev,
            [prof]: {
              status: 'error',
              error: err instanceof Error ? err.message : 'Error'
            }
          }));
        }
      })
    );

    if (bridgeCompareAbortRef.current === controller) {
      setIsComparingBridgeProfiles(false);
    }
  }, [workingTrack, points, safeStartIdx, safeEndIdx, bridgeViaPoints, isEn]);

  const currentBridgeViaSig = useMemo(
    () => bridgeViaPoints.map((v) => `${v.lat.toFixed(5)},${v.lng.toFixed(5)}`).join('|'),
    [bridgeViaPoints]
  );

  const handleSelectBridgeProfile = useCallback(
    (prof: ValhallaRouteProfile) => {
      setBridgeProfile(prof);
      const cached = bridgeCompareMap[prof];
      if (cached && cached.status === 'ready' && cached.points && cached.points.length >= 2) {
        setBridgeError(null);
        setBridgePreview({
          startIndex: safeStartIdx,
          endIndex: safeEndIdx,
          profile: prof,
          viaSignature: currentBridgeViaSig,
          points: cached.points,
          distanceKm: cached.distanceKm ?? 0,
          ascentM: cached.ascentM ?? 0
        });
        triggerHaptic('light');
      } else {
        setBridgePreview(null);
      }
    },
    [bridgeCompareMap, safeStartIdx, safeEndIdx, currentBridgeViaSig]
  );

  // Automatic debounced live route snapping in Cut & Bridge / Reshape mode
  useEffect(() => {
    if (bridgeAutoSnapTimerRef.current !== null) {
      window.clearTimeout(bridgeAutoSnapTimerRef.current);
      bridgeAutoSnapTimerRef.current = null;
    }
    if (!autoSnapEnabled || mode !== 'excise' || !workingTrack || safeEndIdx - safeStartIdx < 2) {
      return;
    }
    // Only auto-snap when user has focused a sub-corridor or dropped at least one via-point
    const isFocusedCorridor =
      safeStartIdx > 0 || safeEndIdx < maxIdx || bridgeViaPoints.length > 0;
    if (!isFocusedCorridor) return;

    // Skip if preview already matches current exact corridor, profile, and via-points
    if (
      bridgePreview &&
      bridgePreview.startIndex === safeStartIdx &&
      bridgePreview.endIndex === safeEndIdx &&
      bridgePreview.profile === bridgeProfile &&
      bridgePreview.viaSignature === currentBridgeViaSig
    ) {
      return;
    }

    bridgeAutoSnapTimerRef.current = window.setTimeout(() => {
      void handleComputeValhallaBridge();
    }, 240);

    return () => {
      if (bridgeAutoSnapTimerRef.current !== null) {
        window.clearTimeout(bridgeAutoSnapTimerRef.current);
        bridgeAutoSnapTimerRef.current = null;
      }
    };
  }, [
    autoSnapEnabled,
    mode,
    workingTrack,
    safeStartIdx,
    safeEndIdx,
    maxIdx,
    bridgeViaPoints,
    currentBridgeViaSig,
    bridgeProfile,
    bridgePreview,
    handleComputeValhallaBridge
  ]);

  const handleCommitExcise = useCallback(
    (useDirectStitch = false) => {
      if (!workingTrack || safeEndIdx - safeStartIdx < 2) return;
      const bridgePts =
        !useDirectStitch &&
        bridgePreview &&
        bridgePreview.startIndex === safeStartIdx &&
        bridgePreview.endIndex === safeEndIdx
          ? bridgePreview.points
          : [];

      const spliced = exciseAndSpliceTrack({
        track: workingTrack,
        startIndex: safeStartIdx,
        endIndex: safeEndIdx,
        bridgePoints: bridgePts,
        waypoints,
        ftp,
        userWeight,
        estimatedSpeed
      });
      if (!spliced) return;
      pushHistory();
      setWorkingTrack(spliced.track);
      setWaypoints(spliced.waypoints);
      setRangeStartIdx(0);
      setRangeEndIdx(Math.max(1, spliced.track.points.length - 1));
      setSplitCuts([]);
      setStageTitleOverrides({});
      setStageSaveStatus({});
      clearTransientRoutingPreviews();
      setFocusedStageIdx(null);
      setHoverIdx(null);
      triggerHaptic('medium');
      setStatusBanner({
        tone: 'success',
        text:
          bridgePts.length >= 2
            ? t(
                `Abschnitt über Valhalla-Brücke ersetzt (${spliced.track.distance.toFixed(1)} km).`,
                `Replaced cutout via Valhalla road/trail bridge (${spliced.track.distance.toFixed(1)} km).`
              )
            : t(
                `Abschnitt ausgeschnitten und direkt verbunden (${spliced.track.distance.toFixed(1)} km).`,
                `Cut out segment and stitched directly (${spliced.track.distance.toFixed(1)} km).`
              )
      });
    },
    [
      workingTrack,
      safeStartIdx,
      safeEndIdx,
      bridgePreview,
      waypoints,
      ftp,
      userWeight,
      estimatedSpeed,
      pushHistory,
      clearTransientRoutingPreviews,
      t
    ]
  );

  // Add a discovered Town or Hotel as a GPX Waypoint
  const handlePromoteStopToWaypoint = useCallback(
    (stop: RouteCorridorStop) => {
      const alreadyExists = waypoints.some(
        (w) =>
          w.name.toLowerCase() === stop.name.toLowerCase() &&
          Math.abs(w.lat - stop.lat) < 0.002 &&
          Math.abs(w.lng - stop.lng) < 0.002
      );
      if (alreadyExists) {
        setStatusBanner({
          tone: 'info',
          text: t(
            `Wegpunkt „${stop.name}“ ist bereits vorhanden.`,
            `Waypoint "${stop.name}" already exists.`
          )
        });
        return;
      }
      pushHistory();
      setWaypoints((prev) =>
        [...prev, createWaypointFromCorridorStop(stop)].sort(
          (a, b) => (a.distanceAlongTrackKm ?? 0) - (b.distanceAlongTrackKm ?? 0)
        )
      );
      triggerHaptic('light');
      setStatusBanner({
        tone: 'success',
        text: t(`Wegpunkt „${stop.name}“ hinzugefügt.`, `Added waypoint "${stop.name}".`)
      });
    },
    [waypoints, pushHistory, t]
  );

  // Save custom waypoint from composer form
  const handleSaveDraftWaypoint = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!draftWptLatLng) return;
      const cleanName = sanitizePlainText(draftWptName.trim(), 90);
      if (!cleanName) return;
      const cleanNote = sanitizePlainText(draftWptNote.trim(), 240);
      const sym = WAYPOINT_CATEGORY_META[draftWptCategory].sym;

      pushHistory();
      if (editingWptId) {
        setWaypoints((prev) =>
          prev
            .map((w) =>
              w.id === editingWptId
                ? projectWaypointToTrack(
                    {
                      ...w,
                      name: cleanName,
                      category: draftWptCategory,
                      note: cleanNote || undefined,
                      lat: draftWptLatLng.lat,
                      lng: draftWptLatLng.lng,
                      ele: draftWptLatLng.ele,
                      sym
                    },
                    points,
                    cumulativeKm
                  )
                : w
            )
            .sort((a, b) => (a.distanceAlongTrackKm ?? 0) - (b.distanceAlongTrackKm ?? 0))
        );
      } else {
        const created = projectWaypointToTrack(
          {
            id: `wpt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: cleanName,
            category: draftWptCategory,
            lat: draftWptLatLng.lat,
            lng: draftWptLatLng.lng,
            ele: draftWptLatLng.ele,
            note: cleanNote || undefined,
            sym
          },
          points,
          cumulativeKm
        );
        setWaypoints((prev) =>
          [...prev, created].sort(
            (a, b) => (a.distanceAlongTrackKm ?? 0) - (b.distanceAlongTrackKm ?? 0)
          )
        );
      }

      setDraftWptLatLng(null);
      setDraftWptName('');
      setDraftWptNote('');
      setEditingWptId(null);
      triggerHaptic('light');
    },
    [
      draftWptLatLng,
      draftWptName,
      draftWptNote,
      draftWptCategory,
      editingWptId,
      pushHistory,
      points,
      cumulativeKm
    ]
  );

  const handleDeleteWaypoint = useCallback(
    (id: string) => {
      pushHistory();
      setWaypoints((prev) => prev.filter((w) => w.id !== id));
      if (editingWptId === id) {
        setEditingWptId(null);
        setDraftWptLatLng(null);
      }
      triggerHaptic('light');
    },
    [pushHistory, editingWptId]
  );

  // Map click handler adapting to active Cutter mode (split, via-point reshape, detour shaping, waypoints)
  const handleMapClick = useCallback(
    (lat: number, lng: number) => {
      if (!workingTrack || points.length < 2) return;
      const snapped = findNearestPointIndexOnTrack(points, lat, lng, cumulativeKm);

      if (mode === 'split') {
        // When routing a detour to a stop, clicking off-track adds a draggable detour via-point
        if (stopRouteTarget && snapped.distanceOffTrackM > 40 && stopRouteViaPoints.length < 8) {
          const nextVia: ShapingViaPoint[] = [
            ...stopRouteViaPoints,
            {
              id: `svia-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6))
            }
          ];
          setStopRouteViaPoints(nextVia);
          triggerHaptic('light');
          void handleRouteToStop(stopRouteTarget, stopRouteMode, stopRouteProfile, {
            viaPoints: nextVia
          });
          return;
        }
        if (snapped.distanceOffTrackM <= 2500) {
          handleToggleSplitCut({ pointIndex: snapped.index });
        }
      } else if (mode === 'excise') {
        // If full track is currently selected and user clicks near the track, focus a local reshape window first
        if (
          safeStartIdx === 0 &&
          safeEndIdx === maxIdx &&
          bridgeViaPoints.length === 0 &&
          snapped.distanceOffTrackM <= 1500
        ) {
          const win = computeLocalReshapeWindow(points, cumulativeKm, snapped.index);
          setRangeStartIdx(win.startIndex);
          setRangeEndIdx(win.endIndex);
          setBridgeCompareMap({});
          setBridgePreview(null);
          triggerHaptic('light');
          setStatusBanner({
            tone: 'info',
            text: t(
              `Umbau-Korridor fokussiert (km ${(cumulativeKm[win.startIndex] ?? 0).toFixed(1)}–${(
                cumulativeKm[win.endIndex] ?? 0
              ).toFixed(1)}). Klicke auf die Karte für Zwischenpunkte.`,
              `Focused reshape corridor (km ${(cumulativeKm[win.startIndex] ?? 0).toFixed(1)}–${(
                cumulativeKm[win.endIndex] ?? 0
              ).toFixed(1)}). Click map to drop shaping via-points.`
            )
          });
          return;
        }
        // Otherwise drop an ordered draggable via-point between A and B (max 15)
        if (bridgeViaPoints.length >= 15) {
          setStatusBanner({
            tone: 'info',
            text: t('Maximal 15 Zwischenpunkte möglich.', 'Maximum 15 shaping via-points reached.')
          });
          return;
        }
        // If A/B still spans the entire track and user clicked off-track, focus corridor around nearest track point too
        if (safeStartIdx === 0 && safeEndIdx === maxIdx && bridgeViaPoints.length === 0) {
          const win = computeLocalReshapeWindow(points, cumulativeKm, snapped.index);
          setRangeStartIdx(win.startIndex);
          setRangeEndIdx(win.endIndex);
        }
        const nextVia: ShapingViaPoint = {
          id: `bvia-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          lat: Number(lat.toFixed(6)),
          lng: Number(lng.toFixed(6))
        };
        setBridgeViaPoints((prev) => [...prev, nextVia]);
        setBridgeCompareMap({});
        setBridgePreview(null);
        triggerHaptic('light');
      } else if (mode === 'waypoints') {
        const ptEle = points[snapped.index]?.ele;
        setEditingWptId(null);
        setDraftWptLatLng({
          lat: Number(lat.toFixed(6)),
          lng: Number(lng.toFixed(6)),
          ele: typeof ptEle === 'number' ? Math.round(ptEle) : undefined,
          km: snapped.distanceAlongTrackKm
        });
        if (!draftWptName.trim()) {
          setDraftWptName(
            t(
              `Wegpunkt km ${snapped.distanceAlongTrackKm.toFixed(1)}`,
              `Waypoint km ${snapped.distanceAlongTrackKm.toFixed(1)}`
            )
          );
        }
        triggerHaptic('light');
      }
    },
    [
      workingTrack,
      points,
      cumulativeKm,
      mode,
      stopRouteTarget,
      stopRouteViaPoints,
      stopRouteMode,
      stopRouteProfile,
      handleRouteToStop,
      handleToggleSplitCut,
      safeStartIdx,
      safeEndIdx,
      maxIdx,
      bridgeViaPoints.length,
      draftWptName,
      t
    ]
  );

  // Map Zoom & Fit helpers
  const handleZoomIn = useCallback(() => {
    mapInstanceRef.current?.zoomIn();
  }, []);

  const handleZoomOut = useCallback(() => {
    mapInstanceRef.current?.zoomOut();
  }, []);

  const handleFitFullRoute = useCallback(() => {
    if (!workingTrack) return;
    setFocusedStageIdx(null);
    setFitPointsOverride(workingTrack.points);
    setFitVersion((v) => v + 1);
  }, [workingTrack]);

  // Scoped Keyboard Shortcuts (Undo, Redo, Split at Hover, Fit, Zoom, Modes 1-4, Esc, ?)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return;
      if (!workingTrack) return;

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if ((mod && key === 'z' && e.shiftKey) || (mod && key === 'y')) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod || e.altKey) return;

      if (key === 's') {
        if (hoverIdx !== null && points[hoverIdx]) {
          e.preventDefault();
          if (mode !== 'split') setMode('split');
          handleToggleSplitCut({ pointIndex: hoverIdx });
        }
      } else if (key === 'f') {
        e.preventDefault();
        handleFitFullRoute();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '1') {
        e.preventDefault();
        setHoveredBridgeCompareProfile(null);
        setHoveredStopCompareProfile(null);
        setMode('split');
      } else if (e.key === '2') {
        e.preventDefault();
        setHoveredBridgeCompareProfile(null);
        setHoveredStopCompareProfile(null);
        setMode('trim');
      } else if (e.key === '3') {
        e.preventDefault();
        setHoveredBridgeCompareProfile(null);
        setHoveredStopCompareProfile(null);
        setMode('excise');
      } else if (e.key === '4') {
        e.preventDefault();
        setHoveredBridgeCompareProfile(null);
        setHoveredStopCompareProfile(null);
        setMode('waypoints');
      } else if (e.key === '?') {
        e.preventDefault();
        setShowShortcutHelp((v) => !v);
      } else if (e.key === 'Escape') {
        if (showShortcutHelp) {
          setShowShortcutHelp(false);
        } else if (stopRouteTarget) {
          handleCloseStopRoute();
        } else if (bridgeViaPoints.length > 0 || bridgePreview) {
          setBridgeViaPoints([]);
          setBridgePreview(null);
          setBridgeCompareMap({});
        } else if (focusedStageIdx !== null) {
          setFocusedStageIdx(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    workingTrack,
    handleUndo,
    handleRedo,
    hoverIdx,
    points,
    mode,
    handleToggleSplitCut,
    handleFitFullRoute,
    handleZoomIn,
    handleZoomOut,
    showShortcutHelp,
    stopRouteTarget,
    handleCloseStopRoute,
    bridgeViaPoints.length,
    bridgePreview,
    focusedStageIdx
  ]);

  // Per-stage individual Save / Load / Export handlers
  const handleSaveSingleStageToTours = useCallback(
    async (stage: CutterStageSegment) => {
      setStageSaveStatus((prev) => ({ ...prev, [stage.stageId]: 'saving' }));
      let ok = false;
      try {
        ok = await onSaveTrackToPlannedTours(stage.track);
      } catch {
        ok = false;
      }
      if (!ok) {
        setStageSaveStatus((prev) => {
          const copy = { ...prev };
          delete copy[stage.stageId];
          return copy;
        });
        setStatusBanner({
          tone: 'error',
          text: t(
            `Teilstück „${stage.title}“ konnte nicht gespeichert werden.`,
            `Could not save stage "${stage.title}".`
          )
        });
        return;
      }
      setStageSaveStatus((prev) => ({
        ...prev,
        [stage.stageId]: 'saved'
      }));
      triggerHaptic('medium');
      setStatusBanner({
        tone: 'success',
        text: t(
          `Teilstück „${stage.title}“ (${stage.distanceKm.toFixed(1)} km) in Geplante Touren gespeichert.`,
          `Saved stage "${stage.title}" (${stage.distanceKm.toFixed(1)} km) to Planned Tours.`
        )
      });
    },
    [onSaveTrackToPlannedTours, t]
  );

  const handleSaveAllStagesToTours = useCallback(async () => {
    if (stageSegments.length === 0) return;
    setIsBatchSaving(true);
    let savedCount = 0;
    try {
      for (const stage of stageSegments) {
        setStageSaveStatus((prev) => ({ ...prev, [stage.stageId]: 'saving' }));
        let ok = false;
        try {
          ok = await onSaveTrackToPlannedTours(stage.track);
        } catch {
          ok = false;
        }
        if (ok) {
          savedCount++;
          setStageSaveStatus((prev) => ({ ...prev, [stage.stageId]: 'saved' }));
        } else {
          setStageSaveStatus((prev) => {
            const copy = { ...prev };
            delete copy[stage.stageId];
            return copy;
          });
        }
      }
    } finally {
      setIsBatchSaving(false);
    }
    triggerHaptic('medium');
    setStatusBanner({
      tone: savedCount === stageSegments.length ? 'success' : 'error',
      text: t(
        `${savedCount} von ${stageSegments.length} Teilstücken in Geplante Touren gespeichert.`,
        `Saved ${savedCount} of ${stageSegments.length} stages to Planned Tours.`
      )
    });
  }, [stageSegments, onSaveTrackToPlannedTours, t]);

  const handleLoadSingleStageToMap = useCallback(
    (stage: CutterStageSegment) => {
      onApplyTrackToWorkspace(stage.track, false);
      triggerHaptic('medium');
      setStatusBanner({
        tone: 'success',
        text: t(
          `Teilstück „${stage.title}“ auf der Karte hinzugefügt.`,
          `Added stage "${stage.title}" to Map workspace.`
        )
      });
    },
    [onApplyTrackToWorkspace, t]
  );

  const handleDownloadSingleStageGpx = useCallback(
    (stage: CutterStageSegment) => {
      downloadTrackAsGPX(stage.track, { waypoints: stage.waypoints });
      triggerHaptic('light');
    },
    []
  );

  const handleDownloadAllStagesGpx = useCallback(() => {
    for (const timerId of downloadTimersRef.current) {
      window.clearTimeout(timerId);
    }
    downloadTimersRef.current = stageSegments.map((stage, idx) =>
      window.setTimeout(() => {
        downloadTrackAsGPX(stage.track, { waypoints: stage.waypoints });
      }, idx * 180)
    );
    triggerHaptic('medium');
  }, [stageSegments]);

  const handleSaveWorkingTrackToTours = useCallback(async () => {
    if (!workingTrack) return;
    const payload: GPXTrack = {
      ...workingTrack,
      waypoints: waypoints.length > 0 ? waypoints : undefined
    };
    let ok = false;
    try {
      ok = await onSaveTrackToPlannedTours(payload);
    } catch {
      ok = false;
    }
    setStatusBanner({
      tone: ok ? 'success' : 'error',
      text: ok
        ? t(
            `Route „${payload.name}“ (${payload.distance.toFixed(1)} km) in Geplante Touren gespeichert.`,
            `Saved "${payload.name}" (${payload.distance.toFixed(1)} km) to Planned Tours.`
          )
        : t('Speichern fehlgeschlagen.', 'Failed to save route.')
    });
    if (ok) triggerHaptic('medium');
  }, [workingTrack, waypoints, onSaveTrackToPlannedTours, t]);

  const handleApplyWorkingTrackToMap = useCallback(() => {
    if (!workingTrack) return;
    const payload: GPXTrack = {
      ...workingTrack,
      waypoints: waypoints.length > 0 ? waypoints : undefined
    };
    onApplyTrackToWorkspace(payload, true);
    triggerHaptic('medium');
    onNavigateToMap?.();
  }, [workingTrack, waypoints, onApplyTrackToWorkspace, onNavigateToMap]);

  const handleGpxFileUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > 25 * 1024 * 1024) {
          throw new Error(
            t('GPX-Datei ist zu groß (max. 25 MB).', 'GPX file is too large (max 25 MB).')
          );
        }
        const text = await file.text();
        const preCheck = preCheckGpxUploadContent(text);
        if (preCheck.blocked) {
          throw new Error(
            preCheck.error ||
              t('GPX-Datei wurde aus Sicherheitsgründen blockiert.', 'GPX file blocked for security reasons.')
          );
        }
        const safeXml = preCheck.sanitizedXml ?? text;
        const rawParsed = await parseGPX(safeXml, file.name);
        if (!rawParsed || rawParsed.points.length < 2) {
          throw new Error(t('Keine gültigen GPS-Punkte in der Datei.', 'No valid GPS points in file.'));
        }
        const parsed = sanitizeTrackMetadata(rawParsed).track;
        parsed.powerStats = calculatePowerStats(parsed.points, ftp, userWeight, estimatedSpeed);
        loadTrackIntoCutter(parsed);
        setStatusBanner({
          tone: 'success',
          text: t(
            `„${parsed.name}“ (${parsed.distance.toFixed(1)} km) geladen.`,
            `Loaded "${parsed.name}" (${parsed.distance.toFixed(1)} km).`
          )
        });
      } catch (err: any) {
        setStatusBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : t('GPX-Import fehlgeschlagen.', 'GPX import failed.')
        });
      }
    },
    [ftp, userWeight, estimatedSpeed, loadTrackIntoCutter, t]
  );

  // Build compact elevation SVG profile geometry (downsampled to <= 220 samples)
  const elevationPlot = useMemo(() => {
    if (points.length < 2) return null;
    const sampleCount = Math.min(220, points.length);
    const samples: Array<{ idx: number; fracX: number; ele: number }> = [];
    let minEle = Infinity;
    let maxEle = -Infinity;

    for (let i = 0; i < sampleCount; i++) {
      const idx = i === sampleCount - 1 ? points.length - 1 : Math.round((i / (sampleCount - 1)) * (points.length - 1));
      const ele = typeof points[idx]?.ele === 'number' && Number.isFinite(points[idx].ele) ? points[idx].ele! : 0;
      const fracX = totalKm > 0 ? (cumulativeKm[idx] ?? 0) / totalKm : i / Math.max(1, sampleCount - 1);
      samples.push({ idx, fracX, ele });
      if (ele < minEle) minEle = ele;
      if (ele > maxEle) maxEle = ele;
    }

    const span = Math.max(20, maxEle - minEle);
    const width = 1000;
    const height = 100;
    const padTop = 10;
    const padBottom = 10;
    const plotH = height - padTop - padBottom;

    const coords = samples.map((s) => {
      const x = s.fracX * width;
      const y = padTop + plotH - ((s.ele - minEle) / span) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const linePath = `M ${coords.join(' L ')}`;
    const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`;

    return {
      width,
      height,
      minEle: Math.round(minEle),
      maxEle: Math.round(maxEle),
      linePath,
      areaPath
    };
  }, [points, cumulativeKm, totalKm]);

  const handleSelectElevationIndex = useCallback(
    (idx: number) => {
      if (!points[idx]) return;
      if (mode === 'split') {
        handleToggleSplitCut({ pointIndex: idx });
      } else if (mode === 'waypoints') {
        const pt = points[idx];
        const km = cumulativeKm[idx] ?? 0;
        setEditingWptId(null);
        setDraftWptLatLng({
          lat: Number(pt.lat.toFixed(6)),
          lng: Number(pt.lng.toFixed(6)),
          ele: typeof pt.ele === 'number' ? Math.round(pt.ele) : undefined,
          km
        });
        setDraftWptName(t(`Wegpunkt km ${km.toFixed(1)}`, `Waypoint km ${km.toFixed(1)}`));
        triggerHaptic('light');
      } else {
        // In trim or excise mode, move closest handle to clicked index
        const distStart = Math.abs(idx - safeStartIdx);
        const distEnd = Math.abs(idx - safeEndIdx);
        if (distStart <= distEnd && idx < safeEndIdx - 1) {
          setRangeStartIdx(idx);
        } else if (idx > safeStartIdx + 1) {
          setRangeEndIdx(idx);
        }
      }
    },
    [
      points,
      mode,
      handleToggleSplitCut,
      cumulativeKm,
      t,
      safeStartIdx,
      safeEndIdx
    ]
  );

  // Memoized display-only polyline decimation (preserves full precision in workingTrack for exports/analytics)
  const displayStagePolylines = useMemo(
    () =>
      stageSegments.map((stage) => ({
        stageId: stage.stageId,
        stageIndex: stage.stageIndex,
        color: stage.color,
        positions: decimatePolylineForDisplay(stage.track.points, 900)
      })),
    [stageSegments]
  );

  const displayFullTrackPolyline = useMemo(
    () => decimatePolylineForDisplay(points, 1400),
    [points]
  );

  const displayRangePolylines = useMemo(() => {
    if (mode !== 'trim' && mode !== 'excise') {
      return { pre: [] as Array<[number, number]>, active: [] as Array<[number, number]>, post: [] as Array<[number, number]> };
    }
    return {
      pre: safeStartIdx > 0 ? decimatePolylineForDisplay(points.slice(0, safeStartIdx + 1), 700) : [],
      active: decimatePolylineForDisplay(points.slice(safeStartIdx, safeEndIdx + 1), 1000),
      post: safeEndIdx < maxIdx ? decimatePolylineForDisplay(points.slice(safeEndIdx), 700) : []
    };
  }, [mode, points, safeStartIdx, safeEndIdx, maxIdx]);

  const displayBridgePolyline = useMemo(
    () => (bridgePreview && bridgePreview.points.length >= 2 ? decimatePolylineForDisplay(bridgePreview.points, 800) : []),
    [bridgePreview]
  );

  const displayStopRoutePolyline = useMemo(
    () =>
      stopRoutePreview && stopRoutePreview.previewPoints.length >= 2
        ? decimatePolylineForDisplay(stopRoutePreview.previewPoints, 800)
        : [],
    [stopRoutePreview]
  );

  // Dashed grey overlay showing the track corridor bypassed by Smart Rejoin
  const displayBypassedSmartCorridor = useMemo(() => {
    if (
      mode !== 'split' ||
      !stopRouteTarget ||
      stopRouteMode !== 'smart-rejoin' ||
      stopRouteDepartIdx === null ||
      stopRouteRejoinIdx === null ||
      stopRouteRejoinIdx <= stopRouteDepartIdx
    ) {
      return [] as Array<[number, number]>;
    }
    return decimatePolylineForDisplay(
      points.slice(stopRouteDepartIdx, stopRouteRejoinIdx + 1),
      500
    );
  }, [mode, stopRouteTarget, stopRouteMode, stopRouteDepartIdx, stopRouteRejoinIdx, points]);

  // Hovered sport-profile comparison preview polyline (bridge or stop routing)
  const displayHoveredComparePolyline = useMemo(() => {
    if (mode === 'excise' && hoveredBridgeCompareProfile) {
      const entry = bridgeCompareMap[hoveredBridgeCompareProfile];
      if (entry?.status === 'ready' && entry.points && entry.points.length >= 2) {
        return {
          color: PROFILE_META[hoveredBridgeCompareProfile].color,
          positions: decimatePolylineForDisplay(entry.points, 800)
        };
      }
    }
    if (mode === 'split' && stopRouteTarget && hoveredStopCompareProfile) {
      const entry = stopCompareMap[hoveredStopCompareProfile];
      if (entry?.status === 'ready' && entry.points && entry.points.length >= 2) {
        return {
          color: PROFILE_META[hoveredStopCompareProfile].color,
          positions: decimatePolylineForDisplay(entry.points, 800)
        };
      }
    }
    return null;
  }, [
    mode,
    hoveredBridgeCompareProfile,
    bridgeCompareMap,
    stopRouteTarget,
    hoveredStopCompareProfile,
    stopCompareMap
  ]);

  // Stable callbacks for memoized CutterStagesPanel
  const handleClearSplitCuts = useCallback(() => {
    pushHistory();
    setSplitCuts([]);
    setStageTitleOverrides({});
    setFocusedStageIdx(null);
  }, [pushHistory]);

  const handleStageTitleChange = useCallback(
    (stageIndex: number, stageId: string, nextVal: string) => {
      setStageTitleOverrides((prev) => ({
        ...prev,
        [stageIndex]: nextVal
      }));
      setStageSaveStatus((prev) => {
        if (!prev[stageId]) return prev;
        const copy = { ...prev };
        delete copy[stageId];
        return copy;
      });
    },
    []
  );

  const handleToggleFocusStage = useCallback(
    (stage: CutterStageSegment, isCurrentlyFocused: boolean) => {
      const nextFocus = isCurrentlyFocused ? null : stage.stageIndex;
      setFocusedStageIdx(nextFocus);
      setFitPointsOverride(
        nextFocus !== null ? stage.track.points : workingTrack?.points ?? null
      );
      setFitVersion((v) => v + 1);
    },
    [workingTrack]
  );

  const layerConfig = MAP_LAYERS[activeLayer] ?? MAP_LAYERS[MapLayer.OSM];

  const startHandleIcon = useMemo(() => createPinIcon('#16a34a', 'A', 26), []);
  const endHandleIcon = useMemo(() => createPinIcon('#dc2626', 'B', 26), []);
  const exitHandleIcon = useMemo(() => createPinIcon('#0284c7', 'E', 24), []);
  const rejoinHandleIcon = useMemo(() => createPinIcon('#0284c7', 'R', 24), []);
  const hoverMarkerIcon = useMemo(() => createPinIcon('#0f172a', '•', 14), []);

  const startFrac = totalKm > 0 ? (cumulativeKm[safeStartIdx] ?? 0) / totalKm : 0;
  const endFrac = totalKm > 0 ? (cumulativeKm[safeEndIdx] ?? 0) / totalKm : 1;
  const hoverFrac =
    hoverIdx !== null && totalKm > 0 ? (cumulativeKm[hoverIdx] ?? 0) / totalKm : null;

  const selectedCutoutKm = Math.max(
    0,
    (cumulativeKm[safeEndIdx] ?? 0) - (cumulativeKm[safeStartIdx] ?? 0)
  );
  const replacedSmartCorridorKm =
    stopRouteDepartIdx !== null &&
    stopRouteRejoinIdx !== null &&
    stopRouteRejoinIdx > stopRouteDepartIdx
      ? Math.max(0, (cumulativeKm[stopRouteRejoinIdx] ?? 0) - (cumulativeKm[stopRouteDepartIdx] ?? 0))
      : undefined;

  const isCutSet = useMemo(
    () => new Set(splitCuts.map((c) => c.stopId).filter(Boolean) as string[]),
    [splitCuts]
  );

  const mapHintText = useMemo(() => {
    if (mode === 'split') {
      if (stopRouteTarget) {
        return stopRouteMode === 'smart-rejoin'
          ? t(
              'Ziehe E/R-Pins für Abzweig & Einfädeln · Klicke auf die Karte für Umleitungs-Zwischenpunkte.',
              'Drag E/R pins to tune exit & rejoin · Click map to drop detour via-points.'
            )
          : t(
              'Klicke auf die Karte für Zwischenpunkte zum Ziel oder vergleiche alle 4 Sportprofile.',
              'Click map to add via-points toward destination or compare all 4 sport profiles.'
            );
      }
      return t(
        'Klicke auf Strecke/Profil zum Teilen · Ziehe Schnitt-Pins direkt auf Karte oder Höhenprofil.',
        'Click route/profile to split · Drag split pins directly on the map or elevation chart.'
      );
    }
    if (mode === 'trim') {
      return t(
        'Ziehe Pin A/B auf Karte oder Höhenprofil, um Start und Ende exakt zuzuschneiden.',
        'Drag pins A/B on the map or elevation scrubber to trim start and end.'
      );
    }
    if (mode === 'excise') {
      return t(
        'Klicke auf die Route für einen Umbau-Korridor · Klicke auf die Karte für ziehbare Zwischenpunkte.',
        'Click the route to focus a reshape corridor · Click map to drop draggable via-points.'
      );
    }
    return t(
      'Klicke auf Karte oder Höhenprofil, um einen neuen GPX-Wegpunkt (<wpt>) zu setzen.',
      'Click the map or elevation chart to place a new GPX waypoint (<wpt>).'
    );
  }, [mode, stopRouteTarget, stopRouteMode, t]);

  const defaultCenter: [number, number] =
    points.length > 0 ? [points[0].lat, points[0].lng] : [47.5, 11.1];

  return (
    <div
      id="route-cutter-studio"
      className="flex-1 min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden"
    >
      {/* Top Studio Control Bar */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        {/* Source Track Picker & Upload */}
        <div className="flex items-center gap-2 min-w-0 flex-1 sm:flex-initial">
          <div className="flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 shrink-0">
            <Scissors className="w-4 h-4" />
            <span className="text-xs font-extrabold tracking-tight hidden sm:inline whitespace-nowrap">
              {t('Route Cutter', 'Route Cutter')}
            </span>
          </div>

          <select
            id="cutter-track-select"
            aria-label={t('Track für Cutter auswählen', 'Select track for cutter')}
            value={selectedSourceId}
            onChange={(e) => {
              const found =
                gpsTracks.find((tr) => tr.id === e.target.value) ??
                (sourceTrack && sourceTrack.id === e.target.value ? sourceTrack : undefined);
              if (found) loadTrackIntoCutter(found);
            }}
            className="min-h-[38px] max-w-[230px] sm:max-w-[280px] flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 truncate cursor-pointer"
          >
            {gpsTracks.length === 0 && !sourceTrack && (
              <option value="">{t('Keine GPX-Route geladen', 'No GPX track loaded')}</option>
            )}
            {sourceTrack && !gpsTracks.some((tr) => tr.id === sourceTrack.id) && (
              <option key={sourceTrack.id} value={sourceTrack.id}>
                {sourceTrack.name} ({sourceTrack.distance.toFixed(1)} km)
              </option>
            )}
            {gpsTracks.map((tr) => (
              <option key={tr.id} value={tr.id}>
                {tr.name} ({tr.distance.toFixed(1)} km)
              </option>
            ))}
          </select>

          <input
            ref={fileInputRef}
            type="file"
            accept=".gpx"
            onChange={handleGpxFileUpload}
            className="hidden"
          />
          <button
            type="button"
            id="btn-cutter-upload-gpx"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            title={t('GPX-Datei direkt in den Cutter laden', 'Load GPX file directly into Cutter')}
          >
            <Upload className="w-3.5 h-3.5 text-indigo-500" />
            <span className="hidden md:inline">GPX</span>
          </button>
        </div>

        {/* 4-Mode Segmented Switcher */}
        <div
          role="tablist"
          aria-label={t('Cutter-Modus', 'Cutter mode')}
          className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/80 overflow-x-auto max-w-full"
        >
          {(
            [
              { id: 'split', labelDe: 'Etappen & Orte', labelEn: 'Stages & Stops', icon: Scissors },
              { id: 'trim', labelDe: 'Zuschneiden', labelEn: 'Trim', icon: ArrowLeftRight },
              { id: 'excise', labelDe: 'Ersetzen', labelEn: 'Cut & Bridge', icon: Route },
              { id: 'waypoints', labelDe: 'Wegpunkte', labelEn: 'Waypoints', icon: MapPin }
            ] as const
          ).map(({ id, labelDe, labelEn, icon: Icon }) => {
            const active = mode === id;
            return (
              <button
                key={id}
                id={`btn-cutter-mode-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setMode(id);
                  setBridgePreview(null);
                  setBridgeError(null);
                  setBridgeCompareMap({});
                  setHoveredBridgeCompareProfile(null);
                  triggerHaptic('light');
                }}
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{isEn ? labelEn : labelDe}</span>
                {id === 'split' && splitCuts.length > 0 && (
                  <span className="font-mono tabular-nums text-[10px] opacity-75">
                    {splitCuts.length + 1}
                  </span>
                )}
                {id === 'waypoints' && waypoints.length > 0 && (
                  <span className="font-mono tabular-nums text-[10px] opacity-75">
                    {waypoints.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Undo / Redo / Reset / Save Full Track */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            id="btn-cutter-undo"
            disabled={historyPast.length === 0}
            onClick={handleUndo}
            aria-label={t('Rückgängig', 'Undo')}
            title={`${t('Rückgängig', 'Undo')} (⌘/Ctrl+Z)`}
            className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            id="btn-cutter-redo"
            disabled={historyFuture.length === 0}
            onClick={handleRedo}
            aria-label={t('Wiederholen', 'Redo')}
            title={`${t('Wiederholen', 'Redo')} (⌘/Ctrl+Shift+Z)`}
            className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!sourceTrack || historyPast.length === 0}
            onClick={handleResetToSource}
            aria-label={t('Zurücksetzen', 'Reset')}
            title={t('Auf Original zurücksetzen', 'Reset to original')}
            className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          {workingTrack && (
            <>
              <button
                type="button"
                id="btn-cutter-save-tour"
                onClick={() => void handleSaveWorkingTrackToTours()}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                title={t('Aktuelle Gesamtroute in Geplante Touren speichern', 'Save current route to Planned Tours')}
              >
                <Save className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="hidden xl:inline">{t('Speichern', 'Save')}</span>
              </button>
              <button
                type="button"
                id="btn-cutter-apply-map"
                onClick={handleApplyWorkingTrackToMap}
                className="min-h-[38px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-xs"
              >
                <MapIcon className="w-3.5 h-3.5" />
                <span>{t('Auf Karte', 'Apply to Map')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Status Toast Line */}
      {statusBanner && (
        <div
          className={`shrink-0 px-4 py-1.5 text-xs font-semibold flex items-center justify-between gap-2 border-b ${
            statusBanner.tone === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800/60'
              : statusBanner.tone === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/60'
              : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800/60'
          }`}
        >
          <span className="truncate">{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            aria-label={t('Meldung schließen', 'Dismiss')}
            className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Empty State when no track is loaded */}
      {!workingTrack ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Scissors className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t('Route Cutter & Etappen-Planer', 'Route Cutter & Stage Splitter')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {t(
                  'Lade eine GPX-Route, um sie zuzuschneiden, an echten Orten und Hotels in Etappen zu teilen, Abschnitte per Valhalla neu zu routen und eigene GPX-Wegpunkte zu setzen.',
                  'Load a GPX track to trim start/end, split into stages at real towns & hotels, reroute cut gaps with Valhalla, and add custom GPX waypoints.'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>{t('GPX-Datei öffnen', 'Open GPX File')}</span>
            </button>
          </div>
        </div>
      ) : (
        /* Main Responsive Split Canvas: Map + Elevation Left, Controls + Stages Right */
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] lg:pb-0">
          {/* Left Workspace: Interactive Leaflet Map + Synchronized Elevation Scrubber */}
          <div className="flex-1 min-w-0 flex flex-col min-h-[380px] lg:min-h-0">
            {/* Map Canvas */}
            <div className="relative flex-1 min-h-[260px] lg:min-h-0 bg-slate-200 dark:bg-slate-900">
              <LeafletMapContainer
                center={defaultCenter}
                zoom={11}
                preferCanvas={true}
                className="w-full h-full z-0"
                zoomControl={false}
              >
                <LeafletTileLayer url={layerConfig.url} attribution={layerConfig.attribution} />
                <CutterMapBoundsController
                  boundsPoints={fitPointsOverride ?? points}
                  fitVersion={fitVersion}
                  mapRef={mapInstanceRef}
                  layoutKey={`${isDrawerOpen}-${isElevationExpanded}`}
                />
                <CutterMapClickBridge onMapClick={handleMapClick} />

                {/* Mode-aware Decimated Polylines */}
                {mode === 'split' && displayStagePolylines.length > 0 ? (
                  displayStagePolylines.map((stage) => {
                    const isFocused = focusedStageIdx === stage.stageIndex;
                    return (
                      <LeafletPolyline
                        key={stage.stageId}
                        positions={stage.positions}
                        pathOptions={{
                          color: stage.color,
                          weight: isFocused ? 7 : 4.5,
                          opacity: focusedStageIdx !== null && !isFocused ? 0.45 : 0.92
                        }}
                      />
                    );
                  })
                ) : mode === 'trim' ? (
                  <>
                    {displayRangePolylines.pre.length >= 2 && (
                      <LeafletPolyline
                        positions={displayRangePolylines.pre}
                        pathOptions={{ color: '#94a3b8', weight: 3.5, dashArray: '6 6', opacity: 0.75 }}
                      />
                    )}
                    <LeafletPolyline
                      positions={displayRangePolylines.active}
                      pathOptions={{ color: '#4f46e5', weight: 5, opacity: 0.95 }}
                    />
                    {displayRangePolylines.post.length >= 2 && (
                      <LeafletPolyline
                        positions={displayRangePolylines.post}
                        pathOptions={{ color: '#94a3b8', weight: 3.5, dashArray: '6 6', opacity: 0.75 }}
                      />
                    )}
                  </>
                ) : mode === 'excise' ? (
                  <>
                    {displayRangePolylines.pre.length >= 2 && (
                      <LeafletPolyline
                        positions={displayRangePolylines.pre}
                        pathOptions={{ color: '#4f46e5', weight: 4.5, opacity: 0.9 }}
                      />
                    )}
                    <LeafletPolyline
                      positions={displayRangePolylines.active}
                      pathOptions={{ color: '#e11d48', weight: 4, dashArray: '6 6', opacity: 0.8 }}
                    />
                    {displayRangePolylines.post.length >= 2 && (
                      <LeafletPolyline
                        positions={displayRangePolylines.post}
                        pathOptions={{ color: '#4f46e5', weight: 4.5, opacity: 0.9 }}
                      />
                    )}
                    {displayBridgePolyline.length >= 2 && (
                      <LeafletPolyline
                        positions={displayBridgePolyline}
                        pathOptions={{ color: '#10b981', weight: 6, opacity: 0.98 }}
                      />
                    )}
                  </>
                ) : (
                  <LeafletPolyline
                    positions={displayFullTrackPolyline}
                    pathOptions={{ color: '#4f46e5', weight: 4.5, opacity: 0.9 }}
                  />
                )}

                {/* Bypassed Corridor Highlight when Smart Rejoin is Active */}
                {displayBypassedSmartCorridor.length >= 2 && (
                  <LeafletPolyline
                    positions={displayBypassedSmartCorridor}
                    pathOptions={{ color: '#64748b', weight: 5, dashArray: '6 8', opacity: 0.85 }}
                  />
                )}

                {/* Live Emerald Routing Preview to a Found Town / Hotel */}
                {mode === 'split' && displayStopRoutePolyline.length >= 2 && (
                  <LeafletPolyline
                    positions={displayStopRoutePolyline}
                    pathOptions={{ color: '#10b981', weight: 6, opacity: 0.98 }}
                  />
                )}

                {/* Hovered Sport Profile Comparison Ghost Overlay */}
                {displayHoveredComparePolyline && displayHoveredComparePolyline.positions.length >= 2 && (
                  <LeafletPolyline
                    positions={displayHoveredComparePolyline.positions}
                    pathOptions={{
                      color: displayHoveredComparePolyline.color,
                      weight: 5,
                      dashArray: '8 6',
                      opacity: 0.95
                    }}
                  />
                )}

                {/* Draggable A / B Range Handles in Trim & Excise Modes */}
                {(mode === 'trim' || mode === 'excise') && points[safeStartIdx] && (
                  <LeafletMarker
                    position={[points[safeStartIdx].lat, points[safeStartIdx].lng]}
                    icon={startHandleIcon}
                    draggable={true}
                    eventHandlers={{
                      dragend: (e) => {
                        const marker = e.target as L.Marker;
                        const ll = marker.getLatLng();
                        const proj = findNearestPointIndexOnTrack(points, ll.lat, ll.lng, cumulativeKm);
                        const minGap = mode === 'excise' ? 2 : 1;
                        const nextIdx = Math.max(0, Math.min(safeEndIdx - minGap, proj.index));
                        const snapPt = points[nextIdx];
                        if (snapPt) marker.setLatLng([snapPt.lat, snapPt.lng]);
                        if (nextIdx !== safeStartIdx) {
                          setRangeStartIdx(nextIdx);
                          setBridgePreview(null);
                          setBridgeCompareMap({});
                        }
                      }
                    }}
                  />
                )}
                {(mode === 'trim' || mode === 'excise') && points[safeEndIdx] && (
                  <LeafletMarker
                    position={[points[safeEndIdx].lat, points[safeEndIdx].lng]}
                    icon={endHandleIcon}
                    draggable={true}
                    eventHandlers={{
                      dragend: (e) => {
                        const marker = e.target as L.Marker;
                        const ll = marker.getLatLng();
                        const proj = findNearestPointIndexOnTrack(points, ll.lat, ll.lng, cumulativeKm);
                        const minGap = mode === 'excise' ? 2 : 1;
                        const nextIdx = Math.max(safeStartIdx + minGap, Math.min(maxIdx, proj.index));
                        const snapPt = points[nextIdx];
                        if (snapPt) marker.setLatLng([snapPt.lat, snapPt.lng]);
                        if (nextIdx !== safeEndIdx) {
                          setRangeEndIdx(nextIdx);
                          setBridgePreview(null);
                          setBridgeCompareMap({});
                        }
                      }
                    }}
                  />
                )}

                {/* Draggable Cut & Bridge Shaping Via-Points */}
                {mode === 'excise' &&
                  bridgeViaPoints.map((vp, idx) => (
                    <LeafletMarker
                      key={vp.id}
                      position={[vp.lat, vp.lng]}
                      icon={createPinIcon('#0f766e', String(idx + 1), 22)}
                      draggable={true}
                      eventHandlers={{
                        dragend: (e) => {
                          const ll = (e.target as L.Marker).getLatLng();
                          setBridgeViaPoints((prev) =>
                            prev.map((item) =>
                              item.id === vp.id
                                ? {
                                    ...item,
                                    lat: Number(ll.lat.toFixed(6)),
                                    lng: Number(ll.lng.toFixed(6))
                                  }
                                : item
                            )
                          );
                          setBridgePreview(null);
                          setBridgeCompareMap({});
                        }
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-1.5 min-w-[155px]">
                          <div className="font-bold text-slate-900">
                            {t('Zwischenpunkt', 'Via-Point')} #{idx + 1}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {t('Ziehen zum Umformen', 'Drag to reshape route')}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setBridgeViaPoints((prev) => prev.filter((item) => item.id !== vp.id));
                              setBridgePreview(null);
                              setBridgeCompareMap({});
                            }}
                            className="w-full py-1 px-2 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {t('Zwischenpunkt entfernen', 'Remove Via-Point')}
                          </button>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  ))}

                {/* Draggable Detour Via-Points when Routing to a Stop */}
                {mode === 'split' &&
                  stopRouteTarget &&
                  stopRouteViaPoints.map((vp, idx) => (
                    <LeafletMarker
                      key={vp.id}
                      position={[vp.lat, vp.lng]}
                      icon={createPinIcon('#0f766e', String(idx + 1), 22)}
                      draggable={true}
                      eventHandlers={{
                        dragend: (e) => {
                          const ll = (e.target as L.Marker).getLatLng();
                          const nextVia = stopRouteViaPoints.map((item) =>
                            item.id === vp.id
                              ? {
                                  ...item,
                                  lat: Number(ll.lat.toFixed(6)),
                                  lng: Number(ll.lng.toFixed(6))
                                }
                              : item
                          );
                          setStopRouteViaPoints(nextVia);
                          void handleRouteToStop(stopRouteTarget, stopRouteMode, stopRouteProfile, {
                            viaPoints: nextVia
                          });
                        }
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-1.5 min-w-[155px]">
                          <div className="font-bold text-slate-900">
                            {t('Umleitungs-Punkt', 'Detour Via-Point')} #{idx + 1}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const nextVia = stopRouteViaPoints.filter((item) => item.id !== vp.id);
                              setStopRouteViaPoints(nextVia);
                              void handleRouteToStop(stopRouteTarget, stopRouteMode, stopRouteProfile, {
                                viaPoints: nextVia
                              });
                            }}
                            className="w-full py-1 px-2 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {t('Punkt entfernen', 'Remove Via-Point')}
                          </button>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  ))}

                {/* Draggable Smart Rejoin Exit (E) & Rejoin (R) Pins */}
                {mode === 'split' &&
                  stopRouteTarget &&
                  stopRouteMode === 'smart-rejoin' &&
                  stopRouteDepartIdx !== null &&
                  points[stopRouteDepartIdx] && (
                    <LeafletMarker
                      position={[points[stopRouteDepartIdx].lat, points[stopRouteDepartIdx].lng]}
                      icon={exitHandleIcon}
                      draggable={true}
                      eventHandlers={{
                        dragend: (e) => {
                          const marker = e.target as L.Marker;
                          const ll = marker.getLatLng();
                          const proj = findNearestPointIndexOnTrack(points, ll.lat, ll.lng, cumulativeKm);
                          const maxAllowed =
                            stopRouteRejoinIdx !== null ? stopRouteRejoinIdx - 1 : maxIdx - 1;
                          const clamped = Math.max(0, Math.min(maxAllowed, proj.index));
                          const snapPt = points[clamped];
                          if (snapPt) marker.setLatLng([snapPt.lat, snapPt.lng]);
                          if (clamped !== stopRouteDepartIdx) {
                            void handleRouteToStop(stopRouteTarget, 'smart-rejoin', stopRouteProfile, {
                              departIdx: clamped,
                              rejoinIdx: stopRouteRejoinIdx
                            });
                          }
                        }
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-0.5">
                          <div className="font-bold text-slate-900">
                            {t('Abzweig-Punkt (Exit)', 'Detour Exit Pin')}
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-600">
                            km {(cumulativeKm[stopRouteDepartIdx] ?? 0).toFixed(1)} ·{' '}
                            {t('Ziehen zum Verschieben', 'Drag to move')}
                          </div>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  )}

                {mode === 'split' &&
                  stopRouteTarget &&
                  stopRouteMode === 'smart-rejoin' &&
                  stopRouteRejoinIdx !== null &&
                  points[stopRouteRejoinIdx] && (
                    <LeafletMarker
                      position={[points[stopRouteRejoinIdx].lat, points[stopRouteRejoinIdx].lng]}
                      icon={rejoinHandleIcon}
                      draggable={true}
                      eventHandlers={{
                        dragend: (e) => {
                          const marker = e.target as L.Marker;
                          const ll = marker.getLatLng();
                          const proj = findNearestPointIndexOnTrack(points, ll.lat, ll.lng, cumulativeKm);
                          const minAllowed =
                            stopRouteDepartIdx !== null ? stopRouteDepartIdx + 1 : 1;
                          const clamped = Math.max(minAllowed, Math.min(maxIdx, proj.index));
                          const snapPt = points[clamped];
                          if (snapPt) marker.setLatLng([snapPt.lat, snapPt.lng]);
                          if (clamped !== stopRouteRejoinIdx) {
                            void handleRouteToStop(stopRouteTarget, 'smart-rejoin', stopRouteProfile, {
                              departIdx: stopRouteDepartIdx,
                              rejoinIdx: clamped
                            });
                          }
                        }
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-0.5">
                          <div className="font-bold text-slate-900">
                            {t('Einfädel-Punkt (Rejoin)', 'Track Rejoin Pin')}
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-600">
                            km {(cumulativeKm[stopRouteRejoinIdx] ?? 0).toFixed(1)} ·{' '}
                            {t('Ziehen zum Verschieben', 'Drag to move')}
                          </div>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  )}

                {/* Active Draggable Split Cut Markers */}
                {splitCuts.map((cut, cutIdx) => {
                  const pt = points[cut.pointIndex];
                  if (!pt) return null;
                  return (
                    <LeafletMarker
                      key={`cut-${cutIdx}-${cut.pointIndex}`}
                      position={[pt.lat, pt.lng]}
                      icon={createPinIcon('#e11d48', String(cutIdx + 1), 24)}
                      draggable={true}
                      eventHandlers={{
                        dragend: (e) => {
                          const marker = e.target as L.Marker;
                          const ll = marker.getLatLng();
                          const proj = findNearestPointIndexOnTrack(points, ll.lat, ll.lng, cumulativeKm);
                          const finalIdx = handleMoveSplitCut(cutIdx, proj.index);
                          const snapPt = points[finalIdx] ?? pt;
                          marker.setLatLng([snapPt.lat, snapPt.lng]);
                        }
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-1.5 min-w-[170px]">
                          <div className="font-bold text-slate-900">
                            {t('Schnittpunkt', 'Split Point')} #{cutIdx + 1}
                          </div>
                          <div className="text-slate-600 font-mono tabular-nums">
                            {cut.label ? `${cut.label} · ` : ''}
                            km {(cumulativeKm[cut.pointIndex] ?? 0).toFixed(1)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {t('Tipp: Pin entlang der Route ziehen', 'Tip: drag pin along the route')}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleToggleSplitCut(cut)}
                            className="w-full py-1 px-2 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {t('Schnittpunkt entfernen', 'Remove Cut Point')}
                          </button>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  );
                })}

                {/* Discovered & Searched Towns & Hotels Markers */}
                {mapVisibleStops.map((stop) => {
                  const isActiveCut = isCutSet.has(stop.id);
                  const bg = isActiveCut
                    ? '#e11d48'
                    : stop.kind === 'hotel'
                    ? '#d97706'
                    : '#2563eb';
                  const glyph = stop.kind === 'hotel' ? 'H' : 'O';
                  return (
                    <LeafletMarker
                      key={stop.id}
                      position={[stop.lat, stop.lng]}
                      icon={createPinIcon(bg, glyph, isActiveCut ? 26 : 22)}
                    >
                      <Popup>
                        <div className="text-xs space-y-2 min-w-[190px]">
                          <div>
                            <div className="font-bold text-slate-900">{stop.name}</div>
                            {stop.subtitle && (
                              <div className="text-[11px] text-slate-500">{stop.subtitle}</div>
                            )}
                            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {formatStopSubTypeLabel(stop.subType, language)} · km{' '}
                              {stop.distanceAlongTrackKm.toFixed(1)} ·{' '}
                              {stop.distanceOffTrackM >= 1000
                                ? `${(stop.distanceOffTrackM / 1000).toFixed(1)} km`
                                : `${stop.distanceOffTrackM} m`}
                            </div>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRouteToStop(stop)}
                              className="w-full py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                            >
                              {t('Route hierhin berechnen', 'Route to this Place')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUseStopAsCut(stop)}
                              className={`w-full py-1.5 px-2.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                                isActiveCut
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-indigo-600 text-white'
                              }`}
                            >
                              {isActiveCut
                                ? t('Schnittpunkt entfernen', 'Remove Split Point')
                                : t('Als Schnittpunkt setzen', 'Use as Split Point')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePromoteStopToWaypoint(stop)}
                              className="w-full py-1.5 px-2.5 rounded-lg bg-slate-100 text-slate-800 border border-slate-300 text-[11px] font-semibold cursor-pointer"
                            >
                              {t('+ Als Wegpunkt merken', '+ Save as Waypoint')}
                            </button>
                          </div>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  );
                })}

                {/* Custom GPX Waypoint Markers */}
                {waypoints.map((wpt) => {
                  const meta = WAYPOINT_CATEGORY_META[wpt.category] ?? WAYPOINT_CATEGORY_META.note;
                  return (
                    <LeafletMarker
                      key={wpt.id}
                      position={[wpt.lat, wpt.lng]}
                      icon={createPinIcon(meta.color, 'W', 22)}
                    >
                      <Popup>
                        <div className="text-xs space-y-1.5 min-w-[175px]">
                          <div className="font-bold text-slate-900">{wpt.name}</div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {isEn ? meta.labelEn : meta.labelDe}
                            {wpt.distanceAlongTrackKm !== undefined
                              ? ` · km ${wpt.distanceAlongTrackKm.toFixed(1)}`
                              : ''}
                            {wpt.ele !== undefined ? ` · ${Math.round(wpt.ele)} m` : ''}
                          </div>
                          {wpt.note && (
                            <p className="text-[11px] text-slate-600 leading-snug">{wpt.note}</p>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteWaypoint(wpt.id)}
                            className="w-full py-1 px-2 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                          >
                            {t('Wegpunkt löschen', 'Delete Waypoint')}
                          </button>
                        </div>
                      </Popup>
                    </LeafletMarker>
                  );
                })}

                {/* Pending Draft Waypoint Pin */}
                {draftWptLatLng && (
                  <LeafletMarker
                    position={[draftWptLatLng.lat, draftWptLatLng.lng]}
                    icon={createPinIcon('#0f172a', '+', 26)}
                  />
                )}

                {/* Hover Crosshair Pin synced from Elevation Profile */}
                {hoverIdx !== null && points[hoverIdx] && (
                  <LeafletMarker
                    position={[points[hoverIdx].lat, points[hoverIdx].lng]}
                    icon={hoverMarkerIcon}
                    interactive={false}
                  />
                )}
              </LeafletMapContainer>

              {/* Floating Studio Map Controls & Contextual Hint */}
              <CutterMapFloatingTools
                language={language}
                hintText={mapHintText}
                isDrawerOpen={isDrawerOpen}
                autoSnapEnabled={autoSnapEnabled}
                showAutoSnapToggle={mode === 'excise'}
                showShortcutHelp={showShortcutHelp}
                onZoomIn={handleZoomIn}
                onZoomOut={handleZoomOut}
                onFitRoute={handleFitFullRoute}
                onToggleAutoSnap={() => setAutoSnapEnabled((v) => !v)}
                onToggleDrawer={() => setIsDrawerOpen((v) => !v)}
                onToggleShortcutHelp={() => setShowShortcutHelp((v) => !v)}
              />
            </div>

            {/* Collapsible Synchronized Elevation Scrubber with Draggable Split & A/B Handles */}
            {elevationPlot && (
              <CutterElevationScrubber
                trackName={workingTrack.name}
                totalKm={totalKm}
                ascentM={workingTrack.ascent}
                descentM={workingTrack.descent}
                points={points}
                cumulativeKm={cumulativeKm}
                elevationPlot={elevationPlot}
                mode={mode}
                startFrac={startFrac}
                endFrac={endFrac}
                safeStartIdx={safeStartIdx}
                safeEndIdx={safeEndIdx}
                focusedStageIdx={focusedStageIdx}
                stageSegments={stageSegments}
                splitCuts={splitCuts}
                waypoints={waypoints}
                hoverIdx={hoverIdx}
                hoverFrac={hoverFrac}
                isDark={isDark}
                isExpanded={isElevationExpanded}
                language={language}
                ariaLabel={t('Interaktives Höhenprofil', 'Interactive elevation profile')}
                onToggleExpanded={() => setIsElevationExpanded((v) => !v)}
                onHoverIdxChange={setHoverIdx}
                onSelectIndex={handleSelectElevationIndex}
                onDragCutCommit={handleMoveSplitCut}
                onDragRangeStart={(nextIdx) => {
                  setRangeStartIdx(nextIdx);
                  setBridgePreview(null);
                  setBridgeCompareMap({});
                }}
                onDragRangeEnd={(nextIdx) => {
                  setRangeEndIdx(nextIdx);
                  setBridgePreview(null);
                  setBridgeCompareMap({});
                }}
              />
            )}
          </div>

          {/* Right Collapsible Inspector Drawer: Mode Controls, Towns & Hotels, Per-Stage Statistics & Separate Save, Waypoints */}
          <aside
            className={`w-full shrink-0 bg-white dark:bg-slate-900 border-t lg:border-t-0 border-slate-200 dark:border-slate-800 flex flex-col lg:overflow-y-auto ${
              isDrawerOpen ? 'lg:w-[390px] xl:w-[420px] lg:border-l' : 'lg:hidden'
            }`}
          >
            {/* MODE 1: SPLIT STAGES + TOWNS & HOTELS + PER-STAGE STATS & SEPARATE SAVE */}
            {mode === 'split' && (
              <div className="p-4 space-y-5">
                {/* Towns & Hotels Search + Corridor Discovery Block */}
                <section className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        {t('Orte & Hotels als Schnittpunkte', 'Towns & Hotels as Split Points')}
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t(
                          'Gezielt nach Hotels & Orten suchen oder alle entlang der Route laden.',
                          'Search specific hotels & towns or discover all along this route.'
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      id="btn-cutter-load-stops"
                      disabled={isLoadingStops}
                      onClick={() => void handleLoadCorridorStops()}
                      className="min-h-[36px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-800 dark:text-slate-100 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {isLoadingStops ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                      ) : (
                        <Building2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      )}
                      <span>
                        {isLoadingStops
                          ? t('Lade…', 'Loading…')
                          : snappedCorridorStops.length > 0
                          ? t('Route neu laden', 'Refresh Route')
                          : t('Entlang Route laden', 'Load Along Route')}
                      </span>
                    </button>
                  </div>

                  {/* Always-visible Live Hotel & Place Search Bar */}
                  <form
                    onSubmit={(e) => void handleSearchStops(e)}
                    className="flex items-center gap-1.5"
                  >
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="input-cutter-stop-search"
                        type="text"
                        value={stopSearch}
                        onChange={(e) => {
                          setStopSearch(e.target.value);
                          setStopSearchError(null);
                          if (e.target.value.trim() === '') {
                            setSearchStops([]);
                            setHasSubmittedStopSearch(false);
                          }
                        }}
                        placeholder={t(
                          'Ort oder Hotel suchen (z. B. Innsbruck, Hotel Post)…',
                          'Search town or hotel (e.g. Innsbruck, Hotel Post)…'
                        )}
                        aria-label={t(
                          'Nach Hotels und Orten für Schnittpunkte suchen',
                          'Search hotels and towns for split points'
                        )}
                        className="w-full min-h-[38px] pl-8 pr-7 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
                      />
                      {stopSearch && (
                        <button
                          type="button"
                          onClick={() => {
                            stopSearchAbortRef.current?.abort();
                            setStopSearch('');
                            setSearchStops([]);
                            setStopSearchError(null);
                            setHasSubmittedStopSearch(false);
                          }}
                          aria-label={t('Suche leeren', 'Clear search')}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <button
                      type="submit"
                      id="btn-cutter-search-stops"
                      disabled={isSearchingStops || stopSearch.trim().length < 2}
                      className="min-h-[38px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {isSearchingStops ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Search className="w-3.5 h-3.5" />
                      )}
                      <span>{t('Suchen', 'Search')}</span>
                    </button>
                  </form>

                  {/* Filter Scope (applies to Search + Corridor List) & Corridor Width */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                      {(
                        [
                          {
                            id: 'all',
                            label:
                              snappedCorridorStops.length > 0
                                ? `${t('Alle', 'All')} (${snappedCorridorStops.length})`
                                : t('Alle', 'All')
                          },
                          {
                            id: 'place',
                            label:
                              placeCount > 0
                                ? `${t('Orte', 'Towns')} (${placeCount})`
                                : t('Orte', 'Towns')
                          },
                          {
                            id: 'hotel',
                            label:
                              hotelCount > 0
                                ? `${t('Hotels', 'Hotels')} (${hotelCount})`
                                : t('Hotels', 'Hotels')
                          }
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            setStopFilter(tab.id);
                            if (hasSubmittedStopSearch && stopSearch.trim().length >= 2) {
                              void handleSearchStops(undefined, tab.id);
                            }
                          }}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            stopFilter === tab.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1 text-[11px] font-mono tabular-nums">
                      {([1500, 2500] as const).map((buf) => (
                        <button
                          key={buf}
                          type="button"
                          onClick={() => setStopsBufferMeters(buf)}
                          title={t(
                            'Suchkorridor für „Entlang Route laden“',
                            'Corridor width for "Load Along Route"'
                          )}
                          className={`px-2 py-1 rounded-md border cursor-pointer ${
                            stopsBufferMeters === buf
                              ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-bold'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {(buf / 1000).toFixed(1)} km
                        </button>
                      ))}
                    </div>
                  </div>

                  {(stopSearchError || stopsError) && (
                    <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                      {stopSearchError || stopsError}
                    </div>
                  )}

                  {/* Active Route-to-Stop Preview Card (Smart Rejoin, Via-Points, 4-Profile Comparison) */}
                  {stopRouteTarget && (
                    <CutterStopRoutePreviewCard
                      language={language}
                      targetStop={stopRouteTarget}
                      routeMode={stopRouteMode}
                      profile={stopRouteProfile}
                      preview={stopRoutePreview}
                      isCalculating={isCalculatingStopRoute}
                      error={stopRouteError}
                      departKm={
                        stopRouteDepartIdx !== null ? cumulativeKm[stopRouteDepartIdx] : undefined
                      }
                      rejoinKm={
                        stopRouteRejoinIdx !== null ? cumulativeKm[stopRouteRejoinIdx] : undefined
                      }
                      smartRejoinSplit={smartRejoinSplit}
                      viaPointCount={stopRouteViaPoints.length}
                      profileComparisons={stopCompareMap}
                      hoveredCompareProfile={hoveredStopCompareProfile}
                      isComparingProfiles={isComparingStopProfiles}
                      replacedCorridorKm={replacedSmartCorridorKm}
                      onChangeMode={(nextMode) =>
                        void handleRouteToStop(stopRouteTarget, nextMode, stopRouteProfile, {
                          departIdx: null,
                          rejoinIdx: null
                        })
                      }
                      onChangeProfile={(nextProfile) =>
                        void handleRouteToStop(stopRouteTarget, stopRouteMode, nextProfile, {
                          keepCompare: true
                        })
                      }
                      onToggleSmartRejoinSplit={setSmartRejoinSplit}
                      onClearViaPoints={() => {
                        setStopRouteViaPoints([]);
                        void handleRouteToStop(stopRouteTarget, stopRouteMode, stopRouteProfile, {
                          viaPoints: []
                        });
                      }}
                      onCompareAllProfiles={() => void handleCompareStopProfiles()}
                      onHoverCompareProfile={setHoveredStopCompareProfile}
                      onApply={handleCommitStopRoute}
                      onClose={handleCloseStopRoute}
                    />
                  )}

                  {/* Live OSM Search Results */}
                  {hasSubmittedStopSearch && !isSearchingStops && (
                    <div id="cutter-stop-search-results" className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-indigo-700 dark:text-indigo-300">
                          {t(
                            `Suchergebnisse (${snappedSearchStops.length})`,
                            `Search Results (${snappedSearchStops.length})`
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchStops([]);
                            setHasSubmittedStopSearch(false);
                            setStopSearch('');
                          }}
                          className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-semibold cursor-pointer"
                        >
                          {t('Schließen', 'Clear')}
                        </button>
                      </div>

                      <div className="max-h-[210px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/20 dark:bg-indigo-950/15">
                        {snappedSearchStops.length === 0 ? (
                          <div className="p-3 text-center text-xs text-slate-500 dark:text-slate-400">
                            {t(
                              'Keine Hotels oder Orte für diese Suche gefunden. Tipp: Filter auf „Alle“ stellen oder Ortsnamen ergänzen.',
                              'No hotels or places found. Tip: switch filter to "All" or include a nearby town.'
                            )}
                          </div>
                        ) : (
                          snappedSearchStops.map((stop) => {
                            const isCut = isCutSet.has(stop.id);
                            return (
                              <div
                                key={stop.id}
                                className="px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-white/80 dark:hover:bg-slate-800/60 transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleFocusStopOnMap(stop)}
                                  className="min-w-0 flex-1 text-left cursor-pointer"
                                  title={t('Auf Karte anzeigen', 'Show on map')}
                                >
                                  <div className="flex items-center gap-1.5">
                                    {stop.kind === 'hotel' ? (
                                      <BedDouble className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    ) : (
                                      <Building2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                                    )}
                                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                      {stop.name}
                                    </span>
                                  </div>
                                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                    km {stop.distanceAlongTrackKm.toFixed(1)} ·{' '}
                                    {formatStopSubTypeLabel(stop.subType, language)} ·{' '}
                                    {stop.distanceOffTrackM >= 1000
                                      ? `${(stop.distanceOffTrackM / 1000).toFixed(1)} km`
                                      : `${stop.distanceOffTrackM} m`}
                                    {stop.subtitle ? ` · ${stop.subtitle}` : ''}
                                  </div>
                                </button>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    id={`btn-cutter-route-stop-${stop.id}`}
                                    onClick={() => void handleRouteToStop(stop)}
                                    title={t('Routing zu diesem Ort/Hotel berechnen', 'Route to this town/hotel')}
                                    className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                                      stopRouteTarget?.id === stop.id
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                                    }`}
                                  >
                                    <Navigation className="w-3 h-3" />
                                    <span>{t('Route', 'Route')}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleUseStopAsCut(stop)}
                                    title={
                                      isCut
                                        ? t('Schnittpunkt entfernen', 'Remove split point')
                                        : t('Als Schnittpunkt setzen', 'Use as split point')
                                    }
                                    className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                                      isCut
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-indigo-600 text-white hover:bg-indigo-700'
                                    }`}
                                  >
                                    <Scissors className="w-3 h-3" />
                                    <span>{isCut ? t('Aktiv', 'Cut') : t('Schnitt', 'Split')}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handlePromoteStopToWaypoint(stop)}
                                    title={t('Als Wegpunkt hinzufügen', 'Add as GPX waypoint')}
                                    aria-label={t(
                                      `Wegpunkt ${stop.name} hinzufügen`,
                                      `Add waypoint ${stop.name}`
                                    )}
                                    className="min-h-[32px] min-w-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                                  >
                                    <MapPin className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}

                  {/* Loaded Route Corridor Stops List */}
                  {snappedCorridorStops.length > 0 && (
                    <div className="space-y-1.5">
                      {hasSubmittedStopSearch && (
                        <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                          {t(
                            `Entlang der Route (${filteredCorridorStops.length})`,
                            `Along the Route (${filteredCorridorStops.length})`
                          )}
                        </div>
                      )}
                      <div className="max-h-[210px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                        {filteredCorridorStops.length === 0 ? (
                          <div className="p-3 text-center text-xs text-slate-500 dark:text-slate-400">
                            {t(
                              'Keine geladenen Korridor-Treffer. Klicke oben auf „Suchen“, um weltweit in OpenStreetMap zu suchen.',
                              'No loaded corridor matches. Click "Search" above to query OpenStreetMap.'
                            )}
                          </div>
                        ) : (
                          filteredCorridorStops.map((stop) => {
                            const isCut = isCutSet.has(stop.id);
                            return (
                              <div
                                key={stop.id}
                                className="px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleFocusStopOnMap(stop)}
                                  className="min-w-0 flex-1 text-left cursor-pointer"
                                  title={t('Auf Karte anzeigen', 'Show on map')}
                                >
                                  <div className="flex items-center gap-1.5">
                                    {stop.kind === 'hotel' ? (
                                      <BedDouble className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    ) : (
                                      <Building2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                                    )}
                                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                      {stop.name}
                                    </span>
                                  </div>
                                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                    km {stop.distanceAlongTrackKm.toFixed(1)} ·{' '}
                                    {formatStopSubTypeLabel(stop.subType, language)} ·{' '}
                                    {stop.distanceOffTrackM >= 1000
                                      ? `${(stop.distanceOffTrackM / 1000).toFixed(1)} km`
                                      : `${stop.distanceOffTrackM} m`}
                                  </div>
                                </button>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => void handleRouteToStop(stop)}
                                    title={t('Routing zu diesem Ort/Hotel berechnen', 'Route to this town/hotel')}
                                    className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                                      stopRouteTarget?.id === stop.id
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                                    }`}
                                  >
                                    <Navigation className="w-3 h-3" />
                                    <span>{t('Route', 'Route')}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleUseStopAsCut(stop)}
                                    title={
                                      isCut
                                        ? t('Schnittpunkt entfernen', 'Remove split point')
                                        : t('Als Schnittpunkt setzen', 'Use as split point')
                                    }
                                    className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                                      isCut
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60'
                                    }`}
                                  >
                                    <Scissors className="w-3 h-3" />
                                    <span>{isCut ? t('Aktiv', 'Cut') : t('Schnitt', 'Split')}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handlePromoteStopToWaypoint(stop)}
                                    title={t('Als Wegpunkt hinzufügen', 'Add as GPX waypoint')}
                                    aria-label={t(
                                      `Wegpunkt ${stop.name} hinzufügen`,
                                      `Add waypoint ${stop.name}`
                                    )}
                                    className="min-h-[32px] min-w-[32px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                                  >
                                    <MapPin className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {/* Auto-Split Helper */}
                <section className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {t('Auto-Aufteilung', 'Auto-Split Stages')}
                    </h3>
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setAutoSplitMode('by-distance')}
                        className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                          autoSplitMode === 'by-distance'
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-500'
                        }`}
                      >
                        {t('Nach km', 'By km')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAutoSplitMode('by-count')}
                        className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                          autoSplitMode === 'by-count'
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-500'
                        }`}
                      >
                        {t('Anzahl', 'Count')}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {autoSplitMode === 'by-distance' ? (
                      <label className="flex-1 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                        <span className="whitespace-nowrap">{t('Ziel/Etappe:', 'Target:')}</span>
                        <input
                          type="number"
                          min={5}
                          max={400}
                          value={autoSplitKm}
                          onChange={(e) => setAutoSplitKm(Math.max(5, Number(e.target.value) || 50))}
                          className="w-20 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100"
                        />
                        <span className="font-mono text-xs">km</span>
                      </label>
                    ) : (
                      <label className="flex-1 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                        <span className="whitespace-nowrap">{t('Etappen:', 'Stages:')}</span>
                        <input
                          type="number"
                          min={2}
                          max={15}
                          value={autoSplitCount}
                          onChange={(e) =>
                            setAutoSplitCount(Math.max(2, Math.min(15, Number(e.target.value) || 2)))
                          }
                          className="w-20 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100"
                        />
                      </label>
                    )}

                    <button
                      type="button"
                      id="btn-cutter-autosplit"
                      onClick={handleApplyAutoSplit}
                      className="min-h-[34px] px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>{t('Teilen', 'Split')}</span>
                    </button>
                  </div>

                  {snappedCorridorStops.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoSnapToStops}
                          onChange={(e) => setAutoSnapToStops(e.target.checked)}
                          className="accent-indigo-600"
                        />
                        <span>{t('An Ort/Hotel einrasten (±15 km)', 'Snap to town/hotel (±15 km)')}</span>
                      </label>
                      {autoSnapToStops && hotelCount > 0 && (
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={autoPreferHotels}
                            onChange={(e) => setAutoPreferHotels(e.target.checked)}
                            className="accent-amber-600"
                          />
                          <span>{t('Hotels bevorzugen', 'Prefer hotels')}</span>
                        </label>
                      )}
                    </div>
                  )}
                </section>

                {/* Detailed Per-Stage Statistics & Separate Save Controls */}
                <CutterStagesPanel
                  language={language}
                  stageSegments={stageSegments}
                  stagesOverview={stagesOverview}
                  hasSplitCuts={splitCuts.length > 0}
                  isBatchSaving={isBatchSaving}
                  focusedStageIdx={focusedStageIdx}
                  stageSaveStatus={stageSaveStatus}
                  onClearCuts={handleClearSplitCuts}
                  onSaveAllStages={() => void handleSaveAllStagesToTours()}
                  onDownloadAllStages={handleDownloadAllStagesGpx}
                  onStageTitleChange={handleStageTitleChange}
                  onToggleFocusStage={handleToggleFocusStage}
                  onSaveSingleStage={(stage) => void handleSaveSingleStageToTours(stage)}
                  onLoadSingleStageToMap={handleLoadSingleStageToMap}
                  onDownloadSingleStageGpx={handleDownloadSingleStageGpx}
                />
              </div>
            )}

            {/* MODE 2: TRIM START / END + REVERSE + SHIFT LOOP START */}
            {mode === 'trim' && (
              <div className="p-4 space-y-5">
                <section className="space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {t('Start & Ziel zuschneiden', 'Trim Start & End')}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t(
                        'Entferne An- oder Abfahrt sauber über die Regler oder per Drag auf der Karte.',
                        'Crop unwanted start or finish sections via sliders or draggable map pins.'
                      )}
                    </p>
                  </div>

                  <div className="space-y-3">
                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {t('Neuer Start (A)', 'New Start (A)')}
                        </span>
                        <span className="font-mono tabular-nums font-bold">
                          km {(cumulativeKm[safeStartIdx] ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, safeEndIdx - 1)}
                        value={safeStartIdx}
                        onChange={(e) => setRangeStartIdx(Number(e.target.value))}
                        className="w-full accent-emerald-600 cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-rose-700 dark:text-rose-400">
                          {t('Neues Ziel (B)', 'New Finish (B)')}
                        </span>
                        <span className="font-mono tabular-nums font-bold">
                          km {(cumulativeKm[safeEndIdx] ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Math.min(maxIdx, safeStartIdx + 1)}
                        max={maxIdx}
                        value={safeEndIdx}
                        onChange={(e) => setRangeEndIdx(Number(e.target.value))}
                        className="w-full accent-rose-600 cursor-pointer"
                      />
                    </label>
                  </div>

                  {trimPreviewStats && (
                    <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {t('Verbleibende Strecke', 'Kept Distance')}
                        </div>
                        <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                          {trimPreviewStats.keptDistKm.toFixed(1)} km{' '}
                          <span className="text-[11px] font-normal text-rose-600 dark:text-rose-400">
                            (−{trimPreviewStats.cutDistKm.toFixed(1)} km)
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {t('Aufstieg · Dauer', 'Ascent · Est. Time')}
                        </div>
                        <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                          +{trimPreviewStats.keptAscent} m ·{' '}
                          {formatStageDuration(trimPreviewStats.estDurationSec)}
                        </div>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    id="btn-cutter-commit-trim"
                    disabled={safeStartIdx === 0 && safeEndIdx === maxIdx}
                    onClick={handleCommitTrim}
                    className="w-full min-h-[42px] rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Scissors className="w-4 h-4" />
                    <span>{t('Zuschnitt übernehmen', 'Apply Trim')}</span>
                  </button>
                </section>

                {/* Quick Geometry Actions */}
                <section className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                    {t('Strecken-Werkzeuge', 'Route Geometry Tools')}
                  </h3>
                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      id="btn-cutter-reverse"
                      onClick={handleReverseWorkingTrack}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center justify-between cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <ArrowLeftRight className="w-4 h-4 text-indigo-500" />
                        <span>{t('Streckenrichtung umkehren', 'Reverse Route Direction')}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      id="btn-cutter-shift-start"
                      disabled={safeStartIdx <= 0 || safeStartIdx >= maxIdx}
                      onClick={handleShiftLoopStart}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 text-xs font-semibold flex items-center justify-between cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Flag className="w-4 h-4 text-emerald-500" />
                        <span>
                          {t(
                            `Rundkurs-Start auf Punkt A setzen (km ${(cumulativeKm[safeStartIdx] ?? 0).toFixed(1)})`,
                            `Set Loop Start to Pin A (km ${(cumulativeKm[safeStartIdx] ?? 0).toFixed(1)})`
                          )}
                        </span>
                      </span>
                    </button>
                  </div>
                </section>
              </div>
            )}

            {/* MODE 3: EXCISE, RESHAPE WITH VIA-POINTS & VALHALLA BRIDGE */}
            {mode === 'excise' && (
              <div className="p-4 space-y-4">
                <section className="space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {t('Abschnitt umformen & neu routen', 'Cut, Reshape & Reroute')}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                      {t(
                        'Klicke auf die Route für einen Korridor (A–B), setze ziehbare Zwischenpunkte auf der Karte und vergleiche alle 4 Sportprofile.',
                        'Click the route to focus corridor A–B, drop draggable via-points on the map, and compare all 4 sport profiles.'
                      )}
                    </p>
                  </div>

                  <div className="space-y-3">
                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {t('Ausschnitt Beginn (A)', 'Cutout Start (A)')}
                        </span>
                        <span className="font-mono tabular-nums font-bold">
                          km {(cumulativeKm[safeStartIdx] ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, safeEndIdx - 2)}
                        value={safeStartIdx}
                        onChange={(e) => {
                          setRangeStartIdx(Number(e.target.value));
                          setBridgePreview(null);
                          setBridgeCompareMap({});
                        }}
                        className="w-full accent-emerald-600 cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-rose-700 dark:text-rose-400">
                          {t('Ausschnitt Ende (B)', 'Cutout End (B)')}
                        </span>
                        <span className="font-mono tabular-nums font-bold">
                          km {(cumulativeKm[safeEndIdx] ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Math.min(maxIdx, safeStartIdx + 2)}
                        max={maxIdx}
                        value={safeEndIdx}
                        onChange={(e) => {
                          setRangeEndIdx(Number(e.target.value));
                          setBridgePreview(null);
                          setBridgeCompareMap({});
                        }}
                        className="w-full accent-rose-600 cursor-pointer"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="text-rose-600 dark:text-rose-400 font-semibold">
                      {t('Korridor A–B', 'Corridor A–B')}: {selectedCutoutKm.toFixed(2)} km
                    </span>
                    <span className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                      {autoSnapEnabled
                        ? t('Auto-Snap aktiv', 'Auto-Snap on')
                        : t('Manuelle Vorschau', 'Manual preview')}
                    </span>
                  </div>

                  {/* Active Shaping Via-Points Strip */}
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-2.5 py-2 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {t('Zwischenpunkte', 'Shaping Via-Points')}{' '}
                        <span className="font-mono tabular-nums text-slate-500">
                          ({bridgeViaPoints.length}/15)
                        </span>
                      </span>
                      {bridgeViaPoints.length > 0 && (
                        <button
                          type="button"
                          id="btn-cutter-clear-via-points"
                          onClick={() => {
                            setBridgeViaPoints([]);
                            setBridgePreview(null);
                            setBridgeCompareMap({});
                          }}
                          className="text-rose-600 dark:text-rose-400 hover:underline font-semibold cursor-pointer whitespace-nowrap"
                        >
                          {t('Alle entfernen', 'Clear all')}
                        </button>
                      )}
                    </div>
                    {bridgeViaPoints.length === 0 ? (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                        {t(
                          'Klicke irgendwo auf die Karte, um Wegpunkte für die Umleitung zu setzen und zu ziehen.',
                          'Click anywhere on the map to drop and drag via-points for your detour.'
                        )}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {bridgeViaPoints.map((vp, idx) => (
                          <button
                            key={vp.id}
                            type="button"
                            onClick={() => {
                              setBridgeViaPoints((prev) => prev.filter((item) => item.id !== vp.id));
                              setBridgePreview(null);
                              setBridgeCompareMap({});
                            }}
                            title={t('Klicken zum Entfernen', 'Click to remove')}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-teal-300 dark:border-teal-800 bg-white dark:bg-slate-900 text-[11px] font-mono tabular-nums text-teal-800 dark:text-teal-300 hover:border-rose-400 hover:text-rose-600 cursor-pointer"
                          >
                            <span>#{idx + 1}</span>
                            <X className="w-3 h-3" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Routing Profile Selector */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      {t('Routing-Profil für Brücke', 'Bridge Routing Profile')}
                    </div>
                    <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                      {(
                        [
                          { id: 'road', label: t('Rennrad', 'Road') },
                          { id: 'gravel', label: 'Gravel' },
                          { id: 'mtb', label: 'MTB' },
                          { id: 'running', label: t('Lauf', 'Run') }
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleSelectBridgeProfile(p.id)}
                          className={`py-1.5 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                            bridgeProfile === p.id
                              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Side-by-Side 4-Profile Comparison Strip */}
                  <CutterProfileCompareStrip
                    language={language}
                    activeProfile={bridgeProfile}
                    comparisons={bridgeCompareMap}
                    hoveredProfile={hoveredBridgeCompareProfile}
                    isComparing={isComparingBridgeProfiles}
                    baselineKm={selectedCutoutKm}
                    disabled={safeEndIdx - safeStartIdx < 2}
                    buttonId="btn-cutter-compare-bridge-profiles"
                    onTriggerCompare={() => void handleCompareBridgeProfiles()}
                    onSelectProfile={handleSelectBridgeProfile}
                    onHoverProfile={setHoveredBridgeCompareProfile}
                  />

                  <button
                    type="button"
                    id="btn-cutter-valhalla-bridge"
                    disabled={isCalculatingBridge || safeEndIdx - safeStartIdx < 2}
                    onClick={() => void handleComputeValhallaBridge()}
                    className="w-full min-h-[40px] rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    {isCalculatingBridge ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span>
                      {isCalculatingBridge
                        ? t('Berechne Valhalla-Brücke…', 'Routing Valhalla bridge…')
                        : t('Valhalla-Brücke berechnen', 'Preview Valhalla Bridge')}
                    </span>
                  </button>

                  {bridgeError && (
                    <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                      {bridgeError}
                    </div>
                  )}

                  {bridgePreview && (
                    <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-emerald-800 dark:text-emerald-300">
                          {t('Brücken-Vorschau bereit', 'Bridge Preview Ready')}
                        </span>
                        <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                          {bridgePreview.distanceKm.toFixed(2)} km · +{Math.round(bridgePreview.ascentM)} m
                        </span>
                      </div>
                      <button
                        type="button"
                        id="btn-cutter-commit-bridge"
                        onClick={() => handleCommitExcise(false)}
                        className="w-full min-h-[38px] rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                      >
                        {t('Valhalla-Brücke übernehmen', 'Commit Valhalla Bridge')}
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    id="btn-cutter-direct-stitch"
                    disabled={safeEndIdx - safeStartIdx < 2}
                    onClick={() => handleCommitExcise(true)}
                    className="w-full min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-45 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    {t('Ohne Umweg direkt verbinden (Luftlinie)', 'Direct Stitch Without Rerouting')}
                  </button>
                </section>
              </div>
            )}

            {/* MODE 4: ADDITIONAL CUSTOM GPX WAYPOINTS (<wpt>) */}
            {mode === 'waypoints' && (
              <div className="p-4 space-y-5">
                <section className="space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {t('Zusätzliche GPX-Wegpunkte (<wpt>)', 'Custom GPX Waypoints (<wpt>)')}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t(
                        'Klicke auf Karte oder Höhenprofil, um Wegpunkte zu setzen. Sie werden im GPX-Export eingebettet und automatisch passenden Etappen zugeordnet.',
                        'Click the map or elevation chart to drop waypoints. Included as standard GPX <wpt> tags and automatically assigned to matching stages.'
                      )}
                    </p>
                  </div>

                  {draftWptLatLng ? (
                    <form
                      onSubmit={handleSaveDraftWaypoint}
                      className="rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/40 dark:bg-indigo-950/25 p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-indigo-700 dark:text-indigo-300">
                          {editingWptId
                            ? t('Wegpunkt bearbeiten', 'Edit Waypoint')
                            : t('Neuer Wegpunkt', 'New Waypoint')}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                          {draftWptLatLng.km !== undefined ? `km ${draftWptLatLng.km.toFixed(1)}` : ''}
                          {draftWptLatLng.ele !== undefined ? ` · ${draftWptLatLng.ele} m` : ''}
                        </span>
                      </div>

                      <input
                        type="text"
                        id="input-cutter-wpt-name"
                        required
                        maxLength={90}
                        value={draftWptName}
                        onChange={(e) => setDraftWptName(e.target.value)}
                        placeholder={t('z.B. Hotel Krone, Bäckerei, Wasserstelle…', 'e.g. Hotel Alpine, Bakery, Water…')}
                        className="w-full min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-900 dark:text-slate-100"
                      />

                      <div className="grid grid-cols-2 gap-1">
                        {(Object.keys(WAYPOINT_CATEGORY_META) as TrackWaypointCategory[]).map((cat) => {
                          const meta = WAYPOINT_CATEGORY_META[cat];
                          const selected = draftWptCategory === cat;
                          return (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => setDraftWptCategory(cat)}
                              className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer truncate ${
                                selected
                                  ? 'border-indigo-500 bg-indigo-600 text-white'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: selected ? '#ffffff' : meta.color }}
                              />
                              <span className="truncate">{isEn ? meta.labelEn : meta.labelDe}</span>
                            </button>
                          );
                        })}
                      </div>

                      <input
                        type="text"
                        maxLength={240}
                        value={draftWptNote}
                        onChange={(e) => setDraftWptNote(e.target.value)}
                        placeholder={t('Optionale Notiz (z.B. Check-in bis 20 Uhr)', 'Optional note (e.g. Check-in until 8pm)')}
                        className="w-full min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-800 dark:text-slate-200"
                      />

                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          id="btn-cutter-save-wpt"
                          className="flex-1 min-h-[38px] rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{editingWptId ? t('Aktualisieren', 'Update') : t('Wegpunkt speichern', 'Add Waypoint')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraftWptLatLng(null);
                            setEditingWptId(null);
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          {t('Abbrechen', 'Cancel')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-3 text-xs text-slate-500 dark:text-slate-400 text-center">
                      {t(
                        'Klicke auf einen Punkt auf der Karte oder im Höhenprofil, um einen Wegpunkt anzulegen.',
                        'Click anywhere on the map or elevation profile to create a waypoint.'
                      )}
                    </div>
                  )}
                </section>

                {/* Saved Waypoints List */}
                <section className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {t('Gesetzte Wegpunkte', 'Saved Waypoints')} ({waypoints.length})
                    </h3>
                    {waypoints.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadTrackAsGPX(workingTrack, { waypoints })
                        }
                        className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>{t('GPX mit <wpt>', 'GPX with <wpt>')}</span>
                      </button>
                    )}
                  </div>

                  {waypoints.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t(
                        'Noch keine Wegpunkte gesetzt. Du kannst auch im Tab „Etappen & Orte“ gefundene Hotels oder Orte direkt als Wegpunkt übernehmen.',
                        'No waypoints yet. You can also promote discovered towns or hotels from the Stages & Stops tab.'
                      )}
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                      {waypoints.map((wpt) => {
                        const meta = WAYPOINT_CATEGORY_META[wpt.category] ?? WAYPOINT_CATEGORY_META.note;
                        return (
                          <div
                            key={wpt.id}
                            className="p-2.5 flex items-start justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setEditingWptId(wpt.id);
                                setDraftWptName(wpt.name);
                                setDraftWptCategory(wpt.category);
                                setDraftWptNote(wpt.note || '');
                                setDraftWptLatLng({
                                  lat: wpt.lat,
                                  lng: wpt.lng,
                                  ele: wpt.ele,
                                  km: wpt.distanceAlongTrackKm
                                });
                              }}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  aria-hidden="true"
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: meta.color }}
                                />
                                <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {wpt.name}
                                </span>
                              </div>
                              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                                {isEn ? meta.labelEn : meta.labelDe}
                                {wpt.distanceAlongTrackKm !== undefined
                                  ? ` · km ${wpt.distanceAlongTrackKm.toFixed(1)}`
                                  : ''}
                                {wpt.ele !== undefined ? ` · ${Math.round(wpt.ele)} m` : ''}
                              </div>
                              {wpt.note && (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  {wpt.note}
                                </div>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteWaypoint(wpt.id)}
                              aria-label={t(`Wegpunkt ${wpt.name} entfernen`, `Delete waypoint ${wpt.name}`)}
                              className="min-h-[32px] min-w-[32px] rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};

export default RouteCutterView;
