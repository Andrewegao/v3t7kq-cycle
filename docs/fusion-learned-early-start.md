# Fusion learned early start

`fusion-learned-early-start.yml` starts the day's learned temperature job (`fusion-learned.yml`, `task=run`) soon after the site reaches the 00 UTC run, about 09:10 UTC. GitHub delivers this repository's timed starts 5 to 15 hours late, and the site moves on to the 12 UTC run at about 21:00.

## Switch

Off until the repository variable `FUSION_LEARNED_EARLY_START` is `1`; unset or any other value skips both jobs. `FUSION_LEARNED_BAKE` must be `1` as well. The four timed slots and hand starts are unchanged.

## What one check does

Every requested `WeatherX component bake` run on `main` between 08:00 and 18:59 UTC starts one check. It asks, in this order, and stops at the first no:

1. Is no learned run unfinished (any task, any state), and has this workflow started fewer than two today, none within three hours?
2. Can the site issue today's run? This is the learned job's own rule: the public point API serves today's 00 UTC run for ECMWF, and a GFS run, neither of them stale. GFS and AIFS move on to the 06 UTC run around midday; the job does not mind and neither does this.
3. Has no learned run today issued the forecast (read from its job steps)?

A yes to all starts the second job, which asks everything again, re-verifies the bake run, reads the learned run list one last time and sends one start. It then waits until the new run is listed, so the next check sees it.

From 19:00 to 19:59 nothing is started. If no learned run issued today's forecast, the workflow turns red, once: a person then has until 20:00, and not later, to start `task=run` by hand. The site moves to the 12 UTC run at about 20:55, and a run still issuing at that moment stores a partial forecast that cannot be replaced. With the component bake silent, or GitHub unreadable for that whole hour, the miss is not announced.

## What it will not do

- **Issue a run again.** Besides question 3, the learned job itself skips a run whose issue is stored.
- **Start again after a run that issued, or a third time.** The second start of a day needs the first to have ended without issuing, at least three hours after it began, so that late model data does not use up both. A start that was sent and not confirmed (or a start job whose runner broke first) turns this workflow red, and nothing more is sent that day: look at the learned run list, then start by hand if nothing is there.
- **Overlap or displace another learned job.** All learned jobs share one lock, whose newest waiting run replaces an older waiting one, so a start is sent only when nothing is unfinished. Between that last read and GitHub creating the run there are a second or two; displacing a job would take two other learned runs starting inside them.
- **Touch the bake.** It is a separate workflow with its own lock; the bake neither waits for it nor reads it.

The learned workflow's timed slots are not a dependable fallback: from 2026-12-07 to 12-10 all of them fired between 21:58 and 08:50 UTC, when the site is not on the day's 00 UTC run. The second start and a hand start are the fallback.

A question that cannot be answered (an API error, a short list) counts as no and leaves the check green; the next bake run asks again.

## The extra models

The members job follows the learned run in the same workflow and reads its first model about 26 minutes after the start (12-10: start 11:07, first model read by 11:34, last by 11:37). RRFS is the last to land, at 08:59 to 09:08 UTC on 12-03 to 12-10; the others land by 04:02. A 09:10 start reads RRFS at about 09:38, so nothing waits. If one is missing, `task=members` before midnight UTC picks it up; send it only when no learned run is unfinished.

## Cost

About 7.4 bake runs an hour, so about 89 checks a day of about 16 seconds each (24 runner minutes; free on this public repository) and about 190 GitHub API requests a day: two per check once issued, about 15 for a check that starts. The public point API gets about 20 requests a day. No new secret, token or permission: the check reads with `actions: read`, and the start job has the `actions: write` the other component-bake chains have.

To stop it, delete the variable or disable this workflow.
