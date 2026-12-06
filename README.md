# AtCoder Plus

A Chrome extension (Manifest V3) adding quality-of-life enhancements to AtCoder:

1. **Solved count column**: Adds a `Solved` column directly next to `Score` across AtCoder standings tables (including main standings and virtual standings).
2. **Continuous upsolved rows**: When **Favorites Only** is enabled on a finished contest's standings page, displays Codeforces-style out-of-contest rows seamlessly right below official participants and above non-participating `-` rows. Every favorited friend (and your own account) with submissions after the contest ended appears with a `*` prefix, their rating color, flag, and rating icon, upsolved score, solved count, direct links to each task's latest AC submission, and a hover magnifying glass link to all contest submissions for that user.
3. **Tasks page status indicators**: Displays a left-edge colored accent bar on each solved/attempted problem's letter cell alongside a right-aligned AtCoder-native verdict badge (`AC`, `WA`, `CE`, `TLE`, etc.) inside `Task Name` with instant hover tooltips on any contest's **Tasks** page (`/contests/<id>/tasks`).
4. **Profile activity heatmap**: Adds a Codeforces-style daily solved-problems calendar heatmap to user profiles (`/users/<handle>`) with a year selector (`Choose year`), hover tooltips, intensity legend, and summary stats (`solved for all time`, `solved for the last year` / selected year, and `solved for the last month`).

## Build and Install (Chrome)

```bash
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the generated `dist/` folder.
4. Open any finished AtCoder contest's **Standings** page and enable **Favorites Only** (`Customize` -> `Show favs only`).

## Development

```bash
npm run watch      # Rebuild dist/ on file changes
npm test           # Run unit tests
npm run benchmark  # Run simulated standings fetch benchmark
npm run check      # Run Biome linter and formatter checks
npm run format     # Auto-format files with Biome
```

## Project Structure

```text
src/
├── main.js                         # Route matcher and feature loader
├── background.js                   # MV3 service worker proxying AtCoder Problems API calls
├── styles/
│   └── main.css                    # Entry stylesheet bundling feature CSS
├── bridge/
│   ├── page-bridge.js              # MAIN-world bridge reading AtCoder globals
│   └── page-context.js             # Bridge subscription and reload detection
├── atcoder/
│   ├── parsers.js                  # Pure HTML/timestamp parsers
│   ├── client.js                   # Worker-pool fetcher, 429 retry, and caches
│   ├── problems-client.js          # AtCoder Problems API client with 12h incremental cache
│   └── standings-dom.js            # Standings DOM helpers, style harvester, observer
└── features/
    ├── activity-heatmap/           # User profile activity heatmap (JS + CSS)
    ├── solved-column/              # Solved count column feature (JS + CSS)
    ├── tasks-status/               # Tasks page accent bar + verdict badges with hover tooltips (JS + CSS)
    └── upsolve-standings/          # Continuous upsolved rows feature (JS + CSS)
```

## How It Works

- Runs at `document_end`, reads your logged-in AtCoder handle, favorites list, Favorites Only state, and contest end time via the MAIN-world bridge (`src/bridge/page-bridge.js`), and waits until AtCoder's standings table (`#standings-tbody`) renders before starting any upsolve network requests so AtCoder's own `standings/json` load is never rate-limited.
- Persists per-user contest upsolve submissions in a bounded LRU `localStorage` cache (5-minute freshness TTL) with stale-while-revalidate: cached rows paint immediately as soon as the table mounts while stale or missing users revalidate in the background.
- Fetches out-of-contest submissions from `/contests/<contest_id>/submissions?f.User=<handle>` using a paced AIMD adaptive concurrency pool (default 3 workers with 250ms minimum launch spacing, halving concurrency down to 1 with jittered exponential backoff up to 3 retries on HTTP 429 and ignoring pre-429 in-flight responses during recovery), prioritizing the logged-in user and recently active upsolvers first, and using per-user submission ID watermarks to stop pagination early during refreshes (falling back to a full pass if any cached verdict is `WJ`/`WR`).
- Filters strictly to submissions after `endTime`, computes per-task upsolve scores and wrong-attempt counts (excluding `CE`, `WJ`, and `WR`, and counting score penalties only on accepted tasks to match AtCoder standings), and defers uncached non-participant `/users/<handle>` profile hydration (cached 24 hours in `localStorage`) until submission fetches finish and the standings table is harvested.
- On `/contests/<contest_id>/tasks`, paints cached task statuses immediately from `sessionStorage` and revalidates in the background via `/contests/<contest_id>/submissions/me` (stopping pagination early once all tasks are accepted).
- On `/users/<handle>`, loads the user's activity from the AtCoder Problems API v3 (`kenkoooo.com`) via the MV3 background service worker: fetches only the last 365 days plus `ac_rank` (all-time solved count) on initial load, fetches older calendar years on demand when chosen in the dropdown, and persists compact per-day unique solved problem lists in an LRU `localStorage` cache with a 12-hour freshness TTL and incremental delta refreshes.
