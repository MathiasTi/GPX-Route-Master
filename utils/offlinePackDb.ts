import {
  buildTileCacheKey,
  getCachedTileBlob,
  putCachedTileBlob
} from './tileCacheDb';
import {
  formatTileUrl,
  type CorridorTileCoord,
  type OfflineTrackPackSummary,
  type OfflineTrackRoutingPack
} from './offlineCorridorRouting';

const DB_NAME = 'gpx_master_offline_packs';
const DB_VERSION = 1;
const STORE_NAME = 'packs';

let dbPromise: Promise<IDBDatabase> | null = null;

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openOfflinePacksDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'trackId' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error('Failed to open offline packs database.'));
      };
      request.onblocked = () => {
        dbPromise = null;
        reject(new Error('Offline packs database upgrade was blocked by another tab.'));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

export function toOfflinePackSummary(
  pack: OfflineTrackRoutingPack
): OfflineTrackPackSummary {
  return {
    trackId: pack.trackId,
    trackName: pack.trackName,
    downloadedAt: pack.downloadedAt,
    bufferMeters: pack.bufferMeters,
    nodeCount: pack.graph.stats.nodeCount,
    edgeCount: pack.graph.stats.edgeCount,
    tilesCachedCount: pack.tilesCachedCount,
    tileLayerId: pack.tileLayerId,
    estimatedTotalBytes: pack.estimatedTotalBytes
  };
}

export async function saveOfflineTrackPack(
  pack: OfflineTrackRoutingPack
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflinePacksDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(pack);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error('Failed to save offline track routing pack.'));
  });
}

export async function getOfflineTrackPack(
  trackId: string
): Promise<OfflineTrackRoutingPack | null> {
  if (!trackId || !isIndexedDbAvailable()) return null;
  try {
    const db = await openOfflinePacksDb();
    return await new Promise<OfflineTrackRoutingPack | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(trackId);
      req.onsuccess = () => {
        const result = req.result as OfflineTrackRoutingPack | undefined;
        resolve(result ?? null);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to read offline track routing pack.'));
    });
  } catch {
    return null;
  }
}

export async function listOfflineTrackPackSummaries(): Promise<
  OfflineTrackPackSummary[]
> {
  if (!isIndexedDbAvailable()) return [];
  try {
    const db = await openOfflinePacksDb();
    return await new Promise<OfflineTrackPackSummary[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = (req.result as OfflineTrackRoutingPack[] | undefined) || [];
        resolve(
          all
            .filter((p) => p && typeof p.trackId === 'string' && p.graph)
            .map(toOfflinePackSummary)
            .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))
        );
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to list offline track routing packs.'));
    });
  } catch {
    return [];
  }
}

export async function deleteOfflineTrackPack(trackId: string): Promise<void> {
  if (!trackId || !isIndexedDbAvailable()) return;
  const db = await openOfflinePacksDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(trackId);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error('Failed to delete offline track routing pack.'));
  });
}

export async function clearAllOfflineTrackPacks(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflinePacksDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error('Failed to clear offline track routing packs.'));
  });
}

export interface TilePrefetchProgress {
  completed: number;
  total: number;
  cachedHit: number;
  downloaded: number;
  failed: number;
  bytesDownloaded: number;
}

/**
 * Pre-fetches map tiles for a track corridor into the shared IndexedDB tile cache (`utils/tileCacheDb.ts`)
 * using exact Leaflet URL formatting so `CachedLeafletTileLayer` renders offline seamlessly.
 */
export async function prefetchCorridorMapTiles(params: {
  layerId: string;
  urlTemplate: string;
  tiles: readonly CorridorTileCoord[];
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (progress: TilePrefetchProgress) => void;
}): Promise<TilePrefetchProgress> {
  const {
    layerId,
    urlTemplate,
    tiles,
    concurrency = 4,
    signal,
    onProgress
  } = params;

  const progress: TilePrefetchProgress = {
    completed: 0,
    total: tiles.length,
    cachedHit: 0,
    downloaded: 0,
    failed: 0,
    bytesDownloaded: 0
  };

  if (tiles.length === 0) {
    onProgress?.({ ...progress });
    return progress;
  }

  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) return;
      const idx = cursor++;
      if (idx >= tiles.length) return;

      const tile = tiles[idx];
      const tileUrl = formatTileUrl(urlTemplate, tile.z, tile.x, tile.y);
      const cacheKey = buildTileCacheKey(layerId, tileUrl);

      try {
        const existing = await getCachedTileBlob(cacheKey);
        if (existing) {
          progress.cachedHit++;
          progress.bytesDownloaded += existing.size;
        } else {
          const res = await fetch(tileUrl, {
            mode: 'cors',
            credentials: 'omit',
            signal
          });
          if (res.ok) {
            const blob = await res.blob();
            const isLikelyImage =
              !blob.type ||
              blob.type.startsWith('image/') ||
              blob.type === 'application/octet-stream';
            if (blob.size > 0 && isLikelyImage) {
              await putCachedTileBlob(cacheKey, layerId, tileUrl, blob);
              progress.downloaded++;
              progress.bytesDownloaded += blob.size;
            } else {
              progress.failed++;
            }
          } else {
            progress.failed++;
          }
        }
      } catch {
        if (signal?.aborted) return;
        progress.failed++;
      }

      progress.completed++;
      onProgress?.({ ...progress });
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, tiles.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return progress;
}
