# Sea and Air production Pages releases

The release owner uses the protected `ui-production` environment on controller `main`. Sea owns `weatherx-sea` and `sea.weatherx.org`. Air owns `weatherx-air` and `air.weatherx.org`.

## Provision independent release access

The owner issues a separate Cloudflare Pages token for each edition in the intended account, using the narrowest provider scope available for the project. Store each as an environment secret in the existing reviewer-protected `ui-production` environment on `Andrewegao/v3t7kq-cycle`.

| Edition | Pages environment secret | Approved project UUID variable |
|---|---|---|
| Sea | `SEA_PRODUCTION_PAGES_TOKEN` | `SEA_PRODUCTION_PAGES_PROJECT_ID` |
| Air | `AIR_PRODUCTION_PAGES_TOKEN` | `AIR_PRODUCTION_PAGES_PROJECT_ID` |

Issue each credential independently. A second name for the same credential provides no separation. The workflow can verify which slot it received and the project UUID returned by Cloudflare. Independent issuance and the provider-side token permissions require owner verification. Keep the existing required reviewers and protected `main` deployment policy. Build, transfer and candidate restore use their existing keys.

## Prepare an empty target

If provisioning is needed, dispatch `edition-pages-bootstrap.yml` with the edition and the exact confirmation `PREPARE:weatherx-sea:sea.weatherx.org` or `PREPARE:weatherx-air:air.weatherx.org`. Review the protected job. It creates or verifies an empty Direct Upload Pages project on branch `main` and associates the assigned hostname through the Pages API. Its receipt contains the name, UUID, hostname and association status. A pending association may require the domain owner to finish DNS.

Verify that UUID independently against the intended Cloudflare account and project. Set the corresponding `ui-production` environment variable `SEA_PRODUCTION_PAGES_PROJECT_ID` or `AIR_PRODUCTION_PAGES_PROJECT_ID` through the owner's normal review process. The release requires this independently approved UUID.

## Release one edition

Dispatch `edition-production-release.yml` with the edition, exact current `weatherx-hq/atmos` master commit, approved project UUID, previous deployment and confirmation `RELEASE-SEA:<full-sha>` or `RELEASE-AIR:<full-sha>`. For the first deployment use `initial` only when the canonical deployment and production history are both empty. For subsequent releases supply the currently successful canonical production deployment UUID. Its source must be an ancestor of the requested commit.

The read-only source job builds the production package and verifies its schema 3 receipt and public-data, account-off, billing-off profile. An encrypted artifact crosses each environment boundary. The protected release job checks the edition, run, attempt, source, target, complete file inventory and actual receipt again. The standard release, isolation and hold gates apply. Only the selected edition’s publishing step receives its Pages token. The optional bootstrap uses the same edition-specific step boundary.

The publisher validates the dedicated project, production configuration and existing canonical state, then uses the dedicated integrity-locked Wrangler 4.100.0 native Pages command from an empty directory. It requires successful canonical metadata for its own upload, verifies the served HTML hash and sealed receipt, checks the anonymous access relay, reserved routes, and Sea buoy observations or Air METAR and TAF. It verifies the immutable origin and assigned active custom host before writing a success receipt. Owner approval of this job allows the upload before these final hosted checks.

## Failure and recovery

Download the protected run's nonsecret release or incident receipt. A failed or ambiguous upload opens the edition's persistent release fuse. The controller may roll back only its own current candidate to the verified predecessor. It rechecks the restored host and canonical ID. With an empty predecessor there is no rollback target. The owner must inspect the canonical deployment and hostname, reconcile any partial release, and follow the existing fuse recovery procedure before retrying.
