# Third-party notices

Know Your Code includes or uses third-party software and design assets. Each component remains subject to its upstream license. The source repository does not vendor `node_modules` or Python packages. Release inventory covers runtime dependencies and packages present in compiled browser/SSR assets; for build-graph packages, it copies only license and notice files from source `node_modules`, not package code. The generated inventory links to the full collected texts in `third_party_licenses/`.

Run `scripts/collect-notices.py` as part of packaging. It copies upstream license files from the installed runtime trees and writes a package inventory. It stops with an actionable error if a component lacks a discoverable license or notice file. Include the bundled Node.js distribution's full root `LICENSE` (which includes its third-party notices), any `LICENSES/` directory supplied with that distribution, Python's full standard-library `LICENSE.txt`, and PyInstaller's `COPYING.txt` (which contains its bootloader exception).

If an installed npm package omits its notice file, pass `--npm-license-override PACKAGE@VERSION=FILE` only with the exact upstream license or notice text for that package and version. The collector does not synthesize license text from package metadata.

## Direct assets and notable dependencies

| Component | Use | Upstream license or attribution |
| --- | --- | --- |
| Inter Variable, via `@fontsource-variable/inter` | Interface font | SIL Open Font License 1.1; font package includes the upstream license text. |
| Space Grotesk Variable, via `@fontsource-variable/space-grotesk` | Interface font | SIL Open Font License 1.1; font package includes the upstream license text. |
| Monaco Editor, via `monaco-editor` | Local TOML settings editor | MIT; its upstream license file is collected with the JavaScript runtime. |
| Tree-sitter WebAssembly runtime and Rust grammar, via `web-tree-sitter` and `tree-sitter-rust` | Rust syntax roles and bracket matching | MIT; upstream license files are collected with the JavaScript runtime. |
| `highlight.js` | Rust syntax fallback | BSD 3-Clause; upstream license file is collected with the JavaScript runtime. |
| Python `tree-sitter`, `tree-sitter-rust`, and `unidiff` | Rust classification and structured diff parsing | Their installed distribution license files are collected for packaged runtimes. |
| PyInstaller | Frozen Python engine in packaged runtimes | GPL-2.0-or-later with the PyInstaller bootloader exception; include its complete `COPYING.txt`. |

Astro console color helpers use `picocolors@1.1.1`, an API-compatible alias for the `piccolore@0.1.3` import. The published `piccolore` package declares ISC but omits its license text; the alias uses `picocolors`' genuine upstream ISC `LICENSE`, which the release collector includes.

The syntax palettes adapt color values to Know Your Code's local token roles. The upstream theme implementations are not copied into the application.

- **VS Code Plus:** color references from [Microsoft VS Code's default themes](https://github.com/microsoft/vscode/tree/main/extensions/theme-defaults/themes), under the repository's [MIT license](https://github.com/microsoft/vscode/blob/main/LICENSE.txt).
- **Catppuccin:** color references from the [Catppuccin palette](https://github.com/catppuccin/palette/blob/main/palette.json), released under [MIT](https://github.com/catppuccin/palette/blob/main/LICENSE).
- **GitHub:** color references from [Primer's GitHub VS Code theme](https://github.com/primer/github-vscode-theme), licensed [MIT](https://github.com/primer/github-vscode-theme/blob/main/LICENSE).
- **Gruvbox:** color references from [morhetz/gruvbox](https://github.com/morhetz/gruvbox/blob/master/colors/gruvbox.vim); the upstream README identifies its license as [MIT/X11](https://github.com/morhetz/gruvbox#license).
- **Gruvbox Material:** color references from [sainnhe/gruvbox-material](https://github.com/sainnhe/gruvbox-material/blob/master/autoload/gruvbox_material.vim), licensed [MIT](https://github.com/sainnhe/gruvbox-material/blob/master/LICENSE).

Source-only checkouts do not include downloaded runtime dependencies or release assets. Release collection also reads PyInstaller's `COLLECT-00.toc`, records the native files actually copied into the frozen engine, resolves their OS-package or CPython provenance, and copies the associated license notices into `third_party_licenses/native/`. Unresolved native provenance stops collection. This inventory is limited to bundled native files and their build-host package notices.
