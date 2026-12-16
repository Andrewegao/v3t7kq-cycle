# Refresh one model without restarting the rest

Manual `bake.yml` now accepts `model` (default `all`). A selected model runs only
its existing collector and paired publisher. The other ten collectors are
skipped; no duplicate weather collection occurs. Whole maintenance requires every
core collector to finish (success or failure, never skipped or cancelled) with ECMWF and
GFS succeeding; a failed HRRR or AIFS is carried from the last release. Skipped
collectors mean it does not run for a single-model request.

Scheduled runs have no manual input and continue to collect all eleven on the
unchanged four-times-daily schedule. Ordinary manual `model=all` also preserves
the full pipeline. Source pins, freshness/scientific admission, artifact identity,
per-model concurrency and paired compare-and-swap are unchanged. No UI or Worker
deployment capability is added.

Use a single-model refresh when a provider becomes ready later or a collector
abstained. Use the narrowly reviewed retained-publication lane instead when good
inputs already exist and only their publisher failed. Do not rerun collectors to
repair a publication-only error. Current running workflows are not interrupted.

The summary retains per-model publication outcomes; skipped unrequested models
are withheld, not claimed as freshly published. A passing single-model run does
not prove all eleven models are fresh.

## The automatic second attempt for ICON

[`icon-second-attempt.yml`](../.github/workflows/icon-second-attempt.yml) starts the `model=icon` run above by itself. It is off until the repository variable `ICON_SECOND_ATTEMPT_ENABLED` is exactly `true`; set it to anything else to stop it. The whole bake asks for ICON once every six hours, about 2 h 37 min after init, when DWD has normally not finished the newest run, so it takes the run before; a slow or broken transfer then loses that cycle until the next whole bake. The second attempt runs on a new machine, later, when the newest run is complete.

Each component bake run (about every ten minutes) requests one check. [`tools/icon-second-attempt.mjs`](../tools/icon-second-attempt.mjs) dispatches only when all of these hold:

- the newest 00/06/12/18 UTC run at least 3 h 10 min old is newer than the run in `https://weatherx.org/data/icon/index.json`;
- it is not between 35 minutes before and 15 minutes after a whole-bake slot (02:35, 08:35, 14:35, 20:35 UTC). The scheduler Worker skips a whole bake when any `bake.yml` run created in the ten minutes before the slot is still active, so this window must stay;
- no `bake.yml` run that can collect ICON is queued, pending, waiting, requested or in progress. A whole bake counts until its maintenance ends, four to five hours after it starts. A run active for more than 8 hours turns the check red;
- the last ICON-only run ended more than 10 minutes ago, and fewer than two were created since that ICON run became eligible. Manual `model=icon` runs count too.

It needs no environment and no secret: the workflow token has `contents: read` and `actions: write`, and the only write is the dispatch of `bake.yml` with `model=icon`. An attempt that collects nothing publishes nothing and ends green with ICON `withheld`; a collected run older than the served one is refused by the publisher's component gate.
