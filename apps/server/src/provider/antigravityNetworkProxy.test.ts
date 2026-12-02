import { describe, expect, it } from "@effect/vitest";

import {
  antigravityAuthConfigIssue,
  buildAntigravityAcpSpawnInput,
} from "./antigravityAuthSupport.ts";
import { buildAntigravityIsolatedSpawnInput } from "./antigravityIsolatedEnvironment.ts";
import {
  antigravityNetworkProxyIssue,
  parseAntigravityNetworkProxy,
  withAntigravityNetworkProxy,
} from "./antigravityNetworkProxy.ts";

describe("Antigravity network proxy setting", () => {
  it("accepts HTTP and SOCKS proxy addresses, with credentials, and nothing else", () => {
    for (const value of [
      "http://127.0.0.1:7890",
      "https://proxy.example.com:8443",
      "socks5://127.0.0.1:1080",
      "socks5h://user:p%40ss@proxy.example.com:1080/",
    ]) {
      expect(parseAntigravityNetworkProxy(value)).toBeDefined();
      expect(antigravityNetworkProxyIssue(value)).toBeNull();
    }
    for (const value of [
      "127.0.0.1:7890",
      "ftp://proxy.example.com",
      "socks4://127.0.0.1:1080",
      "http://",
      "http://proxy.example.com/path",
      "http://proxy.example.com/?a=b",
      "not a url",
    ]) {
      expect(parseAntigravityNetworkProxy(value)).toBeUndefined();
      expect(antigravityNetworkProxyIssue(value)).toContain("network proxy");
    }
    // An empty setting is "no proxy", not a mistake.
    expect(antigravityNetworkProxyIssue("")).toBeNull();
    expect(antigravityNetworkProxyIssue("  ")).toBeNull();
    expect(antigravityNetworkProxyIssue(undefined)).toBeNull();
  });

  it("reports a bad proxy as a configuration issue for every sign-in method", () => {
    const auth = {
      apiKey: "key",
      gcpProject: "project",
      gcpLocation: "us-central1",
      networkProxy: "proxy.example.com:1080",
    } as const;
    for (const authMethod of [
      "oauth-personal",
      "oauth-business",
      "gemini-api-key",
      "agent-platform",
    ] as const) {
      expect(antigravityAuthConfigIssue({ ...auth, authMethod })).toContain("network proxy");
      expect(
        antigravityAuthConfigIssue({ ...auth, authMethod, networkProxy: "http://127.0.0.1:7890" }),
      ).toBeNull();
    }
  });
});

describe("Antigravity proxy environment", () => {
  it("leaves the environment byte for byte alone without a proxy", () => {
    const environment = {
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://machine.proxy:3128",
      no_proxy: "x",
    };
    expect(withAntigravityNetworkProxy(environment, undefined)).toBe(environment);
    expect(withAntigravityNetworkProxy(environment, "")).toBe(environment);
  });

  it("replaces the machine's proxy variables, of any case, and always exempts loopback", () => {
    const environment = {
      PATH: "/usr/bin",
      CUSTOM: "keep",
      HTTPS_PROXY: "http://machine.proxy:3128",
      http_proxy: "http://machine.proxy:3128",
      All_Proxy: "socks5://machine.proxy:1080",
      // `*` would let agy bypass the proxy that T3's own requests use.
      NO_PROXY: "internal.example.com, *, 10.0.0.0/8",
    };
    const result = withAntigravityNetworkProxy(environment, " socks5://127.0.0.1:1080 ");
    expect(result).toEqual({
      PATH: "/usr/bin",
      CUSTOM: "keep",
      HTTPS_PROXY: "socks5://127.0.0.1:1080",
      HTTP_PROXY: "socks5://127.0.0.1:1080",
      ALL_PROXY: "socks5://127.0.0.1:1080",
      NO_PROXY: "localhost,127.0.0.1,::1,internal.example.com,10.0.0.0/8",
      https_proxy: "socks5://127.0.0.1:1080",
      http_proxy: "socks5://127.0.0.1:1080",
      all_proxy: "socks5://127.0.0.1:1080",
      no_proxy: "localhost,127.0.0.1,::1,internal.example.com,10.0.0.0/8",
    });
    // The caller's own environment is not edited.
    expect(environment.HTTPS_PROXY).toBe("http://machine.proxy:3128");
  });

  it("reaches every agy launch through the spawn input, and never leaks a proxy into a direct one", () => {
    const profile = {
      platform: "linux",
      geminiHome: "/profile",
      acpDirectory: "/profile/antigravity-acp",
      tokenPath: "/profile/antigravity-acp/acp_token.json",
      tempDirectory: "/profile/antigravity-acp/tmp",
      browserCommand: "helper",
    } as const;
    const spawnFor = (networkProxy: string | undefined) =>
      buildAntigravityAcpSpawnInput({
        installation: { executablePath: "/usr/bin/agy" },
        profile,
        cwd: "/project",
        baseEnv: { PATH: "/usr/bin" },
        auth: {
          authMethod: "oauth-personal",
          apiKey: "",
          gcpProject: "",
          gcpLocation: "",
          ...(networkProxy === undefined ? {} : { networkProxy }),
        },
      }).env ?? {};
    expect(spawnFor("http://127.0.0.1:7890")).toMatchObject({
      HTTPS_PROXY: "http://127.0.0.1:7890/",
      NO_PROXY: "localhost,127.0.0.1,::1",
    });
    const direct = spawnFor(undefined);
    expect(Object.keys(direct).filter((key) => /proxy/i.test(key))).toEqual([]);
  });

  it("puts the proxy in the environment of the `/usage` read and its version check too", () => {
    const printEnv = (networkProxy: string | undefined, machine: NodeJS.ProcessEnv = {}) =>
      buildAntigravityIsolatedSpawnInput({
        executablePath: "/usr/bin/agy",
        home: "/private/home",
        profile: {
          platform: "linux",
          geminiHome: "/private/home/.gemini",
          acpDirectory: "/private/home/.gemini/antigravity-acp",
          tokenPath: "/private/home/.gemini/antigravity-acp/acp_token.json",
          tempDirectory: "/private/home/tmp",
          browserCommand: "helper",
        },
        baseEnv: { PATH: "/usr/bin", ...machine },
        auth: {
          authMethod: "oauth-personal",
          apiKey: "",
          gcpProject: "",
          gcpLocation: "",
          ...(networkProxy === undefined ? {} : { networkProxy }),
        },
      }).env ?? {};
    expect(printEnv("http://127.0.0.1:7890")).toMatchObject({
      HTTPS_PROXY: "http://127.0.0.1:7890/",
      HOME: "/private/home",
    });
    // The machine's own proxy stays when the instance has none.
    expect(printEnv(undefined, { HTTPS_PROXY: "http://machine:1" }).HTTPS_PROXY).toBe(
      "http://machine:1",
    );
    expect(Object.keys(printEnv(undefined)).filter((key) => /proxy/i.test(key))).toEqual([]);
  });
});
