// fork: localized labels and safety descriptions for workspace & runtime cache entries.
import type {
  ForkRuntimeCacheKind,
  ForkRuntimeCacheLockReason,
  ForkRuntimeCacheScope,
} from "@t3tools/contracts";

import type { useT } from "../../hooks/useT";

type Translate = ReturnType<typeof useT>;

export function cacheKindLabel(kind: ForkRuntimeCacheKind, t: Translate): string {
  switch (kind) {
    case "node-modules-cache":
      return t("node_modules cache");
    case "vite-cache":
      return t("Vite cache");
    case "turbo-cache":
      return t("Turborepo cache");
    case "next-cache":
      return t("Next.js cache");
    case "framework-build-cache":
      return t("Framework build cache");
    case "tsbuildinfo":
      return t("TypeScript build info");
    case "linter-cache":
      return t("Linter cache");
    case "test-artifacts":
      return t("Test & coverage artifacts");
    case "python-cache":
      return t("Python cache");
    case "rust-target":
      return t("Rust target build");
    case "gradle-build":
      return t("Gradle build output");
    case "swift-build":
      return t("Swift build output");
    case "zig-cache":
      return t("Zig build cache");
    case "cmake-build":
      return t("CMake build output");
    case "t3-rotated-logs":
      return t("Rotated logs & snapshots");
    case "t3-browser-artifacts":
      return t("Browser capture artifacts");
    case "t3-worktree-checkout-cache":
      return t("Worktree clone cache");
    case "t3-usage-cache":
      return t("Usage scan cache");
    case "t3-compile-cache":
      return t("Runtime compile cache");
    case "t3-server-browser-cache":
      return t("Preview browser disk cache");
    case "t3-aux-cache":
      return t("Auxiliary metadata cache");
    case "t3-provider-temp":
      return t("Stale provider temp files");
    case "t3-native-clients-cache":
      return t("Mobile native client cache");
    case "vite-plus-cache":
      return t("Vite+ global cache");
    case "pnpm-cache":
      return t("pnpm cache");
    case "npm-cache":
      return t("npm cache");
    case "yarn-cache":
      return t("Yarn cache");
    case "bun-cache":
      return t("Bun cache");
    case "uv-cache":
      return t("uv cache");
    case "pip-cache":
      return t("pip cache");
    case "go-build-cache":
      return t("Go build cache");
    case "gradle-global-cache":
      return t("Gradle global cache");
    case "electron-cache":
      return t("Electron download cache");
    case "playwright-cache":
      return t("Playwright browser cache");
    case "puppeteer-cache":
      return t("Puppeteer browser cache");
    case "xcode-derived-data":
      return t("Xcode DerivedData");
  }
}

export function cacheKindDescription(kind: ForkRuntimeCacheKind, t: Translate): string | null {
  switch (kind) {
    case "t3-rotated-logs":
      return t("Removes rotated history logs only; active log files are kept");
    case "t3-browser-artifacts":
      return t("Saved preview screenshots and captures older than 5 minutes");
    case "t3-worktree-checkout-cache":
      return t("APFS clone templates; automatically rebuilt on next worktree creation");
    case "t3-usage-cache":
      return t("Cached usage scan indexes; credentials and accounts are untouched");
    case "t3-compile-cache":
      return t("Node.js V8 bytecode compile cache; regenerated on next start");
    case "t3-server-browser-cache":
      return t("HTTP & GPU disk cache only; keeps browser login state and cookies");
    case "t3-aux-cache":
      return t("Cached PR metadata and app icons; keeps provider snapshots");
    case "t3-provider-temp":
      return t("Expired isolated temporary runtime folders");
    case "rust-target":
    case "gradle-build":
    case "swift-build":
    case "zig-cache":
    case "cmake-build":
      return t("Compiled build artifacts; next build will recompile from scratch");
    case "t3-native-clients-cache":
    case "electron-cache":
    case "playwright-cache":
    case "puppeteer-cache":
      return t("Downloaded binaries or build artifacts; re-downloading may take time");
    case "pnpm-cache":
    case "npm-cache":
    case "yarn-cache":
    case "bun-cache":
    case "uv-cache":
    case "pip-cache":
    case "go-build-cache":
    case "gradle-global-cache":
    case "vite-plus-cache":
    case "xcode-derived-data":
      return t("Global developer toolchain cache; rebuilt automatically when needed");
    default:
      return null;
  }
}

export function cacheScopeLabel(scope: ForkRuntimeCacheScope, t: Translate): string {
  switch (scope) {
    case "workspace":
      return t("Workspace");
    case "t3-runtime":
      return t("Runtime");
    case "toolchain":
      return t("Toolchain");
  }
}

export function cacheLockReasonLabel(
  reason: ForkRuntimeCacheLockReason | null,
  t: Translate,
): string {
  switch (reason) {
    case "active-workspace":
      return t("Workspace has an active thread or dev server");
    case "active-browser":
      return t("Automated browser is currently running");
    case "active-process":
      return t("Active runtime session in progress");
    case null:
      return t("In use, protected from cleanup");
  }
}
