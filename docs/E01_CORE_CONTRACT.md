# E01 review-root discovery contract

Status: development, not yet released. This action extends the existing CLI/engine; it does not change the HTTP API, ledger schema, config version or catalog protocol.

Use the existing companion's `request --project PROJECT --action review_roots` with JSON standard input containing the **current** integer `baseline` and `revision`. The CLI validates and injects `project_id`, `ledger_id` and the current `config_digest`; supplied identity fields must match. No caller supplies raw engine `_context`. An older alpha companion reports an unknown/unsupported action; the client should explain that a compatible companion is required rather than infer roots from paths.

Successful output:

```json
{"project_id":"project","ledger_id":"ledger","config_digest":"...","baseline":1,"revision":0,"roots":[{"source_id":"source","repository_id":"repo","commit_id":"...","review_ref":"refs/heads/...","path":"/absolute/verified/review/worktree"}]}
```

The roots are ordered by source ID and include every current baseline source, including sources with no eligible files. Each path is an existing, owned review worktree validated against its marker, Git registration, common repository, branch/ref, baseline commit and clean index/worktree. This is a checked snapshot, not a permanent reservation: another process or user can change a worktree after the response. Editor operations must revalidate before writes; E01 itself grants no review credit.

The engine takes the existing configuration flock, rechecks the on-disk digest, then takes the project flock and uses a read-only SQLite snapshot. It checks request identity, current baseline/revision, pending recovery and configured scope/bindings before returning roots. Missing/changed configuration, missing baseline or ledger, old schema, stale or absent baseline/revision, pending recovery, changed scope, tampered/missing worktrees, refs or markers fail closed. No project/ledger/worktree is provisioned and no database schema, review marks, stages or refs are changed. Existing lock files may be created and existing Git checks can refresh index stat metadata.

This read-like action intentionally follows the locked action path instead of the unlocked status/file read list. A client should reload and ask for a new action after stale state; it must not silently retry mutations. Existing schema upgrades remain explicit offline operations. The contract does not authorize extension-side SQLite writes, user-workspace edits or direct ref updates.
