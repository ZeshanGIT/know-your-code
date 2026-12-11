#!/usr/bin/env python3
"""Run the clean source checks and produce one native ARM64 release archive."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parents[1]


def target_platform() -> str:
    system = platform.system()
    machine = platform.machine().lower()
    if system == "Linux" and machine in ("aarch64", "arm64"):
        return "linux-arm64"
    if system == "Darwin" and machine in ("arm64", "aarch64"):
        return "macos-arm64"
    raise ValueError(
        "Release builds must run natively on Linux ARM64 or macOS ARM64; "
        f"found {system} {platform.machine()}"
    )


def run(command: list[str], *, cwd: Path, env: dict[str, str]) -> None:
    print("+ " + " ".join(command), flush=True)
    subprocess.run(command, cwd=cwd, env=env, check=True)


def run_source_checks(npm: str, *, cwd: Path, env: dict[str, str]) -> None:
    run([npm, "ci"], cwd=cwd, env=env)
    run([npm, "test"], cwd=cwd, env=env)
    run([sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], cwd=cwd, env=env)


def archive_tree(bundle: Path, archive: Path, archive_root: str) -> None:
    def normalize(info: tarfile.TarInfo) -> tarfile.TarInfo:
        info.uid = 0
        info.gid = 0
        info.uname = ""
        info.gname = ""
        info.mtime = 0
        return info

    with archive.open("wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb", filename="", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w") as tar:
                tar.add(bundle, arcname=archive_root, filter=normalize)


def digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output-dir", type=Path, required=True, help="directory for release assets"
    )
    parser.add_argument(
        "--tag", help="optional release tag; must match package.json version exactly"
    )
    parser.add_argument(
        "--dist",
        type=Path,
        help="reuse an isolated Astro build instead of compiling the web app again",
    )
    parser.add_argument(
        "--skip-source-checks",
        action="store_true",
        help="skip npm ci and source tests when reusing an already qualified build",
    )
    parser.add_argument("--node", type=Path, help="native Node 22 executable")
    parser.add_argument(
        "--node-root",
        type=Path,
        help="Node distribution root containing its license files",
    )
    args = parser.parse_args()
    if args.skip_source_checks and not args.dist:
        parser.error("--skip-source-checks requires --dist")

    target = target_platform()
    package = json.loads((APP / "package.json").read_text(encoding="utf-8"))
    version = package.get("version")
    if not isinstance(version, str) or not version:
        raise ValueError("package.json must define a release version")
    expected_tag = f"v{version}"
    if args.tag and args.tag != expected_tag:
        raise ValueError(f"Tag {args.tag!r} does not match package version {expected_tag!r}")
    output_dir = args.output_dir.absolute()
    if output_dir.resolve().is_relative_to(APP):
        raise ValueError("Release artifacts must be written outside the source checkout")
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = f"know-your-code-{expected_tag}-{target}"
    archive = output_dir / f"{stem}.tar.gz"
    checksum = output_dir / f"{archive.name}.sha256"
    manifest = output_dir / f"{stem}.release.json"
    if any(path.exists() for path in (archive, checksum, manifest)):
        raise ValueError(f"Release output already exists: {stem}")

    node_argument = args.node or shutil.which("node")
    if not node_argument:
        raise ValueError("Node 22 is not on PATH; pass --node")
    node = Path(node_argument).resolve(strict=True)
    node_root = (args.node_root or node.parent.parent).resolve(strict=True)
    npm = shutil.which("npm")
    if (not args.skip_source_checks or not args.dist) and not npm:
        raise ValueError("npm is required to run source checks or build the web application")

    env = os.environ.copy()
    env["PATH"] = str(Path(sys.executable).resolve().parent) + os.pathsep + env.get("PATH", "")
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    revision = os.environ.get("GITHUB_SHA")
    with tempfile.TemporaryDirectory(prefix="review-tracker-release-", dir=output_dir) as temp:
        temp_dir = Path(temp)
        dist = args.dist.resolve(strict=True) if args.dist else temp_dir / "dist"
        if dist.is_relative_to(APP):
            raise ValueError("Astro build output must be outside the source checkout")
        bundle = temp_dir / "bundle"
        if not args.skip_source_checks:
            assert npm is not None
            run_source_checks(npm, cwd=APP, env=env)
        if not args.dist:
            assert npm is not None
            run([npm, "run", "build", "--", "--outDir", str(dist)], cwd=APP, env=env)
        run(
            [
                sys.executable,
                str(APP / "scripts/build-bundle.py"),
                "--dist",
                str(dist),
                "--output",
                str(bundle),
                "--node",
                str(node),
                "--node-root",
                str(node_root),
            ],
            cwd=APP,
            env=env,
        )
        bundle_manifest = json.loads(
            (bundle / "bundle-manifest.json").read_text(encoding="utf-8")
        )
        staged_archive = temp_dir / archive.name
        staged_checksum = temp_dir / checksum.name
        staged_manifest = temp_dir / manifest.name
        archive_tree(bundle, staged_archive, stem)
        run(
            [
                sys.executable,
                str(APP / "scripts/smoke-fresh-install.py"),
                "--archive",
                str(staged_archive),
            ],
            cwd=APP,
            env=env,
        )
        archive_sha256 = digest(staged_archive)
        archive_size = staged_archive.stat().st_size
        release_manifest = {
            "name": "know-your-code",
            "version": version,
            "tag": expected_tag,
            "platform": target,
            "source_revision": revision if revision and len(revision) == 40 else None,
            "archive": archive.name,
            "archive_size_bytes": archive_size,
            "archive_sha256": archive_sha256,
            "bundle": bundle_manifest,
        }
        staged_checksum.write_text(
            f"{archive_sha256}  {archive.name}\n", encoding="ascii"
        )
        staged_manifest.write_text(
            json.dumps(release_manifest, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        os.replace(staged_archive, archive)
        os.replace(staged_checksum, checksum)
        os.replace(staged_manifest, manifest)
    print(json.dumps(release_manifest, indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Release build failed: {exc}", file=sys.stderr)
        sys.exit(1)
