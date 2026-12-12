# Know Your Code: VS Code extension development plan

Date: 2026-12-12. Status: E01 read-only development prototype qualified on Linux ARM64; later milestones remain proposed. No VSIX or production platform support is claimed.

The product direction is agreed: retain a shared review core, make VS Code the primary development experience, and keep the web interface in maintenance mode initially. The technical design and milestones below are the proposed implementation contract.

## 1. Product boundary

Build a native review extension around the existing Git, worktree, configuration and ledger behavior. Preserve existing projects and review history. Do not port the entire web interface into a webview or rewrite the engine in TypeScript merely to run inside VS Code.

Web maintenance means correctness, security, dependency compatibility and necessary core compatibility fixes. It does not mean implementing every extension feature in the browser. The public landing page remains a separate static target. Retiring the web client later is a separate decision.

Initial scope remains English, single-person and Rust-focused. Reviewer names are attribution, not authenticated identities. Team review, accounts, mentions, cloud synchronization and Java/C++/TS/JS support remain separate work. Planning this extension does not authorize changes to any live review project, service or baseline.

## 2. Starting point and reusable code

The inspected starting commit is `234c5786a9ded74348dcc5649f126ccab51d5033`. The published native alpha is tagged `v0.1.0-alpha.3` at `18358ce04fdd8e43d11f3ebe9dfdae4f3b09d143`; the landing checkpoint is `milestones/landing-page` at `caf423331221437e6b0f871549506f5d17386f19`.

| Existing component | Reuse | Boundary to establish |
| --- | --- | --- |
| [service_engine.py](../service_engine.py) | Git baseline vectors, line mapping, marks, staging, annotations, stored highlights, owned worktrees, recovery, SQLite transactions | Authoritative review semantics; no extension-side SQLite writes or alternative Git update implementation |
| [engine.py](../engine.py) | Rust eligibility and structure helpers | Continue using the same classification policy in both clients |
| [service-core.mjs](../src/server/service-core.mjs) | TOML validation, project identity, config digest and engine invocation | Separate host-independent configuration/client code from HTTP checks incrementally; current synchronous subprocess functions must not run on the extension-host event loop |
| [review-tracker.mjs](../review-tracker.mjs) | `projects`, `doctor`, config operations and `request --project ID --action ACTION` with JSON stdin | Use as the first companion-process adapter; it already injects and checks project identity |
| [service API](../src/pages/api/service/%5B...route%5D.js) | Existing browser access to the same core | Preserve its current network boundary; it is not a new authenticated remote API |
| [native packaging](../PACKAGING.md) | Frozen Python engine, runtime provenance, notices and fresh-install qualification | Produce extension-host-specific companion bundles without requiring the web server to run |

Current configuration version is **2**, service catalog protocol is **2**, and ledger schema is **4**. These are different version domains. A new extension bridge must negotiate capabilities and supported versions rather than equating them or silently upgrading a ledger.

The current native products are qualified for Apple Silicon macOS and Linux ARM64. The Python engine uses `fcntl`; a Windows VSIX cannot be produced by simply repackaging that binary.

## 3. Architecture and process ownership

```mermaid
flowchart LR
  X[Native VS Code extension] --> A[Async companion client]
  A --> C[Shared config and review core]
  W[Maintenance web client] --> S[Existing HTTP adapter]
  S --> C
  L[Existing CLI] --> C
  C --> G[Git refs and owned review worktrees]
  C --> D[Existing project ledgers and history]
```

Keep this in the same repository. Add `extension/` with its own manifest, TypeScript sources and extension tests, plus `docs/` contracts. Leave the Astro app and Python engine in place initially. Introduce a small shared client/config boundary only as needed; a repository-wide package move is not a prerequisite.

The extension is a **workspace extension** (`extensionKind: ["workspace"]`). Its companion process, Git, TOML and SQLite run on the machine that owns the workspace. A local workspace uses the local engine; a Remote SSH window uses the remote engine. The UI is contributed through VS Code APIs.

Start with one asynchronous child process per CLI request. Use executable-plus-argument arrays and JSON stdin, not shell command strings. Existing synchronous code may run inside that child, not in the extension host. Bound output, handle exit codes and timeouts, dispose listeners, coalesce reads and discard late results after a project/window switch. Do not introduce a daemon or persistent JSON-RPC server until profiling demonstrates a need.

For the first vertical slice, select an existing compatible installation explicitly. For an installable public extension, package a minimal companion runtime from the same source revision. Initially it may include the required Node runtime, CLI/config modules and frozen engine; exclude the Astro server/browser assets. Existing config saves invoke a Node callback while holding a Python lock, so an engine-only bundle is not yet an established capability. Do not assume VS Code's `process.execPath` is an ordinary Node executable or that its Node version matches the bundled Node 22 runtime.

The extension should work with the web service stopped. Sharing a core does not require HTTP or a listening port. Preserve existing HTTP protections for users who also run the web app; do not relax Host/Origin checks to accommodate an extension.

## 4. Native review experience

| Need | Proposed VS Code surface |
| --- | --- |
| Select a configured product/project | Quick Pick and a compact project selector; show project and baseline identity |
| Find files and remaining review work | Activity Bar review view with a scoped file tree, filters and progress; normal editor navigation remains available |
| Read Rust | Normal file editors in the actual review worktree; use the user's theme and language tooling |
| Review/stage a selection | Editor context menu and Command Palette commands, with discoverable editor actions where suitable |
| Review/stage a whole file | Separately named whole-file commands; never silently broaden an empty selection |
| Review state | Subtle gutter/overview-ruler decorations, accessible labels and a compact status-bar summary |
| Annotate a range | Native comment threads backed by the existing annotation records |
| Inspect staging, annotations and history | Native tree/list views and focused commands; a small webview only if a proven requirement cannot be served natively |
| Advance or recover | Explicit preview, confirmation and recovery commands using the existing engine plan IDs |
| Compare with development | Native diff editors; development files are clearly distinguished from reviewed baseline files |

Do not promise an arbitrary floating toolbar over the text editor: the initial design uses supported extension APIs. Do not build another syntax highlighter, file editor, search palette or bracket matcher. Installed Rust tooling can supply language navigation; the extension must still work for review without requiring Rust Analyzer or automatically installing it.

Create an explicit **Open Review Workspace** command. E01 must add or establish a verified bridge operation enumerating every configured source’s owned current review-worktree root, including sources with no eligible files. The current catalog omits these roots; `materialize` verifies and returns a root for a requested current baseline file only. Do not derive ownership from directory naming in the extension. The command opens a dedicated window/workspace using the full verified owned R worktree roots, one per configured source. Preserve Cargo workspace context and normal file URIs so language tooling can operate. Do not silently replace the user's current workspace or rewrite language-server settings. Multi-repository projects use multiple review roots; project scope still controls which files count toward review.

## 5. Selection provenance: the main correctness gate

The authoritative text is the baseline Git blob, not an arbitrary open buffer. Every actionable selection must bind to:

- Engine installation/config identity, project ID, ledger ID and config digest.
- Baseline ID and revision, source/repository identity, repository-relative path and blob ID.
- The current document URI/version and the selected eligible baseline lines or signature units.

For the first release, review mutations are allowed only from the current owned R worktree when its document content matches the engine's baseline content. An unsaved edit, changed file, stale baseline, foreign worktree, historical snapshot, excluded file or unresolved recovery state must disable the affected action with a useful explanation. A development file may offer **Open baseline version**, but its selection must never be reinterpreted as baseline line numbers.

Check document identity and content before submitting an action; validate expected baseline/blob identity at the shared boundary and let the engine enforce revision/config checks. Conservatively reject mismatched line endings until a tested normalization policy exists. Never grant credit based only on a matching filename, current branch name or coincident line number.

Convert VS Code's zero-based, end-exclusive selections to the engine's baseline line representation once in a tested helper. A selection ending at column zero of the next line must not include that next line. Define empty-selection commands explicitly as **current line** or **whole file**; do not guess. Filter against eligible lines and preserve signature-unit semantics. Clear or invalidate captured selection state after edits, project switches or baseline changes.

History can use read-only virtual documents carrying exact historical content. Current review worktrees remain real files for language tooling; do not replace them with virtual documents. Decorations are derived state, not evidence that a write committed.

## 6. Shared contracts, writers and compatibility

Before enabling writes, document the supported operation allowlist, request/response shapes and error codes in a versioned bridge contract. Cover catalog/config, status/file, operation status, materialization, marks, staging, annotations, stored highlights, advance preview/apply and recovery. Raw `_context` is assembled from validated host-side configuration, not accepted from a link, comment or arbitrary workspace payload.

Reuse the existing config lock, project lock, SQLite transaction, config digest and baseline/revision compare-and-swap checks across CLI, web and extension. A queue in one extension window is not a cross-process lock. Keep SQLite on local storage beside the owning engine, not on a network-mounted directory.

On a stale revision/config error, reload and require a new user action; never silently retry a review mutation. Refresh after successful writes, on focus/activation, and with a bounded status check while the review view is active so changes from the web or another window appear. Reconcile against engine state rather than assuming file watchers observe every SQLite change.

Transport cancellation does not prove an in-flight mutation was cancelled. Use operation identity and the existing recovery mechanism to reconcile uncertain results, especially for advances. Do not automatically repeat a write after a timeout. Reuse annotation version/client-ID behavior where available; do not claim all existing operations are idempotent.

Keep annotation source anchors and audit history immutable as today; displaying a thread on newer code must not silently relocate its original evidence. Treat Markdown as untrusted display content, not executable command links. Removing an annotation does not remove review credit, and annotating does not grant credit.

Existing TOML remains the authority for repository scopes, reviewer, projects and durable product preferences. Add an extension namespace only through a tested compatible config change. VS Code's theme/keybindings remain editor settings. Any unavoidable machine-local pointer to the TOML/companion installation must be documented as bootstrap information, not a second copy of review configuration. UI recency/collapsed views may live in extension storage; ledgers and review history may not.

Schema upgrades remain explicit, stopped-writer and backed up. Extension activation must never upgrade a database. A newer incompatible engine/client must stop with version guidance. Engine changes needed for the extension also get the maintenance web client compatibility check; editor-specific interactions do not require a browser equivalent.

## 7. Local, remote and platform scope

| Environment | First-release treatment |
| --- | --- |
| Desktop VS Code on Apple Silicon macOS | Primary local qualification target |
| Desktop VS Code connected to Linux ARM64 through Remote SSH | Primary remote qualification target; engine and ledger stay on the remote host |
| Local Linux ARM64 | Qualified companion/VSIX target, with a desktop smoke check before claiming support |
| macOS Intel, Linux x64, Alpine, native Windows | Separate native-runtime, locking and installation qualification; do not publish a universal VSIX that implies support |
| Browser-only vscode.dev / virtual filesystem workspaces | Unsupported initially because the engine requires Git/process/filesystem access; browser clients attached to a remote host are a separate qualification |
| Cursor / other VS Code-derived editors | Manual VSIX compatibility assessment after the VS Code MVP; do not promise marketplace access or identical API support |

A Mac client connected to the remote Linux host uses that host's existing project/config/history. This is one review authority, not synchronization. A separate local Mac project stays separate unless an explicit migration/sync design is later approved. VS Code Settings Sync must not copy a live SQLite database or machine-specific filesystem paths between hosts.

Use VS Code resource URIs and workspace authority in the extension. Existing browser editor profiles/path translation remain valid for the web client; do not use browser mount mappings to reinterpret remote extension-host paths. Handle spaces, Unicode, case differences and multiple roots explicitly.

## 8. Staged delivery and acceptance

Create a normal commit and immutable tag only after each milestone passes its gate. Record exact SHA, supported client/engine versions, ledger/config compatibility and rollback procedure in MILESTONES.md. The names below are proposed future tags, not existing completed work.

| Milestone / proposed tag | Work | Acceptance gate |
| --- | --- | --- |
| E01 `milestones/vscode-e01-read-only` | Minimal extension, existing companion adapter, trusted config/project selection, file tree, status, open actual R workspace | Fresh disposable project opens locally; verified all-source roots include empty sources; engine runs off the extension event loop; baseline text matches; no review writes or service auto-start |
| E02 `milestones/vscode-e02-review` | Freeze shared bridge contract, native selection/file review/staging/pending commands, decorations and refresh | Exact-line/end-column-zero and eligibility tests; wrong/dirty/live/historical documents rejected; two windows plus web/CLI yield one valid write and explicit stale handling; no duplicate ledger |
| E03 `milestones/vscode-e03-annotations` | Native annotations, staging queue/commit/removal, history and stored highlight navigation | Annotation version conflicts, cancel/reopen and original anchors preserved; staging is not review credit; pending clears only the intended staged portions; links cannot open arbitrary filesystem paths or execute commands |
| E04 `milestones/vscode-e04-advance` | Native baseline preview/apply, reopened report and recovery UX | Added/modified reviewed lines reopen; unchanged credit survives; delete/rename/exclusion semantics match engine; dirty worktree and interrupted multi-repository advances retain existing fail-closed recovery; stale preview requires confirmation again |
| E05 `milestones/vscode-e05-package` | Minimal bundled companion, platform VSIXs, Remote SSH, onboarding/config editing, diagnostics, trust and version guards | Fresh extracted/installed VSIX works with Git but without user-installed Python/Node or a running portal; actual remote authority/path behavior passes; fonts/themes/editor do not depend on the web client |
| E06 `milestones/vscode-e06-prerelease` | Release documentation, exact artifact provenance/notices, reproducible CI, Marketplace preparation | Install/update/uninstall and existing-ledger continuity pass; no automatic schema changes; source/tag/VSIX checksums and runtime versions recorded; user accepts normal review workflow |

E01 is the feasibility slice. Do it before a broad module reorganization or extension release engineering. If the companion boundary or R-workspace navigation proves awkward, resolve that before adding more UI.

For E03, a copied review reference must work against a matching configured engine/project/ledger. Preserve existing short stored-highlight IDs. Extension URI handlers must validate identity, source and baseline, with no executable path/command embedded in the URL. Do not claim a browser URL works with a stopped web service, or that a link automatically transfers local history to another host. Cross-machine link routing is a later feature unless E05 explicitly qualifies it.

## 9. Packaging, trust and release obligations

Use a stable publisher/extension identity and public VS Code APIs. Select the minimum supported VS Code version from the APIs actually used, then test that version and current stable. Record rather than guess the supported extension-host runtime.

Require Workspace Trust before reading workspace-controlled configuration, launching Git/the companion, provisioning worktrees or mutating state. Restricted Mode may show static onboarding only; a hidden menu item is not sufficient protection, so command handlers enforce the same guard. Validate paths and actions from command arguments, URI handlers and Markdown. Do not execute repository-provided helper commands or download arbitrary binaries from workspace settings.

Package native companions for the **extension host's** OS/architecture, including Remote SSH. Prefer platform-specific VSIXs with pinned bundled runtimes over an opaque first-run download. Preserve real upstream license texts and build inventories; include no private source, config or review data. A newly bundled companion is rebuilt and tested from the same tagged source, not copied from a developer installation. Keep Git as an explicit prerequisite.

Start distribution with an installable prerelease VSIX. Marketplace publisher ownership, supported publishing authentication and any Open VSX distribution are release gates to resolve before public extension publication. Do not assume GitHub credentials authorize Marketplace publishing. This plan itself does not publish an extension or alter the existing alpha assets.

## 10. Verification and rollback

Use small synthetic Git repositories and isolated config/data roots for implementation. Never use a real project ledger as a test fixture. Reuse core tests; add extension tests for behavior at the boundary rather than tests that repeat implementation details.

Essential evidence:

1. Core contract tests cover identity/config/revision mismatches, error propagation and interrupted/replayed operations. Add blob/provenance validation tests when that boundary is implemented.
2. Extension Development Host tests cover native commands, URI/path mapping, selection conversion, decorations/comments and disposal after window/project switches. Use official extension-test tooling instead of relying solely on mocked `vscode` APIs.
3. A focused writer-race test uses the web/CLI and extension against the same disposable project. Credits, annotation versions, stage removal and recovery must agree in both clients.
4. One local Apple Silicon and one Remote SSH Linux ARM64 end-to-end path; additional advertised hosts require their own fresh-install evidence. Test Restricted Mode and a missing/incompatible companion.
5. UI iteration uses one or two Mac-sized desktop captures at 1280×800 CSS, DPR 2, and owner feedback. No phone matrix. Wider testing is reserved for persistence, concurrency, Git/ref and release-runtime risks.

Rollback the extension/client code without restoring older review data. Retain the shared core and current ledger where versions are compatible. A schema-changing milestone needs a separate explicit backup/migration and backward-compatibility plan before release; do not promise a code tag alone reverses data migrations. Uninstall removes extension UI, not user ledgers, Git refs, review worktrees or configuration. Cleanup is a separately confirmed action.

## 11. Implementation routing and first assignment

Primary owns architecture, core/data contracts, acceptance and milestone checkpoints. Use GPT-6.1 Terra High helpers for extension implementation, investigation, tests, verification and bookkeeping; GPT-6.1 Sol High owns primary and advisor review of consequential contract or provenance changes. No Luna, silent model substitution or fast mode. Resume existing contexts where practical and keep write scopes disjoint.

The qualified development prototype is **E01 only**: establish a responsive asynchronous companion connection and open an existing disposable review project in a native R workspace. No live-ledger migration, write commands, Marketplace publication, new language support or web UI redesign is part of that slice.

## 12. Source references and open gates

Verified against the repository starting point and official documentation on 2026-12-12:

- [VS Code UX guidance](https://code.visualstudio.com/api/ux-guidelines/overview) and [webview limits](https://code.visualstudio.com/api/extension-guides/webview#should-i-use-a-webview): use native surfaces where suitable.
- [Extension hosts](https://code.visualstudio.com/api/advanced-topics/extension-host) and [remote extensions](https://code.visualstudio.com/api/advanced-topics/remote-extensions): execution location, filesystem authority and platform selection.
- [Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust): manifest declarations and handler-level enforcement.
- [VS Code API](https://code.visualstudio.com/api/references/vscode-api): selections, decorations, comment controllers, workspace operations and URI handlers; exact APIs to be pinned during E01/E02.
- [Extension testing](https://code.visualstudio.com/api/working-with-extensions/testing-extension): Development Host tests.
- [Publishing and platform-specific VSIXs](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platform-specific-extensions): native target selection and publishing gates.

Unresolved qualification items are the minimum VS Code version, exact minimal companion file set, performance of one-shot requests, final publisher identity/authentication, and non-ARM64/native Windows support. These have explicit milestone gates; they are not claims of current support or reasons to rewrite the proven review engine up front.
