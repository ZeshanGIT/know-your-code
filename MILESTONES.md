# Milestones

Milestone tags are immutable. Compare source without resetting a working checkout or restoring an old ledger over newer reviews.

| Milestone | Tag | Commit | Scope |
| --- | --- | --- | --- |
| Standalone source extraction | `milestones/source-extraction` | `2ca0fe3d77682e73080a328f264ce631d4e0ccbe` | Generic Rust review engine and source workbench; packaging files follow in later commits. |
| Native alpha packaging | `milestones/release-packaging` | `2967bb101bd43ad39078ad233e2d1e5e9b9d3429` | Pinned dependencies, native bundle and notice collection, release CI and Linux ARM64 qualification; Mac qualification and publication remain pending. |

The immutable `v0.1.0-alpha.1` tag points to `4bebe9aa68ddbe8db3b06a84ea4244f4e4282464`. Its native release workflow failed before packaging because the Python test command used a system interpreter without the installed virtual-environment dependencies. It produced no release or assets; the qualified application runtime was unaffected. The corrected release driver was tagged as `v0.1.0-alpha.2`.

The immutable `v0.1.0-alpha.2` tag points to `8ae43d25abd1f83e7198e4d9a80e8c921f046f2c`. Its Linux ARM64 native job passed, but three macOS test fixture failures prevented the native release workflow from publishing any assets. The alpha.3 candidate corrects those portable fixtures without changing application runtime behavior.

Release archives include a manifest identifying their exact source commit, native runtime versions and executable checksums. Intermediate commits and source-extraction tags are not complete release bundles.

To compare versions, use a separate clone and disposable config/data. Back up current configuration, the full data directory and repository refs before changing versions. Keep compatible current data when rolling back UI code; do not silently downgrade a database schema or discard newer review work.
