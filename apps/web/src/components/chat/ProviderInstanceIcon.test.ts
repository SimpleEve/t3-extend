import { describe, expect, it } from "vite-plus/test";

import { providerInstanceInitials } from "@t3tools/client-runtime/state/provider-instance-display";

import { resolveBadgeInitials } from "../../fork/hanBadgeInitial"; // fork: Han initial

describe("resolveBadgeInitials", () => {
  const badge = (label: string) => resolveBadgeInitials(providerInstanceInitials(label));

  it("shows one Han grapheme and leaves every other name on upstream's initials", () => {
    expect(badge("工作账号")).toEqual({ text: "工", han: true });
    expect(badge("Work")).toEqual({ text: "WO", han: false });
    expect(badge("A中")).toEqual({ text: "A中", han: false });
    expect(badge("𠮷野家")).toEqual({ text: "𠮷", han: true });
    expect(badge("〆切")).toEqual({ text: "〆", han: true });
    expect(badge("々木")).toEqual({ text: "々", han: true });
    expect(badge("葛\u{E0100}野")).toEqual({ text: "葛\u{E0100}", han: true });
  });
});
