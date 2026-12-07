# AtCoder Plus

A Chrome extension that brings Codeforces-style standings, task verdicts, and profile analytics to AtCoder.

### Solved Count & Continuous Upsolved Rows

See how many problems everyone solved at a glance, plus `*` upsolved rows for your friends right inside **Favorites Only** standings.

![AtCoder Plus Standings with Solved Column and Upsolved Rows](docs/images/standings.png)

### Contest Task Status Indicators

Spot your `AC`, `WA`, and `TLE` verdicts instantly on any contest's **Tasks** page.

![AtCoder Plus Tasks Page Status Indicators](docs/images/tasks.png)

### Profile Activity Heatmap

Track daily solving streaks and yearly progress on any user's AtCoder profile.

![AtCoder Plus Profile Activity Heatmap](docs/images/activity-heatmap.png)

### Profile Problem Ratings

Visualize solved problems by AtCoder difficulty tier right on the profile page.

![AtCoder Plus Profile Problem Ratings Chart](docs/images/problem-ratings.png)

### Profile Submissions Tab

Browse any user's recent and historical submissions right from their profile page with sortable columns and pagination.

![AtCoder Plus Profile Submissions Tab](docs/images/user-submissions.jpg)

## Build and Install (Chrome)

```bash
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome and enable **Developer mode** (top-right).
2. Click **Load unpacked** and select the generated `dist/` folder.
3. Visit any AtCoder standings, tasks, or user profile page. To see upsolved rows on finished contests, enable **Favorites Only** (`Customize` -> `Show favs only`).

## Development

```bash
npm run watch      # Rebuild dist/ on file changes
npm test           # Run unit tests
npm run benchmark  # Run simulated standings fetch benchmark
npm run check      # Run Biome linter and formatter checks
npm run format     # Auto-format files with Biome
```

## Feature Details

- **Solved count column**: Adds a `Solved` column next to `Score` across main and virtual standings tables.
- **Continuous upsolved rows**: On finished contests with **Favorites Only** enabled, displays out-of-contest `*` rows below official participants and above non-participating `-` rows, complete with rating colors, flags, rating icons, upsolved scores, direct links to each task's latest AC submission, and a hover magnifying glass to all contest submissions for that user.
- **Tasks page status indicators**: Adds a left-edge colored accent bar on each solved/attempted problem's letter cell alongside a right-aligned AtCoder-native verdict badge (`AC`, `WA`, `CE`, `TLE`, etc.) with hover tooltips on `/contests/<id>/tasks`.
- **Profile activity heatmap**: Adds a daily solved-problems calendar heatmap to `/users/<handle>` with a year selector (`Choose year`), hover tooltips, intensity legend, and summary stats (`solved for all time`, `solved for the last year` / selected year, and `solved for the last month`).
- **Profile problem ratings**: Displays an AtCoder-colored difficulty distribution bar chart of all solved problems directly below the activity heatmap on `/users/<handle>`.
- **Profile submissions tab**: Adds a `Submissions` tab to `/users/<handle>` (and links to it from `/users/<handle>/history`) showing paginated, sortable submissions with problem titles, languages, scores, code sizes, verdicts, execution times, detail links, and on-demand older history loading.

## Project Structure

```text
src/
├── background.js                   # MV3 service worker with payload projection, ETag 304 cache, and dedup
├── entries/
│   ├── standings.js                # Standings route entry point
│   ├── tasks.js                    # Contest tasks route entry point
│   └── profile.js                  # User profile route entry point
├── styles/
│   ├── standings.css               # Standings feature CSS bundle
│   ├── tasks.css                   # Tasks feature CSS bundle
│   └── profile.css                 # Profile feature CSS bundle
├── shared/
│   └── dom.js                      # Shared DOM, SVG, and tooltip helpers
├── storage/
│   ├── kv-store.js                 # chrome.storage.local / localStorage KV adapter
│   └── lru.js                      # Bounded LRU persistence helper
├── bridge/
│   ├── page-bridge.js              # MAIN-world bridge reading AtCoder globals
│   └── page-context.js             # Bridge subscription and reload detection
├── atcoder/
│   ├── parsers.js                  # Pure HTML/timestamp parsers
│   ├── client.js                   # Worker-pool fetcher, 429 retry, and caches
│   ├── problems-client.js          # AtCoder Problems API client with compact incremental cache
│   └── standings-dom.js            # Standings DOM helpers, style harvester, observer
└── features/
    ├── activity-heatmap/           # User profile activity heatmap (JS + CSS)
    ├── problem-ratings/            # User profile problem ratings bar chart (JS + CSS)
    ├── solved-column/              # Solved count column feature (JS + CSS)
    ├── tasks-status/               # Tasks page accent bar + verdict badges with hover tooltips (JS + CSS)
    ├── upsolve-standings/          # Continuous upsolved rows feature (JS + CSS)
    └── user-submissions/           # User profile Submissions tab (JS + CSS)
```

## How It Works

- Loads route-scoped minified JS and CSS bundles per page (`standings`, `tasks`, `profile`) at `document_end`.
- On standings pages, reads your logged-in AtCoder handle, favorites list, Favorites Only state, and contest end time via the MAIN-world bridge (`src/bridge/page-bridge.js`), and waits until AtCoder's standings table (`#standings-tbody`) renders before starting any upsolve network requests so AtCoder's own `standings/json` load is never rate-limited.
- Persists per-user contest upsolve submissions in a bounded LRU `localStorage` cache with batched writes and an age-adaptive freshness TTL (5 minutes for contests under 24 hours old, up to 24 hours for contests older than 30 days) with stale-while-revalidate on reload: cached rows paint immediately as soon as the table mounts while stale or missing users revalidate in the background.
- Fetches out-of-contest submissions from `/contests/<contest_id>/submissions?f.User=<handle>` using a paced AIMD adaptive concurrency pool (default 3 workers with 250ms minimum launch spacing, halving concurrency down to 1 with jittered exponential backoff up to 3 retries on HTTP 429 and ignoring pre-429 in-flight responses during recovery), prioritizing the logged-in user and recently active upsolvers first, and using per-user submission ID watermarks to stop pagination early during refreshes (falling back to a full pass if any cached verdict is `WJ`/`WR`).
- Filters strictly to submissions after `endTime`, computes per-task upsolve scores and wrong-attempt counts (excluding `CE`, `WJ`, and `WR`, and counting score penalties only on accepted tasks to match AtCoder standings), and defers uncached non-participant `/users/<handle>` profile hydration (cached 24 hours in `localStorage`) until submission fetches finish and the standings table is harvested.
- On `/contests/<contest_id>/tasks`, paints cached task statuses immediately from `sessionStorage` and revalidates in the background via `/contests/<contest_id>/submissions/me` (stopping pagination early once all tasks are accepted).
- On `/users/<handle>`, loads activity, problem ratings (lazy-loaded near the viewport via `IntersectionObserver`), and submissions from the AtCoder Problems API v3 (`kenkoooo.com`) through the MV3 background service worker with pre-IPC payload projection, `ETag`/`304` conditional caching, and cross-tab request deduplication, caching string-table compacted user data in `chrome.storage.local` with a 12-hour freshness TTL and incremental delta refreshes.
