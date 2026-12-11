# Security policy

Review Tracker is a self-hosted application for one person. It is designed to run on the same machine as its Git repositories, with the service bound to `127.0.0.1` by default.

The optional remote-access configuration supports direct HTTP on a trusted private network with host and client-address allowlists. It does not provide TLS, reverse-proxy header handling, multi-user authentication, team authorization, or verified reviewer identity. A reviewer name is an attribution value entered by the user. Do not expose this alpha to the public internet or treat a review link as authorization.

The application stores review ledgers, snapshots, annotations, configuration, and app-owned Git refs. Keep SQLite data on local storage. Stop the service before copying its config, data directory, and tracked repositories for a consistent backup.

## Reporting a vulnerability

Please do not publish an unpatched vulnerability in a public issue. If GitHub private vulnerability reporting is enabled for this repository, use it. Otherwise, contact the maintainer through a private channel and include the affected version, environment, and reproduction steps. Do not send private source code or credentials unless they are essential and the channel is appropriate.

The maintainer will acknowledge the report and coordinate a fix and disclosure timeline with the reporter.
