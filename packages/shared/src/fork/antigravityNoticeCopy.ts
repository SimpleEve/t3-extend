import type { LocalizedNotice } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { antigravityQuotaGroupLabel } from "../usageLimitsCopy.ts";

// fork: the Antigravity sentences the server sends with a code, in the UI language. The server's
// English is `apps/server/src/provider/antigravityNotices.ts`; a test there keeps the two the same.
// Only clients import this file, as with `usageLimitsCopy.ts`.

type Params = Readonly<Record<string, string>>;
type Context = {
  readonly resolve: MFunctionType;
  readonly locale: string | undefined;
  readonly params: Params;
};

/** The same short date and time as the server's English, in the reader's locale and time zone. */
function resetLabel(iso: string | undefined, locale: string | undefined): string | undefined {
  const time = iso === undefined ? Number.NaN : Date.parse(iso);
  if (!Number.isFinite(time)) return undefined;
  return new Intl.DateTimeFormat(locale ?? "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(time);
}

const account = (email: string | undefined, { resolve }: Context) =>
  email ?? resolve(msg("another account"));

const group = ({ params, resolve }: Context) =>
  params.group === "gemini" || params.group === "3p"
    ? antigravityQuotaGroupLabel(params.group, resolve)
    : undefined;

/** A sentence, or undefined when a part it needs is missing, so the caller shows the English. */
type Copy = (context: Context) => string | undefined;

const COPY: Readonly<Record<string, Copy>> = {
  accountSwitched: (context) => {
    const reset = resetLabel(context.params.resetAt, context.locale);
    if (reset === undefined) return undefined;
    const from = account(context.params.from, context);
    const to = account(context.params.to, context);
    const named = group(context);
    return named === undefined
      ? msg(
          "{from} used its Antigravity quota (resets {reset}). Switched to {to} and continued this turn.",
          { from, to, reset },
        )
      : msg(
          "{from} used its Antigravity {group} quota (resets {reset}). Switched to {to} and continued this turn.",
          { from, to, reset, group: named },
        );
  },
  accountAlreadySwitched: (context) =>
    msg(
      "This Antigravity instance had already switched to {to} after a usage limit. Continued this turn on it.",
      { to: account(context.params.to, context) },
    ),
  allAccountsExhausted: (context) => {
    const reset = resetLabel(context.params.resetAt, context.locale);
    if (reset === undefined) return undefined;
    const named = group(context);
    return named === undefined
      ? msg("Every saved Antigravity account has used its quota. The first one resets {reset}.", {
          reset,
        })
      : msg(
          "Every saved Antigravity account has used its {group} quota. The first one resets {reset}.",
          { group: named, reset },
        );
  },
  authBusyElsewhere: () => msg("Sign-in is in progress in another client."),
  authProcessBusy: () =>
    msg("Antigravity sign-in or sign-out is in progress. Try again after it finishes."),
  authStarting: () => msg("Starting Google sign-in."),
  authCheckingCredentials: () => msg("Checking credentials."),
  authChecking: () => msg("Checking Antigravity access and models."),
  authOpenLinkRemote: () =>
    msg("Open the Google sign-in link. If you are remote, paste the redirect URL here."),
  authOpenLinkCode: () =>
    msg("Open the Google sign-in link, then paste the code from the Antigravity page here."),
  authWaiting: () => msg("Waiting for Google to finish sign-in."),
  authNotStarted: () =>
    msg(
      "Antigravity has not started after 90 seconds. Its runtime may be stuck starting on this machine.",
    ),
  authNotResponding: () =>
    msg("Antigravity did not respond. Its runtime may not run on this machine."),
  authNoResponse: () =>
    msg(
      "Antigravity has not reached Google after 30 seconds. Check this machine's network connection. Broken IPv6 is a common cause.",
    ),
  authUnreachable: () =>
    msg(
      "Antigravity could not reach Google. Check this machine's network connection, then start sign-in again.",
    ),
  authMultipleRequests: () => msg("Antigravity started more than one Google sign-in request."),
  authPrepareFailed: () => msg("Could not prepare Antigravity sign-in."),
  authStartFailed: () => msg("Could not start Antigravity sign-in."),
  authInvalidLink: () => msg("Antigravity returned an invalid Google sign-in link."),
  authStoppedUnexpectedly: () => msg("Antigravity sign-in stopped unexpectedly."),
  authCouldNotFinish: () =>
    msg("Antigravity could not finish Google sign-in. Start sign-in again."),
  authNoSignInLeft: () => msg("Antigravity did not leave a sign-in. Start sign-in again."),
  authAccountAdded: () => msg("Account added."),
  authSignedIn: () => msg("Signed in with Google."),
  authConnected: () => msg("Connected to Antigravity."),
  authCancelled: () => msg("Google sign-in was cancelled."),
  authCancelledBySignOut: () => msg("Google sign-in was cancelled by sign-out."),
  authForwardingFailed: () => msg("Could not deliver the sign-in response. Start sign-in again."),
  authExpired: () => msg("Google sign-in expired. Start sign-in again."),
  authExited: () => msg("Antigravity exited unexpectedly. Start sign-in again."),
  authExitedSignal: ({ params }) =>
    params.signal === undefined
      ? undefined
      : msg("Antigravity exited unexpectedly after signal {signal}. Start sign-in again.", {
          signal: params.signal,
        }),
  authExitedCode: ({ params }) =>
    params.code === undefined
      ? undefined
      : msg("Antigravity exited unexpectedly with code {code}. Start sign-in again.", {
          code: params.code,
        }),
  authSubscriptionRequired: () =>
    msg("Google requires an eligible Antigravity subscription for this account."),
  authNotApproved: () => msg("Google sign-in was not approved. Start sign-in again."),
  authSessionInitFailed: () =>
    msg("Antigravity authenticated, but could not initialize a session or load models."),
  authCredentialsRejected: () =>
    msg("Antigravity rejected the configured credentials. Check the provider settings."),
  authSignInFailed: () => msg("Google sign-in failed. Start sign-in again."),
  authCouldNotAuthenticate: () =>
    msg("Antigravity could not authenticate with the configured credentials."),
  providerChecking: () => msg("Checking Antigravity availability."),
  providerDisabled: () => msg("Antigravity is disabled in T3 Extend settings."),
  providerSignIn: () => msg("Sign in with Google to use Antigravity."),
  providerAuthUnchecked: () =>
    msg("Antigravity is installed. Google account access is not checked yet."),
  providerNotInstalled: () =>
    msg("Antigravity ACP runtime is not installed or its executable could not be found."),
  providerHealthCheckFailed: () => msg("Antigravity could not complete its local health check."),
  providerHealthCheckTimeout: ({ params }) =>
    params.seconds === undefined
      ? undefined
      : msg("Antigravity did not respond to its local health check within {seconds} seconds.", {
          seconds: params.seconds,
        }),
  providerConnectWith: ({ params }) =>
    params.label === undefined
      ? undefined
      : msg("Connect with {label} to use Antigravity and load models.", { label: params.label }),
  providerAuthUncheckedConnectWith: ({ params }) =>
    params.label === undefined
      ? undefined
      : msg("Antigravity is installed. Connect with {label} to load models.", {
          label: params.label,
        }),
  authSignedOut: () => msg("Signed out of Google."),
  authSignOutFailed: () => msg("Antigravity sign-out failed. Try again."),
  setupNotActive: () => msg("This sign-in is no longer active in this client."),
  setupInProgress: () => msg("Antigravity setup is already in progress."),
  setupAccountChangeTimedOut: () => msg("Changing the Antigravity account timed out."),
  setupSignInStartFailed: () => msg("Could not start Google sign-in. Try again."),
  setupResponseAlreadySent: () =>
    msg("The sign-in response was already sent. Wait for Google to finish."),
  setupWaitForLinkRedirect: () =>
    msg("Wait for the Google sign-in link before you send a redirect URL."),
  setupWaitForLinkCode: () => msg("Wait for the Google sign-in link before you send a code."),
  setupPasteCode: () => msg("Paste the code from the Antigravity page, or that page's full URL."),
  setupStopping: () => msg("Antigravity setup is already stopping."),
  setupSignOutTimedOut: () => msg("Antigravity sign-out timed out."),
  setupSignOutUnsupported: () =>
    msg("This Antigravity version does not support sign-out. Update the provider."),
  setupCliLoginSignOut: () =>
    msg(
      "This instance uses your agy CLI sign-in, so signing out here would also sign out agy in your terminal. Sign out with agy in a terminal, or set Login source to Separate sign-in.",
    ),
  callbackTooLong: () => msg("The sign-in response URL is too long."),
  callbackPasteComplete: () => msg("Paste the complete redirect URL from the Google sign-in page."),
  callbackNotCurrent: () => msg("This redirect URL does not belong to the current sign-in."),
  callbackNeedsOne: () => msg("The redirect URL must contain one Google sign-in response."),
  callbackNotGoogle: () => msg("The redirect URL is not a Google sign-in response."),
  callbackTimedOut: () => msg("The sign-in response timed out. Start sign-in again."),
  accountUnknown: () => msg("Unknown Antigravity account."),
  accountNotSaved: () => msg("That Antigravity account is no longer saved. Add it again."),
  accountSaveFailed: () => msg("Could not save the Antigravity account."),
  accountInUseUnknown: () => msg("Could not tell which Antigravity account is in use."),
  accountNoUsableSignIn: () =>
    msg("Antigravity did not leave a usable sign-in. Start sign-in again."),
  accountsChanged: () =>
    msg("The saved Antigravity accounts changed. Reload the list and try again."),
  accountRemoveFailed: () => msg("Could not remove the account."),
  accountsRemoveFailed: () => msg("Could not remove the saved accounts."),
  driverProfileDirectory: () => msg("Could not resolve the Antigravity profile directory."),
  driverRuntimeTempDir: () => msg("Could not create an Antigravity runtime temp directory."),
  driverSetupWorkspace: () => msg("Could not create an Antigravity setup workspace."),
  driverProviderStatus: () => msg("Could not prepare the Antigravity provider status."),
  driverModelRefreshTimedOut: () =>
    msg("Antigravity model refresh timed out. Try again or check Google sign-in."),
  driverNodeRequired: () =>
    msg(
      "Antigravity sign-in requires Node.js. Install Node.js and make sure node is on PATH, then retry.",
    ),
  configGeminiEnterprise: () =>
    msg("Gemini Enterprise needs a GCP project and location in the Antigravity provider settings."),
  configGeminiKey: () => msg("Enter a Gemini API key in the Antigravity provider settings."),
  configAgentPlatform: () =>
    msg(
      "Agent Platform needs an API key, or a GCP project and location, in the Antigravity provider settings.",
    ),
  configProxy: () =>
    msg(
      "The Antigravity network proxy must look like http://host:port, https://host:port, socks5://host:port or socks5h://host:port.",
    ),
  installDownloading: () => msg("Downloading Google's official Antigravity runtime."),
  installChecking: () => msg("Checking the installed runtime."),
  installExtracting: () => msg("Extracting the verified runtime."),
  installVerifyingDownload: () => msg("Checking the downloaded runtime."),
  installCancelled: () => msg("Installation cancelled. The previous runtime is unchanged."),
  installFinishFailed: () =>
    msg("Could not finish the Antigravity installation. Check disk space and directory access."),
  installStartFailed: () => msg("Could not start the Antigravity installation."),
  installVerifyFailed: () => msg("Could not verify the installed Antigravity runtime."),
  installIncompatible: () =>
    msg("The downloaded runtime did not identify as the expected Google Antigravity release."),
  installLargePageKernel: () =>
    msg(
      "Google's linux-arm64 Antigravity runtime needs a kernel with 4 KiB memory pages, and this kernel uses larger pages (as on Asahi Linux or Raspberry Pi 5). Use a remote environment or a custom Antigravity executable.",
    ),
  installNeedsIpv6: () =>
    msg(
      "Antigravity requires IPv6 socket support. Enable IPv6 in this environment. On WSL, remove ipv6.disable=1 from .wslconfig and run wsl --shutdown.",
    ),
  installCouldNotStart: () =>
    msg("The downloaded Antigravity runtime could not start in this environment."),
  installActivateFailed: () =>
    msg(
      "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
    ),
  installWrongVersion: () =>
    msg("The existing managed release has the wrong version. Remove it before reinstalling."),
  installDiskSpaceCheckFailed: () => msg("Could not check free disk space."),
  installNeedsSpace: ({ params }) =>
    params.MiB === undefined
      ? undefined
      : msg("Antigravity needs at least {MiB} MiB of free space to install.", { MiB: params.MiB }),
  installDownloadTooLarge: () => msg("The Antigravity download exceeded its allowed size."),
  installDownloadFailed: () =>
    msg(
      "Could not download Antigravity from Google. Check the network connection and any proxy settings, then try again.",
    ),
  installChecksumFailed: () =>
    msg("The Antigravity download failed its size or checksum check. Nothing was installed."),
  installArchiveNeedsExecutable: () =>
    msg("The Antigravity archive must contain one regular executable."),
  installExecutableTooLarge: () => msg("The Antigravity executable exceeded its size limit."),
  installExtractFailed: () => msg("Could not extract the Antigravity executable."),
  installPublishFailed: () =>
    msg("Could not publish the Antigravity runtime. The previous release is unchanged. Try again."),
  installOtherRelease: () => msg("Another installation published a different Antigravity release."),
  installSessionsRunning: () =>
    msg("Stop Antigravity sessions and sign-in flows before reinstalling its managed runtime."),
  installDamagedBusy: () =>
    msg(
      "Could not replace the damaged Antigravity runtime. Check for open processes and try again.",
    ),
  installDamagedRestored: () =>
    msg(
      "Could not replace the damaged Antigravity runtime. The previous files were restored. Try again.",
    ),
  installDamagedUnrestorable: () =>
    msg(
      "Could not replace the damaged Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
    ),
  installRepairedActivateFailed: () =>
    msg(
      "Could not activate the repaired Antigravity runtime. The previous files were restored. Try again.",
    ),
  installRepairedUnrestorable: () =>
    msg(
      "Could not activate the repaired Antigravity runtime, and the damaged files could not be restored. Reinstall Antigravity.",
    ),
  installAllFailed: () =>
    msg(
      "Could not install Antigravity. Check free disk space and directory access, then try again.",
    ),
  installNoNativeRelease: ({ params }) =>
    params.platformArch === undefined
      ? undefined
      : msg(
          "Google does not publish an Antigravity runtime for {platformArch}. Use a supported remote environment or a custom executable.",
          { platformArch: params.platformArch },
        ),
  installReleaseNotFound: () =>
    msg(
      "Could not find a native Antigravity CLI release. Check the network connection and try again.",
    ),
  installNoLongerCurrent: () =>
    msg("This installation is no longer current. Refresh its status before cancelling."),
  installRemoveSessionsRunning: () =>
    msg("Stop Antigravity sessions and sign-in flows before removing its managed runtime."),
  installRemoveFailed: () =>
    msg(
      "Could not remove the managed Antigravity runtime. Check for open processes and try again.",
    ),
  installWithdrawn: () =>
    msg("This Antigravity release was withdrawn. Check for updates and try again."),
  installRecordInvalid: () => msg("The managed runtime record is invalid. Reinstall Antigravity."),
  installSymlinkRoot: () =>
    msg("The managed Antigravity directory is a symbolic link. Remove it and reinstall."),
  installSymlinkInRuntime: () =>
    msg("The managed Antigravity runtime contains an unexpected symbolic link. Reinstall it."),
  installAlreadyInProgress: () =>
    msg("Another Antigravity installation is already in progress. Try again."),
  installLockFailed: () => msg("Could not lock the managed Antigravity directory. Try again."),
  installIncompleteReinstall: () =>
    msg("The managed Antigravity runtime is incomplete. Reinstall it."),
  installChangedOnDisk: () =>
    msg("The managed Antigravity runtime changed on disk. Reinstall it in Antigravity setup."),
  installIncomplete: () =>
    msg("The managed Antigravity runtime is incomplete. Remove it and reinstall."),
  installNodeRequired: () =>
    msg("Antigravity requires Node.js. Install Node.js and make sure node is on PATH, then retry."),
  installCustomExecutableMissing: () =>
    msg(
      "The custom Antigravity executable is missing or not executable, or it is not the agy CLI.",
    ),
  installOutdatedVersion: ({ params }) =>
    params.version === undefined
      ? undefined
      : msg(
          "Antigravity {version} no longer works with this T3 Extend release. Update it in Antigravity setup.",
          { version: params.version },
        ),
  fieldLoginCode: () => msg("Code from the Antigravity page"),
  runtimeEditorsOnlyManaged: ({ params }) =>
    params.version === undefined || params.release === undefined
      ? undefined
      : msg(
          "Antigravity {version} only serves allowlisted editors, not T3 Extend. Update it in Antigravity setup to {release} or newer, then retry.",
          { version: params.version, release: params.release },
        ),
  runtimeEditorsOnlyCustom: ({ params }) =>
    params.version === undefined || params.path === undefined || params.release === undefined
      ? undefined
      : msg(
          "Antigravity {version} only serves allowlisted editors, not T3 Extend. Update the Antigravity executable at {path} to {release} or newer, then retry.",
          { version: params.version, path: params.path, release: params.release },
        ),
};

/**
 * What a server sentence says in the UI language: the notice's copy when this build has it, else the
 * English the server sent. An older server, another provider and a newer code all land on `fallback`.
 */
export function antigravityNoticeText(
  notice: LocalizedNotice | undefined,
  fallback: string,
  options: { readonly resolve?: MFunctionType; readonly locale?: string | undefined } = {},
): string {
  if (notice === undefined || !Object.hasOwn(COPY, notice.code)) return fallback;
  const resolve = options.resolve ?? mFallback;
  const sentence = COPY[notice.code]!({
    resolve,
    locale: options.locale,
    params: notice.params ?? {},
  });
  return sentence === undefined ? fallback : resolve(sentence);
}
