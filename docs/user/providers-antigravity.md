# Antigravity

T3 Extend runs Google's official Antigravity ACP agent on your selected environment.
T3 manages its own CLI installation, separate from your terminal or IDE. The default instance uses
the same Google sign-in as the `agy` CLI on that machine, and other instances sign in on their own
(see [Use your agy CLI sign-in](#use-your-agy-cli-sign-in)). Google controls which models and
account access are available through this agent.

## Set up Antigravity

Click **Set up** next to Antigravity on the Welcome page. It turns Antigravity on, installs Google's Antigravity CLI, then starts Google sign-in. If Google's installer fails or your platform has none, or the machine already has an `agy` this release cannot run, T3 Extend downloads its managed runtime instead and leaves your `agy` as it is.

To set it up from Settings:

1. Open **Settings → Providers** (web or desktop), choose your environment, and enable **Antigravity**.
2. If you do not already have a compatible `agy` on `PATH`, install the managed runtime (requires 1.25+ GiB free disk space; supports macOS Apple Silicon/Intel, Linux x64/ARM64 glibc/musl, and Windows x64/ARM64). Skip this step when a compatible `PATH` runtime is active.
3. Click **Sign in** and complete browser sign-in. Wait for T3 Extend to confirm access and load models. (Once installed, you can also sign in from mobile.)

- **Remote sign-in**: Paste the temporary code (or full URL) from Google's completion page into T3 Extend's code field.
- **Manual binary**: T3 Extend prefers a compatible `agy` on `PATH` and falls back to the managed runtime. To pin a specific executable, install [Antigravity CLI](https://antigravity.google/docs/getting-started) and set **Binary path**.
- **Updates**: Managed runtimes update with your other providers from the sidebar **Update** button (see [Updating](updating.md)) or provider settings. T3 Extend never updates an `agy` you installed yourself (on `PATH` or a custom path): it says when a newer release exists, and you update it. T3 Extend requires Antigravity **1.5.1+** (1.5.22+ recommended); running managed threads finish on their original runtime.

If you already signed in with `agy` in a terminal on that machine, you do not need this step: the
default instance picks that sign-in up by itself.

### Sign-in methods

Choose **Sign-in method** in the Antigravity instance settings:

| Method                         | Credentials                                                             |
| ------------------------------ | ----------------------------------------------------------------------- |
| **Google account**             | Personal Google browser sign-in                                         |
| **Gemini Enterprise**          | Browser sign-in, GCP project, and GCP location                          |
| **Gemini API key**             | API key (no browser required)                                           |
| **Agent Platform / Vertex AI** | API key, or GCP project + location with Application Default Credentials |

API keys are stored outside `settings.json`, and ambient `GEMINI_API_KEY` / Google env vars do not override the instance's configured method.

## Models, planning, and goals

- Models (including Claude and GPT when included in your plan) and thinking levels come from your Antigravity account.
- The model list stays after a restart or update, with [Read quota from agy](#antigravity-quota-is-not-read-by-default) on or off, and so does a sign-in the instance keeps for itself, API keys and Agent Platform included. If that sign-in ended while T3 Code was not running, you may only find out when the next thread starts. If you cancel adding another account, the list and sign-in come back at the next status check. If you change the account in use and restart before any thread starts, the list may be empty until one does or you refresh models.
- Use `/plan` for planning, `/compact` to summarize (if supported by your runtime), or `/clear` for a fresh session.
- **Edit from here** starts a fresh Antigravity session with the kept conversation history.
- **Native goals**: Send `/goal <objective>` when supported by your runtime. Use **Stop** to interrupt, then tell Antigravity to stop pursuing it before starting new work (`pause`/`resume`/`clear` are not supported).
- **Subagents**: Batched subagent activity is inspectable read-only via **Subagent work** (**Work** on mobile).
- Antigravity creates empty `.gemini/skills` and `.agents/skills` directories in workspaces on start (untracked by Git).

### Skills and attachments

- **Project skills**: Loaded in priority order from `.gemini/skills`, `.agents/skills`, then `.agent/skills`.
- **Global skills**: Loaded from `~/.gemini/config/skills` or `~/.gemini/antigravity-cli/skills` (list `~/.agents/skills` in `~/.gemini/config/skills.json` or `.agents/skills.json` to include it).
- **Global MCP servers**: Servers in `~/.gemini/config/mcp_config.json` are available in Antigravity threads. A new session waits up to 5 seconds for them to start before the first turn, so a broken server delays it. While that file lists servers, Antigravity does not write titles or commit messages, so T3 Code uses another provider for them when one is ready.
- **Attachments**: Images go directly to the model; PDFs and text files load as documents; videos and other files pass a saved file path (supported videos go natively to Gemini models). Audio goes directly when your Antigravity version accepts audio input and the file is AAC, FLAC, MP3, M4A or MP4 audio, OGG, WAV, or WebM. Each audio file can be up to 20 MiB, and images, audio, and documents in one message share a 50 MiB limit. Audio that does not meet these limits passes a saved file path.

## Multiple accounts and removal

Add a separate Antigravity instance in **Settings → Providers** for each Google account (runtimes are shared on disk).

| Action                              | Effect                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------- |
| **Disable**                         | Stops sessions; keeps saved login and history.                          |
| **Sign out** (or `/logout` in chat) | Stops sessions and removes saved login; keeps history.                  |
| **Remove downloaded runtime**       | Deletes shared runtime after instances are disabled; keeps credentials. |

### Keep several Google accounts in one instance

An instance that signs in on its own (**Login source** set to **Separate sign-in**, Google account
method) can keep more than one Google account. Choose **Add account** and finish the Google
sign-in: the new account is only saved, and the account in use stays the one new turns run on.
Running threads are not stopped. The first account you sign in with is the account in use. Signing
in again with an email you already saved refreshes that account instead of adding a copy, which is
how you renew an account whose sign-in expired. Signing in again as the account in use stops the
instance's running threads while the new sign-in is checked.

When the account in use is not signed in any more, for example because Google revoked it, the
button reads **Sign in**. Whichever account you sign in with then becomes the account in use: the
instance's running threads stop, and T3 checks the new sign-in and loads its models.

Saved accounts are listed under **Account** in the instance's settings on web, desktop, and mobile.
**Use** makes one the account new turns run on, and **Remove** deletes it. Both stop the instance's
running threads first, because a running agent would otherwise write its own account back. Removing
an account deletes its saved sign-in and everything remembered about it, its quota readings
included, so it no longer shows up in Usage or in this list. **Sign out** removes every saved
account. Accounts only join through Google's own sign-in; T3 does not
import them from anywhere else. The tokens stay in the instance's profile.

Antigravity counts two quotas separately on every account, each with its own 5-hour and weekly
limit: **Gemini** models, and **Claude & GPT** models. An account that has used up one of them
still works for the other.

Turn on **Switch accounts when quota runs out** to let T3 move on by itself. When a turn hits its
usage limit, T3 marks that quota of the account as used up until its reset time, starts the agent on
the next saved account that still has it, and sends the same message again in the same thread. The
thread shows a "Provider recovered" notice naming both accounts, with part of each email hidden.
Before an agent starts, T3 also moves off an account only if the quota of the model you chose is
used up there. If every saved account has used that quota the turn fails once, says which quota it
is and when the first account gets it back, and a single turn switches at most eight times. When
neither the error nor the model says which quota ran out, T3 treats both as used up. The saved-account list in Settings shows each used-up quota with the time it returns; **Usage > Limits** shows them too, but only while **Read quota from agy** is on. With the setting off, nothing changes. Switching works from the error the turn reports, not from a quota reading, so it needs no quota reading and works with **Read quota from agy** off too, taking the saved accounts in the order they are listed. Drag an account by its handle, or use the up and down buttons, to change that order; the account after the one in use takes over first, and the last one hands over to the first. Changing the order does not stop anything. Picking an account yourself with **Use** is your decision: it clears that account's used-up marks, so the next start stays on it. If it really has no quota left, the next turn that hits the limit marks it again and moves on.

With [Read quota from agy](#antigravity-quota-is-not-read-by-default) on, **Usage > Limits**
shows the account in use live and every other saved account as its last
reading, with how old it is. If `agy` says an account's sign-in no longer works, Usage says why that
account could not be read, and the saved-account list in Settings shows **Sign-in needed** with a
**Sign in again** button, until a session, a reading or a new sign-in shows it works. **Sign in again**
starts Google's sign-in on the instance; finish it with the sign-in link just above the list, and choose
that account. The list does not show the old percentage left for such an account.

Each account carries a small badge with the subscription plan Antigravity reports for it (for
example **Free**, **Pro** or **Ultra**), in the account list and in Usage, whether or not
**Read quota from agy** is on. The plan comes from Antigravity itself when a chat session opens as that account (the account that session started as, even if another takes over a moment later), so T3 sends no
request of its own for it; an account keeps the plan it was last seen with after you switch away, a
plan not seen for a week is no longer shown, and an account for which Antigravity names no plan shows
no badge. Instances that share the agy CLI sign-in show no badges.

A reading is whatever `agy` itself prints for its own `/usage` command: T3 starts `agy` on a private
copy of the account's sign-in, asks it for `/usage`, and deletes the copy afterwards. It sends no
request to Google of its own, starts no chat turn, and uses no quota. Each read takes `agy` about ten
seconds and needs agy 1.1.11 or newer; an older one is not asked, because it would treat `/usage` as
a prompt. The account in use is read only when you open Usage or press a refresh button, never in the
background, and a reading, failed or not, is reused for ten minutes. The refresh button next to it,
or **All accounts**, reads again at once. If `agy` is one you supplied yourself, T3 may start it once
just to ask which version it is, so it knows `/usage` is safe to send.
The other saved accounts are read **only** when you press the refresh button next to one of them, or
next to **All accounts**: one after another, and an account that was read or tried in the last ten
minutes is left alone. Nothing reads them on a timer, so an account you have not refreshed shows its
last reading with how old it is. Leaving the page while it runs stops the reads of the other
accounts without counting as a failure. If a read fails the old reading stays and the row says why.
Google can reset quota early. T3 lifts an out-of-quota mark early only when a new reading shows
every window of that quota the account had, all with something left; it then lifts the mark of that
quota alone. After an update from a version that did not tell the two quotas apart, an account that
was already marked counts as out of both until the time passes or such a reading, for example after
you press the refresh button next to **All accounts**.

Rotating between accounts to get more quota may break Google's terms. That is your decision and
your risk. Accounts on one machine still share its network address; see
[Send Antigravity traffic through a proxy](#send-antigravity-traffic-through-a-proxy).

## Use your agy CLI sign-in

The default Antigravity instance uses the Google sign-in of the `agy` CLI on the same machine. On a
machine where you have already run `agy`, enabling Antigravity needs no second sign-in. T3 asks the
agent whether that sign-in works when the provider is enabled, now and then while it is not signed
in, and again after 30 minutes without a confirmation, so signing out with `agy` shows up here
within about half an hour. **Refresh provider status** checks right away, for example after you sign
in from a terminal. **Sign in** also finishes at once, without a browser, when the CLI is already
signed in.

Only the sign-in is shared. Threads, hooks, MCP servers, and rules stay in T3's own profile, and
nothing in `~/.gemini` is changed, unless you turn on
[Use your own MCP servers](#use-your-own-mcp-servers), which shares the MCP sign-in file that
`agy` also writes.

Choose **Login source** in the Antigravity provider settings. It applies to Google account and
Gemini Enterprise sign-in:

| Login source     | Behavior                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic        | The default instance uses the agy CLI login. Other instances, and any instance that ever signed in on its own, keep a separate sign-in. |
| agy CLI login    | Use the agy CLI login, even for another instance or one that signed in on its own before.                                               |
| Separate sign-in | Keep a sign-in only T3 uses, for example to run another Google account next to the CLI's.                                               |

Automatic remembers a separate sign-in even after you sign out of it, so a restart never swaps that
account for the CLI's. Choose **agy CLI login** to switch it over on purpose. Instances imported
from official T3 Code start on **Separate sign-in**.

Limits of sharing the CLI sign-in:

- **Sign out**, and `/logout` in a thread, are unavailable for this instance, because signing out
  here would also sign out `agy` in your terminal. Sign out with `agy`, or switch **Login source**
  to **Separate sign-in**.
- **Usage > Limits** is empty for this instance. The sign-in sits in the system keyring, which T3
  does not read or copy. Choose **Separate sign-in** and turn on
  [Read quota from agy](#antigravity-quota-is-not-read-by-default) to see Antigravity limits.
- Signing in from T3 while the CLI is signed out can also sign the CLI in, because both use one sign-in.

## Send Antigravity traffic through a proxy

Set **Network proxy** in the instance's settings to `http://`, `https://`, `socks5://`, or
`socks5h://` followed by a host and port, such as `http://127.0.0.1:7890`. Credentials can go in
the URL, and are saved as plain settings. The one proxy covers everything the instance sends to
Google: every `agy` T3 starts, including the one that reads **Usage > Limits** when
[Read quota from agy](#antigravity-quota-is-not-read-by-default) is on. T3 itself sends no request
to Google. Loopback addresses are never proxied. Leave it empty to use the machine's own network, including any proxy variables it already
has. A proxy that does not parse is reported as a configuration problem. The proxy is per
instance, not per account.

## Use your own MCP servers

An instance has its own MCP configuration and MCP sign-ins, separate from the `agy` command's. To use
the ones you already have, add each server and sign in to it in a terminal with `agy`, then turn on
**Use global MCP servers** in the instance's settings. Each time Antigravity starts for the instance,
T3 copies `~/.gemini/config/mcp_config.json` into it, leaving out any server named `t3-code`, which
T3 supplies itself, and links the instance to the `agy` CLI's MCP sign-in file. The setting takes
effect the next time Antigravity starts for that instance. Turning it off removes the copy and the
link, and only those.

T3 cannot finish a first-time MCP sign-in itself, so authorize each server in the terminal first. A
server that cannot connect, or whose sign-in has expired, is skipped without failing the thread. If
the instance already has an MCP configuration or sign-ins of its own, they are kept, the global ones
are not used, and the server log says so. This is available on macOS and Linux only. Instances that
use the `agy` CLI sign-in as their login source are not verified for MCP sign-ins.

Every thread runs its own `agy` process, and the terminal `agy` is another. They all use the one MCP
sign-in file, and a process refreshes with the token it read when it started. When a server issues a
new refresh token each time, a process that did not do the refresh fails when it tries, and `agy`
removes that server's sign-in from the file. Sign in to that server again in the terminal, then
restart the instance's running Antigravity threads: older processes still hold the revoked token
and can delete the new sign-in. Other servers' sign-ins are not touched, and servers whose refresh
tokens stay valid are not affected.

While the global MCP configuration lists any server, even a disabled one, Antigravity does not write
titles or commit messages for that instance. Choose another model for them.

## Antigravity quota is not read by default

T3 Extend does not read your Google account's Antigravity allowances unless you ask it to. Upstream
T3 Code stopped reading them because Google says calling its internal API with your sign-in can get an
account flagged, and Google's terms do not allow using your sign-in outside the official runtime.
T3 Extend no longer does that either. When you turn on **Read quota from agy** in the Antigravity
instance's settings, T3 runs the official `agy` command's own `/usage` and shows what it prints; the
request to Google is made by `agy` itself. It is still a switch that is off by default, because it
starts `agy` and puts a copy of an account's sign-in in a private folder for a few seconds.

- **Off (default).** T3 does not run `/usage` for the instance: it does not read the account in use or
  the other saved accounts, and the **Refresh** buttons for accounts are gone. **Usage > Limits**
  shows no Antigravity allowances and no per-account rows, the same as upstream T3 Code. **Usage**
  still shows tokens and cost from Antigravity's local history. Switching accounts when a turn runs
  out of quota still works.
- **On.** The instance shows the Gemini and shared Claude/GPT allowances, with separate five-hour and
  weekly limits and their reset times, in **Usage > Limits**, as described under
  [Keep several Google accounts in one instance](#keep-several-google-accounts-in-one-instance).
  It needs agy 1.1.11 or newer. The setting that once updated other accounts automatically is gone:
  other accounts are read only when you press Refresh. A value saved for it is ignored.

A CLIProxyAPI hub does not read Antigravity accounts' quota, whatever this setting says.

## Usage and troubleshooting

- T3 Extend does not read your Google account's Antigravity allowances unless you turn on [Read quota from agy](#antigravity-quota-is-not-read-by-default); **Usage** shows tokens and cost from Antigravity's local history.
- Use **Refresh provider status** (web/desktop) or **Refresh models** (mobile) to reload models and access.
- For `SUBSCRIPTION_REQUIRED` or account restriction errors, see [Google's account plans](https://antigravity.google/docs/plans).
