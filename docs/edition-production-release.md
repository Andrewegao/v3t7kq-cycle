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

## Optional transport visitor admission

After the protected controller and the visitor-capable Atmos source have landed, use the **Production** environment of each approved Pages project to set an encrypted `TRANSPORT_VISITOR_CODE` before publishing that source. The dedicated Sea and Air production projects keep their Preview environments binding-free. Their separate staging projects own their own preview credentials. Project bootstrap still requires an empty project.

Use Pages Settings → Variables and Secrets → Add → Encrypt, or use `wrangler pages secret put TRANSPORT_VISITOR_CODE --project-name <project> --env production` with its private interactive prompt. Verify the project UUID and binding name/type and the absence of a preview binding. Keep the value out of release inputs, artifacts and logs. The next protected deployment picks up the change. [Cloudflare Pages secret bindings](https://developers.cloudflare.com/pages/functions/bindings/#secrets)

## Release one edition

Dispatch `edition-production-release.yml` with the edition, exact current `weatherx-hq/atmos` master commit, approved project UUID, previous deployment and confirmation `RELEASE-SEA:<full-sha>` or `RELEASE-AIR:<full-sha>`. For the first deployment use `initial` only when the canonical deployment and production history are both empty. For subsequent releases supply the currently successful canonical production deployment UUID. Its source must be an ancestor of the requested commit.

The read-only source job builds the production package and verifies its schema 3 receipt and public-data, account-off, billing-off profile. An encrypted artifact crosses each environment boundary. The protected release job checks the edition, run, attempt, source, target, complete file inventory and actual receipt again. The standard release, isolation and hold gates apply. Only the selected edition’s publishing step receives its Pages token. The optional bootstrap uses the same edition-specific step boundary.

The publisher validates the dedicated project, production configuration and existing canonical state, then uses the dedicated integrity-locked Wrangler 4.100.0 native Pages command from an empty directory. It requires successful canonical metadata for its own upload, verifies the served HTML hash and sealed receipt, checks the anonymous access relay, reserved routes, and Sea buoy observations or Air METAR and TAF. It verifies the immutable origin and assigned active custom host before writing a success receipt. Owner approval of this job allows the upload before these final hosted checks.

## Failure and recovery

Download the protected run's nonsecret release or incident receipt. A failed or ambiguous upload opens the edition's persistent release fuse. The controller may roll back only its own current candidate to the verified predecessor. It rechecks the restored host and canonical ID. With an empty predecessor there is no rollback target. The owner must inspect the canonical deployment and hostname, reconcile any partial release, and follow the existing fuse recovery procedure before retrying.

On the newly confirmed immutable deployment, the verifier permits at most two extra GETs across all smoke checks, after waits of two and five seconds. It repeats only the failed read after a recognized temporary network failure or HTTP 502, 503 or 504. A wrong receipt, mismatched HTML, invalid weather data or refused access check fails immediately. The access POST is issued once. The protected incident artifact identifies the failed immutable probe, its failure category, numeric HTTP status when received, and attempt count. It omits response bodies and transport exception text.

For an initial release with an incident, later verification against the protected build is evidence for the release owner's reconciliation. The edition workflow has no read-only step that converts an existing incident into a successful release receipt.
