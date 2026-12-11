# Contributing

Thanks for helping improve Review Tracker. The current alpha is a self-hosted, single-person review workbench with a Rust focus. Changes should preserve that scope and keep project ledgers, review refs, and source repository boundaries explicit.

## Development setup

Requirements are Node.js 22, Python 3.10 or later with `venv` and `pip` support, and Git. Minimal Debian/Ubuntu installs may need the matching `python3-venv` and `python3-pip` packages first.

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-runtime.txt
npm run build
```

The application is split between the Astro/React interface, the JavaScript service and CLI, and the Python review engine. Keep paths and service behavior generic; do not add private repository names, hostnames, or workstation paths to the public source or examples.

## Changes and review

- Explain the user-visible behavior or correctness issue in the pull request.
- Add or update focused tests when changing review policies, configuration validation, persistence, Git operations, or UI behavior.
- Keep generated files and machine-specific data out of commits. Do not include repository contents, SQLite ledgers, logs with private source paths, or local configuration.
- Update the README or configuration example when a user-facing command or supported setting changes.
- Update `THIRD_PARTY_NOTICES.md` and use `scripts/collect-notices.py` when a dependency or packaged runtime changes. A release must not omit a required upstream license or notice.

Before proposing a packaged runtime, build and qualify it on the target platform. The release workflow publishes only the supported native targets after their platform smoke checks pass.

## Checks

Run the JavaScript tests, Python tests, and production build from the repository root:

```sh
npm test
.venv/bin/python -m unittest discover -s tests -p 'test_*.py'
npm run build
```

## Security reports

Please follow [SECURITY.md](SECURITY.md) for vulnerability reports. Avoid including private source code or credentials in a public issue.
