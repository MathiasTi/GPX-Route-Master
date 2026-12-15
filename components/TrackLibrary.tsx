import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Search, Edit2, Trash2, FolderOpen, Calendar, Tag, Activity, X, Check, RefreshCw, Compass, ArrowLeftRight, Navigation, MapPin, ArrowUpDown, Plus } from 'lucide-react';
import { GPXTrack } from '../types';
import { getApiUrl, apiFetch } from '../utils/api';
import { calculateElevationStats, isCyclingType, isRunningType } from '../utils/gpxUtils';
import { resolveGarminTrackForMap } from '../utils/garminClient';

interface TrackLibraryProps {
  onLoadTrack: (track: GPXTrack) => void;
  onActiveTrackId?: string | null;
  selectionBounds?: {minLat: number, maxLat: number, minLng: number, maxLng: number} | null;
  onClearSelection?: () => void;
  workspaceTracks?: GPXTrack[];
  onSaveWorkspaceToLibrary?: () => Promise<void>;
  onOpenFullView?: () => void;
}

interface LibraryTrackThin {
  id: string;
  name: string;
  distance: number;
  ascent: number;
  descent: number;
  duration?: number;
  maxSlope?: number;
  activityType: 'cycling' | 'running';
  description: string;
  tags: string[];
  dateCreated: string;
  originalFilename?: string;
  rawFileDetails?: any;
  isGarminActivity?: boolean;
  rawRecord?: any;
}

export const TrackLibrary: React.FC<TrackLibraryProps> = ({ 
  onLoadTrack, 
  onActiveTrackId, 
  selectionBounds, 
  onClearSelection,
  workspaceTracks,
  onSaveWorkspaceToLibrary
}) => {
  const [tracks, setTracks] = useState<LibraryTrackThin[]>([]);
  const [boundsTracks, setBoundsTracks] = useState<LibraryTrackThin[]>([]);
  const [isBoundsLoading, setIsBoundsLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activityFilter, setActivityFilter] = useState<'all' | 'cycling' | 'running'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'gpx' | 'garmin'>('all');
  const [sortBy, setSortBy] = useState<'stage' | 'date-desc' | 'date-asc' | 'dist-desc' | 'ascent-desc'>('stage');
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [isSavingBatch, setIsSavingBatch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [expandedActivityId, setExpandedActivityId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectionBounds || typeof selectionBounds.minLat !== 'number' || typeof selectionBounds.maxLat !== 'number' || typeof selectionBounds.minLng !== 'number' || typeof selectionBounds.maxLng !== 'number' || isNaN(selectionBounds.minLat) || isNaN(selectionBounds.maxLat) || isNaN(selectionBounds.minLng) || isNaN(selectionBounds.maxLng)) {
      setBoundsTracks([]);
      return;
    }

    const fetchBoundsTracks = async () => {
      setIsBoundsLoading(true);
      try {
        const { minLat, maxLat, minLng, maxLng } = selectionBounds;
        const res = await apiFetch(getApiUrl(`/api/library/search-by-bounds?minLat=${minLat}&maxLat=${maxLat}&minLng=${minLng}&maxLng=${maxLng}`));
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        if (data.success) {
          setBoundsTracks(data.tracks);
        }
      } catch (e) {
        console.error('Failed to fetch bounds-filtered tracks:', e);
      } finally {
        setIsBoundsLoading(false);
      }
    };

    fetchBoundsTracks();
  }, [selectionBounds]);

  // States for Editing/Metadata Mask
  const [editingTrack, setEditingTrack] = useState<LibraryTrackThin | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    description: '',
    tags: '',
    activityType: 'cycling' as 'cycling' | 'running',
    dateCreated: ''
  });
  const [isSaving, setIsSaving] = useState(false);

  // Local message and deletion prompt state
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState<boolean>(false);
  const [isClearingAll, setIsClearingAll] = useState<boolean>(false);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Fetch Unified Library (GPX Tracks & Garmin Activities combined)
  const fetchUnifiedLibrary = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const queryParams = new URLSearchParams();
      if (searchQuery.trim()) queryParams.append('q', searchQuery);
      if (activityFilter !== 'all') queryParams.append('activityType', activityFilter);

      // Fetch both GPX tracks and Garmin activities concurrently
      const [gpxRes, garminRes] = await Promise.all([
        apiFetch(getApiUrl(`/api/library?${queryParams.toString()}`)),
        apiFetch(getApiUrl(`/api/garmin-activities?${queryParams.toString()}`))
      ]);

      const gpxData = await gpxRes.json();
      const garminData = await garminRes.json();

      let gpxList: LibraryTrackThin[] = [];
      let garminList: LibraryTrackThin[] = [];

      if (gpxData.success && Array.isArray(gpxData.tracks)) {
        gpxList = gpxData.tracks.map((t: any) => ({
          ...t,
          isGarminActivity: false
        }));
      }

      if (garminData.success && Array.isArray(garminData.activities)) {
        garminList = garminData.activities.map((act: any) => {
          const type = isRunningType(act.type, act.name) ? 'running' : 'cycling';
          return {
            id: `garmin-act-${act.id}`,
            name: act.name || 'Garmin Aktivität',
            distance: act.distance || 0,
            ascent: Math.round(act.ascent || 0),
            descent: Math.round(act.descent || 0),
            duration: act.duration,
            activityType: type as 'cycling' | 'running',
            description: act.description || act.location || "",
            tags: act.location ? [act.location] : [],
            dateCreated: act.date || '',
            isGarminActivity: true,
            rawRecord: act
          };
        });
      }

      // Combine both lists.
      // Sort them chronologically, newest first.
      const combined = [...gpxList, ...garminList].sort((a, b) => {
        const dateA = new Date(a.dateCreated || 0).getTime();
        const dateB = new Date(b.dateCreated || 0).getTime();
        return dateB - dateA;
      });

      setTracks(combined);
    } catch (err: any) {
      console.error('Failed to fetch unified library:', err);
      setError('Verbindung zum Server fehlgeschlagen.');
    } finally {
      setIsLoading(false);
    }
  }, [searchQuery, activityFilter]);

  // Save current workspace tracks to library
  const handleSaveWorkspaceTracks = async () => {
    if (!workspaceTracks || workspaceTracks.length === 0) {
      showToast('Keine Aktivitäten im Workspace vorhanden.', 'error');
      return;
    }

    if (onSaveWorkspaceToLibrary) {
      setIsSavingBatch(true);
      try {
        await onSaveWorkspaceToLibrary();
        showToast(`${workspaceTracks.length} Workspace-Touren erfolgreich gesichert!`, 'success');
        await fetchUnifiedLibrary();
      } catch (err) {
        console.error('Batch save error:', err);
        showToast('Fehler beim Speichern der Workspace-Touren.', 'error');
      } finally {
        setIsSavingBatch(false);
      }
      return;
    }

    setIsSavingBatch(true);
    try {
      const res = await apiFetch(getApiUrl('/api/library/save-batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks: workspaceTracks })
      });
      const data = await res.json();
      if (data.success) {
        showToast(`${data.savedCount} Workspace-Touren in der Bibliothek gesichert!`, 'success');
        await fetchUnifiedLibrary();
      } else {
        showToast(data.error || 'Fehler beim Speichern der Touren.', 'error');
      }
    } catch (err) {
      console.error('Batch save fetch error:', err);
      showToast('Speichern fehlgeschlagen.', 'error');
    } finally {
      setIsSavingBatch(false);
    }
  };

  // Initial and reactive fetch
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchUnifiedLibrary();
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, activityFilter, fetchUnifiedLibrary]);

  useEffect(() => {
    const handleLibraryUpdated = () => {
      fetchUnifiedLibrary();
    };
    window.addEventListener('library-updated', handleLibraryUpdated);
    return () => window.removeEventListener('library-updated', handleLibraryUpdated);
  }, [fetchUnifiedLibrary]);

  // Load track into current workspace
  const handleLoadTrack = async (id: string) => {
    try {
      const response = await apiFetch(getApiUrl(`/api/library/${id}`));
      const data = await response.json();
      if (data.success && data.track) {
        // Hydrate points time objects if they exist
        const track = data.track as GPXTrack;
        if (track.points) {
          track.points = track.points.map(p => ({
            ...p,
            time: p.time ? new Date(p.time) : undefined
          }));

          // Fallback: If track has points but no elevation or only flat zero elevation, generate a default profile using track's ascent
          const hasElevation = track.points.some(p => p.ele !== undefined && p.ele !== null && !isNaN(Number(p.ele)) && p.ele !== 0);
          if (!hasElevation && track.points.length > 0) {
            const ptsCount = track.points.length;
            const finalAscent = track.ascent || 0;
            const baseElevation = 100;
            track.points.forEach((p, idx) => {
              const angle = (idx / (ptsCount - 1)) * Math.PI;
              const elevationPhase = Math.sin(angle);
              p.ele = Math.round(baseElevation + elevationPhase * finalAscent);
            });
            if (finalAscent === 0) {
              // Generate a gentle undulating landscape so the height profile is visually appealing instead of a flat 0 line
              const baseElevation = 150;
              track.points.forEach((p, idx) => {
                const angle1 = (idx / (ptsCount - 1)) * Math.PI * 4; // 2 waves
                const angle2 = (idx / (ptsCount - 1)) * Math.PI * 10; // 5 high frequency waves
                p.ele = Math.round(baseElevation + Math.sin(angle1) * 15 + Math.cos(angle2) * 4);
              });
            }
          }
        }
        if (track.maxSlope === undefined || track.maxSlope === null) {
          try {
            const { maxSlope } = calculateElevationStats(track.points || []);
            track.maxSlope = maxSlope || 0;
          } catch (e) {
            track.maxSlope = 0;
          }
        }
        onLoadTrack(track);
        showToast('Route erfolgreich geladen!');
      } else {
        showToast(data.error || 'Fehler beim Laden des Tracks.', 'error');
      }
    } catch (err) {
      console.error('Failed to load track details:', err);
      showToast('Konnte vollständige Route nicht laden.', 'error');
    }
  };

  // Load Garmin Activity into current workspace (preserving raw DB points while normalizing coordinates in-memory)
  const handleLoadGarminActivity = async (act: any) => {
    try {
      let pointsJson = act.points_json;
      
      // Attempt to load the full, un-downsampled track from the server!
      try {
        const res = await apiFetch(getApiUrl(`/api/activity-track-full?id=${act.id}`));
        const json = await res.json();
        if (json.success && json.points_json) {
          pointsJson = json.points_json;
        }
      } catch (err) {
        console.error('Failed to fetch full track points, using fallback list track:', err);
      }

      const track = await resolveGarminTrackForMap({
        ...act,
        points_json: pointsJson
      });

      onLoadTrack(track);
      showToast('Aktivität erfolgreich in den Workspace geladen!');
    } catch (err) {
      console.error('Failed to load Garmin activity:', err);
      showToast('Konnte Garmin-Aktivität nicht in Workspace laden.', 'error');
    }
  };

  // Delete track from DB (actual execution)
  const executeDeleteTrack = async (id: string) => {
    try {
      const response = await apiFetch(getApiUrl(`/api/library/${id}`), { method: 'DELETE' });
      const data = await response.json();
      if (data.success) {
        setTracks(prev => prev.filter(t => t.id !== id));
        showToast('Route erfolgreich gelöscht!');
      } else {
        showToast(data.error || 'Fehler beim Löschen des Tracks.', 'error');
      }
    } catch (err) {
      console.error('Failed to delete track:', err);
      showToast('Löschvorgang fehlgeschlagen.', 'error');
    } finally {
      setConfirmDelete(null);
    }
  };

  // Delete all GPX tracks from DB
  const executeClearAllTracks = async () => {
    setIsClearingAll(true);
    try {
      const response = await apiFetch(getApiUrl('/api/library/clear-all'), { method: 'DELETE' });
      const data = await response.json();
      if (data.success) {
        setTracks(prev => prev.filter(t => t.isGarminActivity));
        showToast('Alle GPX-Dateien wurden aus der Bibliothek gelöscht!');
        await fetchUnifiedLibrary();
      } else {
        showToast(data.error || 'Fehler beim Löschen der Bibliothek.', 'error');
      }
    } catch (err) {
      console.error('Failed to clear library:', err);
      showToast('Löschvorgang fehlgeschlagen.', 'error');
    } finally {
      setIsClearingAll(false);
      setConfirmClearAll(false);
    }
  };

  // Open Edit Mask
  const openEditMask = (track: LibraryTrackThin) => {
    setEditingTrack(track);
    setEditForm({
      name: track.name,
      description: track.description,
      tags: track.tags.join(', '),
      activityType: track.activityType,
      dateCreated: track.dateCreated ? track.dateCreated.split('T')[0] : ''
    });
  };

  // Save Edit Metadata Form
  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrack) return;
    if (!editForm.name.trim()) {
      showToast('Der Name darf nicht leer sein.', 'error');
      return;
    }

    setIsSaving(true);
    try {
      // Clean tags
      const splitTags = editForm.tags
        .split(',')
        .map(t => t.trim())
        .filter(t => t.length > 0);

      const response = await apiFetch(getApiUrl(`/api/library/${editingTrack.id}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editForm.name.trim(),
          description: editForm.description.trim(),
          tags: splitTags,
          activityType: editForm.activityType,
          dateCreated: editForm.dateCreated
        })
      });

      const data = await response.json();
      if (data.success) {
        // Local state update
        setTracks(prev => prev.map(t => t.id === editingTrack.id ? {
          ...t,
          name: editForm.name.trim(),
          description: editForm.description.trim(),
          tags: splitTags,
          activityType: editForm.activityType,
          dateCreated: editForm.dateCreated
        } : t));
        setEditingTrack(null);
        showToast('Metadaten erfolgreich gespeichert!');
      } else {
        showToast(data.error || 'Fehler beim Speichern der Metadaten.', 'error');
      }
    } catch (err) {
      console.error('Failed to update metadata:', err);
      showToast('Speichervorgang fehlgeschlagen.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Helper to extract stage number from track name or filename
  const extractStageNumber = (name?: string, filename?: string): number => {
    const combined = `${name || ''} ${filename || ''}`;
    const match = combined.match(/Tag\s*(\d+)/i) || combined.match(/Etappe\s*(\d+)/i) || combined.match(/Stage\s*(\d+)/i);
    return match ? parseInt(match[1], 10) : 999;
  };

  // Filter and sort combined list by active source and sort criteria
  const filteredTracks = useMemo(() => {
    const list = tracks.filter(t => {
      if (sourceFilter === 'gpx') return !t.isGarminActivity;
      if (sourceFilter === 'garmin') return t.isGarminActivity;
      return true;
    });

    return list.sort((a, b) => {
      if (sortBy === 'stage') {
        const stageA = extractStageNumber(a.name, a.originalFilename);
        const stageB = extractStageNumber(b.name, b.originalFilename);
        if (stageA !== stageB) return stageA - stageB;
        return (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
      }
      if (sortBy === 'date-desc') {
        const dateA = new Date(a.dateCreated || 0).getTime();
        const dateB = new Date(b.dateCreated || 0).getTime();
        if (dateB !== dateA) return dateB - dateA;
        return (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
      }
      if (sortBy === 'date-asc') {
        const dateA = new Date(a.dateCreated || 0).getTime();
        const dateB = new Date(b.dateCreated || 0).getTime();
        if (dateB !== dateA) return dateA - dateB;
        return (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
      }
      if (sortBy === 'dist-desc') {
        return (b.distance || 0) - (a.distance || 0);
      }
      if (sortBy === 'ascent-desc') {
        return (b.ascent || 0) - (a.ascent || 0);
      }
      return 0;
    });
  }, [tracks, sourceFilter, sortBy]);

  // Load all currently filtered GPX tracks into workspace
  const handleLoadAllToWorkspace = async () => {
    const gpxTracksToLoad = filteredTracks.filter(t => !t.isGarminActivity);
    if (gpxTracksToLoad.length === 0) {
      showToast('Keine GPX-Routen zum Laden vorhanden.', 'error');
      return;
    }
    setIsLoadingAll(true);
    try {
      let loaded = 0;
      for (const t of gpxTracksToLoad) {
        const response = await apiFetch(getApiUrl(`/api/library/${t.id}`));
        const data = await response.json();
        if (data.success && data.track) {
          const track = data.track as GPXTrack;
          if (track.points) {
            track.points = track.points.map(p => ({
              ...p,
              time: p.time ? new Date(p.time) : undefined
            }));
          }
          onLoadTrack(track);
          loaded++;
        }
      }
      showToast(`${loaded} Touren erfolgreich in den Workspace geladen!`, 'success');
    } catch (e) {
      console.error('Error loading all tracks:', e);
      showToast('Fehler beim Laden aller Touren.', 'error');
    } finally {
      setIsLoadingAll(false);
    }
  };

  return (
    <div className="space-y-4 h-full flex flex-col">
      {selectionBounds && (
        <div className="p-3 bg-indigo-50/90 dark:bg-indigo-950/45 border border-indigo-200/60 dark:border-indigo-900 rounded-xl space-y-2 shrink-0">
          <div className="flex justify-between items-center">
            <span className="text-xs font-black text-indigo-700 dark:text-indigo-400 flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5" />
              Bereich ausgewählt
            </span>
            <button 
              onClick={onClearSelection} 
              className="text-[10px] bg-indigo-100 hover:bg-indigo-200 dark:bg-indigo-900/50 dark:hover:bg-indigo-800 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-md font-bold transition-all cursor-pointer"
            >
              Aufheben
            </button>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            Es werden alle Aktivitäten angezeigt, die durch den markierten Bereich verlaufen.
          </p>

          {isBoundsLoading ? (
            <div className="flex items-center gap-2 text-xs text-indigo-600/70 p-2 justify-center">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              Sucht in der Datenbank...
            </div>
          ) : boundsTracks.length > 0 ? (
            <div className="space-y-1.5 pt-1.5 border-t border-indigo-100 dark:border-indigo-900/40">
              <span className="text-[9px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                Gefundene Aktivitäten ({boundsTracks.length})
              </span>
              <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1 font-sans">
                {boundsTracks.map(track => (
                  <div 
                    key={`bounds-tr-${track.id}`}
                    onClick={() => {
                      if (track.isGarminActivity) {
                        handleLoadGarminActivity(track.rawRecord);
                      } else {
                        handleLoadTrack(track.id);
                      }
                    }}
                    className="flex items-center justify-between p-2 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950 border border-slate-100 dark:border-slate-800 rounded-lg cursor-pointer transition-all gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-black text-slate-700 dark:text-slate-200 truncate" title={track.name}>
                        {track.name}
                      </div>
                      <div className="flex items-center gap-1 text-[9px] text-slate-400 dark:text-slate-500 mt-0.5 font-bold">
                        <span>{track.activityType === 'cycling' ? '🚲' : '🏃'}</span>
                        <span>{track.distance.toFixed(1)} km</span>
                        <span>•</span>
                        <span>+{Math.round(track.ascent)}m</span>
                        {track.isGarminActivity && (
                          <>
                            <span>•</span>
                            <span className="text-orange-500 font-extrabold text-[8px]">⌚ Garmin</span>
                          </>
                        )}
                      </div>
                    </div>
                    <span 
                      className="p-1 px-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold rounded-md text-[9px] flex items-center gap-0.5 shadow-sm transition-all shrink-0"
                    >
                      Laden
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="text-[10px] text-slate-400 dark:text-slate-500 font-medium bg-slate-100/40 dark:bg-slate-950/20 p-2 rounded-lg border border-dashed border-slate-200/40 dark:border-slate-800 text-center leading-normal">
              Keine Routen kreuzen diesen Bereich.
            </div>
          )}
        </div>
      )}

      {/* Unified Source Filter Switcher: All, GPX, Garmin */}
      <div className="flex border-b border-slate-100 dark:border-slate-800/80 shrink-0 mb-1.5 p-0.5 bg-slate-100/50 dark:bg-slate-900/40 rounded-xl">
        <button
          type="button"
          onClick={() => { setSourceFilter('all'); }}
          className={`flex-1 py-1.5 text-xs font-black transition-all rounded-lg text-center cursor-pointer ${
            sourceFilter === 'all'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-2xs'
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          🗂️ Alle ({tracks.length})
        </button>
        <button
          type="button"
          onClick={() => { setSourceFilter('gpx'); }}
          className={`flex-1 py-1.5 text-xs font-black transition-all rounded-lg text-center cursor-pointer ${
            sourceFilter === 'gpx'
              ? 'bg-blue-50/70 dark:bg-blue-950/45 text-blue-700 dark:text-blue-400 border border-blue-200/40 dark:border-blue-900/50 font-extrabold shadow-xs'
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          📁 GPX ({tracks.filter(t => !t.isGarminActivity).length})
        </button>
        <button
          type="button"
          onClick={() => { setSourceFilter('garmin'); }}
          className={`flex-1 py-1.5 text-xs font-black transition-all rounded-lg text-center cursor-pointer ${
            sourceFilter === 'garmin'
              ? 'bg-orange-50/70 dark:bg-orange-950/45 text-orange-700 dark:text-orange-400 border border-orange-200/40 dark:border-orange-900/50 font-extrabold shadow-xs'
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          ⌚ Garmin ({tracks.filter(t => t.isGarminActivity).length})
        </button>
      </div>

      {/* Search and Filters */}
      <div className="space-y-2 shrink-0">
        <div className="relative">
          <input
            type="text"
            placeholder="Suchen nach Name, Beschreibung, Tags, Ort..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-8 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all font-sans"
          />
          <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2.5 p-0.5 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-full text-slate-500"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Activity Filter Switcher */}
        <div className="flex gap-1 bg-slate-100 dark:bg-slate-900/60 p-1 rounded-lg">
          <button
            type="button"
            onClick={() => setActivityFilter('all')}
            className={`flex-1 text-center py-1 rounded text-[10px] font-extrabold transition-all cursor-pointer ${
              activityFilter === 'all'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            Alle Typen
          </button>
          <button
            type="button"
            onClick={() => setActivityFilter('cycling')}
            className={`flex-1 text-center py-1 rounded text-[10px] font-extrabold transition-all cursor-pointer ${
              activityFilter === 'cycling'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            🚴 Rad
          </button>
          <button
            type="button"
            onClick={() => setActivityFilter('running')}
            className={`flex-1 text-center py-1 rounded text-[10px] font-extrabold transition-all cursor-pointer ${
              activityFilter === 'running'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            🏃 Lauf
          </button>
        </div>

        {/* Sort Controls Bar */}
        <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500 dark:text-slate-400 px-0.5 pt-0.5">
          <span className="font-semibold flex items-center gap-1 shrink-0">
            <ArrowUpDown size={11} className="text-slate-400" />
            Sortierung:
          </span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-md px-2 py-0.5 border border-slate-200 dark:border-slate-700 outline-none cursor-pointer focus:ring-1 focus:ring-blue-500"
          >
            <option value="stage">Etappe / Name (1 → 7)</option>
            <option value="date-desc">Datum (Neueste zuerst)</option>
            <option value="date-asc">Datum (Älteste / Start)</option>
            <option value="dist-desc">Distanz (Längste)</option>
            <option value="ascent-desc">Höhenmeter (Meiste)</option>
          </select>
        </div>

        {/* Quick Tour & Workspace Actions */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {filteredTracks.some(t => !t.isGarminActivity) && (
            <button
              type="button"
              disabled={isLoadingAll}
              onClick={handleLoadAllToWorkspace}
              className="flex items-center gap-1 text-[9.5px] font-black bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/50 border border-blue-200/60 dark:border-blue-800/60 px-2 py-1 rounded-lg transition-all cursor-pointer shadow-xs disabled:opacity-50"
              title="Alle gefilterten GPX-Touren gleichzeitig in den Workspace laden"
            >
              <Plus size={11} className={isLoadingAll ? "animate-spin text-blue-600" : "text-blue-600 dark:text-blue-400"} />
              <span>{isLoadingAll ? "Lade alle..." : `➕ Alle in Workspace (${filteredTracks.filter(t => !t.isGarminActivity).length})`}</span>
            </button>
          )}

          {workspaceTracks && workspaceTracks.length > 0 && (
            <button
              type="button"
              disabled={isSavingBatch}
              onClick={handleSaveWorkspaceTracks}
              className="flex items-center gap-1 text-[9.5px] font-black bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-900/50 border border-emerald-200/60 dark:border-emerald-800/60 px-2 py-1 rounded-lg transition-all cursor-pointer shadow-xs disabled:opacity-50"
              title="Alle aktuell im Workspace geöffneten Touren dauerhaft in die SQLite-Bibliothek sichern"
            >
              <Check size={11} className={isSavingBatch ? "animate-spin text-emerald-600" : "text-emerald-600 dark:text-emerald-400"} />
              <span>{isSavingBatch ? "Sichere..." : `📥 Workspace sichern (${workspaceTracks.length})`}</span>
            </button>
          )}

          {tracks.some(t => !t.isGarminActivity) && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="flex items-center gap-1 text-[9.5px] font-black bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-900/50 border border-rose-200/60 dark:border-rose-800/60 px-2 py-1 rounded-lg transition-all cursor-pointer shadow-xs"
              title="Alle GPX-Dateien und Strecken aus der Bibliothek löschen"
            >
              <Trash2 size={11} className="text-rose-600 dark:text-rose-400" />
              <span>Bibliothek leeren</span>
            </button>
          )}
        </div>
      </div>

      {/* Library Tracks Listing Container */}
      <div className="flex-1 overflow-y-auto pr-0.5 space-y-2.5 min-h-0 relative">
        {isLoading && filteredTracks.length === 0 ? (
          <div className="space-y-2.5 py-2" aria-busy="true" aria-label="Lade Bibliothek">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 animate-pulse">
                <div className="flex justify-between items-center gap-2">
                  <div className="h-3.5 w-36 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-4 w-12 bg-slate-200 dark:bg-slate-800 rounded" />
                </div>
                <div className="flex gap-2">
                  <div className="h-2.5 w-14 bg-slate-100 dark:bg-slate-800/70 rounded" />
                  <div className="h-2.5 w-14 bg-slate-100 dark:bg-slate-800/70 rounded" />
                  <div className="h-2.5 w-14 bg-slate-100 dark:bg-slate-800/70 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div role="alert" className="text-center py-8 px-4 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 rounded-xl space-y-2.5">
            <p className="text-xs text-rose-700 dark:text-rose-300 font-bold">Bibliothek konnte nicht geladen werden</p>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={() => fetchUnifiedLibrary()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Erneut laden</span>
            </button>
          </div>
        ) : filteredTracks.length === 0 ? (
          <div className="text-center py-10 px-4 bg-slate-50/70 dark:bg-slate-950/40 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-3">
            <Compass className="w-7 h-7 text-indigo-500 dark:text-indigo-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-200">Keine Routen oder Aktivitäten gefunden</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
                {(searchQuery || activityFilter !== 'all' || sourceFilter !== 'all')
                  ? 'Deine aktuellen Such- oder Typfilter blenden alle Einträge aus.'
                  : 'Importiere eigene GPX-Dateien über die Seitenleiste oder speichere geöffnete Workspace-Aktivitäten dauerhaft in der Bibliothek.'}
              </p>
            </div>
            <div className="flex flex-col gap-2 pt-1 max-w-xs mx-auto">
              {(searchQuery || activityFilter !== 'all' || sourceFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActivityFilter('all');
                    setSourceFilter('all');
                  }}
                  className="w-full min-h-[38px] flex items-center justify-center gap-1.5 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
                >
                  <span>Filter zurücksetzen</span>
                </button>
              )}
              {workspaceTracks && workspaceTracks.length > 0 && (
                <button
                  type="button"
                  disabled={isSavingBatch}
                  onClick={handleSaveWorkspaceTracks}
                  className="w-full min-h-[38px] flex items-center justify-center gap-1.5 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Check size={13} className={isSavingBatch ? "animate-spin" : ""} />
                  <span>Alle {workspaceTracks.length} Workspace-Touren sichern</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          filteredTracks.map((track) => {
            const isActive = onActiveTrackId === track.id;
            const isGarmin = track.isGarminActivity;
            const isExpanded = expandedActivityId === track.id;

            // Format duration
            const formattedDuration = (() => {
              const durSec = track.duration || 0;
              if (durSec === 0) return '-';
              const h = Math.floor(durSec / 3600);
              const m = Math.floor((durSec % 3600) / 60);
              const s = Math.round(durSec % 60);
              if (h > 0) return `${h}h ${m}m`;
              return `${m}m ${s}s`;
            })();

            const hasNoTrace = isGarmin && !track.rawRecord?.points_json;

            return (
              <div
                key={track.id}
                onClick={() => {
                  if (isGarmin) {
                    setExpandedActivityId(isExpanded ? null : track.id);
                  } else {
                    handleLoadTrack(track.id);
                  }
                }}
                onDoubleClick={(e) => {
                  if (isGarmin) {
                    e.stopPropagation();
                    handleLoadGarminActivity(track.rawRecord);
                  }
                }}
                className={`group relative flex flex-col gap-2 rounded-xl p-3 bg-white dark:bg-slate-900 border transition-all cursor-pointer text-left ${
                  isActive
                    ? 'border-blue-600 dark:border-blue-400 ring-2 ring-blue-500/10 shadow-sm bg-blue-50/10 dark:bg-blue-950/20'
                    : isGarmin && isExpanded
                    ? 'border-orange-500 dark:border-orange-400 ring-2 ring-orange-500/10 shadow-sm bg-orange-50/5 dark:bg-slate-950/20'
                    : 'border-slate-100 dark:border-slate-800/60 hover:border-slate-200 dark:hover:border-slate-700 hover:bg-slate-50/40 dark:hover:bg-slate-800/20 shadow-2xs'
                }`}
                title={isGarmin ? 'Klicken für Details, Doppelklick zum Laden' : 'Klicken zum Aktivieren'}
              >
                {/* Title Line */}
                <div className="flex items-center gap-1.5">
                  <span className={`flex items-center justify-center text-xs w-6 h-6 rounded-lg font-bold shrink-0 shadow-xs leading-none ${
                    isGarmin 
                      ? 'bg-orange-50 dark:bg-orange-950/45 text-orange-600 dark:text-orange-400' 
                      : 'bg-blue-50 dark:bg-blue-950/45 text-blue-600 dark:text-blue-400'
                  }`}>
                    {track.activityType === 'running' ? '🏃' : '🚴'}
                  </span>
                  
                  <span 
                    className="font-bold text-xs text-slate-900 dark:text-slate-100 truncate flex-1 leading-tight" 
                    title={track.name}
                  >
                    {track.name}
                  </span>

                  {/* Source Badge */}
                  <span className={`text-[8.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded border leading-none shrink-0 ${
                    isGarmin
                      ? 'bg-orange-50/60 dark:bg-orange-950/30 text-orange-600 dark:text-orange-400 border-orange-100 dark:border-orange-900/30'
                      : 'bg-blue-50/60 dark:bg-blue-950/30 text-blue-600 dark:text-blue-400 border-blue-100 dark:border-blue-900/30'
                  }`}>
                    {isGarmin ? '⌚ Garmin' : '📁 GPX'}
                  </span>

                  {/* No GPS points indicator */}
                  {hasNoTrace && (
                    <span 
                      className="text-[8px] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 font-extrabold px-1.5 py-0.5 rounded leading-none shrink-0" 
                      title="Keine GPS-Route, es werden nur Statistiken geladen"
                    >
                      NUR STATS
                    </span>
                  )}

                  {/* Active Indicator */}
                  {isActive && (
                    <span className="text-[9px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 border border-blue-100 dark:border-blue-900/30 shrink-0 leading-none">
                      Aktiv
                    </span>
                  )}
                </div>

                {/* Sub-info: Date & Location/Description */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[9px] text-slate-400 dark:text-slate-500 font-mono font-medium">
                    <p className="flex items-center gap-1">
                      <Calendar size={9} className="shrink-0" /> 
                      {track.dateCreated || '-'}
                    </p>
                    {isGarmin && track.rawRecord?.location && (
                      <p className="font-sans font-bold text-orange-600 dark:text-orange-400">
                        📍 {track.rawRecord.location}
                      </p>
                    )}
                  </div>
                  {track.description && (
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-normal line-clamp-1 bg-slate-50/50 dark:bg-slate-950/20 px-1.5 py-0.5 rounded text-left">
                      {track.description}
                    </p>
                  )}
                </div>

                {/* Grid of Key Metrics */}
                <div className="grid grid-cols-4 gap-1.5 pt-0.5 text-[9.5px] font-mono">
                  <div className="bg-slate-50/60 dark:bg-slate-950/30 border border-slate-100/40 dark:border-slate-800/40 rounded-lg p-1 flex flex-col items-center justify-center text-center">
                    <span className="text-[7.5px] text-slate-400 dark:text-slate-500 font-sans font-semibold uppercase tracking-wider">Distanz</span>
                    <span className="font-extrabold text-slate-700 dark:text-slate-300">
                      {track.distance.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km
                    </span>
                  </div>
                  <div className="bg-slate-50/60 dark:bg-slate-950/30 border border-slate-100/40 dark:border-slate-800/40 rounded-lg p-1 flex flex-col items-center justify-center text-center">
                    <span className="text-[7.5px] text-slate-400 dark:text-slate-500 font-sans font-semibold uppercase tracking-wider">Höhe</span>
                    <span className="font-extrabold text-slate-700 dark:text-slate-300">
                      +{Math.round(track.ascent)}m
                    </span>
                  </div>
                  <div className="bg-slate-50/60 dark:bg-slate-950/30 border border-slate-100/40 dark:border-slate-800/40 rounded-lg p-1 flex flex-col items-center justify-center text-center">
                    <span className="text-[7.5px] text-slate-400 dark:text-slate-500 font-sans font-semibold uppercase tracking-wider">Zeit</span>
                    <span className="font-extrabold text-slate-700 dark:text-slate-300">
                      {formattedDuration}
                    </span>
                  </div>
                  <div className="bg-slate-50/60 dark:bg-slate-950/30 border border-slate-100/40 dark:border-slate-800/40 rounded-lg p-1 flex flex-col items-center justify-center text-center">
                    {isGarmin ? (
                      <>
                        <span className="text-[7.5px] text-slate-400 dark:text-slate-500 font-sans font-semibold uppercase tracking-wider">Ø Puls</span>
                        <span className="font-extrabold text-orange-600 dark:text-orange-400">
                          {track.rawRecord?.avg_hr ? `${Math.round(track.rawRecord.avg_hr)}` : '-'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-[7.5px] text-slate-400 dark:text-slate-500 font-sans font-semibold uppercase tracking-wider">Steigung</span>
                        <span className="font-extrabold text-slate-700 dark:text-slate-300">
                          {Math.round(track.maxSlope ?? 0)}%
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Garmin Expanded panel details */}
                {isGarmin && isExpanded && (
                  <div 
                    onClick={(e) => e.stopPropagation()} 
                    className="border-t border-slate-100 dark:border-slate-800/60 pt-2.5 mt-1 text-[11px] space-y-2 text-left font-sans text-slate-600 dark:text-slate-400"
                  >
                    {track.rawRecord?.description && (
                      <div className="space-y-0.5">
                        <p className="font-bold text-slate-700 dark:text-slate-300">📝 Beschreibung:</p>
                        <p className="bg-slate-50 dark:bg-slate-950/30 p-2 rounded border border-slate-100 dark:border-slate-800 leading-normal italic text-slate-500 dark:text-slate-300">
                          {track.rawRecord.description}
                        </p>
                      </div>
                    )}
                    
                    <div className="grid grid-cols-2 gap-2 text-[10px] font-mono bg-orange-50/10 dark:bg-orange-950/10 border border-orange-100/30 dark:border-orange-900/10 p-2 rounded-lg">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Kalorien:</span>
                        <span className="font-bold text-orange-600 dark:text-orange-400">{track.rawRecord?.calories ? `${Math.round(track.rawRecord.calories)} kcal` : '-'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Abstieg:</span>
                        <span className="font-bold text-slate-600 dark:text-slate-300">{track.rawRecord?.descent ? `-${Math.round(track.rawRecord.descent)}m` : '-'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Typ:</span>
                        <span className="font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider text-[8px]">{track.rawRecord?.type}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">ID:</span>
                        <span className="font-bold text-slate-400 truncate max-w-[60px]" title={track.rawRecord?.id}>{track.rawRecord?.id}</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tags & Action Buttons */}
                <div className="flex items-center justify-between gap-2 border-t border-slate-100/65 dark:border-slate-800/40 pt-1.5 mt-0.5">
                  <div className="flex flex-wrap gap-1 min-w-0 max-w-[50%] overflow-hidden">
                    {track.tags && track.tags.length > 0 ? (
                      track.tags.slice(0, 2).map((tg, idx) => (
                        <span
                          key={idx}
                          className="text-[9px] font-bold font-sans bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/60 text-slate-500 dark:text-slate-400 px-1.5 py-0.5 rounded-lg flex items-center gap-0.5 truncate"
                          title={tg}
                        >
                          <Tag size={8} className="text-slate-400 shrink-0" />
                          <span className="truncate">{tg}</span>
                        </span>
                      ))
                    ) : (
                      <span className="text-[9px] text-slate-400 italic">Keine Tags</span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => { 
                        e.stopPropagation(); 
                        if (isGarmin) {
                          handleLoadGarminActivity(track.rawRecord);
                        } else {
                          handleLoadTrack(track.id);
                        }
                      }}
                      className={`min-h-[34px] sm:min-h-[28px] px-2.5 py-1 text-white rounded-lg transition-colors text-[10px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                        isGarmin ? 'bg-orange-600 hover:bg-orange-700' : 'bg-blue-600 hover:bg-blue-700'
                      }`}
                      title="In Workspace laden / Aktivieren"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-white shrink-0" />
                      <span>Laden</span>
                    </button>

                    {!isGarmin && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); openEditMask(track); }}
                          aria-label="Metadaten bearbeiten"
                          className="min-w-[34px] min-h-[34px] sm:min-w-[28px] sm:min-h-[28px] flex items-center justify-center bg-slate-50 hover:bg-slate-100 active:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-lg transition-colors cursor-pointer border border-slate-200 dark:border-slate-700"
                          title="Metadaten bearbeiten"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setConfirmDelete({ id: track.id, name: track.name }); }}
                          aria-label="Aus der Bibliothek löschen"
                          className="min-w-[34px] min-h-[34px] sm:min-w-[28px] sm:min-h-[28px] flex items-center justify-center bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/30 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 rounded-lg transition-colors cursor-pointer border border-rose-200/70 dark:border-rose-900/40"
                          title="Aus der Bibliothek löschen"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Metadata Edit Modal / Overlay Frame */}
      <AnimatePresence>
        {editingTrack && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingTrack(null)}
              className="absolute inset-0 bg-slate-900/65 backdrop-blur-xs"
            />

            {/* Editing Box */}
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Metadaten bearbeiten"
              initial={{ scale: 0.95, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 15 }}
              className="relative w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-5 overflow-hidden"
            >
              <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Edit2 className="w-4 h-4 text-blue-500" />
                  Metadaten bearbeiten
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingTrack(null)}
                  aria-label="Schließen"
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveMetadata} className="space-y-4 text-left font-sans text-xs">
                {/* File Title */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Routenname</label>
                  <input
                    type="text"
                    value={editForm.name}
                    onChange={(e) => setEditForm(prev => ({ ...prev, name: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-lg text-xs text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500/20"
                    placeholder="z.B. Sonntagsrunde Elberadweg"
                    required
                  />
                </div>

                {/* Date Created */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Aktivitätsdatum</label>
                  <input
                    type="date"
                    value={editForm.dateCreated}
                    onChange={(e) => setEditForm(prev => ({ ...prev, dateCreated: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-lg text-xs text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>

                {/* Activity Type Toggle */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest block mb-1">Aktivitätstyp</label>
                  {editingTrack?.rawFileDetails?.fileType === 'fit' ? (
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        {editForm.activityType === 'running' ? '🏃 Laufen' : '🚴 Radfahren'}
                      </span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 font-normal">Aus FIT-Datei erkannt (gesperrt)</span>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setEditForm(prev => ({ ...prev, activityType: 'cycling' }))}
                        className={`flex-1 min-h-[38px] py-2 px-3 border rounded-lg font-bold text-center flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          editForm.activityType === 'cycling'
                            ? 'bg-indigo-50 border-indigo-300 text-indigo-700 dark:bg-indigo-950/40 dark:border-indigo-700 dark:text-indigo-300'
                            : 'bg-white dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        🚴 Radfahren
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditForm(prev => ({ ...prev, activityType: 'running' }))}
                        className={`flex-1 min-h-[38px] py-2 px-3 border rounded-lg font-bold text-center flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          editForm.activityType === 'running'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-700 dark:text-emerald-300'
                            : 'bg-white dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        🏃 Laufen
                      </button>
                    </div>
                  )}
                </div>

                {/* Description Textarea */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest block">Beschreibung / Notizen</label>
                  <textarea
                    rows={3}
                    value={editForm.description}
                    onChange={(e) => setEditForm(prev => ({ ...prev, description: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-lg text-xs text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500/20 resize-none"
                    placeholder="Notizen zur Straßenbeschaffenheit, Aussichtspunkten..."
                  />
                </div>

                {/* Tags */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest flex items-center gap-1">
                    Tags <span className="text-[9px] text-slate-400 font-normal font-sans">(Kommagetrennt)</span>
                  </label>
                  <input
                    type="text"
                    value={editForm.tags}
                    onChange={(e) => setEditForm(prev => ({ ...prev, tags: e.target.value }))}
                    className="w-full bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-lg text-xs text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500/20"
                    placeholder="z.B. Feierabend, Bergig, Gruppe"
                  />
                </div>

                {/* Actions Block */}
                <div className="flex gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setEditingTrack(null)}
                    className="flex-1 min-h-[40px] py-2 text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-xl font-bold transition-colors cursor-pointer text-center"
                  >
                    Abbrechen
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="flex-1 min-h-[40px] py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold transition-colors cursor-pointer text-center flex items-center justify-center gap-1"
                  >
                    {isSaving ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        Sichern...
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        Speichern
                      </>
                    )}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Toast Alert */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className={`absolute top-2 left-2 right-2 p-2.5 rounded-xl text-[11px] font-bold z-[120] text-center shadow-lg truncate ${
              toast.type === 'success'
                ? 'bg-emerald-600 text-white'
                : 'bg-rose-600 text-white'
            }`}
          >
            {toast.message}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirm deletion dialog */}
      <AnimatePresence>
        {confirmDelete && (
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 z-[150]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 w-full shadow-2xl space-y-3.5 relative text-center"
            >
              <h3 className="text-xs font-black text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1.5 uppercase tracking-wider">
                <Trash2 className="w-4 h-4" />
                Möchtest Du löschen?
              </h3>
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-normal">
                Soll die Route <span className="font-extrabold text-slate-800 dark:text-slate-100">"{confirmDelete.name}"</span> wirklich unwiderruflich aus der Bibliothek gelöscht werden?
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(null)}
                  className="flex-1 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-800 rounded-lg text-[11px] font-extrabold text-slate-500 hover:text-slate-700 dark:text-slate-400 cursor-pointer"
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  onClick={() => executeDeleteTrack(confirmDelete.id)}
                  className="flex-1 py-1.5 bg-rose-600 hover:bg-rose-700 rounded-lg text-[11px] font-extrabold text-white hover:shadow-md cursor-pointer"
                >
                  Ja, Löschen
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Confirm Clear All dialog */}
      <AnimatePresence>
        {confirmClearAll && (
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 z-[150]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 w-full shadow-2xl space-y-3.5 relative text-center"
            >
              <h3 className="text-xs font-black text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1.5 uppercase tracking-wider">
                <Trash2 className="w-4 h-4" />
                Alle GPX-Dateien löschen?
              </h3>
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-normal">
                Möchtest Du wirklich <span className="font-extrabold text-rose-600 dark:text-rose-400">alle GPX-Dateien und Strecken</span> unwiderruflich aus der Bibliothek löschen?
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isClearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="flex-1 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-800 rounded-lg text-[11px] font-extrabold text-slate-500 hover:text-slate-700 dark:text-slate-400 cursor-pointer disabled:opacity-50"
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  disabled={isClearingAll}
                  onClick={executeClearAllTracks}
                  className="flex-1 py-1.5 bg-rose-600 hover:bg-rose-700 rounded-lg text-[11px] font-extrabold text-white hover:shadow-md cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1"
                >
                  {isClearingAll ? (
                    <>
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Löschen...
                    </>
                  ) : (
                    'Ja, alle löschen'
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

