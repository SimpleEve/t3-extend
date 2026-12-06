import type { HostPowerSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { resolveNativeSampleIntervalMs } from "./NativeTelemetryClient.ts";

const basePower: HostPowerSnapshot = {
  source: "electron-main",
  idle: "false",
  idleSeconds: 0,
  locked: "false",
  suspended: false,
  onBattery: "false",
  lowPowerMode: "false",
  thermalState: "nominal",
  stale: false,
  updatedAt: DateTime.makeUnsafe("2026-06-17T12:00:00.000Z"),
};

describe("resolveNativeSampleIntervalMs", () => {
  const onBattery = { ...basePower, onBattery: "true" as const };
  const locked = { ...basePower, locked: "true" as const };

  // [power, live, background, expected ms]
  const cases: ReadonlyArray<readonly [HostPowerSnapshot, number, number, number]> = [
    [basePower, 0, 0, 0],
    [basePower, 1, 0, 1_000],
    [onBattery, 1, 0, 5_000],
    [locked, 1, 0, 15_000],
    // Only background subscribers: a slow timer, slower on battery and when the machine is idle.
    [basePower, 0, 1, 15_000],
    [onBattery, 0, 1, 30_000],
    [locked, 0, 1, 60_000],
    [{ ...basePower, lowPowerMode: "true" }, 0, 2, 60_000],
    // A live subscriber alongside a background one keeps the live rate.
    [basePower, 1, 1, 1_000],
    [onBattery, 2, 1, 5_000],
  ];

  it.each(cases)("power %#: live %j, background %j", (power, live, background, expected) => {
    expect(resolveNativeSampleIntervalMs(power, live, background)).toBe(expected);
  });
});
