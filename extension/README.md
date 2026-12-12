# Know Your Code: E01 development extension

This is a read-only feasibility slice for an existing Know Your Code installation and initialized disposable project. It does not start the service or create, migrate, or modify review history. The companion must include the new `review_roots` operation; the published alpha.3 companion predates it and is incompatible. The development VSIX is read-only and is not a production release; Cursor and macOS compatibility have not yet been qualified.

## Install the development VSIX in Cursor

Copy `artifacts/know-your-code-review-e01-dev.vsix` to your machine. In Cursor, open the Command Palette and choose **Extensions: Install from VSIX…**, then select the file. Alternatively, if the Cursor CLI is installed and `cursor --help` confirms the option, run:

```sh
cursor --install-extension /absolute/path/to/know-your-code-review-e01-dev.vsix
```

The VSIX contains the editor extension only, not the companion, Node, the engine, a project, or review history. On the extension host, use an existing E01-compatible companion that supports `review_roots` and an existing TOML configuration pointing to an initialized project. The published alpha.3 companion is too old. With the source companion, install its dependencies and `.venv` and ensure Node 22 is on the host's PATH; a future compatible packaged companion must provide its own runtime. Set `knowYourCode.companionPath` and `knowYourCode.configPath` to their absolute host paths in user or remote-machine settings. Trust the workspace, open the Know Your Code view, and select a project. For Remote SSH, paths must refer to the remote extension host; Remote SSH and Cursor are not yet qualified.

The GUI and CLI installation pattern follows the [VS Code VSIX instructions](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#_install-from-a-vsix); check your Cursor version's CLI help before using the CLI form.

## Develop

To rebuild the development VSIX from this directory, run `npm ci` followed by `npm run package`. The artifact is written to `artifacts/know-your-code-review-e01-dev.vsix`.

Open this `extension` directory in VS Code 1.85 or newer, run `npm ci` and `npm run build`, then launch **Launch Know Your Code Extension** from Run and Debug. In the development host's user or remote-machine settings, set `knowYourCode.companionPath` to the absolute existing launcher and `knowYourCode.configPath` to the absolute existing TOML file. These are machine-local bootstrap pointers; product configuration and history remain with the companion. Source checkout launcher `bin/know-your-code` requires Node 22 on the extension host's PATH, the checkout's installed dependencies and its `.venv` engine. A packaged companion must provide its own required runtime. Paths with spaces are supported. The extension does not use VS Code's executable as Node.

Trust the workspace, open the Know Your Code Activity Bar view, and choose **Select Project**. The tree shows baseline files and reviewed-line counts (deferred lines are not reviewed). Opening a file first verifies ownership, refs, scope and a clean worktree. It uses the real file only if its saved contents and editor buffer match the engine blob exactly; an unsaved buffer or a file that differs after verification opens as a read-only baseline document. Failed ownership, recovery or clean-worktree checks stop the operation with an error. **Open Review Workspace** requests fresh verified roots and opens a generated workspace in a new window. Roots include configured sources with no eligible files and preserve repository/Cargo context. The generated workspace lives in extension storage; no current workspace or language-server settings are overwritten. Re-select the project in the new window. **Refresh** reloads status; **Setup and Diagnostics** explains configuration. No review, staging, annotation, advance, or configuration write commands are provided.

Run `npm test` for boundary tests. `npm run test:host` attempts to download an official VS Code test host into an isolated temporary cache and runs an Extension Development Host test with a disposable real-core project; it needs network access and a graphical display (or `xvfb-run`). It does not qualify Remote SSH, macOS, or historical navigation. Local Apple Silicon and Linux ARM64 Remote SSH qualification, minimum/current VS Code versions, release packaging and publisher identity remain open gates.

On POSIX hosts, cancellation and timeouts terminate the owned companion process group, with forced termination after a short grace period. Windows uses a direct-child fallback and is not qualified for this slice.
