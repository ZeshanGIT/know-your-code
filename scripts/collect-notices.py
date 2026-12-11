#!/usr/bin/env python3
"""Copy upstream notices for runtime packages and compiled browser/SSR dependencies.

The release builder runs this after npm pruning and Python dependency
installation. Browser/SSR source packages are supplied from the rendered build
manifest. Collection fails closed when a selected component has no discoverable
license or notice file; it does not synthesize SPDX license text.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import platform
import re
import shutil
import sys
import sysconfig
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable


LICENSE_FILE = re.compile(
    r"^(?:license|licence|copying|copyright(?:[._-].*|notices?(?:text)?)?|notice|third[._ -]?party[._ -]?notices?(?:text)?)(?:[._-].*)?$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class PackageNotice:
    ecosystem: str
    name: str
    version: str
    license_expression: str
    files: tuple[tuple[Path, Path], ...]  # source path, output-relative path


def normalize_name(value: str) -> str:
    return re.sub(r"[-_.]+", "", value).lower()


def is_notice_file(path: Path) -> bool:
    return path.is_file() and bool(LICENSE_FILE.match(path.name))


def confined_file(path: Path, root: Path) -> bool:
    try:
        return path.resolve(strict=True).is_relative_to(root.resolve(strict=True))
    except (OSError, RuntimeError):
        return False


def collect_npm_packages(
    root: Path, overrides: dict[tuple[str, str], Path]
) -> tuple[list[PackageNotice], list[str], set[tuple[str, str]]]:
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"npm dependency path is not a directory: {root}")

    notices: list[PackageNotice] = []
    problems: list[str] = []
    used_overrides: set[tuple[str, str]] = set()
    for current, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = sorted(d for d in dirs if d not in {".bin", ".cache", ".vite"})
        if "package.json" not in files:
            continue
        package_dir = Path(current)
        package_json = package_dir / "package.json"
        try:
            data = json.loads(package_json.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            problems.append(f"npm package metadata unreadable: {package_json}: {error}")
            continue

        name, version = data.get("name"), data.get("version")
        if not isinstance(name, str) or not name or not isinstance(version, str) or not version:
            continue

        selected: list[Path] = []
        for path in package_dir.rglob("*"):
            try:
                relative = path.relative_to(package_dir)
            except ValueError:
                continue
            if "node_modules" in relative.parts:
                continue
            if not is_notice_file(path):
                continue
            if not confined_file(path, root):
                problems.append(f"npm notice escapes dependency tree: {path}")
                continue
            selected.append(path)

        # Some packages keep required third-party notices in a LICENSES folder
        # using names that are not LICENSE/NOTICE. Preserve every regular file
        # from those folders as well.
        for path in package_dir.rglob("*"):
            try:
                relative = path.relative_to(package_dir)
            except ValueError:
                continue
            if "node_modules" in relative.parts or not path.is_file():
                continue
            if not any(part.lower() in {"license", "licenses", "notices"} for part in relative.parts[:-1]):
                continue
            if not confined_file(path, root):
                problems.append(f"npm notice escapes dependency tree: {path}")
                continue
            selected.append(path)

        selected = sorted(set(selected))
        if not selected:
            declared = data.get("license", "not declared")
            override_key = (name, version)
            override = overrides.get(override_key)
            if override is None:
                problems.append(
                    f"npm package {name}@{version} has no license/notice file "
                    f"(package.json license: {declared}; path: {package_dir})"
                )
                continue
            if not override.is_file() or not LICENSE_FILE.match(override.name):
                problems.append(
                    f"upstream license override for {name}@{version} must name an existing LICENSE/NOTICE file: {override}"
                )
                continue
            if not confined_file(override, override.parent):
                problems.append(f"cannot read upstream license override for {name}@{version}: {override}")
                continue
            used_overrides.add(override_key)
            package_rel = package_dir.relative_to(root)
            files_for_package = ((override, Path("npm") / package_rel / "upstream-notice" / override.name),)
        else:
            package_rel = package_dir.relative_to(root)
            files_for_package = tuple(
                (source, Path("npm") / package_rel / source.relative_to(package_dir))
                for source in selected
            )
        expression = data.get("license", "not declared")
        if not isinstance(expression, str):
            expression = str(expression)
        notices.append(PackageNotice("npm", name, version, expression, files_for_package))

    return sorted(notices, key=lambda n: (n.name.lower(), n.version)), problems, used_overrides


def collect_browser_npm_packages(
    source_root: Path, package_paths: Iterable[Path]
) -> tuple[list[PackageNotice], list[str]]:
    """Collect notices only for source packages present in the browser graph."""
    source_root = source_root.resolve(strict=True)
    if not source_root.is_dir():
        raise ValueError(f"npm source dependency path is not a directory: {source_root}")

    notices: list[PackageNotice] = []
    problems: list[str] = []
    seen: set[Path] = set()
    for package_path in package_paths:
        if not package_path.is_absolute():
            problems.append(f"browser npm package path must be absolute: {package_path}")
            continue
        try:
            package_dir = package_path.resolve(strict=True)
            package_dir.relative_to(source_root)
        except (OSError, ValueError):
            problems.append(f"browser npm package path escapes source node_modules or is missing: {package_path}")
            continue
        if package_dir in seen:
            continue
        seen.add(package_dir)
        if not package_dir.is_dir():
            problems.append(f"browser npm package path is not a directory: {package_path}")
            continue

        package_json = package_dir / "package.json"
        try:
            package_json.resolve(strict=True).relative_to(package_dir)
        except (OSError, ValueError):
            problems.append(f"browser npm package metadata is missing or escapes its package directory: {package_dir.name}")
            continue
        if not package_json.is_file() or not confined_file(package_json, source_root):
            problems.append(f"browser npm package metadata is missing or escapes source node_modules: {package_dir.name}")
            continue
        try:
            data = json.loads(package_json.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            problems.append(f"browser npm package metadata unreadable for {package_dir.name}: {error}")
            continue

        name, version = data.get("name"), data.get("version")
        if not isinstance(name, str) or not name or not isinstance(version, str) or not version:
            problems.append(f"browser npm package metadata lacks name/version: {package_dir.name}")
            continue

        selected: set[Path] = set()
        for path in package_dir.rglob("*"):
            try:
                relative = path.relative_to(package_dir)
            except ValueError:
                continue
            if "node_modules" in relative.parts or not is_notice_file(path):
                continue
            try:
                path.resolve(strict=True).relative_to(package_dir)
            except (OSError, ValueError):
                problems.append(f"browser npm notice escapes its package directory: {path.name} ({name}@{version})")
                continue
            if not confined_file(path, source_root):
                problems.append(f"browser npm notice escapes source node_modules: {path.name} ({name}@{version})")
                continue
            selected.add(path.resolve())

        for path in package_dir.rglob("*"):
            try:
                relative = path.relative_to(package_dir)
            except ValueError:
                continue
            if "node_modules" in relative.parts or not path.is_file():
                continue
            if not any(part.lower() in {"license", "licenses", "notices"} for part in relative.parts[:-1]):
                continue
            try:
                path.resolve(strict=True).relative_to(package_dir)
            except (OSError, ValueError):
                problems.append(f"browser npm notice escapes its package directory: {path.name} ({name}@{version})")
                continue
            if not confined_file(path, source_root):
                problems.append(f"browser npm notice escapes source node_modules: {path.name} ({name}@{version})")
                continue
            selected.add(path.resolve())

        if not selected:
            problems.append(
                f"browser npm package {name}@{version} has no source license/notice file "
                f"(package.json license: {data.get('license', 'not declared')})"
            )
            continue

        package_relative = package_dir.relative_to(source_root)
        files = tuple(
            (source, Path("npm-browser") / package_relative / source.relative_to(package_dir))
            for source in sorted(selected)
        )
        expression = data.get("license", "not declared")
        if not isinstance(expression, str):
            expression = str(expression)
        notices.append(PackageNotice("npm browser", name, version, expression, files))

    return sorted(notices, key=lambda n: (n.name.lower(), n.version)), problems


def npm_notice_signature(notice: PackageNotice) -> tuple[str, ...]:
    return tuple(sorted(hashlib.sha256(source.read_bytes()).hexdigest() for source, _ in notice.files))


def deduplicate_browser_notices(
    runtime_notices: list[PackageNotice], browser_notices: list[PackageNotice]
) -> list[PackageNotice]:
    signatures: dict[tuple[str, str], set[tuple[str, ...]]] = {}
    for notice in runtime_notices:
        signatures.setdefault((notice.name, notice.version), set()).add(npm_notice_signature(notice))

    result: list[PackageNotice] = []
    for notice in browser_notices:
        key = (notice.name, notice.version)
        signature = npm_notice_signature(notice)
        if signature in signatures.setdefault(key, set()):
            continue
        signatures[key].add(signature)
        result.append(notice)
    return result


def parse_npm_override(value: str) -> tuple[tuple[str, str], Path]:
    if "=" not in value:
        raise argparse.ArgumentTypeError("expected PACKAGE@VERSION=UPSTREAM_LICENSE_FILE")
    package_id, filename = value.split("=", 1)
    if "@" not in package_id:
        raise argparse.ArgumentTypeError("package override ID must include an exact version: PACKAGE@VERSION")
    name, version = package_id.rsplit("@", 1)
    if not name or not version or not filename:
        raise argparse.ArgumentTypeError("expected PACKAGE@VERSION=UPSTREAM_LICENSE_FILE")
    return (name, version), Path(filename)


def dist_license_files(distribution: importlib.metadata.Distribution, site_root: Path) -> list[Path]:
    found: set[Path] = set()
    files = distribution.files or ()
    for item in files:
        candidate = Path(str(item))
        if not candidate.parts:
            continue
        if LICENSE_FILE.match(candidate.name) or any(
            part.lower() in {"license", "licenses", "notices"} for part in candidate.parts[:-1]
        ):
            path = Path(distribution.locate_file(item))
            if path.is_file() and confined_file(path, site_root):
                found.add(path.resolve())

    # Wheel metadata declares license files in dist-info/licenses. Scan it too
    # so a broken RECORD does not silently omit a file explicitly shipped with
    # the installed distribution.
    dist_info = Path(getattr(distribution, "_path", ""))
    if dist_info.is_dir():
        for path in dist_info.rglob("*"):
            if not path.is_file():
                continue
            relative = path.relative_to(dist_info)
            if LICENSE_FILE.match(path.name) or any(
                part.lower() in {"license", "licenses", "notices"} for part in relative.parts[:-1]
            ):
                if confined_file(path, site_root):
                    found.add(path.resolve())
    return sorted(found)


def collect_python_packages(
    root: Path, requested: Iterable[str]
) -> tuple[list[PackageNotice], list[str]]:
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"Python site-packages path is not a directory: {root}")

    requested_by_normalized = {normalize_name(name): name for name in requested}
    found: dict[str, PackageNotice] = {}
    problems: list[str] = []
    for distribution in importlib.metadata.distributions(path=[str(root)]):
        name = distribution.metadata.get("Name")
        version = distribution.version
        if not name:
            continue
        normalized = normalize_name(name)
        if requested_by_normalized and normalized not in requested_by_normalized:
            continue

        files = dist_license_files(distribution, root)
        if not files:
            problems.append(
                f"Python distribution {name}=={version} has no installed license/notice file "
                f"(metadata path: {getattr(distribution, '_path', 'unknown')})"
            )
            continue

        expression = distribution.metadata.get("License-Expression") or distribution.metadata.get("License") or "not declared"
        dist_info = Path(getattr(distribution, "_path", ""))
        try:
            package_rel = dist_info.relative_to(root)
        except ValueError:
            package_rel = Path(f"{normalize_name(name)}-{version}.dist-info")
        files_for_package = tuple(
            (source, Path("python") / package_rel / source.relative_to(dist_info))
            if source.is_relative_to(dist_info)
            else (source, Path("python") / package_rel / source.name)
            for source in files
        )
        found[normalized] = PackageNotice(
            "Python", name, version, str(expression), files_for_package
        )

    for normalized, requested_name in requested_by_normalized.items():
        if normalized not in found and not any(
            normalized in problem.lower().replace("-", "").replace("_", "").replace(".", "")
            for problem in problems
        ):
            problems.append(f"Python distribution {requested_name} is not installed in {root}")
    return sorted(found.values(), key=lambda n: (n.name.lower(), n.version)), problems


def collect_node_distribution(root: Path) -> tuple[list[PackageNotice], list[str]]:
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"Node distribution root is not a directory: {root}")
    license = root / "LICENSE"
    problems: list[str] = []
    if not license.is_file() or not confined_file(license, root):
        problems.append(f"bundled Node distribution has no root LICENSE file: {license}")
    license_files = [license] if license.is_file() and confined_file(license, root) else []
    licenses_dir = root / "LICENSES"
    if licenses_dir.is_dir():
        for path in sorted(licenses_dir.rglob("*")):
            if path.is_file():
                if not confined_file(path, root):
                    problems.append(f"Node license file escapes distribution root: {path}")
                else:
                    license_files.append(path)
    files = tuple(
        (source, Path("node") / source.relative_to(root)) for source in sorted(set(license_files))
    )
    notices = [PackageNotice("Node.js", "Node.js runtime", "bundled", "Node.js license files", files)] if files else []
    return notices, problems


def collect_python_runtime(explicit_license: Path | None) -> tuple[list[PackageNotice], list[str]]:
    if explicit_license:
        candidates = [explicit_license]
    else:
        stdlib = Path(sysconfig.get_path("stdlib"))
        candidates = [
            stdlib / "LICENSE.txt",
            Path(sys.base_prefix) / "LICENSE.txt",
            Path(sys.base_prefix) / "LICENSE",
        ]
    license_path = next((path for path in candidates if path.is_file()), None)
    if license_path is None:
        attempted = ", ".join(str(path) for path in candidates)
        return [], [f"Python {platform.python_version()} runtime license not found; checked: {attempted}"]

    license_path = license_path.resolve(strict=True)
    notice = PackageNotice(
        "Python runtime",
        "Python interpreter and standard library",
        platform.python_version(),
        "Python Software Foundation License Version 2 and notices in the upstream LICENSE.txt",
        ((license_path, Path("python-runtime") / "LICENSE.txt"),),
    )
    return [notice], []


def license_links(notice: PackageNotice) -> str:
    return ", ".join(f"`third_party_licenses/{target.as_posix()}`" for _, target in notice.files)


def make_index(base_notices: Path | None, notices: list[PackageNotice]) -> str:
    sections = []
    if base_notices:
        sections.append(base_notices.read_text(encoding="utf-8").rstrip())
    else:
        sections.append("# Third-party notices")

    sections.append(
        "\n## Generated release inventory\n\n"
        "This inventory combines the installed runtime dependency tree with package paths used in compiled browser and SSR assets. "
        "Build-graph packages are selected from rendered chunks and CSS/font/WASM assets; only their upstream license and notice files are copied from source `node_modules`. "
        "Full upstream license and notice files are copied into `third_party_licenses/`. "
        "Regenerate it whenever dependency lockfiles, compiled browser/SSR graphs, runtime dependencies, or the bundled Node distribution changes.\n\n"
        "| Ecosystem | Component | Version | Declared license | Copied license/notice files |\n"
        "| --- | --- | --- | --- | --- |"
    )
    for notice in notices:
        values = [notice.ecosystem, notice.name, notice.version, notice.license_expression, license_links(notice)]
        escaped = [value.replace("|", "\\|").replace("\n", " ") for value in values]
        sections.append("| " + " | ".join(escaped) + " |")
    return "\n".join(sections).rstrip() + "\n"


def copy_notices(notices: list[PackageNotice], stage: Path) -> None:
    seen: dict[Path, Path] = {}
    for notice in notices:
        for source, relative in notice.files:
            destination = stage / relative
            previous = seen.get(relative)
            if previous is not None:
                if previous.read_bytes() != source.read_bytes():
                    raise ValueError(f"two different notices map to the same output path: {relative}")
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
            seen[relative] = source


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-modules", type=Path, required=True, help="Installed node_modules after release pruning")
    parser.add_argument("--npm-source-root", type=Path, help="Source node_modules root for browser-graph packages; required with --npm-extra-package")
    parser.add_argument("--npm-extra-package", type=Path, action="append", default=[], help="Absolute source package directory selected by browser-dependencies.json; repeat for each package")
    parser.add_argument("--npm-license-override", action="append", type=parse_npm_override, default=[], metavar="PACKAGE@VERSION=FILE", help="Exact upstream license/notice file for a package whose installed tree omits one; never use a synthesized SPDX summary")
    parser.add_argument("--python-site-packages", type=Path, required=True, help="Installed Python site-packages used by the frozen engine")
    parser.add_argument("--python-package", action="append", default=[], help="Python distribution to include; repeat for each runtime package and PyInstaller")
    parser.add_argument("--python-license", type=Path, help="Explicit full LICENSE.txt for the Python interpreter used by the frozen engine; otherwise found through sysconfig")
    parser.add_argument("--node-root", type=Path, required=True, help="Root of the exact bundled Node.js distribution (must contain its full upstream LICENSE; LICENSES/ is copied when present)")
    parser.add_argument("--base-notices", type=Path, help="Source THIRD_PARTY_NOTICES.md to prepend to the generated inventory")
    parser.add_argument("--output-dir", type=Path, required=True, help="New output directory for copied full license texts")
    parser.add_argument("--index", type=Path, required=True, help="New generated THIRD_PARTY_NOTICES.md path")
    args = parser.parse_args()

    if not args.python_package:
        parser.error("pass --python-package for every bundled Python distribution, including PyInstaller")
    if args.npm_extra_package and not args.npm_source_root:
        parser.error("--npm-source-root is required when passing --npm-extra-package")
    if args.base_notices and not args.base_notices.is_file():
        parser.error(f"base notice document does not exist: {args.base_notices}")
    if args.index.exists():
        parser.error(f"refusing to overwrite notice index: {args.index}")
    if args.output_dir.exists():
        parser.error(f"refusing to overwrite license output directory: {args.output_dir}")

    try:
        overrides = dict(args.npm_license_override)
        if len(overrides) != len(args.npm_license_override):
            raise ValueError("each npm package@version may have only one license override")
        npm_notices, npm_problems, used_overrides = collect_npm_packages(args.node_modules, overrides)
        browser_notices: list[PackageNotice] = []
        browser_problems: list[str] = []
        if args.npm_extra_package:
            browser_notices, browser_problems = collect_browser_npm_packages(
                args.npm_source_root, args.npm_extra_package
            )
            browser_notices = deduplicate_browser_notices(npm_notices, browser_notices)
        python_notices, python_problems = collect_python_packages(
            args.python_site_packages, args.python_package
        )
        python_runtime_notices, python_runtime_problems = collect_python_runtime(args.python_license)
        node_notices, node_problems = collect_node_distribution(args.node_root)
    except (OSError, ValueError) as error:
        print(f"notice collection failed: {error}", file=sys.stderr)
        return 2

    unused_overrides = sorted(set(overrides) - used_overrides)
    problems = npm_problems + browser_problems + python_problems + python_runtime_problems + node_problems
    problems.extend(
        f"npm license override for {name}@{version} was unused; verify the post-prune package tree and version"
        for name, version in unused_overrides
    )
    if problems:
        print("Notice collection stopped; no output was written.", file=sys.stderr)
        print("Supply the original upstream license/notice files (or use --npm-license-override PACKAGE@VERSION=FILE with genuine upstream text) or remove the component from the packaged runtime if it is not required:", file=sys.stderr)
        for problem in problems:
            print(f"- {problem}", file=sys.stderr)
        return 2

    notices = sorted(
        npm_notices + browser_notices + python_notices + python_runtime_notices + node_notices,
        key=lambda n: (n.ecosystem.lower(), n.name.lower(), n.version),
    )
    output_dir = args.output_dir.resolve()
    index_path = args.index.resolve()
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    index_path.parent.mkdir(parents=True, exist_ok=True)
    if output_dir.parent != index_path.parent or output_dir.name != "third_party_licenses" or index_path.name != "THIRD_PARTY_NOTICES.md":
        print("--output-dir and --index must be sibling paths named third_party_licenses/ and THIRD_PARTY_NOTICES.md", file=sys.stderr)
        return 2

    try:
        with tempfile.TemporaryDirectory(prefix="review-tracker-notices-", dir=output_dir.parent) as temporary:
            stage = Path(temporary) / "licenses"
            stage.mkdir()
            copy_notices(notices, stage)
            index_text = make_index(args.base_notices, notices)
            index_tmp = Path(temporary) / "THIRD_PARTY_NOTICES.md"
            index_tmp.write_text(index_text, encoding="utf-8", newline="\n")
            os.replace(stage, output_dir)
            os.replace(index_tmp, index_path)
    except (OSError, ValueError) as error:
        print(f"notice collection failed while writing output: {error}", file=sys.stderr)
        return 2

    print(f"Wrote {len(notices)} component inventories to {index_path}")
    print(f"Copied full license/notice texts to {output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
