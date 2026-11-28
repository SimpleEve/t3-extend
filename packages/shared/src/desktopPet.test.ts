import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_PET_SETTINGS,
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
      normalizePetSettings({ enabled: "yes", scale: 3, mode: "tiny", petId: "Bad Id" }),
    ).toEqual(DEFAULT_PET_SETTINGS);
    expect(normalizePetSettings({ enabled: true, scale: "big" })).toEqual({
      ...DEFAULT_PET_SETTINGS,
      enabled: true,
    });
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
