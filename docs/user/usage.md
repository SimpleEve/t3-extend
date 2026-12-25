# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent in **Settings → Providers → Usage access** (web/desktop). Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## Read usage from the CLI

Run these commands on the machine hosting your T3 Code server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
t3 usage limits
t3 usage tokens
t3 usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Check an earlier reply

Select **Request details** below a reply to inspect its model, timing and cache readings.
The chat header shows when the agent is waiting for the model, responding, running tools,
working in the background or waiting for you. After two minutes without model progress,
the header flags the pause. Time spent waiting for input or tools is excluded.

## Check the last turn

Select the context ring next to the composer. The blue bar shows context usage. The percentage
beside **Cache hit rate** shows how much of the last request’s input came from the cache.
Reasoning tokens are included in output.
Choose **View breakdown** for a closer look at Claude Code, Codex or Antigravity context.
Antigravity estimates the share of each category from its latest generation record.

Open **Response details** to see the model reported for each response, up to the latest 32
available entries. The amber markers highlight name changes. Aliases, model variants and
routing can all change a name. The data source appears above the list.

Claude uses the main assistant’s messages, Antigravity reads its local session record,
and Pi and omp show a response model when the underlying service provides one.
A client-reported model alone leaves the response model unconfirmed. For Codex, enable
[Observe response models](./providers-codex.md#check-the-model-a-response-reported)
on the instance first.

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines). Every provider block folds from its heading (T3 Extend): the folded heading keeps the name, the account count and the tightest window's share left, red at 10% or less and amber at 25% or less. Antigravity's machine groups fold the same way. Which blocks are folded is remembered on each device.

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Select a usage window under an account to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
  - **Antigravity** (T3 Extend): Quota is not read unless you turn on **Read quota from agy** in the instance's settings. T3 then runs the agy CLI's own `/usage` command (agy 1.1.11 or newer) and shows what it prints, and sends no request to Google itself. Until then Usage shows no Antigravity limits and your accounts' quotas are not listed, as in upstream T3 Code; switching accounts when a turn runs out of quota still works. With it on, an instance that keeps several Google accounts shows **All accounts** first, followed by the account in use (marked **Current**) and the rest in order of when their quota returns. The account in use is read when Usage is opened or you press Refresh, never in the background; the others are read only when you press Refresh, so they show their last reading with "read 3h ago". A window whose reset has passed counts as refilled, an out-of-quota account shows 0% until it is back, and a reading older than half an hour loses its pace marks and says it may be out of date. An account that has not been in use or refreshed since adding it shows "No reading yet". A small badge beside each account's name shows its subscription plan as Google reports it, such as **Pro** or **Ultra**, and is left out when Google names none.
- **Context ring and speed** (T3 Extend): The ring beside the composer's send button always shows how full the context window is. Select it to see the numbers, the point where the provider compacts on its own, the speed of the last turn, and a **Compact now** button, which sends the same `/compact` you could type. The tokens-per-second figure beside it is approximate: it divides the output the provider reported for that turn by the time spent writing, not running tools, and it appears only for providers that report output per turn.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage providers → Add hub**, choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

## Connect an HTTP quota source

Open **Settings → Providers → Usage providers → Add HTTP source** with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
