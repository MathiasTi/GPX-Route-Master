import React, { useCallback, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { GPXPoint, TrackWaypoint } from '../../types';
import { WAYPOINT_CATEGORY_META, type CutterSplitCut, type CutterStageSegment } from '../../utils/routeCutter';

export interface ElevationPlotGeometry {
  width: number;
  height: number;
  minEle: number;
  maxEle: number;
  linePath: string;
  areaPath: string;
}

export interface CutterElevationScrubberProps {
  trackName: string;
  totalKm: number;
  ascentM: number;
  descentM: number;
  points: readonly GPXPoint[];
  cumulativeKm: readonly number[];
  elevationPlot: ElevationPlotGeometry;
  mode: 'trim' | 'split' | 'excise' | 'waypoints';
  startFrac: number;
  endFrac: number;
  safeStartIdx?: number;
  safeEndIdx?: number;
  focusedStageIdx: number | null;
  stageSegments: readonly CutterStageSegment[];
  splitCuts: readonly CutterSplitCut[];
  waypoints: readonly TrackWaypoint[];
  hoverIdx: number | null;
  hoverFrac: number | null;
  isDark: boolean;
  isExpanded?: boolean;
  language?: 'de' | 'en';
  ariaLabel: string;
  onToggleExpanded?: () => void;
  onHoverIdxChange: (idx: number | null) => void;
  onSelectIndex: (idx: number) => void;
  onDragCutCommit?: (cutIndex: number, newPointIndex: number) => void;
  onDragRangeStart?: (newStartIdx: number) => void;
  onDragRangeEnd?: (newEndIdx: number) => void;
}

type DragTarget =
  | { kind: 'cut'; cutIndex: number; currentIdx: number }
  | { kind: 'range-start'; currentIdx: number }
  | { kind: 'range-end'; currentIdx: number };

function findNearestIndexByKmBinary(cumulativeKm: readonly number[], targetKm: number): number {
  const n = cumulativeKm.length;
  if (n <= 1) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulativeKm[mid] < targetKm) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && Math.abs(cumulativeKm[lo - 1] - targetKm) < Math.abs(cumulativeKm[lo] - targetKm)) {
    return lo - 1;
  }
  return lo;
}

export const CutterElevationScrubber: React.FC<CutterElevationScrubberProps> = React.memo(
  ({
    trackName,
    totalKm,
    ascentM,
    descentM,
    points,
    cumulativeKm,
    elevationPlot,
    mode,
    startFrac,
    endFrac,
    safeStartIdx = 0,
    safeEndIdx,
    focusedStageIdx,
    stageSegments,
    splitCuts,
    waypoints,
    hoverIdx,
    hoverFrac,
    isDark,
    isExpanded = true,
    language = 'de',
    ariaLabel,
    onToggleExpanded,
    onHoverIdxChange,
    onSelectIndex,
    onDragCutCommit,
    onDragRangeStart,
    onDragRangeEnd
  }) => {
    const svgRef = useRef<SVGSVGElement | null>(null);
    const lastDragEndAtRef = useRef<number>(0);
    const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);

    const maxIdx = Math.max(1, points.length - 1);
    const effectiveEndIdx = safeEndIdx ?? maxIdx;

    const resolvePointerIndex = useCallback(
      (clientX: number): number | null => {
        const svg = svgRef.current;
        if (!svg || points.length < 2) return null;
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0) return null;
        const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return findNearestIndexByKmBinary(cumulativeKm, frac * totalKm);
      },
      [points.length, cumulativeKm, totalKm]
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<SVGSVGElement>) => {
        const idx = resolvePointerIndex(e.clientX);
        if (idx === null) return;
        onHoverIdxChange(idx);

        if (dragTarget) {
          if (dragTarget.kind === 'cut') {
            const minGap = Math.max(2, Math.floor(points.length * 0.004));
            const prevCut = dragTarget.cutIndex > 0 ? splitCuts[dragTarget.cutIndex - 1]?.pointIndex : null;
            const nextCut =
              dragTarget.cutIndex < splitCuts.length - 1
                ? splitCuts[dragTarget.cutIndex + 1]?.pointIndex
                : null;
            const lo = prevCut !== null ? prevCut + minGap : 2;
            const hi = nextCut !== null ? nextCut - minGap : maxIdx - 2;
            const safeLo = lo <= hi ? lo : prevCut !== null ? prevCut + 1 : 2;
            const safeHi = lo <= hi ? hi : nextCut !== null ? nextCut - 1 : maxIdx - 2;
            const clamped =
              safeLo <= safeHi
                ? Math.max(safeLo, Math.min(safeHi, idx))
                : dragTarget.currentIdx;
            setDragTarget({ kind: 'cut', cutIndex: dragTarget.cutIndex, currentIdx: clamped });
          } else if (dragTarget.kind === 'range-start') {
            const minGap = mode === 'excise' ? 2 : 1;
            const clamped = Math.max(0, Math.min(effectiveEndIdx - minGap, idx));
            setDragTarget({ kind: 'range-start', currentIdx: clamped });
            onDragRangeStart?.(clamped);
          } else if (dragTarget.kind === 'range-end') {
            const minGap = mode === 'excise' ? 2 : 1;
            const clamped = Math.max(safeStartIdx + minGap, Math.min(maxIdx, idx));
            setDragTarget({ kind: 'range-end', currentIdx: clamped });
            onDragRangeEnd?.(clamped);
          }
        }
      },
      [
        resolvePointerIndex,
        onHoverIdxChange,
        dragTarget,
        points.length,
        splitCuts,
        maxIdx,
        mode,
        effectiveEndIdx,
        safeStartIdx,
        onDragRangeStart,
        onDragRangeEnd
      ]
    );

    const handlePointerUp = useCallback(
      (e: React.PointerEvent<SVGSVGElement>) => {
        if (!dragTarget) return;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore pointer capture release errors
        }
        if (dragTarget.kind === 'cut') {
          onDragCutCommit?.(dragTarget.cutIndex, dragTarget.currentIdx);
        }
        lastDragEndAtRef.current = performance.now();
        setDragTarget(null);
      },
      [dragTarget, onDragCutCommit]
    );

    const handlePointerCancel = useCallback(
      (e: React.PointerEvent<SVGSVGElement>) => {
        if (!dragTarget) return;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore pointer capture release errors
        }
        lastDragEndAtRef.current = performance.now();
        setDragTarget(null);
      },
      [dragTarget]
    );

    const handlePointerLeave = useCallback(() => {
      if (!dragTarget) {
        onHoverIdxChange(null);
      }
    }, [dragTarget, onHoverIdxChange]);

    const handleClick = useCallback(
      (e: React.MouseEvent<SVGSVGElement>) => {
        if (performance.now() - lastDragEndAtRef.current < 140) {
          return;
        }
        const idx = resolvePointerIndex(e.clientX);
        if (idx !== null) {
          onSelectIndex(idx);
        }
      },
      [onSelectIndex, resolvePointerIndex]
    );

    const beginHandleDrag = useCallback(
      (e: React.PointerEvent, target: DragTarget) => {
        e.stopPropagation();
        e.preventDefault();
        const svg = svgRef.current;
        if (svg) {
          try {
            svg.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors in synthetic test environments
          }
        }
        setDragTarget(target);
        onHoverIdxChange(target.currentIdx);
      },
      [onHoverIdxChange]
    );

    const activeDisplayIdx = dragTarget ? dragTarget.currentIdx : hoverIdx;
    const effectiveStartFrac =
      dragTarget?.kind === 'range-start' && totalKm > 0
        ? (cumulativeKm[dragTarget.currentIdx] ?? 0) / totalKm
        : startFrac;
    const effectiveEndFrac =
      dragTarget?.kind === 'range-end' && totalKm > 0
        ? (cumulativeKm[dragTarget.currentIdx] ?? 0) / totalKm
        : endFrac;

    return (
      <div
        id="cutter-elevation-scrubber"
        className="shrink-0 bg-white/95 dark:bg-slate-900/95 border-t border-slate-200 dark:border-slate-800 px-3 sm:px-4 py-2 transition-opacity duration-150"
      >
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-2 min-w-0">
            {onToggleExpanded && (
              <button
                type="button"
                id="btn-cutter-toggle-elevation"
                onClick={onToggleExpanded}
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? language === 'en'
                      ? 'Collapse elevation profile'
                      : 'Höhenprofil einklappen'
                    : language === 'en'
                    ? 'Expand elevation profile'
                    : 'Höhenprofil ausklappen'
                }
                className="w-6 h-6 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
              >
                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              </button>
            )}
            <span className="truncate font-sans font-semibold text-slate-800 dark:text-slate-100">
              {trackName}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
              ·
            </span>
            <span className="whitespace-nowrap">
              {totalKm.toFixed(1)} km · +{Math.round(ascentM)} m / −{Math.round(descentM)} m
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
            {dragTarget ? (
              <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                {dragTarget.kind === 'cut'
                  ? `#${dragTarget.cutIndex + 1}`
                  : dragTarget.kind === 'range-start'
                  ? 'A'
                  : 'B'}{' '}
                · km {(cumulativeKm[dragTarget.currentIdx] ?? 0).toFixed(2)} ·{' '}
                {Math.round(points[dragTarget.currentIdx]?.ele ?? 0)} m
              </span>
            ) : activeDisplayIdx !== null ? (
              <span>
                km {(cumulativeKm[activeDisplayIdx] ?? 0).toFixed(1)} ·{' '}
                {Math.round(points[activeDisplayIdx]?.ele ?? 0)} m
              </span>
            ) : (
              <span>
                {elevationPlot.minEle} m – {elevationPlot.maxEle} m
              </span>
            )}
          </div>
        </div>

        {isExpanded && (
          <div className="relative mt-1.5">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${elevationPlot.width} ${elevationPlot.height}`}
              preserveAspectRatio="none"
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onPointerLeave={handlePointerLeave}
              onClick={handleClick}
              className={`w-full h-[78px] sm:h-[90px] rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 select-none touch-none ${
                dragTarget ? 'cursor-ew-resize' : 'cursor-crosshair'
              }`}
              role="img"
              aria-label={ariaLabel}
            >
              {/* Stage Color Underlay Bands in Split Mode */}
              {mode === 'split' &&
                stageSegments.length > 1 &&
                totalKm > 0 &&
                stageSegments.map((stage) => {
                  const isFocused = focusedStageIdx === stage.stageIndex;
                  const x = (stage.startKm / totalKm) * elevationPlot.width;
                  const w = Math.max(
                    2,
                    ((stage.endKm - stage.startKm) / totalKm) * elevationPlot.width
                  );
                  return (
                    <rect
                      key={`ele-stage-band-${stage.stageId}`}
                      x={x}
                      y={0}
                      width={w}
                      height={elevationPlot.height}
                      fill={stage.color}
                      fillOpacity={isFocused ? 0.2 : 0.05}
                    />
                  );
                })}

              {/* Trim/Excise Highlight Band */}
              {(mode === 'trim' || mode === 'excise') && (
                <rect
                  x={effectiveStartFrac * elevationPlot.width}
                  y={0}
                  width={Math.max(2, (effectiveEndFrac - effectiveStartFrac) * elevationPlot.width)}
                  height={elevationPlot.height}
                  fill={mode === 'excise' ? 'rgba(225, 29, 72, 0.16)' : 'rgba(79, 70, 229, 0.14)'}
                />
              )}

              <path
                d={elevationPlot.areaPath}
                fill={isDark ? 'rgba(99, 102, 241, 0.22)' : 'rgba(79, 70, 229, 0.14)'}
              />
              <path
                d={elevationPlot.linePath}
                fill="none"
                stroke={isDark ? '#818cf8' : '#4f46e5'}
                strokeWidth="2.2"
                vectorEffect="non-scaling-stroke"
              />

              {/* Draggable Range A & B Boundary Lines in Trim / Excise Modes */}
              {(mode === 'trim' || mode === 'excise') && (
                <>
                  <g
                    className="cursor-ew-resize"
                    onPointerDown={(e) =>
                      beginHandleDrag(e, { kind: 'range-start', currentIdx: safeStartIdx })
                    }
                  >
                    <line
                      x1={effectiveStartFrac * elevationPlot.width}
                      y1={0}
                      x2={effectiveStartFrac * elevationPlot.width}
                      y2={elevationPlot.height}
                      stroke="#16a34a"
                      strokeWidth="2.5"
                      vectorEffect="non-scaling-stroke"
                    />
                    {/* Wide invisible hit target for easy dragging */}
                    <rect
                      x={Math.max(0, effectiveStartFrac * elevationPlot.width - 14)}
                      y={0}
                      width={28}
                      height={elevationPlot.height}
                      fill="transparent"
                    />
                  </g>

                  <g
                    className="cursor-ew-resize"
                    onPointerDown={(e) =>
                      beginHandleDrag(e, { kind: 'range-end', currentIdx: effectiveEndIdx })
                    }
                  >
                    <line
                      x1={effectiveEndFrac * elevationPlot.width}
                      y1={0}
                      x2={effectiveEndFrac * elevationPlot.width}
                      y2={elevationPlot.height}
                      stroke="#e11d48"
                      strokeWidth="2.5"
                      vectorEffect="non-scaling-stroke"
                    />
                    <rect
                      x={Math.max(0, effectiveEndFrac * elevationPlot.width - 14)}
                      y={0}
                      width={28}
                      height={elevationPlot.height}
                      fill="transparent"
                    />
                  </g>
                </>
              )}

              {/* Split Cut Vertical Markers (Directly Draggable) */}
              {splitCuts.map((cut, cutIdx) => {
                const displayIdx =
                  dragTarget?.kind === 'cut' && dragTarget.cutIndex === cutIdx
                    ? dragTarget.currentIdx
                    : cut.pointIndex;
                const fx = totalKm > 0 ? (cumulativeKm[displayIdx] ?? 0) / totalKm : 0;
                const x = fx * elevationPlot.width;
                const isDraggingThis =
                  dragTarget?.kind === 'cut' && dragTarget.cutIndex === cutIdx;
                return (
                  <g
                    key={`ele-cut-${cut.pointIndex}-${cutIdx}`}
                    className={onDragCutCommit ? 'cursor-ew-resize' : undefined}
                    onPointerDown={
                      onDragCutCommit
                        ? (e) => beginHandleDrag(e, { kind: 'cut', cutIndex: cutIdx, currentIdx: cut.pointIndex })
                        : undefined
                    }
                  >
                    <line
                      x1={x}
                      y1={0}
                      x2={x}
                      y2={elevationPlot.height}
                      stroke={isDraggingThis ? '#4f46e5' : '#e11d48'}
                      strokeWidth={isDraggingThis ? '3' : '2'}
                      strokeDasharray={isDraggingThis ? undefined : '4 3'}
                      vectorEffect="non-scaling-stroke"
                    />
                    <rect
                      x={Math.max(0, x - 14)}
                      y={0}
                      width={28}
                      height={elevationPlot.height}
                      fill="transparent"
                    />
                  </g>
                );
              })}

              {/* Waypoint Ticks */}
              {waypoints.map((wpt) => {
                if (wpt.distanceAlongTrackKm === undefined || totalKm <= 0) return null;
                const wx = (wpt.distanceAlongTrackKm / totalKm) * elevationPlot.width;
                const col = WAYPOINT_CATEGORY_META[wpt.category]?.color || '#0284c7';
                return (
                  <circle
                    key={`ele-wpt-${wpt.id}`}
                    cx={wx}
                    cy={12}
                    r={3.5}
                    fill={col}
                    stroke="#ffffff"
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}

              {/* Hover Crosshair Line */}
              {hoverFrac !== null && !dragTarget && (
                <line
                  x1={hoverFrac * elevationPlot.width}
                  y1={0}
                  x2={hoverFrac * elevationPlot.width}
                  y2={elevationPlot.height}
                  stroke={isDark ? '#e2e8f0' : '#0f172a'}
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>

            {/* Crisp HTML Drag Handle Caps positioned accurately without SVG aspect distortion */}
            {mode === 'split' &&
              onDragCutCommit &&
              totalKm > 0 &&
              splitCuts.map((cut, cutIdx) => {
                const displayIdx =
                  dragTarget?.kind === 'cut' && dragTarget.cutIndex === cutIdx
                    ? dragTarget.currentIdx
                    : cut.pointIndex;
                const pct = Math.max(2, Math.min(98, ((cumulativeKm[displayIdx] ?? 0) / totalKm) * 100));
                const isDraggingThis =
                  dragTarget?.kind === 'cut' && dragTarget.cutIndex === cutIdx;
                return (
                  <button
                    key={`ele-cut-cap-${cut.pointIndex}-${cutIdx}`}
                    type="button"
                    onPointerDown={(e) =>
                      beginHandleDrag(e, { kind: 'cut', cutIndex: cutIdx, currentIdx: cut.pointIndex })
                    }
                    title={
                      language === 'en'
                        ? `Drag split #${cutIdx + 1} along profile`
                        : `Schnittpunkt #${cutIdx + 1} im Profil verschieben`
                    }
                    style={{ left: `${pct}%` }}
                    className={`absolute -top-1 -translate-x-1/2 h-5 min-w-[20px] px-1 rounded text-[10px] font-mono font-bold text-white shadow-xs cursor-ew-resize select-none touch-none transition-transform duration-100 ${
                      isDraggingThis
                        ? 'bg-indigo-600 scale-110 z-20'
                        : 'bg-rose-600 hover:bg-rose-700 z-10'
                    }`}
                  >
                    {cutIdx + 1}
                  </button>
                );
              })}

            {(mode === 'trim' || mode === 'excise') && (onDragRangeStart || onDragRangeEnd) && (
              <>
                <button
                  type="button"
                  onPointerDown={(e) =>
                    beginHandleDrag(e, { kind: 'range-start', currentIdx: safeStartIdx })
                  }
                  title={language === 'en' ? 'Drag start handle A' : 'Start-Marker A verschieben'}
                  style={{ left: `${Math.max(2, Math.min(98, effectiveStartFrac * 100))}%` }}
                  className="absolute -top-1 -translate-x-1/2 h-5 min-w-[20px] px-1 rounded bg-emerald-600 hover:bg-emerald-700 text-[10px] font-mono font-bold text-white shadow-xs cursor-ew-resize select-none touch-none z-10"
                >
                  A
                </button>
                <button
                  type="button"
                  onPointerDown={(e) =>
                    beginHandleDrag(e, { kind: 'range-end', currentIdx: effectiveEndIdx })
                  }
                  title={language === 'en' ? 'Drag end handle B' : 'Ziel-Marker B verschieben'}
                  style={{ left: `${Math.max(2, Math.min(98, effectiveEndFrac * 100))}%` }}
                  className="absolute -top-1 -translate-x-1/2 h-5 min-w-[20px] px-1 rounded bg-rose-600 hover:bg-rose-700 text-[10px] font-mono font-bold text-white shadow-xs cursor-ew-resize select-none touch-none z-10"
                >
                  B
                </button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }
);

CutterElevationScrubber.displayName = 'CutterElevationScrubber';
