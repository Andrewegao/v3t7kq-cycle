# Rehearsing shared map files in staging

The library functions `prepare` and `inspectPrepared` accept the final option
`{allowMapReferences: true}` for ECMWF and GFS maps with a schema 2
`references-v1` layout. The default is off. The CLI and workflows leave it off.
`activatePrepared` rejects these catalogs even when the caller requests that option.

The catalog authenticates each component manifest. The component authenticates a
routing document that maps each logical file to the same path in a specific
physical root. The reader checks the model, path, size and SHA-256 of every file.
It checks the predecessor manifest identities declared in the routing document
without copying entire predecessor components.

The limits are 20,000 files, 2 MiB per file, 16 predecessor roots, 256 KiB for the
component manifest and 4 MiB for the routing document. The existing combined
preparation budget is 40 GiB. Validation rejects traversal, queries, encoded
paths, duplicate or colliding paths, cross-model references and mismatched bytes.

Preparation checks the source files before writing to staging. It preserves the
original controls, copies just the referenced files using immutable staging writes
and verifies each copy by reading it back. The independent staging inspection
checks every file again. A failed copy can leave unselected files in staging.
It produces no completed receipt. Receipts count logical files and bytes.

This rehearsal adds a source read, staging write and verification per file, plus
the independent inspection. Measure elapsed time and requests before considering
activation. Qualify all readers, restoration, publishing, retention and rollback
before issuing a routed catalog. Keep every referenced root available while
any retained version depends on it, including after a rollback.

Run the synthetic tests locally with `node --test tests/routed-component-copy.mjs`.

## Optional batch rehearsal

With the built-in rclone transport, a caller can pass both
`allowMapReferences: true` and `batchMapReferences: true` to `prepare`.
Both options default to false. No workflow or CLI selects them. This option
covers staging preparation only. Independent inspection still hashes each
staged file separately. Activation continues to reject routed candidates.

Each batch has at most 256 exact keys and 32 MiB of declared bytes. It uses four
transfers, a hard byte limit and a fresh verification directory. Preparation
reserves another 64 MiB of disk for the upload snapshot and readback, plus room
for both controls. Every downloaded file must have the expected key, size and
SHA-256. A failed copy can leave unselected immutable keys but no receipt.

Existing staging keys are skipped on upload and must pass the same byte checks.
New uploads use `If-None-Match: *` to protect against concurrent creation. A
precondition conflict aborts preparation. The manifests are uploaded separately
after all payloads pass readback. Qualify provider behavior and the full workflow
time budget before using this option beyond synthetic tests.
