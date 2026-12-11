# Saved annotations

Annotations are project-ledger comments on immutable source ranges. They do not
write review marks, staging, context flags, review events or progress counters.
The reviewer label is attribution supplied by the user, not an authenticated
identity. Team permissions and mentions remain a separate feature.

## Identity and concurrency

Schema 4 adds `annotations` and `annotation_events`. Each annotation contains a
stable client ID, baseline, canonical file identity, exact contiguous ranges,
comment, original author, version, timestamps and an original source excerpt.
Source commit and blob identities come from the baseline's stored file/source
records. Line numbers follow Git's LF line boundaries. Signature selections use
the union of credited signature lines, excluding intervening function bodies;
ordinary line selections include all selected physical lines, even blank lines.

All writes validate service configuration, project/ledger identity, owned review
refs and the active baseline/revision under the existing locks and transaction.
Every effective annotation write increments the active baseline revision once;
edit/removal also checks the annotation version. Edits retain the original
author; separate annotation events record the editing actor and complete saved
record. Removal retains a tombstone and audit history.

`annotation_add` accepts `client_id`, `path`, `start`/`end` or `units`, `actor`
and `comment`, plus the usual active `baseline`/`revision` identity. Normal
comments require nonblank text, with a 16 KiB UTF-8 limit. Identical retries with
the same ID return the existing record without another revision or audit event,
including after removal; changed content under that ID is a conflict.
`annotation_update` takes `id`, `version`, `actor`, `comment`; `annotation_remove`
takes `id`, `version`, `actor` and retains the original anchor.

## Baseline advancement and old browser drafts

Annotations stay at the original baseline, path, source blob and ranges. They
are not automatically moved to changed source. Status lists nonremoved records
across all project baselines. Historical records retain their source excerpt
(a preview capped at 64 KiB), full range coordinates and commit identity; they
must not select those coordinates in the current baseline by accident.

Local drafts require explicit import. `annotation_add` then includes
`imported: true`, `target_baseline` and `import_commit`. The commit must match
`baselines.commit_id`, which can be a multi-source vector ID; it is not the
individual file's source commit. Unresolvable paths, missing/mismatched commits
and invalid ranges are rejected without writes. Imported legacy saved ranges
may have empty comments. Import IDs remain stable across retries/reloads, and
tombstones prevent a removed import from returning. The browser's original
draft, backup and unresolved-draft keys remain untouched and exportable.

## Upgrade and rollback

Schema 2 and 3 remain readable but cannot be written by the new engine. Stop
the service and explicitly upgrade with an exclusive private SQLite backup:

```sh
know-your-code upgrade --project PROJECT --offline --backup /absolute/new-backup.sqlite3
```

Schema 3 to 4 creates only the annotation tables and updates the schema metadata
in one transaction. Review tables, baseline identity/revision and Git refs stay
unchanged. Schema 2 also performs the existing schema 3 worktree/highlight
upgrade. Existing backup paths are never overwritten. DDL failures roll back;
the complete pre-upgrade backup remains available.

The old engine refuses schema 4. To compare an older UI, use compatible current
backend code or an isolated pre-upgrade checkpoint. Do not restore the old live
database after new writes: that would lose subsequent reviews and annotations.
