# Sea planner forecast

The `sea-planner` catalog component serves Shanghai–Singapore screening forecasts at `/data-atmos/sea-planner/`. Its 00 and 12 UTC cycles are independent of the weather map and whole-release schedule. A release carries the current and previous run so an open browser can finish its pinned read.

## Rollout and recovery

1. Qualify the exact Atmos producer and Passage Planner on a dedicated Sea staging preview. Its sealed forecast must match the run, byte count and SHA-256 of the candidate file. Verify all five Shanghai–Singapore departure options in a fresh browser, including arrival-time weather and risk.
2. Review this controller and record its digest from `python3 tools/sea-planner-refresh.py digest`. Set repository variables `PRODUCTION_SEA_PLANNER_CONTROLLER_SHA256` and `PRODUCTION_SEA_PLANNER_ATMOS_SHA` to the reviewed digest and a qualified exact Atmos commit on master. Both jobs must see these values. The source check uses the existing `atmos-source-read-ui` read key.
3. Dispatch `sea-planner-refresh.yml` with `mode=qualify`. This exercises the authenticated source checkout, regional NOAA collection, field and route coverage checks, and one-day forecast artifact transfer without publishing.
4. After review, set `PRODUCTION_SEA_PLANNER_ENABLED=true` and dispatch `mode=publish` for the first production component. The publishing job uses the existing production environment and its approved component publisher pin. Confirm that the final public readback reports the intended run and exact SHA-256, then verify the live Sea interface.

The primary slots are 04:45 and 16:45 UTC. Recovery slots at 05:25 and 17:25 UTC check the public, hash-verified run before collecting. A cycle uses 74 NOAA regional requests, paced at least 10 seconds apart. No source or publishing credentials are in the artifact. The prior component remains active if collection, immutable staging, remote byte comparison or catalog compare-and-swap fails. A post-promotion readback failure is ambiguous and calls for inspection of the active catalog before any recovery. Setting the enable variable to `false` stops scheduled collection and publication. The browser expires data at 18 hours from the model initialization.

The November 30 staging run used 7,119,751 input bytes and produced a 3,775,410-byte JSON file. Two retained runs per immutable component add about 0.46 GB per 30 days before storage retention. Existing map-component garbage collection excludes Sea. Forecast reads use the shared data edge. Standard hosted runner minutes in this public controller repo are free under GitHub's published billing policy.
