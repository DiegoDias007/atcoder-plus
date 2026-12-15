# AtCoder Plus privacy policy

AtCoder Plus adds contest results, task verdicts, and profile statistics to AtCoder. This policy covers the Chrome and Firefox extensions.

## What the extension reads and sends

**Standings and tasks.** AtCoder Plus reads the contest ID, times, standings, task list, your signed-in handle, favorites, and standings filters. It uses your existing AtCoder session to request submissions and profiles from `atcoder.jp` over HTTPS. Requests can include contest IDs and individual handles. The extension uses the results to count solved tasks, show verdicts, and identify problems you and your favorites solved after a contest.

**Profiles.** When you open a profile, the extension can automatically send the viewed handle to AtCoder Problems at `kenkoooo.com` over HTTPS. This reveals which profile you visited, even if you never select the Submissions tab. Requests for submission history can include a starting timestamp. The extension also retrieves rankings, problem titles, and difficulty estimates to build the profile charts and submissions table.

As with other web requests, each service receives your IP address. The extension has no developer-operated server or tracking service. It does not sell data or use it for ads, credit decisions, or unrelated purposes.

## What stays on your device

The extension caches results to display them faster and reduce repeat requests.

- The browser's local extension storage holds profile handles, submission records, and problem data.
- AtCoder site storage holds contest submissions, recent solving activity, and profile details such as rating colors and flag image URLs. Scripts on AtCoder can access this storage.
- The tab's session storage holds task results for the contest.

The extension refreshes or replaces cached entries as you browse. Persistent entries can remain after a refresh interval expires. To clear the caches, remove the extension, close AtCoder tabs, and clear site data for `atcoder.jp`. Clearing site data can sign you out and reset site preferences. These steps do not delete records held by AtCoder or AtCoder Problems.

## Contact

For privacy questions, [open a project issue](https://github.com/DiegoDias007/atcoder-plus/issues). Issues are public. Omit personal details.
