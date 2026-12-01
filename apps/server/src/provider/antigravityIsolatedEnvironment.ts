import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";

import {
  buildAntigravityAcpSpawnInput,
  type AntigravityAuthConfig,
  type AntigravityProfile,
} from "./antigravityAuthSupport.ts";

// fork: the environment of an agy that T3 starts only to learn about it, the `/usage` read and the
// version handshake before one. Unlike a session, it starts from nothing: an allow list, a private
// HOME, and the instance's proxy. A variable the server happens to hold, `XDG_CONFIG_HOME` above
// all, could otherwise point agy back at the user's own files.

/** What an agy still needs from the server, matched without regard to case (Windows). */
const INHERITED_VARIABLES: ReadonlySet<string> = new Set([
  // Finds the shell and runtimes a wrapper script names.
  "PATH",
  "PATHEXT",
  // Language and clock of what agy prints.
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  // The machine's own proxy; an instance proxy replaces these.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  // Certificates of a proxy that inspects TLS, or of a distribution that keeps them elsewhere.
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NIX_SSL_CERT_FILE",
  // Without these Windows cannot load its network stack or start a program.
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
]);

function antigravityIsolatedBaseEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => INHERITED_VARIABLES.has(key.toUpperCase())),
  );
}

/**
 * The environment T3 gives every agy (auth, browser suppression, no self-update, temp directory,
 * proxy), built on the allow list above, with `home` as the only home agy can see.
 */
export function buildAntigravityIsolatedSpawnInput(input: {
  readonly executablePath: string;
  readonly home: string;
  readonly profile: AntigravityProfile;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly auth: AntigravityAuthConfig;
  readonly runtimeTempDirectory?: string;
}): AcpSessionRuntime.AcpSpawnInput {
  const spawn = buildAntigravityAcpSpawnInput({
    installation: { executablePath: input.executablePath },
    profile: input.profile,
    cwd: input.home,
    baseEnv: antigravityIsolatedBaseEnvironment(input.baseEnv),
    auth: input.auth,
    ...(input.runtimeTempDirectory === undefined
      ? {}
      : { runtimeTempDirectory: input.runtimeTempDirectory }),
  });
  return {
    ...spawn,
    env: {
      ...spawn.env,
      HOME: input.home,
      USERPROFILE: input.home,
      ...(input.profile.platform === "win32"
        ? {
            APPDATA: `${input.home}\\AppData\\Roaming`,
            LOCALAPPDATA: `${input.home}\\AppData\\Local`,
          }
        : {}),
    },
  };
}

/** `agy --output-format json -p /usage`; `-p` takes the prompt that follows it, so it goes last. */
export const ANTIGRAVITY_USAGE_ARGS = ["--output-format", "json", "-p", "/usage"] as const;
