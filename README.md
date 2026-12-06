# AtCoder Plus

A Chrome extension (Manifest V3) adding quality-of-life enhancements to AtCoder:

1. **Solved count column**: Adds a `Solved` column directly next to `Score` across AtCoder standings tables (including main standings and virtual standings).
2. **Upsolved (Out of Contest) section**: When **Favorites Only** is enabled on a finished contest's standings page, displays a Codeforces-style out-of-contest section right above the non-participating `-` rows. Every favorited friend (and your own account) with submissions after the contest ended appears with a `*` prefix, their upsolved score, solved count, and per-problem results (clicking any cell opens their submissions for that task).

## Installation (Chrome)

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this folder.
4. Open any finished AtCoder contest's **Standings** page and enable **Favorites Only** (`Customize` -> `Favorites Only`).

## How It Works

- Reads your logged-in AtCoder handle, favorites list, and contest end time from the page.
- Fetches each favorited user's submissions for the current contest from `/contests/<contest_id>/submissions?f.User=<handle>` (stopping pagination as soon as timestamps reach the in-contest window).
- Filters strictly to submissions after `endTime`, computes per-task upsolve scores and wrong-attempt counts (excluding `CE` and `WJ`), and caches results per contest in `sessionStorage` for 5 minutes (with a manual **Refresh** button in the section header).

## Running Tests

```bash
node --test tests/core.test.mjs
```
