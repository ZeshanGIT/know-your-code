# Packaging and release builds

Know Your Code `0.1.0-alpha.1` is a single-person, self-hosted alpha. Release archives target **Linux ARM64** and **macOS ARM64**. Build each archive natively on its matching operating system. The builder rejects x64 hosts and does not cross-compile.

Each archive includes the Astro server and browser assets, only the Node packages traced from the shipped server and CLI, a native Node 22 executable, and the Python review engine frozen with PyInstaller. The target machine needs Git on `PATH`; it does not need Node or Python. The release smoke test checks this by exposing only Git through `PATH` after extraction.

## Run an archive

Download the archive for the matching ARM64 platform and verify its checksum before extracting it:

```sh
sha256sum -c know-your-code-v0.1.0-alpha.1-linux-arm64.tar.gz.sha256
tar -xzf know-your-code-v0.1.0-alpha.1-linux-arm64.tar.gz
cd know-your-code-v0.1.0-alpha.1-linux-arm64
./bin/know-your-code version
./bin/know-your-code init /absolute/path/to/git-repository
./bin/know-your-code open
```

For macOS, use the `macos-arm64` archive name and the platform checksum file. `init` writes a new local config and refuses to overwrite one. `open` starts the service and opens its URL; use `--no-browser` on a headless machine. The service binds to loopback by default. This release has no user authentication, so keep it on the local machine and do not expose it to a shared or public network.

The bundle's `bundle-manifest.json` records the Node, Python, PyInstaller, parser, and executable hashes. `runtime-dependencies.json` lists traced server and CLI Node packages and the one verified optional `debug` color peer omitted from the bundle. `THIRD_PARTY_NOTICES.md` and `third_party_licenses/` contain collected upstream licenses and notices for external server/runtime dependencies, npm packages compiled into the server or browser assets, the bundled runtimes, and collected native libraries.

The workflow targets native Ubuntu 22.04 ARM64 and macOS 15 ARM64 runners. A platform is qualified only after its release job and extracted-archive smoke test pass. No lower glibc baseline or earlier macOS minimum is claimed. Windows builds are not provided.

## Build from source

Use Node 22, Python 3.10 or later, Git, and a native ARM64 host. Install the pinned Python build requirements, then run the release script from the source root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-build.txt
.venv/bin/python scripts/release.py --output-dir /tmp/know-your-code-release
```

The release script runs a clean `npm ci`, the JavaScript and Python test suites, and an Astro build into a temporary directory. It freezes the Python engine, traces external server and CLI dependencies with the pinned build-only `@vercel/nft`, inventories npm packages compiled into the server and browser assets for their license and notice files, copies the allowlisted runtime files and full upstream notices, writes a native `.tar.gz` archive and SHA-256 sidecar, then extracts the archive into a disposable directory for the end-to-end smoke test. It refuses a build whose Node trace contains an unclassified warning or references an unapproved source path. No live config, runtime state, ledger, reviewed repository, worktree, history, vault files, or source test fixture is packaged.

Astro may embed the build root in generated server debug metadata. Published assets therefore come only from the release workflow's clean public-repository checkout on GitHub Actions. A local archive built from a developer workspace is for qualification only and must not be published.

The local system Node installation must include its upstream license text. If the Node executable is separate from the license location, pass both paths explicitly; for example on Ubuntu:

```sh
.venv/bin/python scripts/release.py \
  --output-dir /tmp/know-your-code-release \
  --node /usr/bin/node \
  --node-root /usr/share/doc/nodejs
```

The source CI workflow runs on pushes to `main` and pull requests with read-only repository permission. It runs `npm ci`, the JavaScript and Python suites, and an Astro build on Ubuntu 22.04 x64. The release workflow uses the native `ubuntu-22.04-arm` and `macos-15` runners, Node `22.23.5`, and Python `3.12.10`; each native job runs the full release checks and smoke test. Pushing a `v*` tag that exactly matches `package.json` creates a GitHub prerelease. A manual workflow run can publish only when it is started from a matching tag and `publish` is checked. Publication has `contents: write`; normal build jobs have read-only repository permission. Existing releases are not overwritten.

Maintainers may reuse an already-qualified isolated Astro build without rerunning source checks by passing both `--dist /absolute/path/to/dist` and `--skip-source-checks`. This path still rebuilds the native engine, regenerates licenses, creates a new archive, and runs the fresh-install smoke test. The supplied `--dist` must be generated from the same source revision being released.

## Verification boundaries

`scripts/smoke-fresh-install.py` extracts only the supplied release archive into a new temporary directory. It creates a tiny independent Rust Git repository and temporary XDG config/data paths, initializes a project and baseline, exercises mark/stage/annotation and baseline advancement, restarts the local loopback service, requests the health endpoint and Astro landing page after both starts, and confirms saved state survives the restart. Its cleanup targets only that temporary service and data. It does not read, stop, or clean a user's existing Know Your Code service or repository.

The smoke test is a bounded packaging check. It does not qualify Windows, x64, public hosting, authentication, lower Linux library baselines, or earlier macOS versions.
