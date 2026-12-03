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
