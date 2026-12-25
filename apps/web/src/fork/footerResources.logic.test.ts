import { describe, expect, it } from "vite-plus/test";

import {
  footerHostResourcesLabels,
  footerResourcesLabels,
  formatCpuPercent,
} from "./footerResources.logic";

describe("footer resources", () => {
  it("has nothing to show before the first sample, then prints CPU and memory", () => {
    expect(footerHostResourcesLabels(null, null)).toEqual({ full: "", compact: "" });
    const summary = { cpuPercent: 12.6, rssBytes: 1_288_490_189 };
    expect(footerResourcesLabels(summary)).toEqual({ full: "13% · 1.20 GB", compact: "1.20 GB" });
    expect(formatCpuPercent(Number.NaN)).toBe("0%");
    expect(formatCpuPercent(-3)).toBe("0%");
  });

  it("prefers host CPU, memory, and free disk space for footer chip labels", () => {
    const GiB = 1024 ** 3;
    expect(
      footerHostResourcesLabels(
        {
          cpuPercent: 2.4,
          memoryPercent: 23.9,
          disk: {
            primary: {
              freeBytes: 139 * GiB,
              usedBytes: 38 * GiB,
              totalBytes: 177 * GiB,
              usedPercent: 21.5,
            },
            primarySource: "t3",
            disks: [],
            totalAllBytes: 177 * GiB,
            freeAllBytes: 139 * GiB,
            usedAllBytes: 38 * GiB,
            allUsedPercent: 21.5,
          },
        },
        { cpuPercent: 12, rssBytes: 1_200_000_000 },
        (free) => `剩 ${free}`,
      ),
    ).toEqual({
      full: "2% · 24% · 剩 139 GB",
      compact: "2% · 139 GB",
    });

    // Falls back to T3 process stats when host resources have not arrived yet.
    expect(footerHostResourcesLabels(null, { cpuPercent: 12.6, rssBytes: 1_288_490_189 })).toEqual({
      full: "13% · 1.20 GB",
      compact: "1.20 GB",
    });
  });
});
