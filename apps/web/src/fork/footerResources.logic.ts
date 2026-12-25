import type { HostResourcesOverview } from "@t3tools/client-runtime/fork/hostResources/summary";
import { formatBytes } from "../lib/formatBytes";

export interface FooterResourceSummary {
  readonly cpuPercent: number;
  readonly rssBytes: number;
}

/** CPU is summed over cores, so 100 is one full core and the share can pass 100. */
export function formatCpuPercent(value: number): string {
  return `${Math.round(Number.isFinite(value) ? Math.max(0, value) : 0)}%`;
}

export function footerResourcesLabels(summary: FooterResourceSummary): {
  readonly full: string;
  readonly compact: string;
} {
  const memory = formatBytes(summary.rssBytes);
  return { full: `${formatCpuPercent(summary.cpuPercent)} · ${memory}`, compact: memory };
}

/**
 * Chip labels preferring host CPU, memory, and remaining disk capacity, with fallback to T3
 * process telemetry when host metrics have not loaded yet.
 */
export function footerHostResourcesLabels(
  host: Pick<HostResourcesOverview, "cpuPercent" | "memoryPercent" | "disk"> | null,
  processes: FooterResourceSummary | null,
  formatDiskFree: (free: string) => string = (free) => `${free} free`,
): {
  readonly full: string;
  readonly compact: string;
} {
  if (host !== null) {
    const cpu = host.cpuPercent === null ? null : `${Math.round(host.cpuPercent)}%`;
    const memory = `${Math.round(host.memoryPercent)}%`;
    const diskFreeRaw = host.disk === null ? null : formatBytes(host.disk.primary.freeBytes);
    const diskFreeLabel = diskFreeRaw === null ? null : formatDiskFree(diskFreeRaw);
    const fullParts = [cpu, memory, diskFreeLabel].filter((part): part is string => part !== null);
    const compact =
      cpu !== null && diskFreeRaw !== null
        ? `${cpu} · ${diskFreeRaw}`
        : (diskFreeRaw ?? (cpu !== null ? `${cpu} · ${memory}` : memory));
    return {
      full: fullParts.join(" · "),
      compact,
    };
  }
  if (processes !== null) {
    return footerResourcesLabels(processes);
  }
  return { full: "", compact: "" };
}
