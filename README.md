# Know Your Code

Keep a whole-codebase Rust review up to date as the code changes. Unchanged lines keep their review marks as you advance through Git commits.

**Version:** `0.1.0-alpha.3`

Know Your Code is a self-hosted Git review workbench for one person. It is Rust-focused and can track review history across multiple projects and repositories. Each project has its own review ledger; the tool creates managed review worktrees and leaves development checkouts and source edits alone.

This is an alpha; Windows source runs are not qualified. The interface is in English. Reviewer names are user-entered attribution; the service does not verify identity or provide multi-user accounts, teams, or shared authorization.

![Know Your Code workbench showing a Rust file and selected review lines](assets/workbench.png)

## Features

- Review eligible lines or Rust signatures against a confirmed Git baseline.
- Carry review credit for unchanged eligible lines and reopen changed reviewed lines when the baseline advances.
- Set repository-relative include and exclude globs for each repository source.
- Keep separate history for overlapping projects, including projects that span several repositories.
- Add Markdown annotations, stage ranges, and create stored review-highlight links.
- Use Rust syntax roles and matching-bracket colors with five palette choices: VS Code Plus, Catppuccin, GitHub, Gruvbox, and Gruvbox Material. The page's light background remains white.
- Use the CLI to initialize, open, serve, stop, inspect, and validate a local service.

The tracker does not stage changes in a development checkout or push repositories. Review advances update app-owned refs and ledgers in the configured repositories.

## Install a native archive

Choose the matching **Linux ARM64** or **Apple Silicon macOS** archive and its `.sha256` file from [Releases](https://github.com/ZeshanGIT/know-your-code/releases). Verify the checksum with `sha256sum -c FILE.sha256` on Linux or `shasum -a 256 -c FILE.sha256` on macOS, then extract the archive. Keep the extracted directory together; it contains Node, the Python engine and the web app. Git must be installed.

```sh
/path/to/know-your-code/bin/know-your-code init /absolute/path/to/git-repository
/path/to/know-your-code/bin/know-your-code open
```

Add the extracted `bin` directory to `PATH` to use `know-your-code` from any directory. One service hosts all your configured projects. The initial native Linux target is Ubuntu 22.04 ARM64; macOS archives are unsigned and not notarized. Native Windows hosting is not supported in this alpha. See [PACKAGING.md](PACKAGING.md) for exact build targets and qualification boundaries.

## Run from source

The source commands below use a POSIX shell. The workflow needs Node.js 22, Python 3.10 or later with `venv` and `pip` support, and Git. Minimal Debian/Ubuntu installs may need the matching `python3-venv` package and `python3-pip` before creating the environment. Install the locked JavaScript dependencies and the Python runtime dependencies, then build the web app:

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-runtime.txt
npm run build
```

Initialize a config for one repository and open the local service:

```sh
./bin/know-your-code init /absolute/path/to/git-repository
./bin/know-your-code open
```

`init` writes a new config and refuses to overwrite an existing one. Without a repository argument it creates an empty project catalog. The default config path is `$XDG_CONFIG_HOME/know-your-code/config.toml`, or `~/.config/know-your-code/config.toml` when `XDG_CONFIG_HOME` is unset. Use the same `--config /absolute/path/config.toml` option with each command to select another config. The config file itself must be a regular file; point `--config` to the real target if it is a symlink. Symlinks in parent directories are supported.

`open` starts or reuses the service and opens its URL in a browser. Use `--no-browser` on a headless machine. `serve` runs the server in the foreground; `stop` shuts down the matching service instance.

```sh
./bin/know-your-code serve --config /absolute/path/config.toml
./bin/know-your-code stop --config /absolute/path/config.toml
./bin/know-your-code doctor --config /absolute/path/config.toml
./bin/know-your-code config show --config /absolute/path/config.toml
./bin/know-your-code config validate examples/config.toml
```

After opening a project, confirm its previewed baseline before starting a review. Set your reviewer name in Settings. It is recorded as attribution and is not an authenticated identity.

## Projects and repository scope

Copy [examples/config.toml](examples/config.toml), replace its sample repository and data paths, then validate it before use. A project has one source per repository worktree; combine that source's include patterns when you want several path areas from the same repository. Projects may overlap and still keep separate ledgers and review refs.

Each source names a fully qualified development ref and has `include`, `exclude`, `line_policy`, and `structure` settings. Globs are repository-relative and support `**`, `*`, and `?`; excludes take precedence. `text-v1` counts non-empty text lines, including comments and tests. `rust-production-v1` applies the built-in Rust production classifier and is an explicit policy, not a universal definition of production code. Rust structure can be enabled for signature-based review. Tracked regular UTF-8 text files up to 2 MiB are supported; binary files, symlinks, and submodules are skipped with a reason in the preview.

After a project has a ledger, keep its project ID, ledger ID, data location, repository identity, and app-owned review refs stable. Moving or rebinding initialized data requires an explicit offline migration.

## Open files in an editor

The configuration example includes an optional Cursor profile; set `editor = "vscode"` for VS Code. Choose the profile under **Settings → Project configuration → External editor**. Editor roots are paths on the browser computer: `checkout_roots` maps repository IDs to live checkouts, and `review_root` maps the service's managed review-worktree root. For a remote mounted service, use `source_relationship = "mounted"` and the actual client mount paths. The toolbar opens the review worktree by default; live checkout links use the separate mapping.

## Backups and recovery

Take backups during a stopped-writer window. Stop the service, then back up the config, the entire configured data directory, any explicitly configured ledger, snapshot, or worktree locations outside it, and every configured Git repository with its objects and refs. Keep these parts together. SQLite data belongs on local storage, not a network mount. Know Your Code does not provide a general restore command.

An advance spanning several repositories uses separate Git operations, so an interruption can leave a recovery operation. Dirty, staged, or conflicted review worktrees and incomplete Git operations block an advance; the app does not automatically stash, reset, or clean them. Use the recovery plan ID reported by the interrupted operation:

```sh
./bin/know-your-code recover --project rust-platform --plan PLAN_UUID --mode finish
# Use --mode rollback to restore known pre-advance refs instead.
```

The CLI and the app's **Complete update** and **Roll back update** actions require repository refs to be in known states. Unexpected external ref changes fail closed and may require manual repair. See [SECURITY.md](SECURITY.md) for the service's network boundary and [PACKAGING.md](PACKAGING.md) for source packaging details.

## Network and identity

The service binds to loopback by default. Remote browser access is intended only over a trusted private network using direct HTTP and the configured host and client-address allowlists. This alpha does not provide TLS termination, reverse-proxy support, multi-user authentication, or public hosting. See [SECURITY.md](SECURITY.md) before changing the bind address.

## Roadmap

A read-only VS Code development prototype is available around the shared review core; no extension release is available. The web interface is in maintenance mode. See the [prototype setup](extension/README.md) and [extension development plan](docs/VS_CODE_EXTENSION_PLAN.md).

## License and notices

Know Your Code is licensed under the MIT License; see [LICENSE](LICENSE). Third-party components retain their upstream licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); packaged builds include the license texts collected from the installed runtime dependencies.


## Landing page

The product landing page has its own static Astro target: use **npm run pages:dev** to preview it or
**npm run pages:build** to create **dist-pages/**. See [GITHUB_PAGES.md](GITHUB_PAGES.md) for the
manual GitHub Pages setup. Pages hosts the landing page only; it does not run the review app.
