import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ForwardCompatibleArray, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import {
  applyServerProviderDeltas,
  EnvironmentTheme,
  EnvironmentThemeFile,
  EnvironmentThemeFileInput,
  compactProviderModelCapabilities,
  expandProviderModelCapabilities,
  resolveEnvironmentMachineKind,
  ServerConfigProviderStatusDeltasPayload,
  ServerDirectEndpoint,
  ServerProvider,
  serverProviderDeltas,
  ServerProviders,
} from "./server.ts";
import { ServerSettings } from "./settings.ts";

const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);
const decodeServerProviders = Schema.decodeUnknownSync(ServerProviders);

const baseProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
};

describe("provider status deltas", () => {
  it("send a provider's lists only when they change and rebuild the full list", () => {
    const codex = decodeServerProvider({
      ...baseProviderSnapshot,
      models: [{ slug: "gpt", name: "GPT", isCustom: false, capabilities: null }],
      slashCommands: [{ name: "compact" }],
      skills: [{ name: "review", path: "/skills/review", enabled: true }],
    });
    const claude = decodeServerProvider({ ...baseProviderSnapshot, instanceId: "claudeAgent" });
    const previous = [codex];
    const next = [
      claude,
      { ...codex, checkedAt: "2026-04-10T00:05:00.000Z", skills: [], message: "Checked" },
    ];

    const deltas = serverProviderDeltas(previous, next);
    // Unchanged lists stay home; a provider the reader never saw travels whole.
    expect(deltas[0]).toEqual(claude);
    expect(deltas[1]).not.toHaveProperty("models");
    expect(deltas[1]).not.toHaveProperty("slashCommands");
    expect(deltas[1]).toMatchObject({ skills: [], message: "Checked" });

    const codec = Schema.toCodecJson(ServerConfigProviderStatusDeltasPayload);
    const wire = JSON.parse(JSON.stringify(Schema.encodeSync(codec)({ providers: deltas })));
    const received = Schema.decodeUnknownSync(codec)(wire).providers;
    // A decoding default would turn the absent slash commands into an empty list.
    expect(received[1]).not.toHaveProperty("slashCommands");
    expect(applyServerProviderDeltas(previous, received)).toEqual(next);
    // Without the provider the delta builds on, its lists are unknown.
    expect(applyServerProviderDeltas([], received)).toEqual([claude]);
  });
});

describe("server config forward compatibility", () => {
  it("drops providers this build cannot decode instead of failing the whole array", () => {
    const decodedBase = decodeServerProvider(baseProviderSnapshot);

    const parsed = decodeServerProviders([
      baseProviderSnapshot,
      { ...baseProviderSnapshot, instanceId: "future", status: "some-future-status" },
    ]);

    expect(parsed).toEqual([decodedBase]);
  });
});

// The element schema as released before `public` existed.
const decodeEndpointsBeforePublic = Schema.decodeUnknownSync(
  ForwardCompatibleArray(
    Schema.Struct({
      kind: Schema.Literals(["lan", "tailnet"]),
      httpBaseUrl: TrimmedNonEmptyString,
    }),
  ),
);
const decodeEndpoints = Schema.decodeUnknownSync(ForwardCompatibleArray(ServerDirectEndpoint));

describe("ServerDirectEndpoint forward compatibility", () => {
  const reported = [
    { kind: "lan", httpBaseUrl: "http://192.168.1.20:3873/" },
    { kind: "public", httpBaseUrl: "https://t3.example.com/" },
  ];

  it("lets a client from before the public kind keep the routes it knows", () => {
    expect(decodeEndpointsBeforePublic(reported)).toEqual([reported[0]]);
  });

  it("decodes public endpoints in this build", () => {
    expect(decodeEndpoints(reported)).toEqual(reported);
  });
});

describe("resolveEnvironmentMachineKind", () => {
  const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
  const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
  const descriptor = (platform: Record<string, unknown>) =>
    decodeDescriptor({
      environmentId: "env-1",
      label: "Box",
      platform: { os: "linux", arch: "x64", ...platform },
      serverVersion: "1.0.0",
      capabilities: {},
    });

  it("drops a machine kind this build does not know instead of failing the descriptor", () => {
    const parsed = descriptor({ machine: "toaster" });

    expect(parsed.platform.machine).toBeUndefined();
    expect(
      resolveEnvironmentMachineKind({ environment: parsed, settings: decodeSettings({}) }),
    ).toBe("server");
  });
});

describe("model capability profiles", () => {
  const effort = {
    id: "effort",
    label: "Effort",
    type: "select",
    options: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ],
  };
  const model = (slug: string, capabilities: unknown) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities,
  });
  const providers = decodeServerProviders([
    {
      ...baseProviderSnapshot,
      models: [
        model("a", { optionDescriptors: [effort] }),
        model("b", null),
        model("c", { optionDescriptors: [{ ...effort, id: "speed" }] }),
      ],
    },
    {
      ...baseProviderSnapshot,
      instanceId: "claudeAgent",
      models: [model("d", { optionDescriptors: [effort] })],
    },
  ]);

  it("send repeated option descriptors once and expand to the original models", () => {
    const compact = compactProviderModelCapabilities(providers);
    // Only the descriptors two models share move; the one-off stays inline.
    expect(Object.keys(compact.modelCapabilityProfiles ?? {})).toEqual(["p0"]);
    expect(compact.providers.flatMap((p) => p.models.map((m) => m.capabilities))).toEqual([
      { optionProfileId: "p0" },
      null,
      providers[0]!.models[2]!.capabilities,
      { optionProfileId: "p0" },
    ]);
    expect(
      expandProviderModelCapabilities(compact.providers, compact.modelCapabilityProfiles),
    ).toEqual(providers);

    // Nothing repeated leaves the list as an older client reads it.
    const single = providers.slice(0, 1);
    expect(compactProviderModelCapabilities(single)).toEqual({ providers: single });
  });

  it("expand a delta that carries only some providers' models", () => {
    const next = providers.map((provider) => ({ ...provider, message: "Checked" }));
    const deltas = serverProviderDeltas(providers, [
      { ...next[0]!, models: [...next[0]!.models, ...providers[1]!.models] },
      next[1]!,
    ]);
    expect(deltas[1]).not.toHaveProperty("models");
    const compact = compactProviderModelCapabilities(deltas);
    expect(compact.modelCapabilityProfiles).toEqual({
      p0: providers[1]!.models[0]!.capabilities!.optionDescriptors,
    });
    const rebuilt = applyServerProviderDeltas(
      providers,
      expandProviderModelCapabilities(compact.providers, compact.modelCapabilityProfiles),
    );
    expect(rebuilt[0]?.models.map((m) => m.capabilities?.optionDescriptors?.[0]?.id)).toEqual([
      "effort",
      undefined,
      "speed",
      "effort",
    ]);
    expect(rebuilt[1]).toEqual(next[1]);
  });
});

describe("environment theme look", () => {
  const encodeFile = Schema.encodeSync(EnvironmentThemeFile);
  const decodeFile = Schema.decodeUnknownSync(EnvironmentThemeFile);
  const decodeTheme = Schema.decodeUnknownSync(EnvironmentTheme);
  const look = {
    fontUi: '"PingFang SC", system-ui',
    fontCode: "Menlo, monospace",
    radius: 0,
    density: 90,
    shadow: 40,
    chatWidth: "wide",
    glass: 30,
  } as const;

  it("round-trips a look on a theme file and a published theme", () => {
    const file = {
      name: "Terminal",
      appearance: "dark",
      canvas: "#000000",
      accent: "#33ff66",
      look,
    };
    expect(decodeFile(encodeFile(decodeFile(file)))).toEqual(file);
    expect(decodeTheme({ id: "terminal", ...file, background: "abc" }).look).toEqual(look);
  });

  it("still reads a theme file written before looks existed", () => {
    const file = { name: "Old", appearance: "light", canvas: "#ffffff", accent: "#0066ff" };
    expect(decodeFile(file).look).toBeUndefined();
  });

  it("names a look setting it does not know when reading what a person or agent wrote", () => {
    const base = { name: "T", appearance: "dark", canvas: "#000000", accent: "#33ff66" };
    const decodeInput = Schema.decodeUnknownSync(EnvironmentThemeFileInput);
    expect(() => decodeInput({ ...base, look: { radius: 0, rounded: 4 } })).toThrow(/rounded/);
    expect(decodeInput({ ...base, look: { radius: 0 } }).look).toEqual({ radius: 0 });
    // A newer server's look still reads on a client that does not know the new setting.
    expect(decodeFile({ ...base, look: { radius: 0, rounded: 4 } }).look).toEqual({ radius: 0 });
  });

  it("rejects a look value outside its range", () => {
    const base = { name: "T", appearance: "dark", canvas: "#000000", accent: "#33ff66" };
    expect(() => decodeFile({ ...base, look: { radius: 99 } })).toThrow();
    expect(() => decodeFile({ ...base, look: { fontUi: "url(https://x)" } })).toThrow();
  });
});
