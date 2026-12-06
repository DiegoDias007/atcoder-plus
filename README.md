# AtCoder Plus

A Chrome extension (Manifest V3) adding quality-of-life enhancements to AtCoder standings:

1. **Solved count column**: Adds a `Solved` column directly next to `Score` across AtCoder standings tables (including main standings and virtual standings).
2. **Continuous upsolved rows**: When **Favorites Only** is enabled on a finished contest's standings page, displays Codeforces-style out-of-contest rows seamlessly right below the official participants and above the non-participating `-` rows. Every favorited friend (and your own account) with submissions after the contest ended appears with a `*` prefix, their upsolved score, solved count, and per-problem results (clicking any cell opens their submissions for that task).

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

## How It Works

- Reads your logged-in AtCoder handle, favorites list, and contest end time from the page via a MAIN-world bridge (`src/page-bridge.js`).
- Fetches each favorited user's submissions for the current contest from `/contests/<contest_id>/submissions?f.User=<handle>` (stopping pagination as soon as timestamps reach the in-contest window).
- Filters strictly to submissions after `endTime`, computes per-task upsolve scores and wrong-attempt counts (excluding `CE`, `WJ`, and `WR`, and counting score penalties only on accepted tasks to match AtCoder standings), and caches results per contest in `sessionStorage` for 5 minutes (bypassed automatically when you reload the page).
