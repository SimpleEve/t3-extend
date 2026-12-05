import type {
  AntigravityAuthNoticeCode,
  AntigravityInstallNoticeCode,
  AntigravityProviderNoticeCode,
  AntigravitySetupNoticeCode,
  AntigravityTurnNoticeCode,
  LocalizedNotice,
} from "@t3tools/contracts";
import { ProviderSetupError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProviderAuthController } from "./ProviderAuthService.ts";
import { FORK } from "@t3tools/shared/forkIdentity";
import { antigravityQuotaGroupName } from "@t3tools/shared/fork/antigravityQuotaGroups";

// fork: the English of every Antigravity sentence a client can show in its own language. The server
// sends this as `message` and the code beside it as `i18n`; the clients' wording is in
// `packages/shared/src/fork/antigravityNoticeCopy.ts`, and a test keeps the two in step.

export type NoticeParams = Readonly<Record<string, string>>;

/** The names of the quota groups in params are group ids; the English names the group in full. */
const quota = (params: NoticeParams) =>
  params.group === "gemini" || params.group === "3p"
    ? `${antigravityQuotaGroupName(params.group)} `
    : "";

const account = (email: string | undefined) => email ?? "another account";

function resetLabel(epochMillis: number): string {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(epochMillis);
}

const reset = (params: NoticeParams) => resetLabel(Date.parse(params.resetAt ?? ""));

const TURN_ENGLISH = {
  accountSwitched: (p) =>
    `${account(p.from)} used its Antigravity ${quota(p)}quota (resets ${reset(p)}). Switched to ${account(p.to)} and continued this turn.`,
  accountAlreadySwitched: (p) =>
    `This Antigravity instance had already switched to ${account(p.to)} after a usage limit. Continued this turn on it.`,
  allAccountsExhausted: (p) =>
    `Every saved Antigravity account has used its ${quota(p)}quota. The first one resets ${reset(p)}.`,
} as const satisfies Record<AntigravityTurnNoticeCode, (params: NoticeParams) => string>;

const AUTH_ENGLISH = {
  authBusyElsewhere: () => "Sign-in is in progress in another client.",
  authProcessBusy: () =>
    "Antigravity sign-in or sign-out is in progress. Try again after it finishes.",
  authStarting: () => "Starting Google sign-in.",
  authCheckingCredentials: () => "Checking credentials.",
  authChecking: () => "Checking Antigravity access and models.",
  authOpenLinkRemote: () =>
    "Open the Google sign-in link. If you are remote, paste the redirect URL here.",
  authOpenLinkCode: () =>
    "Open the Google sign-in link, then paste the code from the Antigravity page here.",
  authWaiting: () => "Waiting for Google to finish sign-in.",
  authNotStarted: () =>
    "Antigravity has not started after 90 seconds. Its runtime may be stuck starting on this machine.",
  authNotResponding: () => "Antigravity did not respond. Its runtime may not run on this machine.",
  authNoResponse: () =>
    "Antigravity has not reached Google after 30 seconds. Check this machine's network connection. Broken IPv6 is a common cause.",
  authUnreachable: () =>
    "Antigravity could not reach Google. Check this machine's network connection, then start sign-in again.",
  authMultipleRequests: () => "Antigravity started more than one Google sign-in request.",
  authPrepareFailed: () => "Could not prepare Antigravity sign-in.",
  authStartFailed: () => "Could not start Antigravity sign-in.",
  authInvalidLink: () => "Antigravity returned an invalid Google sign-in link.",
  authStoppedUnexpectedly: () => "Antigravity sign-in stopped unexpectedly.",
  authCouldNotFinish: () => "Antigravity could not finish Google sign-in. Start sign-in again.",
  authNoSignInLeft: () => "Antigravity did not leave a sign-in. Start sign-in again.",
  authAccountAdded: () => "Account added.",
  authSignedIn: () => "Signed in with Google.",
  authConnected: () => "Connected to Antigravity.",
  authCancelled: () => "Google sign-in was cancelled.",
  authCancelledBySignOut: () => "Google sign-in was cancelled by sign-out.",
  authForwardingFailed: () => "Could not deliver the sign-in response. Start sign-in again.",
  authExpired: () => "Google sign-in expired. Start sign-in again.",
  authExited: () => "Antigravity exited unexpectedly. Start sign-in again.",
  authExitedSignal: (p) =>
    `Antigravity exited unexpectedly after signal ${p.signal ?? ""}. Start sign-in again.`,
  authExitedCode: (p) =>
    `Antigravity exited unexpectedly with code ${p.code ?? ""}. Start sign-in again.`,
  authSubscriptionRequired: () =>
    "Google requires an eligible Antigravity subscription for this account.",
  authNotApproved: () => "Google sign-in was not approved. Start sign-in again.",
  authSessionInitFailed: () =>
    "Antigravity authenticated, but could not initialize a session or load models.",
  authCredentialsRejected: () =>
    "Antigravity rejected the configured credentials. Check the provider settings.",
  authSignInFailed: () => "Google sign-in failed. Start sign-in again.",
  authCouldNotAuthenticate: () =>
    "Antigravity could not authenticate with the configured credentials.",
  authSignedOut: () => "Signed out of Google.",
  authSignOutFailed: () => "Antigravity sign-out failed. Try again.",
} as const satisfies Record<AntigravityAuthNoticeCode, (params: NoticeParams) => string>;

const PROVIDER_ENGLISH = {
  providerChecking: () => "Checking Antigravity availability.",
  providerDisabled: () => `Antigravity is disabled in ${FORK.appBaseName} settings.`,
  providerSignIn: () => "Sign in with Google to use Antigravity.",
  providerAuthUnchecked: () =>
    "Antigravity is installed. Google account access is not checked yet.",
  providerNotInstalled: () =>
    "Antigravity ACP runtime is not installed or its executable could not be found.",
  providerHealthCheckFailed: () => "Antigravity could not complete its local health check.",
  providerHealthCheckTimeout: (p) =>
    `Antigravity did not respond to its local health check within ${p.seconds ?? ""} seconds.`,
  providerConnectWith: (p) => `Connect with ${p.label ?? ""} to use Antigravity and load models.`,
  providerAuthUncheckedConnectWith: (p) =>
    `Antigravity is installed. Connect with ${p.label ?? ""} to load models.`,
} as const satisfies Record<AntigravityProviderNoticeCode, (params: NoticeParams) => string>;

const INSTALL_ENGLISH = {
  installDownloading: () => "Downloading Google's official Antigravity runtime.",
  installChecking: () => "Checking the installed runtime.",
  installExtracting: () => "Extracting the verified runtime.",
  installVerifyingDownload: () => "Checking the downloaded runtime.",
  installCancelled: () => "Installation cancelled. The previous runtime is unchanged.",
  installFinishFailed: () =>
    "Could not finish the Antigravity installation. Check disk space and directory access.",
  installStartFailed: () => "Could not start the Antigravity installation.",
  installVerifyFailed: () => "Could not verify the installed Antigravity runtime.",
  installIncompatible: () =>
    "The downloaded runtime did not identify as the expected Google Antigravity release.",
  installLargePageKernel: () =>
    "Google's linux-arm64 Antigravity runtime needs a kernel with 4 KiB memory pages, and this kernel uses larger pages (as on Asahi Linux or Raspberry Pi 5). Use a remote environment or a custom Antigravity executable.",
  installNeedsIpv6: () =>
    "Antigravity requires IPv6 socket support. Enable IPv6 in this environment. On WSL, remove ipv6.disable=1 from .wslconfig and run wsl --shutdown.",
  installCouldNotStart: () =>
    "The downloaded Antigravity runtime could not start in this environment.",
  installActivateFailed: () =>
    "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
  installWrongVersion: () =>
    "The existing managed release has the wrong version. Remove it before reinstalling.",
  installDiskSpaceCheckFailed: () => "Could not check free disk space.",
  installNeedsSpace: (p) =>
    `Antigravity needs at least ${p.MiB ?? ""} MiB of free space to install.`,
  installDownloadTooLarge: () => "The Antigravity download exceeded its allowed size.",
  installDownloadFailed: () =>
    "Could not download Antigravity from Google. Check the network connection and any proxy settings, then try again.",
  installChecksumFailed: () =>
    "The Antigravity download failed its size or checksum check. Nothing was installed.",
  installArchiveNeedsExecutable: () =>
    "The Antigravity archive must contain one regular executable.",
  installExecutableTooLarge: () => "The Antigravity executable exceeded its size limit.",
  installExtractFailed: () => "Could not extract the Antigravity executable.",
  installPublishFailed: () =>
    "Could not publish the Antigravity runtime. The previous release is unchanged. Try again.",
  installOtherRelease: () => "Another installation published a different Antigravity release.",
  installSessionsRunning: () =>
    "Stop Antigravity sessions and sign-in flows before reinstalling its managed runtime.",
  installDamagedBusy: () =>
    "Could not replace the damaged Antigravity runtime. Check for open processes and try again.",
  installDamagedRestored: () =>
    "Could not replace the damaged Antigravity runtime. The previous files were restored. Try again.",
  installDamagedUnrestorable: () =>
    "Could not replace the damaged Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
  installRepairedActivateFailed: () =>
    "Could not activate the repaired Antigravity runtime. The previous files were restored. Try again.",
  installRepairedUnrestorable: () =>
    "Could not activate the repaired Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
  installAllFailed: () =>
    "Could not install Antigravity. Check free disk space and directory access, then try again.",
  installNoNativeRelease: (p) =>
    `Google does not publish an Antigravity runtime for ${p.platformArch ?? ""}. Use a supported remote environment or a custom executable.`,
  installReleaseNotFound: () =>
    "Could not find a native Antigravity CLI release. Check the network connection and try again.",
  installNoLongerCurrent: () =>
    "This installation is no longer current. Refresh its status before cancelling.",
  installRemoveSessionsRunning: () =>
    "Stop Antigravity sessions and sign-in flows before removing its managed runtime.",
  installRemoveFailed: () =>
    "Could not remove the managed Antigravity runtime. Check for open processes and try again.",
  installWithdrawn: () =>
    "This Antigravity release was withdrawn. Check for updates and try again.",
  installRecordInvalid: () => "The managed runtime record is invalid. Reinstall Antigravity.",
  installSymlinkRoot: () =>
    "The managed Antigravity directory is a symbolic link. Remove it and reinstall.",
  installSymlinkInRuntime: () =>
    "The managed Antigravity runtime contains an unexpected symbolic link. Reinstall it.",
  installAlreadyInProgress: () =>
    "Another Antigravity installation is already in progress. Try again.",
  installLockFailed: () => "Could not lock the managed Antigravity directory. Try again.",
  installIncompleteReinstall: () => "The managed Antigravity runtime is incomplete. Reinstall it.",
  installChangedOnDisk: () =>
    "The managed Antigravity runtime changed on disk. Reinstall it in Antigravity setup.",
  installIncomplete: () =>
    "The managed Antigravity runtime is incomplete. Remove it and reinstall.",
  installNodeRequired: () =>
    "Antigravity requires Node.js. Install Node.js and make sure node is on PATH, then retry.",
  // fork: custom executable path resolution errors
  installCustomExecutableMissing: () =>
    "The custom Antigravity executable is missing or not executable, or it is not the agy CLI.",
  installOutdatedVersion: (p) =>
    `Antigravity ${p.version ?? ""} no longer works with this T3 Extend release. Update it in Antigravity setup.`,
} as const satisfies Record<AntigravityInstallNoticeCode, (params: NoticeParams) => string>;

const SETUP_ENGLISH = {
  setupNotActive: () => "This sign-in is no longer active in this client.",
  setupInProgress: () => "Antigravity setup is already in progress.",
  setupAccountChangeTimedOut: () => "Changing the Antigravity account timed out.",
  setupSignInStartFailed: () => "Could not start Google sign-in. Try again.",
  setupResponseAlreadySent: () =>
    "The sign-in response was already sent. Wait for Google to finish.",
  setupWaitForLinkRedirect: () =>
    "Wait for the Google sign-in link before you send a redirect URL.",
  setupWaitForLinkCode: () => "Wait for the Google sign-in link before you send a code.",
  setupPasteCode: () => "Paste the code from the Antigravity page, or that page's full URL.",
  setupStopping: () => "Antigravity setup is already stopping.",
  setupSignOutTimedOut: () => "Antigravity sign-out timed out.",
  setupSignOutUnsupported: () =>
    "This Antigravity version does not support sign-out. Update the provider.",
  setupCliLoginSignOut: () =>
    "This instance uses your agy CLI sign-in, so signing out here would also sign out agy in your terminal. Sign out with agy in a terminal, or set Login source to Separate sign-in.",
  callbackTooLong: () => "The sign-in response URL is too long.",
  callbackPasteComplete: () => "Paste the complete redirect URL from the Google sign-in page.",
  callbackNotCurrent: () => "This redirect URL does not belong to the current sign-in.",
  callbackNeedsOne: () => "The redirect URL must contain one Google sign-in response.",
  callbackNotGoogle: () => "The redirect URL is not a Google sign-in response.",
  callbackTimedOut: () => "The sign-in response timed out. Start sign-in again.",
  accountUnknown: () => "Unknown Antigravity account.",
  accountNotSaved: () => "That Antigravity account is no longer saved. Add it again.",
  accountSaveFailed: () => "Could not save the Antigravity account.",
  accountInUseUnknown: () => "Could not tell which Antigravity account is in use.",
  accountNoUsableSignIn: () => "Antigravity did not leave a usable sign-in. Start sign-in again.",
  accountsChanged: () => "The saved Antigravity accounts changed. Reload the list and try again.",
  accountRemoveFailed: () => "Could not remove the account.",
  accountsRemoveFailed: () => "Could not remove the saved accounts.",
  driverProfileDirectory: () => "Could not resolve the Antigravity profile directory.",
  driverRuntimeTempDir: () => "Could not create an Antigravity runtime temp directory.",
  driverSetupWorkspace: () => "Could not create an Antigravity setup workspace.",
  driverProviderStatus: () => "Could not prepare the Antigravity provider status.",
  driverModelRefreshTimedOut: () =>
    "Antigravity model refresh timed out. Try again or check Google sign-in.",
  driverNodeRequired: () =>
    "Antigravity sign-in requires Node.js. Install Node.js and make sure node is on PATH, then retry.",
  configGeminiEnterprise: () =>
    "Gemini Enterprise needs a GCP project and location in the Antigravity provider settings.",
  configGeminiKey: () => "Enter a Gemini API key in the Antigravity provider settings.",
  configAgentPlatform: () =>
    "Agent Platform needs an API key, or a GCP project and location, in the Antigravity provider settings.",
  configProxy: () =>
    "The Antigravity network proxy must look like http://host:port, https://host:port, socks5://host:port or socks5h://host:port.",
  fieldLoginCode: () => "Code from the Antigravity page",
  runtimeEditorsOnlyManaged: (p) =>
    `Antigravity ${p.version ?? ""} only serves allowlisted editors, not ${FORK.appBaseName}. Update it in Antigravity setup to ${p.release ?? ""} or newer, then retry.`,
  runtimeEditorsOnlyCustom: (p) =>
    `Antigravity ${p.version ?? ""} only serves allowlisted editors, not ${FORK.appBaseName}. Update the Antigravity executable at ${p.path ?? ""} to ${p.release ?? ""} or newer, then retry.`,
} as const satisfies Record<AntigravitySetupNoticeCode, (params: NoticeParams) => string>;

const ENGLISH: Readonly<Record<string, (params: NoticeParams) => string>> = {
  ...TURN_ENGLISH,
  ...AUTH_ENGLISH,
  ...PROVIDER_ENGLISH,
  ...INSTALL_ENGLISH,
  ...SETUP_ENGLISH,
};

/** The English `message` and the notice a client translates, for one code. */
export function antigravityNotice(
  code:
    | AntigravityTurnNoticeCode
    | AntigravityAuthNoticeCode
    | AntigravityProviderNoticeCode
    | AntigravityInstallNoticeCode
    | AntigravitySetupNoticeCode,
  params?: NoticeParams,
): { readonly message: string; readonly i18n: LocalizedNotice } {
  const present = Object.fromEntries(
    Object.entries(params ?? {}).filter(([, value]) => value.length > 0),
  );
  return {
    message: ENGLISH[code]!(present),
    i18n: { code, ...(Object.keys(present).length > 0 ? { params: present } : {}) },
  };
}

// A sentence this file wrote earlier comes back as its notice by matching it against each
// template, with the parts a code takes as params. The turn notices are never read back this way:
// they are built with their params where they happen.
const SENTINEL = "\u0000";
const sentinelParams = new Proxy<NoticeParams>(
  {},
  { get: (_target, key) => (typeof key === "string" ? `${SENTINEL}${key}${SENTINEL}` : undefined) },
);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const READ_BACK_ENGLISH: ReadonlyArray<readonly [string, (params: NoticeParams) => string]> = [
  ...Object.entries(AUTH_ENGLISH),
  ...Object.entries(PROVIDER_ENGLISH),
  ...Object.entries(INSTALL_ENGLISH),
  ...Object.entries(SETUP_ENGLISH),
];

const EXACT_BY_ENGLISH = new Map<string, string>();
const TEMPLATES: Array<{ readonly code: string; readonly keys: string[]; readonly regex: RegExp }> =
  [];
for (const [code, english] of READ_BACK_ENGLISH) {
  const parts = english(sentinelParams).split(SENTINEL);
  if (parts.length === 1) {
    EXACT_BY_ENGLISH.set(parts[0]!, code);
    continue;
  }
  // Even indexes are the sentence's own text, odd indexes the names of the params between them.
  const keys: string[] = [];
  const pattern = parts
    .map((part, index) => {
      if (index % 2 === 0) return escapeRegExp(part);
      keys.push(part);
      return "(.+?)";
    })
    .join("");
  TEMPLATES.push({ code, keys, regex: new RegExp(`^${pattern}$`, "s") });
}

/** The notice for a sentence this file wrote earlier, such as a setup error's detail. */
export function antigravityNoticeForEnglish(text: string): LocalizedNotice | undefined {
  const exact = EXACT_BY_ENGLISH.get(text);
  if (exact !== undefined) return { code: exact };
  for (const { code, keys, regex } of TEMPLATES) {
    const match = regex.exec(text);
    if (match === null) continue;
    const params = Object.fromEntries(keys.map((key, index) => [key, match[index + 1] ?? ""]));
    return { code, params };
  }
  return undefined;
}

/** The notice for a sentence this file wrote in an install state message, matched the same way as setup errors. */
export function antigravityNoticeForInstall(message: string): LocalizedNotice | undefined {
  return antigravityNoticeForEnglish(message);
}

export const ANTIGRAVITY_NOTICE_ENGLISH = ENGLISH;

const isSetupError = Schema.is(ProviderSetupError);

/** A setup error carrying the code of its sentence when this file wrote it; any other error as is. */
export function withSetupNotice<E>(error: E): E {
  if (!isSetupError(error) || error.i18n !== undefined) return error;
  const i18n = antigravityNoticeForEnglish(error.detail);
  return i18n === undefined
    ? error
    : (new ProviderSetupError({
        instanceId: error.instanceId,
        operation: error.operation,
        detail: error.detail,
        i18n,
        ...(error.cause === undefined ? {} : { cause: error.cause }),
      }) as E);
}

const coded = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.mapError(effect, withSetupNotice);

/**
 * The controller with every effect it returns failing with a coded setup error, so the one place
 * that hands it to the sign-in service is the one place that adds codes.
 */
export function withSetupNotices(controller: ProviderAuthController): ProviderAuthController {
  const { respond, selectMethod, removeMethod, reorderMethods, refreshAccounts } = controller;
  return {
    ...controller,
    start: (...args) => coded(controller.start(...args)),
    complete: (...args) => coded(controller.complete(...args)),
    cancel: (...args) => coded(controller.cancel(...args)),
    logout: (...args) => coded(controller.logout(...args)),
    ...(respond === undefined ? {} : { respond: (...args) => coded(respond(...args)) }),
    ...(selectMethod === undefined
      ? {}
      : { selectMethod: (...args) => coded(selectMethod(...args)) }),
    ...(removeMethod === undefined
      ? {}
      : { removeMethod: (...args) => coded(removeMethod(...args)) }),
    ...(reorderMethods === undefined
      ? {}
      : { reorderMethods: (...args) => coded(reorderMethods(...args)) }),
    ...(refreshAccounts === undefined
      ? {}
      : { refreshAccounts: (...args) => coded(refreshAccounts(...args)) }),
  };
}
