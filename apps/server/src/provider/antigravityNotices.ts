import type {
  AntigravityAuthNoticeCode,
  AntigravityProviderNoticeCode,
  AntigravityTurnNoticeCode,
  LocalizedNotice,
} from "@t3tools/contracts";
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
} as const satisfies Record<AntigravityProviderNoticeCode, (params: NoticeParams) => string>;

const ENGLISH: Readonly<Record<string, (params: NoticeParams) => string>> = {
  ...TURN_ENGLISH,
  ...AUTH_ENGLISH,
  ...PROVIDER_ENGLISH,
};

/** The English `message` and the notice a client translates, for one code. */
export function antigravityNotice(
  code: AntigravityTurnNoticeCode | AntigravityAuthNoticeCode | AntigravityProviderNoticeCode,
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

const NO_PARAM_ENGLISH: ReadonlyArray<readonly [string, string]> = [
  ...(Object.keys(AUTH_ENGLISH) as AntigravityAuthNoticeCode[])
    .filter((code) => !code.startsWith("authExited") || code === "authExited")
    .map((code) => [AUTH_ENGLISH[code]({}), code] as const),
  ...(Object.keys(PROVIDER_ENGLISH) as AntigravityProviderNoticeCode[]).map(
    (code) => [PROVIDER_ENGLISH[code]({}), code] as const,
  ),
];
const CODE_BY_ENGLISH = new Map(NO_PARAM_ENGLISH);

/** The notice for a sentence this file wrote earlier, such as a setup error's detail. */
export function antigravityNoticeForEnglish(text: string): LocalizedNotice | undefined {
  const code = CODE_BY_ENGLISH.get(text);
  return code === undefined ? undefined : { code };
}

export const ANTIGRAVITY_NOTICE_ENGLISH = ENGLISH;
