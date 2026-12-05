import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

// fork: a sentence the server wrote in English, with what a client needs to write it in the
// reader's language. It travels beside the English text (`message`), never instead of it: a client
// that does not know the code, or an older client that does not know the field, shows the English.

/** The code is a string on the wire so that a newer server's codes never fail an older client. */
export const LocalizedNotice = Schema.Struct({
  code: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type LocalizedNotice = typeof LocalizedNotice.Type;

/** What the server may say about an Antigravity account switch. Params are named in the copy. */
export const ANTIGRAVITY_TURN_NOTICE_CODES = [
  "accountSwitched",
  "accountAlreadySwitched",
  "allAccountsExhausted",
] as const;

/** What the server may say while a person signs in to Antigravity or signs out. */
export const ANTIGRAVITY_AUTH_NOTICE_CODES = [
  "authBusyElsewhere",
  "authProcessBusy",
  "authStarting",
  "authCheckingCredentials",
  "authChecking",
  "authOpenLinkRemote",
  "authOpenLinkCode",
  "authWaiting",
  "authNotStarted",
  "authNotResponding",
  "authNoResponse",
  "authUnreachable",
  "authMultipleRequests",
  "authPrepareFailed",
  "authStartFailed",
  "authInvalidLink",
  "authStoppedUnexpectedly",
  "authCouldNotFinish",
  "authNoSignInLeft",
  "authAccountAdded",
  "authSignedIn",
  "authConnected",
  "authCancelled",
  "authCancelledBySignOut",
  "authForwardingFailed",
  "authExpired",
  "authExited",
  "authExitedSignal",
  "authExitedCode",
  "authSubscriptionRequired",
  "authNotApproved",
  "authSessionInitFailed",
  "authCredentialsRejected",
  "authSignInFailed",
  "authCouldNotAuthenticate",
  "authSignedOut",
  "authSignOutFailed",
] as const;

/** What the provider status line says about Antigravity itself, by the English the server sends. */
export const ANTIGRAVITY_PROVIDER_NOTICE_CODES = [
  "providerChecking",
  "providerDisabled",
  "providerSignIn",
  "providerAuthUnchecked",
  "providerNotInstalled",
  "providerHealthCheckFailed",
  "providerHealthCheckTimeout",
  "providerConnectWith",
  "providerAuthUncheckedConnectWith",
] as const;

/** What the server may say while installing, verifying or removing the Antigravity runtime. */
export const ANTIGRAVITY_INSTALL_NOTICE_CODES = [
  "installDownloading",
  "installChecking",
  "installExtracting",
  "installVerifyingDownload",
  "installCancelled",
  "installFinishFailed",
  "installStartFailed",
  "installVerifyFailed",
  "installIncompatible",
  "installNeedsIpv6",
  "installLargePageKernel",
  "installCouldNotStart",
  "installActivateFailed",
  "installWrongVersion",
  "installDiskSpaceCheckFailed",
  "installNeedsSpace",
  "installDownloadTooLarge",
  "installDownloadFailed",
  "installChecksumFailed",
  "installArchiveNeedsExecutable",
  "installExecutableTooLarge",
  "installExtractFailed",
  "installPublishFailed",
  "installOtherRelease",
  "installSessionsRunning",
  "installDamagedBusy",
  "installDamagedRestored",
  "installDamagedUnrestorable",
  "installRepairedActivateFailed",
  "installRepairedUnrestorable",
  "installAllFailed",
  "installNoNativeRelease",
  "installReleaseNotFound",
  "installNoLongerCurrent",
  "installRemoveSessionsRunning",
  "installRemoveFailed",
  "installIncomplete",
  "installChangedOnDisk",
  "installIncompleteReinstall",
  "installLockFailed",
  "installAlreadyInProgress",
  "installSymlinkInRuntime",
  "installSymlinkRoot",
  "installRecordInvalid",
  "installWithdrawn",
  "installNodeRequired",
  "installCustomExecutableMissing",
  "installOutdatedVersion",
] as const;
export type AntigravityInstallNoticeCode = (typeof ANTIGRAVITY_INSTALL_NOTICE_CODES)[number];

/** What the server may say when a sign-in, account or setup request fails. */
export const ANTIGRAVITY_SETUP_NOTICE_CODES = [
  "setupNotActive",
  "setupInProgress",
  "setupAccountChangeTimedOut",
  "setupSignInStartFailed",
  "setupResponseAlreadySent",
  "setupWaitForLinkRedirect",
  "setupWaitForLinkCode",
  "setupPasteCode",
  "setupStopping",
  "setupSignOutTimedOut",
  "setupSignOutUnsupported",
  "setupCliLoginSignOut",
  "callbackTooLong",
  "callbackPasteComplete",
  "callbackNotCurrent",
  "callbackNeedsOne",
  "callbackNotGoogle",
  "callbackTimedOut",
  "accountUnknown",
  "accountNotSaved",
  "accountSaveFailed",
  "accountInUseUnknown",
  "accountNoUsableSignIn",
  "accountsChanged",
  "accountRemoveFailed",
  "accountsRemoveFailed",
  "driverProfileDirectory",
  "driverRuntimeTempDir",
  "driverSetupWorkspace",
  "driverProviderStatus",
  "driverModelRefreshTimedOut",
  "driverNodeRequired",
  "configGeminiEnterprise",
  "configGeminiKey",
  "configAgentPlatform",
  "configProxy",
  "runtimeEditorsOnlyManaged",
  "runtimeEditorsOnlyCustom",
  "fieldLoginCode",
] as const;
export type AntigravitySetupNoticeCode = (typeof ANTIGRAVITY_SETUP_NOTICE_CODES)[number];

export type AntigravityTurnNoticeCode = (typeof ANTIGRAVITY_TURN_NOTICE_CODES)[number];
export type AntigravityAuthNoticeCode = (typeof ANTIGRAVITY_AUTH_NOTICE_CODES)[number];
export type AntigravityProviderNoticeCode = (typeof ANTIGRAVITY_PROVIDER_NOTICE_CODES)[number];
