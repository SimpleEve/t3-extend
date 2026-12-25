// fork: shared host resource derivation, disk free summaries, trend formatting, and severity rules.
import type {
  HostDiskSnapshot,
  HostPressure,
  HostPressureLevel,
  HostResourceHistoryPoint,
  HostResourcesSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type HostMetricSeverity = "ok" | "warning" | "danger";

export interface HostDiskViewEntry {
  readonly mount: string;
  readonly displayName: string;
  readonly freeBytes: number;
  readonly usedBytes: number;
  readonly totalBytes: number;
  readonly usedPercent: number;
  readonly isT3Storage: boolean;
}

export interface HostDiskOverview {
  readonly primary: {
    readonly freeBytes: number;
    readonly usedBytes: number;
    readonly totalBytes: number;
    readonly usedPercent: number;
  };
  readonly primarySource: "t3" | "disks";
  readonly disks: readonly HostDiskViewEntry[];
  readonly totalAllBytes: number;
  readonly freeAllBytes: number;
  readonly usedAllBytes: number;
  readonly allUsedPercent: number;
}

export type HostUptimeParts =
  | { readonly kind: "daysHours"; readonly days: number; readonly hours: number }
  | { readonly kind: "hoursMinutes"; readonly hours: number; readonly minutes: number }
  | { readonly kind: "minutes"; readonly minutes: number };

export interface HostTrendSpan {
  readonly kind: "hours" | "minutes";
  readonly value: number;
}

export interface HostResourcesOverview {
  readonly sampledAt: number;
  readonly cpuPercent: number | null;
  readonly cpuCount: number;
  readonly cpuTone: HostMetricSeverity;
  readonly memoryPercent: number;
  readonly memoryUsedBytes: number;
  readonly memoryAvailableBytes: number;
  readonly memoryTotalBytes: number;
  readonly memoryTone: HostMetricSeverity;
  readonly disk: HostDiskOverview | null;
  readonly diskTone: HostMetricSeverity;
  readonly worstTone: HostMetricSeverity;
  readonly loadAverageText: string | null;
  readonly uptime: HostUptimeParts | null;
  readonly networkRxBytesPerSecond: number | null;
  readonly networkTxBytesPerSecond: number | null;
  readonly hasSystemStats: boolean;
  readonly history: readonly HostResourceHistoryPoint[];
}

const SEVERITY_RANK: Record<HostMetricSeverity, number> = {
  ok: 0,
  warning: 1,
  danger: 2,
};

const WINDOWS_DRIVE_ROOT = /^([A-Za-z]):\\?$/;

function roundTenths(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

function percentUsedExact(used: number, total: number): number {
  return total > 0 ? roundTenths((used / total) * 100) : 0;
}

function formatHostDiskName(disk: Pick<HostDiskSnapshot, "mount" | "label">): string {
  const driveMatch = WINDOWS_DRIVE_ROOT.exec(disk.mount);
  if (driveMatch) {
    const drive = `${driveMatch[1]!.toUpperCase()}:`;
    return disk.label ? `${disk.label} (${drive})` : drive;
  }
  return disk.label ?? disk.mount;
}

export function deriveHostMetricSeverity(
  percent: number | null,
  pressure: HostPressureLevel | undefined,
): HostMetricSeverity {
  if (pressure === "severe") return "danger";
  if (pressure === "elevated") return "warning";
  if (percent !== null && Number.isFinite(percent)) {
    if (percent >= 92) return "danger";
    if (percent >= 80) return "warning";
  }
  return "ok";
}

function maxSeverity(...tones: readonly HostMetricSeverity[]): HostMetricSeverity {
  return tones.reduce<HostMetricSeverity>(
    (worst, tone) => (SEVERITY_RANK[tone] > SEVERITY_RANK[worst] ? tone : worst),
    "ok",
  );
}

export function formatLoadAverage(
  load: readonly [number, number, number] | null | undefined,
): string | null {
  if (load === null || load === undefined || load.length < 3) return null;
  if (load.some((value) => !Number.isFinite(value) || value < 0)) return null;
  return `${load[0].toFixed(2)}/${load[1].toFixed(2)}/${load[2].toFixed(2)}`;
}

export function formatUptimeParts(
  uptimeSeconds: number | null | undefined,
): HostUptimeParts | null {
  if (uptimeSeconds === null || uptimeSeconds === undefined || !Number.isFinite(uptimeSeconds)) {
    return null;
  }
  const totalSeconds = Math.max(0, Math.floor(uptimeSeconds));
  const totalMinutes = Math.floor(totalSeconds / 60);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) return { kind: "daysHours", days, hours };
  if (hours >= 1) return { kind: "hoursMinutes", hours, minutes };
  return { kind: "minutes", minutes };
}

function summarizeHostDisks(
  snapshot: Pick<HostResourcesSnapshot, "diskFreeBytes" | "diskTotalBytes" | "disks">,
): HostDiskOverview | null {
  const disks: HostDiskViewEntry[] = [];
  let totalAllBytes = 0;
  let freeAllBytes = 0;

  for (const entry of snapshot.disks ?? []) {
    if (entry.totalBytes <= 0) continue;
    const freeBytes = Math.min(entry.totalBytes, Math.max(0, entry.freeBytes));
    const usedBytes = entry.totalBytes - freeBytes;
    totalAllBytes += entry.totalBytes;
    freeAllBytes += freeBytes;
    disks.push({
      mount: entry.mount,
      displayName: formatHostDiskName(entry),
      freeBytes,
      usedBytes,
      totalBytes: entry.totalBytes,
      usedPercent: percentUsedExact(usedBytes, entry.totalBytes),
      isT3Storage: entry.isT3Storage === true,
    });
  }

  const usedAllBytes = Math.max(0, totalAllBytes - freeAllBytes);
  const allUsedPercent = percentUsedExact(usedAllBytes, totalAllBytes);
  const diskFree = snapshot.diskFreeBytes ?? null;
  const diskTotal = snapshot.diskTotalBytes ?? null;

  if (diskFree !== null && diskTotal !== null && diskTotal > 0) {
    const primaryFree = Math.min(diskTotal, Math.max(0, diskFree));
    const primaryUsed = diskTotal - primaryFree;
    return {
      primary: {
        freeBytes: primaryFree,
        usedBytes: primaryUsed,
        totalBytes: diskTotal,
        usedPercent: percentUsedExact(primaryUsed, diskTotal),
      },
      primarySource: "t3",
      disks,
      totalAllBytes,
      freeAllBytes,
      usedAllBytes,
      allUsedPercent,
    };
  }

  if (disks.length > 0 && totalAllBytes > 0) {
    return {
      primary: {
        freeBytes: freeAllBytes,
        usedBytes: usedAllBytes,
        totalBytes: totalAllBytes,
        usedPercent: allUsedPercent,
      },
      primarySource: "disks",
      disks,
      totalAllBytes,
      freeAllBytes,
      usedAllBytes,
      allUsedPercent,
    };
  }

  return null;
}

export function hostTrendWindow(history: readonly HostResourceHistoryPoint[], hours: number) {
  const latest = history.at(-1);
  if (!latest) return [];
  const start = latest.sampledAt - hours * 3_600_000;
  return history.filter((point) => point.sampledAt >= start);
}

export function formatTrendWindowSpan(
  history: readonly HostResourceHistoryPoint[],
): HostTrendSpan | null {
  if (history.length < 2) return null;
  const spanMs = Math.max(0, history[history.length - 1]!.sampledAt - history[0]!.sampledAt);
  if (spanMs >= 90 * 60_000) {
    return { kind: "hours", value: Math.min(24, Math.max(1, Math.round(spanMs / (60 * 60_000)))) };
  }
  return { kind: "minutes", value: Math.max(1, Math.round(spanMs / 60_000)) };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * True when the first and last timestamps fall on different local calendar dates.
 */
export function trendSpansMultipleDays(firstTimestampMs: number, lastTimestampMs: number): boolean {
  const localZone = DateTime.zoneMakeLocal();
  const firstDate = DateTime.formatIsoDate(
    DateTime.setZone(DateTime.makeUnsafe(firstTimestampMs), localZone),
  );
  const lastDate = DateTime.formatIsoDate(
    DateTime.setZone(DateTime.makeUnsafe(lastTimestampMs), localZone),
  );
  return firstDate !== lastDate;
}

/**
 * Formats an x-axis tick timestamp for the host trend chart: `MM/DD` when the series spans across
 * midnight and the tick lands on a new day near midnight, otherwise `HH:mm`.
 */
export function formatTrendTickLabel(
  timestampMs: number,
  spansMultipleDays: boolean,
  includeSeconds = false,
): string {
  const parts = DateTime.toParts(
    DateTime.setZone(DateTime.makeUnsafe(timestampMs), DateTime.zoneMakeLocal()),
  );
  if (spansMultipleDays && parts.hour === 0 && parts.minute < 30) {
    return `${pad2(parts.month)}/${pad2(parts.day)}`;
  }
  const time = `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  return includeSeconds ? `${time}:${pad2(parts.second)}` : time;
}

export function formatGaugePercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const clamped = Math.max(0, Math.min(100, value));
  if (clamped >= 99.95) return "100%";
  return `${clamped.toFixed(1)}%`;
}

export function summarizeHostResourcesOverview(
  snapshot: HostResourcesSnapshot,
  pressure?: HostPressure,
): HostResourcesOverview {
  const cpuPercent =
    snapshot.cpuUtilization === null ? null : roundTenths(snapshot.cpuUtilization * 100);
  const memoryUsedBytes = Math.max(0, snapshot.totalMemoryBytes - snapshot.availableMemoryBytes);
  const memoryPercent = percentUsedExact(memoryUsedBytes, snapshot.totalMemoryBytes);
  const disk = summarizeHostDisks(snapshot);

  const cpuTone = deriveHostMetricSeverity(cpuPercent, pressure?.cpu);
  const memoryTone = deriveHostMetricSeverity(memoryPercent, pressure?.memory);
  const diskTone = deriveHostMetricSeverity(disk?.primary.usedPercent ?? null, pressure?.disk);
  const ioTone = deriveHostMetricSeverity(null, pressure?.io);

  const loadAverageText = formatLoadAverage(snapshot.loadAverage);
  const uptime = formatUptimeParts(snapshot.uptimeSeconds);
  const networkRxBytesPerSecond = snapshot.networkRxBytesPerSecond ?? null;
  const networkTxBytesPerSecond = snapshot.networkTxBytesPerSecond ?? null;
  const hasSystemStats =
    networkRxBytesPerSecond !== null ||
    networkTxBytesPerSecond !== null ||
    loadAverageText !== null ||
    uptime !== null;

  return {
    sampledAt: snapshot.sampledAt,
    cpuPercent,
    cpuCount: snapshot.cpuCount,
    cpuTone,
    memoryPercent,
    memoryUsedBytes,
    memoryAvailableBytes: snapshot.availableMemoryBytes,
    memoryTotalBytes: snapshot.totalMemoryBytes,
    memoryTone,
    disk,
    diskTone,
    worstTone: maxSeverity(cpuTone, memoryTone, diskTone, ioTone),
    loadAverageText,
    uptime,
    networkRxBytesPerSecond,
    networkTxBytesPerSecond,
    hasSystemStats,
    history: snapshot.history ?? [],
  };
}
