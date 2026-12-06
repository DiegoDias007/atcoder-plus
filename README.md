# AtCoder Plus

A Chrome extension (Manifest V3) adding quality-of-life enhancements to AtCoder:

1. **Solved count column**: Adds a `Solved` column directly next to `Score` across AtCoder standings tables (including main standings and virtual standings).
2. **Continuous upsolved rows**: When **Favorites Only** is enabled on a finished contest's standings page, displays Codeforces-style out-of-contest rows seamlessly right below official participants and above non-participating `-` rows. Every favorited friend (and your own account) with submissions after the contest ended appears with a `*` prefix, their rating color, flag, and rating icon, upsolved score, solved count, direct links to each task's latest AC submission, and a hover magnifying glass link to all contest submissions for that user.
3. **Tasks page status highlighting**: Highlights solved problems in soft green and attempted-but-unsolved problems in soft red on any contest's **Tasks** page (`/contests/<id>/tasks`).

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
npm run watch   # Rebuild dist/ on file changes
npm test        # Run unit tests
npm run check   # Run Biome linter and formatter checks
npm run format  # Auto-format files with Biome
```

## Project Structure

```text
src/
├── main.js                         # Route matcher and feature loader
├── styles/
│   └── main.css                    # Entry stylesheet bundling feature CSS
├── bridge/
│   ├── page-bridge.js              # MAIN-world bridge reading AtCoder globals
│   └── page-context.js             # Bridge subscription and reload detection
├── atcoder/
│   ├── parsers.js                  # Pure HTML/timestamp parsers
│   ├── client.js                   # Worker-pool fetcher, 429 retry, and caches
│   └── standings-dom.js            # Standings DOM helpers, style harvester, observer
└── features/
    ├── solved-column/              # Solved count column feature (JS + CSS)
    ├── tasks-status/               # Tasks page solved/attempted row highlights (JS + CSS)
    └── upsolve-standings/          # Continuous upsolved rows feature (JS + CSS)
```

## How It Works

- Reads your logged-in AtCoder handle, favorites list, and contest end time from the page via the MAIN-world bridge (`src/bridge/page-bridge.js`).
- Fetches each favorited user's submissions concurrently from `/contests/<contest_id>/submissions?f.User=<handle>` (stopping pagination as soon as timestamps reach the in-contest window), at most once per page load.
- Filters strictly to submissions after `endTime`, computes per-task upsolve scores and wrong-attempt counts (excluding `CE`, `WJ`, and `WR`, and counting score penalties only on accepted tasks to match AtCoder standings), hydrates rating decorations for non-participants from `/users/<handle>` (cached 24 hours in `localStorage`), and caches contest results in `sessionStorage` for 5 minutes (bypassed automatically on page reload).
- On `/contests/<contest_id>/tasks`, paints cached task statuses immediately from `sessionStorage` and revalidates in the background via `/contests/<contest_id>/submissions/me` (stopping pagination early once all tasks are accepted).
