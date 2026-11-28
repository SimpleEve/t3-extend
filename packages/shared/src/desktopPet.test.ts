import { describe, expect, it } from "vite-plus/test";

import {
  clampPetScale,
  DEFAULT_PET_SETTINGS,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  normalizePetSettings,
  parsePetOpenThreadAction,
  petOpenThreadAction,
} from "./desktopPet.ts";

describe("normalizePetSettings", () => {
  it("is off by default, with the quiet options chosen", () => {
    expect(normalizePetSettings(undefined)).toEqual(DEFAULT_PET_SETTINGS);
    expect(normalizePetSettings({})).toEqual(DEFAULT_PET_SETTINGS);
    expect(DEFAULT_PET_SETTINGS).toMatchObject({
      enabled: false,
      wander: false,
      sound: false,
      hideOnFullscreen: true,
      openAppOnClick: true,
      introDismissed: false,
      projectFilter: [],
    });
  });

  it("reads the click switch on its own", () => {
    expect(normalizePetSettings({ openAppOnClick: false }).openAppOnClick).toBe(false);
    expect(normalizePetSettings({ openAppOnClick: "no" }).openAppOnClick).toBe(true);
  });

  it("keeps good values and drops each bad one on its own", () => {
    expect(
      normalizePetSettings({
        enabled: true,
        petId: "lion-guardian",
        mode: "orb",
        scale: 1.5,
        wander: true,
        hideOnFullscreen: false,
        sound: true,
        introDismissed: true,
        projectFilter: ["a:b", "a:b", "c:d"],
      }),
    ).toEqual({
      enabled: true,
      petId: "lion-guardian",
      mode: "orb",
      scale: 1.5,
      wander: true,
      hideOnFullscreen: false,
      openAppOnClick: true,
      sound: true,
      introDismissed: true,
      projectFilter: ["a:b", "c:d"],
    });
    expect(
      normalizePetSettings({ enabled: "yes", scale: "big", mode: "tiny", petId: "Bad Id" }),
    ).toEqual(DEFAULT_PET_SETTINGS);
    expect(normalizePetSettings({ enabled: true, scale: "big" })).toEqual({
      ...DEFAULT_PET_SETTINGS,
      enabled: true,
    });
  });

  it("keeps every size an earlier build could save, and any size in between", () => {
    for (const saved of [0.5, 0.75, 1, 1.5]) {
      expect(normalizePetSettings({ scale: saved }).scale).toBe(saved);
    }
    expect(normalizePetSettings({ scale: 1.2344 }).scale).toBe(1.234);
    expect(DEFAULT_PET_SETTINGS.scale).toBe(1);
  });

  it("pulls a size outside the range back to its edge and ignores one that is no number", () => {
    expect(normalizePetSettings({ scale: 3 }).scale).toBe(PET_SCALE_MAX);
    expect(normalizePetSettings({ scale: 0.01 }).scale).toBe(PET_SCALE_MIN);
    expect(normalizePetSettings({ scale: -2 }).scale).toBe(PET_SCALE_MIN);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, null, "1.5", undefined]) {
      expect(normalizePetSettings({ scale: bad }).scale).toBe(DEFAULT_PET_SETTINGS.scale);
    }
  });

  it("filters out junk project keys and caps the list", () => {
    const many = Array.from({ length: 800 }, (_, index) => `env:${index}`);
    const result = normalizePetSettings({ projectFilter: ["", 3, null, ...many, "x".repeat(400)] });
    expect(result.projectFilter).toHaveLength(500);
    expect(result.projectFilter.every((entry) => entry.length > 0 && entry.length <= 300)).toBe(
      true,
    );
    expect(normalizePetSettings({ projectFilter: "all" }).projectFilter).toEqual([]);
  });
});

describe("pet menu actions", () => {
  it("round-trips an open-thread target, even with awkward ids", () => {
    const target = { environmentId: "env:with/odd chars", threadId: "t-1" };
    const action = petOpenThreadAction(target);
    expect(action.startsWith("pet.open-thread:")).toBe(true);
    expect(parsePetOpenThreadAction(action)).toEqual(target);
  });

  it("rejects anything that is not a well-formed target", () => {
    expect(parsePetOpenThreadAction("open-settings")).toBeNull();
    expect(parsePetOpenThreadAction("pet.open-thread:%7Bnope")).toBeNull();
    expect(parsePetOpenThreadAction("pet.open-thread:null")).toBeNull();
    expect(
      parsePetOpenThreadAction(`pet.open-thread:${encodeURIComponent('{"environmentId":"e"}')}`),
    ).toBeNull();
    expect(
      parsePetOpenThreadAction(
        `pet.open-thread:${encodeURIComponent('{"environmentId":1,"threadId":"t"}')}`,
      ),
    ).toBeNull();
  });
});

describe("clampPetScale", () => {
  it("stays inside the range and rounds to three decimals", () => {
    expect(clampPetScale(1)).toBe(1);
    expect(clampPetScale(0.123)).toBe(PET_SCALE_MIN);
    expect(clampPetScale(9)).toBe(PET_SCALE_MAX);
    expect(clampPetScale(1.0004)).toBe(1);
    expect(clampPetScale(1.0026)).toBe(1.003);
  });
});
