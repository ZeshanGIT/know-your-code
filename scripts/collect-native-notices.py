#!/usr/bin/env python3
"""Collect provenance and license files for native files in a PyInstaller bundle.

COLLECT-00.toc is authoritative for files actually shipped. Linux ownership is
resolved with dpkg-query; macOS ownership is resolved from a Homebrew Cellar or
the Python runtime. Unknown provenance fails closed. Absolute build paths are
used only during resolution and are never written to the release index.
"""

from __future__ import annotations

import argparse
import ast
import gzip
import hashlib
import importlib.metadata
import os
import platform
import re
import subprocess
import sys
import sysconfig
import tempfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath


NATIVE_TYPES = {"BINARY", "EXTENSION"}
NOTICE_NAME = re.compile(
    r"^(?:license|licence|copying|copyright(?:[._-].*|notices?(?:text)?)?|notice|third[._ -]?party[._ -]?notices?(?:text)?)(?:[._-].*)?$",
    re.IGNORECASE,
)
LIBPYTHON_NAME = re.compile(r"^libpython\d+(?:\.\d+)*(?:\.so(?:\.\d+(?:\.\d+)*)?|\.dylib)$")


@dataclass(frozen=True)
class TocEntry:
    target: str
    source: Path
    typecode: str


@dataclass(frozen=True)
class LicenseCopy:
    source: Path
    relative: Path


@dataclass(frozen=True)
class Owner:
    name: str
    version: str
    license_links: tuple[str, ...]
    copies: tuple[LicenseCopy, ...] = ()


@dataclass(frozen=True)
class NativeFile:
    target: str
    typecode: str
    digest: str
    owners: tuple[Owner, ...]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def safe_part(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._+-]+", "_", value).strip("._")
    if not cleaned or cleaned in {".", ".."}:
        raise ValueError(f"Unsafe package/version component: {value!r}")
    return cleaned


def read_toc(path: Path) -> object:
    try:
        return ast.literal_eval(path.read_text(encoding="utf-8"))
    except (OSError, SyntaxError, ValueError) as error:
        raise ValueError(f"Cannot parse PyInstaller TOC {path.name}: {error}") from error


def toc_entries(value: object) -> list[TocEntry]:
    result: list[TocEntry] = []

    def walk(item: object) -> None:
        if isinstance(item, (tuple, list)):
            if (
                len(item) == 3
                and isinstance(item[0], str)
                and isinstance(item[1], str)
                and isinstance(item[2], str)
                and item[2] in NATIVE_TYPES
            ):
                source = Path(item[1])
                if not source.is_absolute():
                    raise ValueError(f"Native TOC source path is not absolute: {item[1]}")
                target = PurePosixPath(item[0].replace("\\", "/"))
                if target.is_absolute() or ".." in target.parts or not target.parts:
                    raise ValueError(f"Unsafe native TOC target path: {item[0]}")
                result.append(TocEntry(target.as_posix(), source, item[2]))
                return
            for child in item:
                walk(child)
        elif isinstance(item, set):
            for child in item:
                walk(child)

    walk(value)
    return result


def resolved_source(entry: TocEntry) -> Path:
    try:
        path = entry.source.resolve(strict=True)
    except (OSError, RuntimeError) as error:
        raise ValueError(f"Native TOC source is unavailable ({entry.source.name}): {error}") from error
    if not path.is_file():
        raise ValueError(f"Native TOC source is not a file: {entry.source.name}")
    return path


def runtime_file(runtime_root: Path, target: str) -> Path:
    rel = Path(*PurePosixPath(target).parts)
    candidates = [runtime_root / rel]
    if not (rel.parts and rel.parts[0] == "_internal"):
        candidates.append(runtime_root / "_internal" / rel)
    matches = [candidate for candidate in candidates if candidate.is_file()]
    if not matches:
        raise ValueError(f"COLLECT target is missing from the copied runtime: {target}")
    for candidate in matches:
        try:
            candidate.resolve(strict=True).relative_to(runtime_root.resolve(strict=True))
        except (OSError, ValueError):
            raise ValueError(f"COLLECT target resolves outside the copied runtime: {target}")
    if len(matches) > 1 and len({sha256_file(path) for path in matches}) > 1:
        raise ValueError(f"COLLECT target maps to different copied files: {target}")
    return matches[0]


def is_notice_file(path: Path) -> bool:
    return path.is_file() and bool(NOTICE_NAME.match(path.name))


def in_named_notice_dir(relative: Path) -> bool:
    return any(part.lower() in {"license", "licenses", "notice", "notices"} for part in relative.parts[:-1])


def python_distribution_for(source: Path, site_packages: Path, index_text: str) -> Owner | None:
    matches: list[tuple[importlib.metadata.Distribution, Path]] = []
    for distribution in importlib.metadata.distributions(path=[str(site_packages)]):
        files = distribution.files or ()
        for item in files:
            candidate = Path(distribution.locate_file(item))
            try:
                if candidate.resolve(strict=False) == source:
                    matches.append((distribution, Path(getattr(distribution, "_path", ""))))
                    break
            except (OSError, RuntimeError):
                continue
    if not matches:
        return None
    if len(matches) > 1:
        names = ", ".join(sorted(item[0].metadata.get("Name", "unknown") for item in matches))
        raise ValueError(f"Multiple Python distributions claim {source.name}: {names}")

    distribution, dist_info = matches[0]
    try:
        dist_info_rel = dist_info.resolve(strict=True).relative_to(site_packages)
    except (OSError, ValueError):
        raise ValueError(f"Python distribution metadata is outside site-packages for {source.name}")

    links: list[str] = []
    for item in distribution.files or ():
        relative = Path(str(item))
        if not (NOTICE_NAME.match(relative.name) or in_named_notice_dir(relative)):
            continue
        license_source = Path(distribution.locate_file(item))
        if not license_source.is_file():
            continue
        try:
            license_source.resolve(strict=True).relative_to(site_packages)
        except (OSError, ValueError):
            continue
        try:
            license_relative = license_source.relative_to(dist_info)
        except ValueError:
            license_relative = Path(license_source.name)
        output_relative = Path("python") / dist_info_rel / license_relative
        # Python package notices were already collected from site-packages by
        # collect-notices.py into third_party_licenses/python/.
        link = PurePosixPath("third_party_licenses", output_relative.as_posix()).as_posix()
        if link not in index_text:
            raise ValueError(
                f"Python package notice is not in the release inventory for {distribution.metadata.get('Name')}: {license_source.name}"
            )
        links.append(link)
    if not links:
        raise ValueError(
            f"Python package notice is missing for {distribution.metadata.get('Name')}=={distribution.version}"
        )
    return Owner(
        distribution.metadata.get("Name", "Python package"),
        distribution.version,
        tuple(sorted(set(links))),
    )


def python_runtime_owner(source: Path, index_text: str) -> Owner | None:
    if LIBPYTHON_NAME.match(source.name):
        is_runtime = True
    else:
        is_runtime = False
        roots = {Path(sysconfig.get_path("stdlib"))}
        for candidate in roots:
            try:
                if source.is_relative_to(candidate.resolve(strict=True)):
                    is_runtime = True
                    break
            except (OSError, RuntimeError):
                continue
        if "Python.framework" in source.parts:
            is_runtime = True
    if not is_runtime:
        return None

    link = "third_party_licenses/python-runtime/LICENSE.txt"
    if link not in index_text:
        raise ValueError("Python runtime license is missing from THIRD_PARTY_NOTICES.md")
    return Owner("CPython runtime", platform.python_version(), (link,))


def dpkg_command(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["dpkg-query", *arguments],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


def dpkg_owners(source_path: Path, resolved_path: Path) -> list[str]:
    found: set[str] = set()
    paths: list[Path] = []
    for base in (source_path, resolved_path):
        for candidate in (base, Path(os.path.realpath(base))):
            paths.append(candidate)
            value = candidate.as_posix()
            aliases = (
                ("/usr/lib/", "/lib/"),
                ("/lib/", "/usr/lib/"),
                ("/usr/lib64/", "/lib64/"),
                ("/lib64/", "/usr/lib64/"),
                ("/usr/bin/", "/bin/"),
                ("/bin/", "/usr/bin/"),
                ("/usr/sbin/", "/sbin/"),
                ("/sbin/", "/usr/sbin/"),
            )
            for prefix, alternate in aliases:
                if value.startswith(prefix):
                    paths.append(Path(alternate + value[len(prefix) :]))
    for path in dict.fromkeys(paths):
        result = dpkg_command("-S", str(path))
        if result.returncode != 0:
            continue
        for line in result.stdout.splitlines():
            if ": " not in line:
                continue
            owners, _owned_path = line.rsplit(": ", 1)
            found.update(name.strip() for name in owners.split(",") if name.strip())
    return sorted(found)


def dpkg_package_owner(package: str) -> Owner:
    details = dpkg_command("-W", f"--showformat=${{binary:Package}}\\t${{Version}}\\t${{Architecture}}\\n", package)
    if details.returncode != 0:
        raise ValueError(f"dpkg version lookup failed for {package}: {details.stderr.strip()}")
    fields = details.stdout.strip().split("\t")
    if len(fields) != 3 or not all(fields):
        raise ValueError(f"dpkg returned incomplete package provenance for {package}")
    binary_package, version, _architecture = fields

    listed = dpkg_command("-L", binary_package)
    if listed.returncode != 0:
        raise ValueError(f"dpkg file list lookup failed for {binary_package}: {listed.stderr.strip()}")
    copyright_paths = [
        Path(line)
        for line in listed.stdout.splitlines()
        if line.startswith("/usr/share/doc/")
        and Path(line).name.lower() in {"copyright", "copyright.gz"}
    ]
    if not copyright_paths:
        package_name = binary_package.split(":", 1)[0]
        copyright_paths = [Path("/usr/share/doc") / package_name / "copyright"]

    copies: list[LicenseCopy] = []
    links: list[str] = []
    for source in copyright_paths:
        if not source.is_file():
            continue
        rel = Path("linux") / safe_part(binary_package) / safe_part(version) / "copyright"
        if source.suffix == ".gz":
            rel = rel.with_name("copyright")
        output_relative = rel
        link = PurePosixPath("third_party_licenses", "native", output_relative.as_posix()).as_posix()
        if source.suffix == ".gz":
            # Preserve the complete Debian copyright document as readable text.
            temp_source = source
            copies.append(LicenseCopy(temp_source, output_relative))
        else:
            copies.append(LicenseCopy(source, output_relative))
        links.append(link)
    if not links:
        raise ValueError(f"No full /usr/share/doc copyright file found for {binary_package} {version}")
    return Owner(binary_package, version, tuple(sorted(set(links))), tuple(copies))


def debian_owners(source_path: Path, resolved_path: Path) -> tuple[Owner, ...]:
    packages = dpkg_owners(source_path, resolved_path)
    if not packages:
        raise ValueError(f"No dpkg owner found for native file {source_path.name}")
    return tuple(dpkg_package_owner(package) for package in packages)


def homebrew_root(source: Path) -> tuple[str, str, Path] | None:
    parts = source.parts
    for index, part in enumerate(parts[:-2]):
        if part == "Cellar" and index + 2 < len(parts):
            formula, version = parts[index + 1], parts[index + 2]
            root = Path(*parts[: index + 3])
            if root.is_dir():
                return formula, version, root
    return None


def homebrew_owner(source: Path) -> Owner:
    found = homebrew_root(source)
    if found is None:
        raise ValueError(f"No Homebrew Cellar provenance found for {source.name}")
    formula, version, root = found

    license_paths: list[Path] = []
    for current, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [name for name in dirs if name not in {".git", "man", "var"}]
        current_path = Path(current)
        for name in files:
            candidate = current_path / name
            relative = candidate.relative_to(root)
            if not (NOTICE_NAME.match(name) or in_named_notice_dir(relative)):
                continue
            if not candidate.is_file():
                continue
            try:
                candidate.resolve(strict=True).relative_to(root.resolve(strict=True))
            except (OSError, ValueError):
                continue
            license_paths.append(candidate)
    license_paths = sorted(set(license_paths))
    if not license_paths:
        raise ValueError(f"No upstream license/notice file found in Homebrew Cellar {formula} {version}")

    copies = tuple(
        LicenseCopy(path, Path("macos") / safe_part(formula) / safe_part(version) / path.relative_to(root))
        for path in license_paths
    )
    links = tuple(
        PurePosixPath("third_party_licenses", "native", copy.relative.as_posix()).as_posix()
        for copy in copies
    )
    return Owner(formula, version, links, copies)


def resolve_owners(
    original_source: Path,
    source_path: Path,
    site_packages: Path,
    index_text: str,
    system: str,
) -> tuple[Owner, ...]:
    distribution = python_distribution_for(source_path, site_packages, index_text)
    if distribution:
        return (distribution,)
    python = python_runtime_owner(source_path, index_text)
    if python:
        return (python,)
    if system == "Linux":
        return debian_owners(original_source, source_path)
    if system == "Darwin":
        return (homebrew_owner(source_path),)
    raise ValueError(f"Native library provenance is unsupported on {system}: {source_path.name}")


def append_index(index_path: Path, section: str) -> None:
    current = index_path.read_text(encoding="utf-8")
    heading = section.splitlines()[0]
    if heading in current:
        raise ValueError(f"Native notice section already exists in {index_path.name}")
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", newline="\n", dir=index_path.parent,
        prefix=".THIRD_PARTY_NOTICES.native-", delete=False,
    ) as stream:
        temporary = Path(stream.name)
        stream.write(current.rstrip() + "\n\n" + section.rstrip() + "\n")
    os.replace(temporary, index_path)


def copy_licenses(copies: list[LicenseCopy], stage: Path) -> None:
    seen: dict[Path, bytes] = {}
    for item in copies:
        content = gzip.decompress(item.source.read_bytes()) if item.source.suffix == ".gz" else item.source.read_bytes()
        previous = seen.get(item.relative)
        if previous is not None:
            if previous != content:
                raise ValueError(f"Different native notices map to the same relative file: {item.relative}")
            continue
        destination = stage / item.relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(content)
        seen[item.relative] = content


def build_index_section(files: list[NativeFile], platform_id: str) -> str:
    lines = [
        f"## Native libraries in the frozen engine ({platform_id})",
        "",
        "This inventory comes from the PyInstaller COLLECT table and lists only native BINARY/EXTENSION files present in the copied runtime. Bundle-relative filenames, package versions, and SHA-256 values are recorded; source machine paths are omitted.",
        "",
        "| Bundled file | PyInstaller type | Package | Version | SHA-256 | License/notice files |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for item in sorted(files, key=lambda value: (value.target, value.typecode)):
        names = "; ".join(owner.name for owner in item.owners)
        versions = "; ".join(owner.version for owner in item.owners)
        links = sorted({link for owner in item.owners for link in owner.license_links})
        row = [
            item.target,
            item.typecode,
            names,
            versions,
            item.digest,
            ", ".join(f"`{link}`" for link in links),
        ]
        lines.append("| " + " | ".join(value.replace("|", "\\|").replace("\n", " ") for value in row) + " |")
    return "\n".join(lines)


def native_output_path(index_path: Path, requested: Path) -> Path:
    """Validate the output location while allowing aliases above the bundle."""
    index_path = index_path.resolve(strict=True)
    output = requested.absolute()
    if output.exists() or output.is_symlink():
        raise ValueError(f"Refusing to overwrite native notice directory: {output}")
    if not index_path.is_file():
        raise ValueError(f"Generated notice index is missing: {index_path.name}")
    if output.name != "native" or output.parent.name != "third_party_licenses":
        raise ValueError("Output must be <bundle>/third_party_licenses/native beside <bundle>/THIRD_PARTY_NOTICES.md")
    if output.parent.is_symlink():
        raise ValueError("Native notice parent cannot be a symlink")
    parent = output.parent.resolve(strict=False)
    if parent != index_path.parent / "third_party_licenses":
        raise ValueError("Output must be <bundle>/third_party_licenses/native beside <bundle>/THIRD_PARTY_NOTICES.md")
    return parent / "native"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--analysis-toc", type=Path, required=True, help="PyInstaller Analysis-00.toc")
    parser.add_argument("--collect-toc", type=Path, required=True, help="PyInstaller COLLECT-00.toc")
    parser.add_argument("--runtime-root", type=Path, required=True, help="Copied runtime directory containing _internal/")
    parser.add_argument("--python-site-packages", type=Path, required=True, help="Build venv site-packages used by PyInstaller")
    parser.add_argument("--index", type=Path, required=True, help="Existing generated THIRD_PARTY_NOTICES.md")
    parser.add_argument("--output-dir", type=Path, required=True, help="New third_party_licenses/native directory")
    args = parser.parse_args()

    try:
        system = platform.system()
        machine = platform.machine().lower()
        if (system, machine) not in {("Linux", "aarch64"), ("Linux", "arm64"), ("Darwin", "arm64"), ("Darwin", "aarch64")}:
            raise ValueError(f"Native notice collection requires Linux ARM64 or macOS ARM64; found {system} {platform.machine()}")
        platform_id = "linux-arm64" if system == "Linux" else "macos-arm64"
        analysis_path = args.analysis_toc.resolve(strict=True)
        collect_path = args.collect_toc.resolve(strict=True)
        runtime_root = args.runtime_root.resolve(strict=True)
        site_packages = args.python_site_packages.resolve(strict=True)
        index_path = args.index.resolve(strict=True)
        output_dir = native_output_path(index_path, args.output_dir)

        analysis = toc_entries(read_toc(analysis_path))
        collected = toc_entries(read_toc(collect_path))
        if not analysis or not collected:
            raise ValueError("PyInstaller TOCs contain no native BINARY/EXTENSION entries")
        analysis_signatures = {
            (entry.target, resolved_source(entry), entry.typecode) for entry in analysis
        }
        missing = [
            entry for entry in collected
            if (entry.target, resolved_source(entry), entry.typecode) not in analysis_signatures
        ]
        if missing:
            names = ", ".join(sorted({PurePosixPath(entry.target).name for entry in missing}))
            raise ValueError(f"COLLECT native entries do not appear in Analysis TOC: {names}")

        index_text = index_path.read_text(encoding="utf-8")
        native_files: list[NativeFile] = []
        copies: list[LicenseCopy] = []
        target_sources: dict[str, Path] = {}
        for entry in collected:
            source_path = resolved_source(entry)
            prior = target_sources.get(entry.target)
            if prior is not None and prior != source_path:
                raise ValueError(f"COLLECT target has conflicting native sources: {PurePosixPath(entry.target).name}")
            target_sources[entry.target] = source_path
            bundled = runtime_file(runtime_root, entry.target)
            owners = resolve_owners(entry.source, source_path, site_packages, index_text, system)
            copies.extend(copy for owner in owners for copy in owner.copies)
            native_files.append(NativeFile(entry.target, entry.typecode, sha256_file(bundled), owners))

        section = build_index_section(native_files, platform_id)
        if re.search(r"(?:^|\s)/(?:home|Users|private|tmp)/", section):
            raise ValueError("Generated native notice section contains an absolute local path")

        output_dir.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="review-tracker-native-notices-", dir=output_dir.parent) as temporary:
            stage = Path(temporary) / "native"
            stage.mkdir()
            copy_licenses(copies, stage)
            os.replace(stage, output_dir)
        append_index(index_path, section)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Native notice collection failed: {error}", file=sys.stderr)
        print("Resolve each native file to its genuine package/CPython notice, or remove it from the bundle only if it is not shipped or required.", file=sys.stderr)
        return 2

    print(f"Recorded {len(native_files)} bundled native files in {index_path.name}")
    print(f"Copied resolved native package notices to {output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
