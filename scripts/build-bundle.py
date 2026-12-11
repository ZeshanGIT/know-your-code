#!/usr/bin/env python3
"""Assemble a native ARM64 Know Your Code runtime from explicit build inputs."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import platform
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path
from pathlib import PurePosixPath

APP = Path(__file__).resolve().parents[1]
RUNTIME_VERSIONS = {
    "tree-sitter": "0.26.1",
    "tree-sitter-rust": "0.24.2",
    "unidiff": "1.0.1",
}
PYINSTALLER_VERSION = "6.22.3"
NODE_MAJOR = 22
SKIP_DIRS = {
    ".git",
    ".cache",
    "__pycache__",
    ".venv",
    ".review-snapshots",
    "logs",
    ".bin",
}
SKIP_NAMES = {"config.toml", "runtime.json", "service.log"}
SKIP_ENDINGS = (
    ".sqlite",
    ".sqlite3",
    ".sqlite-wal",
    ".sqlite-shm",
    ".sqlite3-wal",
    ".sqlite3-shm",
    ".sqlite-journal",
    ".sqlite3-journal",
    ".db",
    ".db-wal",
    ".db-shm",
    ".db-journal",
    ".log",
    ".pem",
    ".key",
    ".p12",
    ".pfx",
)


def target_platform() -> tuple[str, str]:
    system = platform.system()
    machine = platform.machine().lower()
    if system == "Linux" and machine in ("aarch64", "arm64"):
        return "linux-arm64", "linux-arm64"
    if system == "Darwin" and machine in ("arm64", "aarch64"):
        return "macos-arm64", "darwin-arm64"
    raise ValueError(
        "Release builds must run natively on Linux ARM64 or macOS ARM64; "
        f"found {system} {platform.machine()}"
    )


def ignored(_directory: str, names: list[str]) -> set[str]:
    skip: set[str] = set()
    for name in names:
        lower = name.lower()
        if (
            name in SKIP_DIRS
            or lower in SKIP_NAMES
            or lower.startswith(".env")
            or lower.endswith(SKIP_ENDINGS)
        ):
            skip.add(name)
    return skip


def copy_tree(source: Path, destination: Path) -> None:
    """Copy an allowlisted tree while refusing links into other workspaces."""
    root = source.resolve(strict=True)
    for parent, dirs, files in os.walk(source, followlinks=False):
        omitted = ignored(parent, dirs + files)
        dirs[:] = [item for item in dirs if item not in omitted]
        for name in dirs + [item for item in files if item not in omitted]:
            item = Path(parent) / name
            if item.is_symlink() and (
                os.path.isabs(os.readlink(item))
                or not item.exists()
                or not item.resolve().is_relative_to(root)
            ):
                raise ValueError(
                    f"Non-relocatable or external symlink is not allowed: {item}"
                )
    shutil.copytree(source, destination, symlinks=True, ignore=ignored)


def traced_package_root(path: Path, node_modules: Path) -> Path | None:
    try:
        resolved = path.resolve(strict=True)
        relative = resolved.relative_to(node_modules.resolve(strict=True))
    except (OSError, ValueError, RuntimeError):
        return None
    parts = relative.parts
    if not parts:
        return None
    nested_indexes = [index for index, part in enumerate(parts) if part == "node_modules"]
    start = nested_indexes[-1] + 1 if nested_indexes else 0
    if start >= len(parts) or parts[start] in (".bin", ".cache"):
        return None
    end = start + (2 if parts[start].startswith("@") else 1)
    if end > len(parts):
        return None
    return node_modules.joinpath(*parts[:end])


def copy_traced_node_modules(
    dist: Path, node: Path, destination: Path, manifest_path: Path
) -> dict[str, object]:
    node_modules = (APP / "node_modules").resolve(strict=True)
    trace_script = APP / "scripts/trace-runtime.mjs"
    trace_json = subprocess.check_output(
        [str(node), str(trace_script), str(dist)], cwd=APP, text=True
    )
    trace = json.loads(trace_json)
    packages: set[Path] = set()
    for item in trace.get("files", []):
        trace_path = Path(item)
        if not trace_path.is_absolute():
            trace_path = APP / trace_path
        package = traced_package_root(trace_path, node_modules)
        if package is not None:
            packages.add(package)
    if not packages:
        raise ValueError("Node runtime trace did not identify any application packages")

    selected = {path.resolve(strict=True) for path in packages}
    for package in selected:
        metadata = package / "package.json"
        if not metadata.is_file():
            raise ValueError(f"Traced package directory has no package.json: {package}")
        for parent, dirs, files in os.walk(package, followlinks=False):
            dirs[:] = [name for name in dirs if name not in {"node_modules", ".bin", ".cache"}]
            for name in dirs + files:
                item = Path(parent) / name
                if not item.is_symlink():
                    continue
                target = item.resolve(strict=True)
                if not target.is_relative_to(node_modules):
                    raise ValueError(f"Runtime package symlink escapes node_modules: {item}")
                target_package = traced_package_root(target, node_modules)
                if target_package is None or target_package.resolve(strict=True) not in selected:
                    raise ValueError(
                        f"Runtime package symlink target was not traced: {item} -> {target}"
                    )

    def package_ignore(_directory: str, names: list[str]) -> set[str]:
        return {name for name in names if name in {"node_modules", ".bin", ".cache"}}

    destination.mkdir(parents=True)
    package_rows: list[dict[str, str]] = []
    for package in sorted(selected, key=lambda value: (len(value.relative_to(node_modules).parts), value.as_posix())):
        relative = package.relative_to(node_modules)
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(package, target, symlinks=True, ignore=package_ignore)
        try:
            info = json.loads((package / "package.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise ValueError(f"Could not read traced package metadata: {package}") from error
        package_rows.append(
            {
                "name": str(info.get("name", relative.as_posix())),
                "version": str(info.get("version", "unknown")),
                "path": relative.as_posix(),
            }
        )

    result: dict[str, object] = {
        "method": "@vercel/nft",
        "entry_points": trace.get("entries", []),
        "traced_file_count": len(trace.get("files", [])),
        "runtime_package_count": len(package_rows),
        "runtime_packages": package_rows,
        "trace_warnings": trace.get("warnings", []),
    }
    manifest_path.write_text(
        json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return result


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def run_json(command: list[str]) -> str:
    return subprocess.check_output(command, text=True).strip()


def check_node(node: Path, expected_target: str) -> str:
    version = run_json([str(node), "--version"])
    if not version.startswith(f"v{NODE_MAJOR}."):
        raise ValueError(f"Node {NODE_MAJOR}.x is required; found {version}")
    binary_target = run_json(
        [str(node), "-p", "process.platform + '-' + process.arch"]
    )
    if binary_target != expected_target:
        raise ValueError(
            f"Node must be a native {expected_target} build; found {binary_target}"
        )
    return version


def copy_required(source: Path, destination: Path) -> None:
    if not source.is_file():
        raise ValueError(f"Required release file is missing: {source}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)


def browser_dependency_packages(dist: Path) -> list[tuple[str, str, Path]]:
    manifest = dist / "client/browser-dependencies.json"
    if not manifest.is_file():
        raise ValueError(
            "Astro client output is missing client/browser-dependencies.json; "
            "rebuild with the browser dependency inventory plugin enabled"
        )
    try:
        manifest_path = manifest.resolve(strict=True)
        manifest_path.relative_to(dist.resolve(strict=True))
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RuntimeError) as error:
        raise ValueError(f"Could not read browser dependency inventory: {error}") from error
    if not isinstance(data, dict) or type(data.get("format")) is not int or data["format"] != 1:
        raise ValueError("Browser dependency inventory must use format 1")
    rows = data.get("packages")
    if not isinstance(rows, list) or not rows:
        raise ValueError("Browser dependency inventory must include a packages array")

    source_root = (APP / "node_modules").resolve(strict=True)
    packages: dict[str, tuple[str, str, Path]] = {}
    for index, row in enumerate(rows):
        if not isinstance(row, dict) or set(row) != {"path", "name", "version"}:
            raise ValueError(f"Browser dependency inventory row {index} must contain path, name, and version")
        relative_text = row["path"]
        name = row["name"]
        version = row["version"]
        if not all(isinstance(value, str) and value for value in (relative_text, name, version)):
            raise ValueError(f"Browser dependency inventory row {index} has empty or non-text fields")
        relative = PurePosixPath(relative_text)
        if (
            "\\" in relative_text
            or relative.is_absolute()
            or not relative.parts
            or relative.as_posix() != relative_text
            or any(part in {"", ".", ".."} for part in relative.parts)
            or relative.parts[0] in {".bin", ".cache"}
        ):
            raise ValueError(f"Unsafe browser dependency package path: {relative_text!r}")
        package = source_root.joinpath(*relative.parts)
        try:
            resolved = package.resolve(strict=True)
            resolved.relative_to(source_root)
            package_json = (resolved / "package.json").resolve(strict=True)
            package_json.relative_to(source_root)
            package_info = json.loads(package_json.read_text(encoding="utf-8"))
        except (OSError, ValueError, RuntimeError) as error:
            raise ValueError(f"Invalid browser dependency package path {relative_text!r}: {error}") from error
        if not isinstance(package_info, dict):
            raise ValueError(f"Browser dependency metadata is not an object: {relative_text!r}")
        if package_info.get("name") != name or package_info.get("version") != version:
            raise ValueError(
                f"Browser dependency metadata mismatch for {relative_text!r}: "
                f"expected {name}@{version}, found {package_info.get('name')}@{package_info.get('version')}"
            )
        previous = packages.get(relative_text)
        item = (name, version, resolved)
        if previous is not None and previous[:2] != item[:2]:
            raise ValueError(f"Conflicting browser dependency inventory rows for {relative_text!r}")
        packages[relative_text] = item
    return [packages[key] for key in sorted(packages)]


def collect_notices(
    output: Path,
    node_root: Path,
    browser_packages: list[tuple[str, str, Path]],
) -> None:
    collector = APP / "scripts/collect-notices.py"
    if not collector.is_file():
        raise ValueError("scripts/collect-notices.py is required to build a release")
    site_packages = Path(sysconfig.get_paths()["purelib"]).resolve()
    subprocess.run(
        [
            sys.executable,
            str(collector),
            "--node-modules",
            str(output / "node_modules"),
            "--npm-source-root",
            str((APP / "node_modules").resolve(strict=True)),
            "--python-site-packages",
            str(site_packages),
            "--python-package",
            "tree-sitter",
            "--python-package",
            "tree-sitter-rust",
            "--python-package",
            "unidiff",
            "--python-package",
            "pyinstaller",
            *[
                argument
                for _, _, package_path in browser_packages
                for argument in ("--npm-extra-package", str(package_path))
            ],
            "--node-root",
            str(node_root),
            "--base-notices",
            str(APP / "THIRD_PARTY_NOTICES.md"),
            "--output-dir",
            str(output / "third_party_licenses"),
            "--index",
            str(output / "THIRD_PARTY_NOTICES.md"),
        ],
        check=True,
        cwd=APP,
    )


def collect_native_notices(output: Path, work: Path) -> None:
    collector = APP / "scripts/collect-native-notices.py"
    if not collector.is_file():
        raise ValueError("scripts/collect-native-notices.py is required to build a release")
    site_packages = Path(sysconfig.get_paths()["purelib"]).resolve()
    subprocess.run(
        [
            sys.executable,
            str(collector),
            "--analysis-toc",
            str(work / "work/review-engine/Analysis-00.toc"),
            "--collect-toc",
            str(work / "work/review-engine/COLLECT-00.toc"),
            "--runtime-root",
            str(output / "runtime"),
            "--python-site-packages",
            str(site_packages),
            "--index",
            str(output / "THIRD_PARTY_NOTICES.md"),
            "--output-dir",
            str(output / "third_party_licenses/native"),
        ],
        check=True,
        cwd=APP,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dist", type=Path, required=True, help="isolated Astro server/client build"
    )
    parser.add_argument(
        "--output", type=Path, required=True, help="new bundle directory outside source"
    )
    parser.add_argument("--node", type=Path, help="native Node 22 executable")
    parser.add_argument(
        "--node-root",
        type=Path,
        help="Node distribution root containing its license files",
    )
    args = parser.parse_args()

    platform_id, node_target = target_platform()
    dist = args.dist.resolve(strict=True)
    output = args.output.absolute()
    node_argument = args.node or shutil.which("node")
    if not node_argument:
        raise ValueError("Node 22 is not on PATH; pass --node")
    node = Path(node_argument).resolve(strict=True)
    node_root = (args.node_root or node.parent.parent).resolve(strict=True)
    if not (dist / "server/entry.mjs").is_file() or not (dist / "client").is_dir():
        raise ValueError("--dist must contain the Astro server and client output")
    if dist.is_relative_to(APP) or output.resolve().is_relative_to(APP):
        raise ValueError("Use isolated build and release directories outside source")
    if output.exists():
        raise ValueError("Output directory already exists; choose a new path")
    if not (APP / "node_modules/smol-toml/package.json").is_file():
        raise ValueError("Application dependencies are missing; run npm ci first")
    package = json.loads((APP / "package.json").read_text(encoding="utf-8"))
    version = package.get("version")
    if not isinstance(version, str) or not version:
        raise ValueError("package.json must define the release version")
    node_version = check_node(node, node_target)
    for distribution, expected in RUNTIME_VERSIONS.items():
        actual = importlib.metadata.version(distribution)
        if actual != expected:
            raise ValueError(f"{distribution} must be {expected}; found {actual}")
    pyinstaller = importlib.metadata.version("pyinstaller")
    if pyinstaller != PYINSTALLER_VERSION:
        raise ValueError(f"PyInstaller must be {PYINSTALLER_VERSION}; found {pyinstaller}")
    if not (node_root / "LICENSE").is_file():
        raise ValueError(f"Node distribution license is missing under {node_root}")
    for required in ("README.md", "ANNOTATIONS.md", "LICENSE"):
        if not (APP / required).is_file():
            raise ValueError(f"{required} is required for release packaging")
    browser_packages = browser_dependency_packages(dist)

    output.mkdir(parents=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix="review-tracker-freeze-") as temp_name:
        work = Path(temp_name)
        entry = work / "frozen-entry.py"
        entry.write_text(
            """import json, sys
import service_engine
try:
    if len(sys.argv) != 2: service_engine.fail('Action is required')
    print(json.dumps(service_engine.main(sys.argv[1], json.load(sys.stdin)), ensure_ascii=False))
except Exception as exc:
    print(json.dumps({'error': str(exc), 'code': getattr(exc, 'code', 'internal')}, ensure_ascii=False), file=sys.stderr)
    sys.exit(1)
""",
            encoding="utf-8",
        )
        command = [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--onedir",
            "--name",
            "review-engine",
            "--paths",
            str(APP),
            "--collect-all",
            "tree_sitter",
            "--collect-all",
            "tree_sitter_rust",
            "--distpath",
            str(work / "frozen"),
            "--workpath",
            str(work / "work"),
            "--specpath",
            str(work),
            str(entry),
        ]
        subprocess.run(command, check=True, cwd=work)
        frozen = work / "frozen/review-engine"
        runtime = output / "runtime"
        runtime.mkdir()
        shutil.copy2(node, runtime / "node")
        (runtime / "node").chmod(0o755)
        shutil.copy2(frozen / "review-engine", runtime / "review-engine")
        (runtime / "review-engine").chmod(0o755)
        copy_tree(frozen / "_internal", runtime / "_internal")
        copy_tree(dist, output / "dist")
        (output / "dist/client/browser-dependencies.json").unlink()
        runtime_dependencies = copy_traced_node_modules(
            output / "dist",
            node,
            output / "node_modules",
            output / "runtime-dependencies.json",
        )
        (output / "package.json").write_text(
            json.dumps(
                {key: package[key] for key in ("name", "version", "type", "license") if key in package},
                indent=2,
                sort_keys=True,
            )
            + "\n",
            encoding="utf-8",
        )
        copy_required(APP / "review-tracker.mjs", output / "review-tracker.mjs")
        for name in (
            "comment-files.mjs",
            "config-save.mjs",
            "service-core.mjs",
            "ui-config.mjs",
        ):
            copy_required(APP / "src/server" / name, output / "src/server" / name)
        copy_tree(APP / "src/shared", output / "src/shared")
        for name in ("README.md", "ANNOTATIONS.md", "LICENSE"):
            copy_required(APP / name, output / name)
        collect_notices(output, node_root, browser_packages)
        collect_native_notices(output, work)

        launcher = output / "bin/know-your-code"
        launcher.parent.mkdir(parents=True)
        launcher.write_text(
            """#!/bin/sh
set -eu
case "$0" in */*) launcher_dir=${0%/*} ;; *) echo "Invoke the launcher by path" >&2; exit 2 ;; esac
install_root=$(CDPATH= cd -- "$launcher_dir/.." && pwd -P)
export REVIEW_TRACKER_HOME="$install_root"
export REVIEW_TRACKER_ENGINE="$install_root/runtime/review-engine"
exec "$install_root/runtime/node" "$install_root/review-tracker.mjs" "$@"
""",
            encoding="utf-8",
        )
        launcher.chmod(0o755)
        metadata = {
            "name": "know-your-code",
            "version": version,
            "platform": platform_id,
            "node": node_version,
            "python": platform.python_version(),
            "pyinstaller": pyinstaller,
            "runtime_versions": RUNTIME_VERSIONS,
            "runtime_package_count": runtime_dependencies["runtime_package_count"],
            "compiled_package_count": len(browser_packages),
            "runtime_sha256": {
                "node": sha256(runtime / "node"),
                "review_engine": sha256(runtime / "review-engine"),
            },
        }
        (output / "bundle-manifest.json").write_text(
            json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )
    print(json.dumps({"bundle": str(output), "manifest": metadata}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Bundle failed: {exc}", file=sys.stderr)
        sys.exit(1)
