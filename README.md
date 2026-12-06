# Token Games on your laptop

The [hub Setup page](https://token-games.exe.xyz/) has the one-command installer and manual commands for macOS, Linux, and Windows. The installer downloads this app, sets up missing tools, installs the `tg` command for your user, and starts the app.

For manual setup, install Node.js 22+ (including npm) and AgentsView, then start the daemon with `agentsview daemon start`. To get and start the app:

```sh
git clone https://github.com/SteffenPL/token-games-app.git
cd token-games-app
npm run install-cli
npm run start
```

On Windows PowerShell, use `npm.cmd` for both commands. Git enables optional project exports. Betterleaks can be installed when reviewing an upload.

Open the loopback URL it prints. The app prefers port 4173 and selects another free port if necessary. The app opens on Setup. The AgentsView tab links to the session browser and controls its daemon. The daemon serves both the UI and API. Closing npm leaves it running. From an SSH tunnel, forward the AgentsView port as well as the app port to browse its UI.

## Use Token Games from a terminal

Run `tg help` to see the available commands.

Start and stop local usage capture with:

```sh
tg capture start
tg capture stop
```

The Token Games app must be running. `stop` finalizes and prints the estimate; open the local Capture page to review or submit it.

### Connect LunaRoute

Open your [LunaRoute page](https://token-games.exe.xyz/lunaroute), copy your assigned token, then save it with:

```sh
tg lunaroute login
```

Switch Claude routing on, launch Claude, then restore the previous settings. Codex routing lasts one launch.

```sh
tg lunaroute claude on
claude
tg lunaroute claude off
tg lunaroute codex run
```

Claude routing stores the gateway and token in your Claude user settings until you switch it off. Pass Claude arguments directly to `claude`. For Codex, use `tg lunaroute codex run -- --resume` or run `codex` directly for normal settings.

Choose a model with Claude Code’s `--model` option or Codex’s `/model` picker. `tg lunaroute models` lists featured choices; check the [live LunaRoute catalog](https://docs.lunaroute.com/models/) for current availability and IDs.

### System One

Use `tg systemone models` for supported decision and extraction models. Choose one by setting `model` in your request JSON. Pipe a request to `tg systemone decide` to get its answer as JSON. On macOS or Linux, use `tg systemone decide < request.json`. In Windows PowerShell, use `Get-Content -Raw request.json | tg systemone decide`.

### Uninstall

Run `tg uninstall` in a terminal. It asks before removing the installed command and PATH entry, and offers to remove legacy `sysone` command files if it finds them. It separately asks whether to delete the local LunaRoute key, usage receipts, upload exclusions, and downloaded Betterleaks folders. It does not delete your Token Games checkout, AgentsView data, or Claude Code/Codex config. To revoke LunaRoute access on the hub, ask an organizer to disable your account under **Administration → Users**.

Each completed System One request contributes one content-free receipt under `~/.token-games/decision-receipts`. Capture counts the answers and the provider’s reported input/output tokens using the request completion time. The reference estimate is $0.038 per million input tokens for Clef Flash and $0.035 for Djev, with free output. Missing usage or pricing makes the capture partial or unavailable. Unknown request outcomes are recorded without a retry. The decision game fee multiplies this estimate by `TOKEN_GAMES_DECISION_MULTIPLIER` (a nonnegative whole number, default 1, set when starting the app). Round submissions use the combined AgentsView and decision reference estimate. Keep agent tools calling `tg systemone decide` directly so a second adapter does not report the same System One usage as agent spend.

## Measure spend

The session list and pickers default to today from 10:00 until 18:00 in your local time zone. The end time is exclusive. Edit the times, choose a date and time range, or select all dates to find older work. Refresh to see lifetime estimates for the matching sessions. AgentsView needs time for its first index. Start a capture to measure a round, then stop it when the round ends. The capture includes metered activity across the laptop, including background work and workers. AgentsView assigns usage to the round by its recorded timestamp. A call crossing a boundary can fall entirely on one side. Stop closes the window at the next whole second, then the workspace rescans local sources to include recently written usage. Wait for the final measurement before recording your number. The capture stays available across page reloads while the npm server is running. A partial estimate includes only the priced portion. Unavailable means there are no usable figures.

Stop keeps the result locally. **Review and submit** also stops the capture and opens a review. Give the round a title and optionally add sessions. The total combines the capture with each selected session’s own measured spend before Start. Work after Stop is excluded. Cancel keeps the stopped capture. Sign in only if you want to send the title, number and coverage to the hub. You can also give organizers the number yourself.

## Share selected sessions

Open **Local sessions → Select sessions to upload** and sign in with your hub account. The picker defaults to today from 10:00 to 18:00 in your local time zone; change the range to find other sessions. In-range sessions start selected. Changing the range hides out-of-range sessions and restores their previous choices if they return to the range. “Never upload” exclusions are saved on this laptop and apply across workspace ports.

The scan reviews redacted session content locally. Sessions that fail preparation or scanning are skipped and counted; sessions too large or otherwise impossible to prepare show a reason. You can inspect redacted content before choosing **Upload**. If Betterleaks is unavailable, use the explicit basic-masking option only after reviewing that unscanned preview. Before preview, the app replaces Base64-like strings of 4,096 or more encoded characters with `[large Base64 omitted]` in transcripts and project snapshots. Your local originals stay intact.

Repository sharing is a separate opt-in, off by default. It sends every committed Git ref and its full reachable history, including binary files. Git ignore rules do not limit it. Later uploads send only missing Git objects and updated refs. The review identifies each repository and the transfer size; it does not redact Git object contents. Repositories without Git history cannot be shared. You can inspect and download shared Git bundles, or remove them, from **Git repository shares** on the hub. Both you and staff can see your session uploads.

Project snapshots contain UTF-8 text. Their preview lists omissions, including symlinks, binary files and files over 256 KiB. A folder snapshot considers up to 1,000 paths and has a 2 MiB review budget. Git bundles have a 96 MiB transfer limit.

The one-command installer configures the app for its hub. The standalone clone uses the conference hub at `https://token-games.exe.xyz`. For a different hub, set `TOKEN_GAMES_HUB_URL` to your hub origin before starting npm. Use HTTPS for remote hubs. Loopback HTTP works for local testing.

The workspace discovers the AgentsView daemon on loopback. For an installation that requires API authentication, set `TOKEN_GAMES_AGENTSVIEW_TOKEN` in the npm server environment. To select another local archive, set `AGENTSVIEW_DATA_DIR` before starting the app. `AGENTSVIEW_BIN` selects the executable. If set, `TOKEN_GAMES_AGENTSVIEW_URL` must match the daemon origin reported by that CLI.

## Investment Challenge

Open Investment Challenge for practice markets and your private final tokens. After playing all 20 rounds, open Capture → Review and submit. Choose the final, token suffix and completed run under **Submit to**. Review the laptop-wide spend, any earlier sessions, coverage and optional cumulative UTC amounts. The title stays in the hub. The arena uses the submitted total as the replay fee source. Transcripts and individual model requests stay local.

For a CLI or orchestrator, sign in on the running laptop app. Set `TOKEN_GAMES_APP_URL` to its printed loopback origin if it uses a port other than 4173. Use the same app for each command.

    tg investment start
    tg investment stop
    tg investment runs
    tg investment review ASSIGNMENT RUN "Final round" > reviewed.json

Show the review document to the attendee. After their confirmation, run the following. Retry the identical document after a connection failure.

    tg investment submit --confirm < reviewed.json

### Attach costs after a game

On the laptop you used to play, choose **Provide LLM costs** on the completed training or final attempt. Open the local cost review and sign in with your workshop account. A final requires the account that owns the scenario assignment. The review identifies the attempt by its Game ID.

Review the laptop capture, or select the sessions used for this attempt if you did not start a capture. Selected-session costs are a partial estimate and can include work outside the game. Check the amount, coverage and any timed breakdown before attaching. Only the reviewed cost data goes to the arena; this action does not upload sessions. After confirmation, **Back to game stats** opens that attempt’s statistics.

If the handoff expires, start again from the completed game. If the local app is on another port, use the port printed by its launcher. If your running app predates the game-cost page, finish any active capture you need before restarting it with the current installer.


From **Play Investment Game**, choose an agent market, start the game, then click **Start capture** before handing the prompt to your agent. Keep the local game tab open. It shows live laptop spend and a table of settled rounds. When the arena settles round 20, the laptop stops the capture and displays its cost review in the game. Timestamped usage is matched to the arena’s settlement times. If you already ran `tg investment start`, choose **Use running laptop capture**. Confirm to attach the measured amount. Direct arena play also supports manual cost entry.

The participant UI in `valley/` is bundled with the laptop app. The player API forwards market requests to the hosted arena, where credentials, decisions and scores are validated. The CLI and the game use the same local meter.

### Submit a game capture from an agent

Start the signed-in laptop app. In the game prompt, ask the agent to run `tg capture start` before the first game request. After the terminal response, run `tg capture stop`, then `tg capture submit --game GAME_ID`. Keep the laptop app open until submission succeeds. The command prints the hub receipt and can be retried for the same game.

For practice, pass the prompt's scenario, practice session and attempt number as environment variables `ARENA_PRACTICE_SCENARIO`, `ARENA_PRACTICE_SESSION` and `ARENA_PRACTICE_ATTEMPT`. A final uses the same `ARENA_SCENARIO_TOKEN` as gameplay. Keep credentials out of logs. The submission uses the stopped laptop-wide capture, including metered subagent and decision-model activity within that window.
