# Token Games on your laptop

The [hub Setup page](https://token-games.exe.xyz/) has the one-command installer and the manual commands for macOS, Linux and Windows. The installer downloads this app, sets up missing tools, and starts it.

For manual setup, install Node.js 22+ (including npm) and AgentsView, then start the daemon with `agentsview daemon start`. To get and start the app:

```sh
git clone https://github.com/SteffenPL/token-games-app.git
cd token-games-app
npm run start
```

If you downloaded the workspace ZIP, extract it and run `npm run start` in its `app` folder instead. On Windows PowerShell, use `npm.cmd run start`. Git enables optional project exports. Betterleaks can be installed when reviewing an upload.

Open the loopback URL it prints. The app prefers port 4173 and selects another free port if necessary. The app opens on Setup. The AgentsView tab links to the session browser and controls its daemon. The daemon serves both the UI and API. Closing npm leaves it running. From an SSH tunnel, forward the AgentsView port as well as the app port to browse its UI.

## Measure spend

The session list and pickers default to today from 10:00 until 17:00 in your local time zone. The end time is exclusive. Edit the times, choose a date and time range, or select all dates to find older work. Refresh to see lifetime estimates for the matching sessions. AgentsView needs time for its first index. Start a capture to measure a round, then stop it when the round ends. The capture includes metered activity across the laptop, including background work and workers. AgentsView assigns usage to the round by its recorded timestamp. A call crossing a boundary can fall entirely on one side. Stop closes the window at the next whole second, then the workspace rescans local sources to include recently written usage. Wait for the final measurement before recording your number. The capture stays available across page reloads while the npm server is running. A partial estimate includes only the priced portion. Unavailable means there are no usable figures.

Stop keeps the result locally. **Review and submit** also stops the capture and opens a review. Give the round a title and optionally add sessions. The total combines the capture with each selected session’s own measured spend before Start. Work after Stop is excluded. Cancel keeps the stopped capture. Sign in only if you want to send the title, number and coverage to the hub. You can also give organizers the number yourself.

## Share selected sessions

Open Uploads and sign in with your existing hub email and password. Select individual sessions or the current sessions in a project. “Never upload” exclusions are saved on this laptop and apply across workspace ports. Open an older workspace address once to import exclusions previously saved by that browser. Optionally include current text files from the session’s working directory or checkout root, or opt in to reviewed repository history from the checked-out revision. Review the paths, omissions and exact prepared content before confirming. Betterleaks scans locally by default. You can install it on demand, or explicitly skip it for this preview and confirm the unscanned upload. Basic masking still applies. Before preview, the app replaces Base64-like strings of 4,096 or more encoded characters with `[large Base64 omitted]` in transcripts and project exports. Your local originals stay intact. Both you and staff can see the scan status. Repeat selection and review to share later sessions. You can view and delete your uploads on the hub. Staff can view uploaded sessions.

Project exports contain UTF-8 text. The preview lists omissions, including symlinks, binary files and files over 256 KiB. A folder snapshot considers up to 1,000 paths. Each snapshot or history export has a 2 MiB review budget. If history exceeds that budget, upload the snapshot alone.

The downloaded workspace contains the address of the hub that built it. The standalone clone uses the conference hub at `https://token-games.exe.xyz`. For a different hub, set `TOKEN_GAMES_HUB_URL` to your hub origin before starting npm. Use HTTPS for remote hubs. Loopback HTTP works for local testing.

The workspace discovers the AgentsView daemon on loopback. For an installation that requires API authentication, set `TOKEN_GAMES_AGENTSVIEW_TOKEN` in the npm server environment. To select another local archive, set `AGENTSVIEW_DATA_DIR` before starting the app. `AGENTSVIEW_BIN` selects the executable. If set, `TOKEN_GAMES_AGENTSVIEW_URL` must match the daemon origin reported by that CLI.
