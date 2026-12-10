# Fusion learned early start

`fusion-learned-early-start.yml` starts the day's learned temperature job (`fusion-learned.yml`, `task=run`) soon after the site reaches the 00 UTC run, about 09:10 UTC. GitHub delivers this repository's timed starts 5 to 15 hours late, and the site moves on to the 12 UTC run at about 21:00.

## Switch

Off until the repository variable `FUSION_LEARNED_EARLY_START` is `1`; unset or any other value skips both jobs. `FUSION_LEARNED_BAKE` must be `1` as well. The four timed slots and hand starts are unchanged.

## What one check does

Every requested `WeatherX component bake` run on `main` between 08:00 and 18:59 UTC starts one check. It asks, in this order, and stops at the first no:

1. Has this workflow already started a learned run today, or is any learned run unfinished (any task, any state)?
2. Does the public point API serve today's 00 UTC run for ECMWF, GFS and AIFS, none of them stale?
3. Did one of today's learned runs already issue the forecast (read from its job steps)?

A yes to all starts the second job, which asks everything again, re-verifies the bake run, reads the learned run list one last time and sends one start. It then waits until the new run is listed, so the next check sees it.

## What it will not do

- **Start twice for one run.** A learned run started today by the workflow token ends the day's checks, whatever became of it. A start that was sent and not confirmed (or a start job whose runner broke first) turns this workflow red, and a red run today also ends them: look at the learned run list, then start by hand if nothing is there.
- **Issue a run again.** Besides question 3, the learned job itself skips a run whose issue is stored.
- **Overlap or displace another learned job.** All learned jobs share one lock, whose newest waiting run replaces an older waiting one, so a start is sent only when nothing is unfinished. Between that last read and GitHub creating the run there are a second or two; displacing a job would take two other learned runs starting inside them.
- **Touch the bake.** It is a separate workflow with its own lock; the bake neither waits for it nor reads it.
- **Retry.** If the started run gives up, the timed slots and hand starts are the retry.

A question that cannot be answered (an API error, a short list) counts as no and leaves the check green; the next bake run asks again.

## Cost

About 7.4 bake runs an hour, so about 82 checks a day of about 16 seconds each (22 runner minutes; free on this public repository) and about 100 GitHub API requests a day: one per check, about 15 for the check that starts. The public point API gets about 20 requests a day. No new secret, token or permission: the check reads with `actions: read`, and the start job has the `actions: write` the other component-bake chains have.

To stop it, delete the variable or disable this workflow.
