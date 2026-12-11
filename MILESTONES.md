# Milestones

Milestone tags are immutable. Compare source without resetting a working checkout or restoring an old ledger over newer reviews.

| Milestone | Tag | Commit | Scope |
| --- | --- | --- | --- |
| Standalone source extraction | `milestones/source-extraction` | `2ca0fe3d77682e73080a328f264ce631d4e0ccbe` | Generic Rust review engine and source workbench; packaging files follow in later commits. |

Release archives include a manifest identifying their exact source commit, native runtime versions and executable checksums. The public alpha tag is added after native smoke qualification. Intermediate commits and source-extraction tags are not complete release bundles.

To compare versions, use a separate clone and disposable config/data. Back up current configuration, the full data directory and repository refs before changing versions. Keep compatible current data when rolling back UI code; do not silently downgrade a database schema or discard newer review work.
