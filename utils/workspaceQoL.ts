import type { GPXTrack } from '../types';
import { zipSync, strToU8 } from 'fflate';
import { getKomootSourceMeta } from './komootVersioning';
import {
  applyElevationFilterToTrack,
  detectImpossibleGradientAnomalies,
  ElevationFilterStrength,
  exportToGPX,
  getPaceString,
  repairTrackGradientAnomalies,
} from './gpxUtils';

export type WorkspaceActivityFilter = 'all' | 'cycling' | 'running';
export type WorkspaceSourceFilter = 'all' | 'komoot';

export interface WorkspaceFilterOptions {
  query?: string;
  activityFilter?: WorkspaceActivityFilter;
  sourceFilter?: WorkspaceSourceFilter;
}

const GENERIC_KOMOOT_NAME_RE = /^komoot(?:\s+tour)?(?:\s+#?\d+)?$/i;

/**
 * Resolves the best display name when refreshing a Komoot or URL-imported track.
 * Prefers a real (non-generic) suggestedName over empty/fallback/generic GPX names,
 * while avoiding overwriting a real GPX title with a generic "Komoot Tour <id>" placeholder.
 */
export function resolveRefreshedTrackName(
  parsedName: string | undefined,
  suggestedName: string | undefined,
  fallbackBaseName?: string
): string {
  const cleanParsed = (parsedName || '').trim();
  const cleanSuggested = (suggestedName || '').trim();
  const cleanFallback = (fallbackBaseName || '').trim();

  const parsedIsGeneric =
    !cleanParsed ||
    (cleanFallback !== '' && cleanParsed === cleanFallback) ||
    GENERIC_KOMOOT_NAME_RE.test(cleanParsed);

  const suggestedIsReal =
    cleanSuggested !== '' && !GENERIC_KOMOOT_NAME_RE.test(cleanSuggested);

  if (suggestedIsReal && (parsedIsGeneric || cleanSuggested !== cleanParsed)) {
    return cleanSuggested;
  }

  if (cleanParsed) return cleanParsed;
  if (cleanSuggested) return cleanSuggested;
  if (cleanFallback) return cleanFallback;
  return 'Route';
}

/**
 * Filters workspace tracks by search query, activity type, and source (e.g. Komoot).
 */
export function filterWorkspaceTracks(
  tracks: GPXTrack[],
  options: WorkspaceFilterOptions
): GPXTrack[] {
  const activityFilter = options.activityFilter || 'all';
  const sourceFilter = options.sourceFilter || 'all';
  const normalizedQuery = (options.query || '').trim().toLowerCase();

  return tracks.filter((track) => {
    if (activityFilter !== 'all' && track.activityType !== activityFilter) {
      return false;
    }

    const komootMeta = getKomootSourceMeta(track);
    if (sourceFilter === 'komoot' && !komootMeta) {
      return false;
    }

    if (normalizedQuery) {
      const haystacks: string[] = [
        track.name || '',
        track.tourGroup || '',
        track.originalFilename || '',
        ...(Array.isArray(track.tags) ? track.tags : []),
        komootMeta?.komootCollectionTitle || '',
        komootMeta?.komootTourId || ''
      ];
      const matched = haystacks.some((item) => item.toLowerCase().includes(normalizedQuery));
      if (!matched) return false;
    }

    return true;
  });
}

function formatDurationCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${minutes} min`;
}

/**
 * Formats a clean, plain-text German summary of a GPX/FIT track for quick clipboard sharing.
 */
export function formatTrackQuickSummary(
  track: GPXTrack,
  estimatedSpeedKmh = 25
): string {
  const isRunning = track.activityType === 'running';
  const sportLabel = isRunning ? 'Laufen' : 'Radsport';
  const distKm = Number.isFinite(track.distance) ? track.distance : 0;
  const ascentM = Number.isFinite(track.ascent) ? Math.round(track.ascent) : 0;
  const descentM = Number.isFinite(track.descent) ? Math.round(track.descent) : 0;

  let durationSec = 0;
  let isEstimatedDuration = false;
  if (track.duration && track.duration > 0) {
    durationSec = track.duration;
  } else if (distKm > 0 && estimatedSpeedKmh > 0) {
    const speedForEstimate = isRunning ? Math.min(estimatedSpeedKmh, 12) : estimatedSpeedKmh;
    durationSec = (distKm / speedForEstimate) * 3600;
    isEstimatedDuration = true;
  }

  const lines: string[] = [
    `${track.name || 'Unbenannte Route'} (${sportLabel})`,
    `Distanz: ${distKm.toFixed(2)} km | Anstieg: +${ascentM} hm | Abstieg: -${descentM} hm`
  ];

  const perfParts: string[] = [];
  if (durationSec > 0) {
    perfParts.push(`Dauer: ${isEstimatedDuration ? '~' : ''}${formatDurationCompact(durationSec)}`);
  }

  if (distKm > 0 && durationSec > 0) {
    const avgKmh = distKm / (durationSec / 3600);
    if (isRunning) {
      perfParts.push(`Pace: ${getPaceString(avgKmh)}`);
    } else {
      perfParts.push(`Schnitt: ${avgKmh.toFixed(1)} km/h`);
    }
  }

  const hrValues = (track.points || [])
    .map((p) => p?.hr)
    .filter((hr): hr is number => typeof hr === 'number' && Number.isFinite(hr) && hr > 0);
  if (hrValues.length > 0) {
    const avgHr = hrValues.reduce((sum, val) => sum + val, 0) / hrValues.length;
    perfParts.push(`Ø Puls: ${Math.round(avgHr)} bpm`);
  }

  if (track.powerStats?.avgPower && track.powerStats.avgPower > 0) {
    perfParts.push(`Ø Leistung: ${Math.round(track.powerStats.avgPower)} W`);
  }

  if (perfParts.length > 0) {
    lines.push(perfParts.join(' | '));
  }

  const komootMeta = getKomootSourceMeta(track);
  if (komootMeta?.sourceUrl && /^https?:\/\//i.test(komootMeta.sourceUrl)) {
    lines.push(`Quelle: ${komootMeta.sourceUrl}`);
  }

  return lines.join('\n');
}

export interface FreeNumberParseOptions {
  allowZero?: boolean;
  allowDecimal?: boolean;
  precision?: number;
}

/**
 * Parses a user-entered numeric string freely (supports German comma or dot decimal separators)
 * without imposing arbitrary min/max clamps. Returns null for empty, non-numeric, negative,
 * or non-finite input.
 */
export function parseFreeNumberInput(
  raw: string,
  options: FreeNumberParseOptions = {}
): number | null {
  const { allowZero = false, allowDecimal = true, precision = 2 } = options;
  const trimmed = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!trimmed) return null;

  // Accept optional leading +; disallow minus or multiple decimal separators
  const normalized = trimmed.replace(',', '.');
  const pattern = allowDecimal ? /^\+?(?:\d+\.?\d*|\.\d+)$/ : /^\+?\d+$/;
  if (!pattern.test(normalized)) return null;

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  if (allowZero ? num < 0 : num <= 0) return null;

  if (!allowDecimal) {
    return Math.round(num);
  }
  const factor = Math.pow(10, Math.max(0, Math.min(6, precision)));
  return Math.round(num * factor) / factor;
}

/**
 * Applies batch tag additions and removals with case-insensitive deduplication
 * while preserving original tag casing.
 */
export function applyBatchTagMutation(
  existingTags: string[] = [],
  addTags: string[] = [],
  removeTags: string[] = []
): string[] {
  const removeSet = new Set(
    removeTags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
  );
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of existingTags) {
    const clean = String(raw || '').trim();
    const key = clean.toLowerCase();
    if (!clean || removeSet.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }

  for (const raw of addTags) {
    const clean = String(raw || '').trim();
    const key = clean.toLowerCase();
    if (!clean || removeSet.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }

  return result;
}

export interface BatchCleanTrackResult {
  track: GPXTrack;
  ascentBefore: number;
  ascentAfter: number;
  anomaliesFixed: number;
}

/**
 * Repairs impossible gradient spikes and applies medium distance-based elevation smoothing
 * to a track, recalculating ascent, descent, climbs, and power stats.
 */
export function cleanTrackGpsAndElevation(
  track: GPXTrack,
  options: {
    ftp?: number;
    userWeight?: number;
    estimatedSpeed?: number;
    strength?: ElevationFilterStrength;
  } = {}
): BatchCleanTrackResult {
  const ftp = options.ftp ?? 250;
  const userWeight = options.userWeight ?? 75;
  const estimatedSpeed = options.estimatedSpeed ?? 22;
  const strength = options.strength ?? 'medium';
  const ascentBefore = Math.round(track.ascent || 0);

  if (!track.points || track.points.length < 3) {
    return {
      track,
      ascentBefore,
      ascentAfter: ascentBefore,
      anomaliesFixed: 0,
    };
  }

  const anomaliesFixed = detectImpossibleGradientAnomalies(track.points).length;
  const repaired = repairTrackGradientAnomalies(track, ftp, userWeight, estimatedSpeed);
  const cleaned = applyElevationFilterToTrack(repaired, strength, ftp, userWeight, estimatedSpeed);

  return {
    track: cleaned,
    ascentBefore,
    ascentAfter: Math.round(cleaned.ascent || 0),
    anomaliesFixed,
  };
}

function sanitizeZipGpxStem(name: string, fallbackIndex: number): string {
  const base = String(name || '')
    .replace(/\.gpx$/i, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72);
  return base || `tour-${fallbackIndex + 1}`;
}

/**
 * Packs multiple GPXTrack objects into a standard ZIP archive (Uint8Array)
 * with deduplicated safe `.gpx` filenames.
 */
export function buildTracksGpxZipBytes(tracks: GPXTrack[]): Uint8Array {
  const archiveEntries: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>();

  tracks.forEach((track, idx) => {
    const stem = sanitizeZipGpxStem(track.name || track.originalFilename || '', idx);
    let candidate = `${stem}.gpx`;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem}-${suffix}.gpx`;
      suffix++;
    }
    usedNames.add(candidate.toLowerCase());
    const xml = exportToGPX(track);
    archiveEntries[candidate] = strToU8(xml);
  });

  return zipSync(archiveEntries, { level: 6 });
}
