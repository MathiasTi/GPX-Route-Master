/**
 * Display-Only Geometry-Preserving Polyline Decimation
 *
 * Uses iterative priority-queue Douglas-Peucker to keep the most geometrically
 * significant vertices (start, end, and sharpest switchbacks/corners) within a
 * fixed vertex budget. Never mutates source GPX points so exports and analytics
 * retain 100% original precision.
 */

export interface LatLngLike {
  lat: number;
  lng: number;
}

interface SegmentCandidate {
  start: number;
  end: number;
  splitIdx: number;
  maxDistSq: number;
}

function perpendicularDistanceSq(
  pt: LatLngLike,
  a: LatLngLike,
  b: LatLngLike,
  cosLat: number
): number {
  const ax = a.lng * cosLat;
  const ay = a.lat;
  const bx = b.lng * cosLat;
  const by = b.lat;
  const px = pt.lng * cosLat;
  const py = pt.lat;

  const dx = bx - ax;
  const dy = by - ay;
  const segLenSq = dx * dx + dy * dy;

  if (segLenSq <= 1e-18) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }

  let t = ((px - ax) * dx + (py - ay) * dy) / segLenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;

  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function computeSegmentCandidate(
  points: readonly LatLngLike[],
  start: number,
  end: number,
  cosLat: number
): SegmentCandidate | null {
  if (end - start <= 1) return null;
  const a = points[start];
  const b = points[end];
  let bestIdx = -1;
  let bestDistSq = -1;

  for (let i = start + 1; i < end; i++) {
    const dSq = perpendicularDistanceSq(points[i], a, b, cosLat);
    if (dSq > bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  if (bestIdx === -1) return null;
  return { start, end, splitIdx: bestIdx, maxDistSq: bestDistSq };
}

class SegmentMaxHeap {
  private items: SegmentCandidate[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: SegmentCandidate): void {
    this.items.push(item);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[parent].maxDistSq >= this.items[idx].maxDistSq) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[idx];
      this.items[idx] = tmp;
      idx = parent;
    }
  }

  pop(): SegmentCandidate | undefined {
    const len = this.items.length;
    if (len === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (len > 1) {
      this.items[0] = last;
      let idx = 0;
      const newLen = this.items.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let largest = idx;
        if (left < newLen && this.items[left].maxDistSq > this.items[largest].maxDistSq) {
          largest = left;
        }
        if (right < newLen && this.items[right].maxDistSq > this.items[largest].maxDistSq) {
          largest = right;
        }
        if (largest === idx) break;
        const tmp = this.items[idx];
        this.items[idx] = this.items[largest];
        this.items[largest] = tmp;
        idx = largest;
      }
    }
    return top;
  }
}

/**
 * Returns a non-mutating subset of `points` capped at `maxPoints`, preserving
 * endpoints and the highest-deviation vertices along the track.
 */
export function decimatePointsForDisplay<T extends LatLngLike>(
  points: readonly T[],
  maxPoints = 1200
): T[] {
  const n = points.length;
  const safeMax = Number.isFinite(maxPoints) ? Math.max(2, Math.floor(maxPoints)) : 1200;
  if (n <= safeMax) {
    return points.slice();
  }

  const midLat = Number.isFinite(points[n >> 1]?.lat) ? points[n >> 1].lat : 0;
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  let keptCount = 2;

  const heap = new SegmentMaxHeap();
  const root = computeSegmentCandidate(points, 0, n - 1, cosLat);
  if (root) heap.push(root);

  while (keptCount < safeMax && heap.size > 0) {
    const seg = heap.pop()!;
    if (keep[seg.splitIdx]) continue;
    keep[seg.splitIdx] = 1;
    keptCount++;

    if (keptCount >= safeMax) break;

    const left = computeSegmentCandidate(points, seg.start, seg.splitIdx, cosLat);
    if (left) heap.push(left);

    const right = computeSegmentCandidate(points, seg.splitIdx, seg.end, cosLat);
    if (right) heap.push(right);
  }

  const result: T[] = new Array(keptCount);
  let writeIdx = 0;
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      result[writeIdx++] = points[i];
    }
  }
  return result;
}

/**
 * Convenience helper returning Leaflet `[lat, lng]` tuples for `<Polyline positions={...} />`.
 */
export function decimatePolylineForDisplay(
  points: readonly LatLngLike[],
  maxPoints = 1200
): Array<[number, number]> {
  const decimated = decimatePointsForDisplay(points, maxPoints);
  const coords: Array<[number, number]> = new Array(decimated.length);
  for (let i = 0; i < decimated.length; i++) {
    coords[i] = [decimated[i].lat, decimated[i].lng];
  }
  return coords;
}
