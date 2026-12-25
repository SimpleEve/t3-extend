// fork: dual-line SVG sparkline chart for host CPU% and Memory% rolling history.
import {
  formatGaugePercent,
  formatTrendTickLabel,
  hostTrendWindow,
  trendSpansMultipleDays,
} from "@t3tools/client-runtime/fork/hostResources/summary";
import type { HostResourceHistoryPoint } from "@t3tools/contracts";
import { useId, useState, type PointerEvent } from "react";

import { useT } from "../hooks/useT";

const WIDTH = 340;
const HEIGHT = 112;
const X_LEFT = 34;
const X_RIGHT = 335;
const Y_TOP = 7;
const Y_BOTTOM = 90;
const PLOT_WIDTH = X_RIGHT - X_LEFT;
const PLOT_HEIGHT = Y_BOTTOM - Y_TOP;

function yForPercent(percent: number): number {
  const clamped = Math.max(0, Math.min(100, percent));
  return Y_BOTTOM - (clamped / 100) * PLOT_HEIGHT;
}

export function HostResourceTrendChart({
  history: samples,
  hours,
}: {
  readonly history: readonly HostResourceHistoryPoint[];
  readonly hours: number;
}) {
  const t = useT();
  const gradientId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const history = hostTrendWindow(samples, hours);
  if (history.length < 2)
    return (
      <div className="py-5 text-center text-2xs text-muted-foreground">
        {history.length === 0 ? t("Trend data unavailable") : t("Collecting trend data…")}
      </div>
    );
  const firstAt = history[0]!.sampledAt;
  const lastAt = history[history.length - 1]!.sampledAt;
  const spansMultipleDays = trendSpansMultipleDays(firstAt, lastAt);
  const showSeconds = lastAt - firstAt < 3 * 60_000;

  const xForIndex = (index: number) =>
    firstAt === lastAt
      ? (X_LEFT + X_RIGHT) / 2
      : X_LEFT + ((history[index]!.sampledAt - firstAt) / (lastAt - firstAt)) * PLOT_WIDTH;
  const points = (metric: "cpuPercent" | "memoryPercent") =>
    history
      .flatMap((point, index) => {
        const value = point[metric];
        return value === null
          ? []
          : [`${xForIndex(index).toFixed(1)},${yForPercent(value).toFixed(1)}`];
      })
      .join(" ");
  const cpuPolyline = points("cpuPercent");
  const memoryPolyline = points("memoryPercent");
  const cpuArea =
    cpuPolyline && history[0]!.cpuPercent !== null && history.at(-1)!.cpuPercent !== null
      ? `M ${X_LEFT} ${Y_BOTTOM} L ${cpuPolyline} L ${X_RIGHT} ${Y_BOTTOM} Z`
      : null;
  const middle = Math.floor(history.length / 2);
  const tickIndices =
    history.length > 2 && Math.abs(xForIndex(middle) - WIDTH / 2) < PLOT_WIDTH / 4
      ? [0, middle, history.length - 1]
      : [0, history.length - 1];
  const safeHoverIndex = Math.min(hoverIndex ?? history.length - 1, history.length - 1);
  const hoveredPoint = history[safeHoverIndex]!;
  const time = formatTrendTickLabel(hoveredPoint.sampledAt, false, showSeconds);
  const handleMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const next = history.reduce(
      (best, _, i) => (Math.abs(xForIndex(i) - x) < Math.abs(xForIndex(best) - x) ? i : best),
      0,
    );
    setHoverIndex(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs tabular-nums">
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-3 rounded-full bg-primary" aria-hidden />
          {t("CPU")} {formatGaugePercent(hoveredPoint.cpuPercent)}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-3 rounded-full bg-success" aria-hidden />
          {t("Memory")} {formatGaugePercent(hoveredPoint.memoryPercent)}
        </span>
        <span className="ms-auto text-muted-foreground">{time}</span>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="w-full touch-pan-y cursor-crosshair select-none overflow-visible rounded-sm p-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onPointerMove={handleMove}
        onPointerDown={handleMove}
        onPointerLeave={() => setHoverIndex(null)}
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={history.length - 1}
        aria-valuenow={safeHoverIndex}
        aria-valuetext={`${time} · ${t("CPU")} ${formatGaugePercent(hoveredPoint.cpuPercent)} · ${t("Memory")} ${formatGaugePercent(hoveredPoint.memoryPercent)}`}
        onBlur={() => setHoverIndex(null)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowDown")
            setHoverIndex(Math.max(0, safeHoverIndex - 1));
          else if (event.key === "ArrowRight" || event.key === "ArrowUp")
            setHoverIndex(Math.min(history.length - 1, safeHoverIndex + 1));
          else if (event.key === "Home") setHoverIndex(0);
          else if (event.key === "End") setHoverIndex(history.length - 1);
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
        aria-label={t("CPU and memory trend")}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.14" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[100, 50, 0].map((level) => {
          const y = yForPercent(level);
          return (
            <g key={level}>
              <line
                x1={X_LEFT}
                y1={y}
                x2={X_RIGHT}
                y2={y}
                stroke="currentColor"
                strokeWidth="0.75"
                strokeDasharray="2 3"
                className="text-foreground/14"
              />
              <text
                x={X_LEFT - 4}
                y={y + 2.5}
                textAnchor="end"
                className="fill-muted-foreground/75 text-3xs tabular-nums"
              >
                {level}%
              </text>
            </g>
          );
        })}

        {cpuArea !== null ? <path d={cpuArea} fill={`url(#${gradientId})`} /> : null}

        {memoryPolyline ? (
          <polyline
            fill="none"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="stroke-success"
            points={memoryPolyline}
          />
        ) : null}
        {cpuPolyline ? (
          <polyline
            fill="none"
            stroke="var(--primary)"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={cpuPolyline}
          />
        ) : null}
        <g>
          <line
            x1={xForIndex(safeHoverIndex)}
            y1={Y_TOP}
            x2={xForIndex(safeHoverIndex)}
            y2={Y_BOTTOM}
            stroke="currentColor"
            strokeWidth="0.75"
            strokeDasharray="2 2"
            className="text-foreground/30"
          />
          <circle
            cx={xForIndex(safeHoverIndex)}
            cy={yForPercent(hoveredPoint.memoryPercent)}
            r="2.4"
            stroke="var(--popover)"
            strokeWidth="1.1"
            className="fill-success"
          />
          {hoveredPoint.cpuPercent !== null ? (
            <circle
              cx={xForIndex(safeHoverIndex)}
              cy={yForPercent(hoveredPoint.cpuPercent)}
              r="2.4"
              fill="var(--primary)"
              stroke="var(--popover)"
              strokeWidth="1.1"
            />
          ) : null}
        </g>

        {tickIndices.map((index, position) => {
          const x = xForIndex(index);
          const anchor =
            position === 0 ? "start" : position === tickIndices.length - 1 ? "end" : "middle";
          return (
            <text
              key={index}
              x={x}
              y={HEIGHT - 2}
              textAnchor={anchor}
              className="fill-muted-foreground/80 text-3xs tabular-nums"
            >
              {formatTrendTickLabel(history[index]!.sampledAt, spansMultipleDays, showSeconds)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
