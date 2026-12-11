#!/usr/bin/env python3
"""Exercise a freshly extracted release using only Git and bundled runtimes."""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit


def safe_extract(archive: Path, destination: Path) -> Path:
    """Extract the project-created tarball without allowing path escapes."""
    destination.mkdir(parents=True, exist_ok=False)
    with tarfile.open(archive, "r:gz") as tar:
        members = tar.getmembers()
        if not members:
            raise ValueError("Release archive is empty")
        for member in members:
            name = PurePosixPath(member.name)
            if name.is_absolute() or any(part in ("", ".", "..") for part in name.parts):
                raise ValueError(f"Unsafe archive path: {member.name}")
            if not (member.isdir() or member.isfile() or member.issym()):
                raise ValueError(f"Unsupported archive member type: {member.name}")
            target = destination.joinpath(*name.parts)
            if not target.resolve().is_relative_to(destination.resolve()):
                raise ValueError(f"Archive member escapes extraction root: {member.name}")
            if member.issym():
                link = PurePosixPath(member.linkname)
                if link.is_absolute():
                    raise ValueError(f"Absolute archive symlink: {member.name}")
                depth = len(name.parent.parts)
                for part in link.parts:
                    if part in ("", "."):
                        continue
                    if part == "..":
                        depth -= 1
                    else:
                        depth += 1
                    if depth < 1:
                        raise ValueError(f"Archive symlink escapes extraction root: {member.name}")

        # Create regular paths first so a symlink cannot redirect later writes.
        for member in members:
            if member.issym():
                continue
            target = destination.joinpath(*PurePosixPath(member.name).parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
                target.chmod(member.mode & 0o777)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                source = tar.extractfile(member)
                if source is None:
                    raise ValueError(f"Could not read archive member: {member.name}")
                with source, target.open("xb") as output:
                    shutil.copyfileobj(source, output)
                target.chmod(member.mode & 0o777)
        for member in members:
            if member.issym():
                target = destination.joinpath(*PurePosixPath(member.name).parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.symlink_to(member.linkname)

    roots = [path for path in destination.iterdir() if path.is_dir()]
    if len(roots) != 1:
        raise ValueError("Release archive must contain exactly one top-level directory")
    return roots[0]


def run(
    launcher: Path,
    env: dict[str, str],
    *arguments: str,
    input_data: dict[str, object] | None = None,
    parse_json: bool = True,
) -> object:
    completed = subprocess.run(
        [str(launcher), *arguments],
        input=json.dumps(input_data) if input_data is not None else None,
        text=True,
        capture_output=True,
        env=env,
        check=False,
        timeout=40,
    )
    if completed.returncode:
        raise RuntimeError(
            f"review-tracker {' '.join(arguments)} failed ({completed.returncode}):\n"
            f"stdout: {completed.stdout}\nstderr: {completed.stderr}"
        )
    value = completed.stdout.strip()
    return json.loads(value) if parse_json else value


def current_revision(status: dict[str, object]) -> dict[str, int]:
    baseline = status.get("baseline")
    if not isinstance(baseline, dict):
        raise AssertionError("No active baseline was created")
    return {"baseline": int(baseline["id"]), "revision": int(baseline["revision"])}


def git(repo: Path, env: dict[str, str], *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *arguments],
        text=True,
        capture_output=True,
        env=env,
        check=False,
        timeout=30,
    )
    if result.returncode:
        raise RuntimeError(f"git {' '.join(arguments)} failed: {result.stderr.strip()}")
    return result.stdout.strip()


def allocate_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def require_smoke_loopback(url: str, expected_port: int) -> None:
    try:
        parsed = urlsplit(url)
        actual_port = parsed.port
    except ValueError as error:
        raise RuntimeError(f"Service returned an invalid smoke URL: {url!r}") from error
    if (
        parsed.scheme != "http"
        or parsed.hostname != "127.0.0.1"
        or actual_port != expected_port
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise RuntimeError("Smoke service URL must use its allocated 127.0.0.1 port")


def wait_for_record(record: Path, *, present: bool, timeout: float = 8.0) -> dict[str, object] | None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if record.is_file():
            if present:
                try:
                    return json.loads(record.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    pass
        elif not present:
            return None
        time.sleep(0.1)
    raise TimeoutError(f"Service runtime record did not become {'present' if present else 'absent'}: {record}")


def health(url: str) -> dict[str, object]:
    request = urllib.request.Request(url.rstrip("/") + "/api/service/health")
    with urllib.request.urlopen(request, timeout=3) as response:
        if response.status != 200:
            raise RuntimeError(f"Service health returned HTTP {response.status}")
        return json.load(response)


def landing_page(url: str) -> None:
    request = urllib.request.Request(url.rstrip("/") + "/")
    with urllib.request.urlopen(request, timeout=5) as response:
        if response.status != 200:
            raise RuntimeError(f"Service landing page returned HTTP {response.status}")
        if response.headers.get_content_type() != "text/html":
            raise RuntimeError("Service landing page did not return HTML")
        body = response.read(2 * 1024 * 1024 + 1)
    if len(body) > 2 * 1024 * 1024:
        raise RuntimeError("Service landing page exceeded the smoke-test response limit")
    html = body.decode("utf-8")
    if "<title>Review tracker</title>" not in html:
        raise RuntimeError("Service landing page did not render the generic Review Tracker application")


def run_smoke(install_root: Path, scratch: Path) -> None:
    launcher = install_root / "bin/review-tracker"
    if not launcher.is_file() or not os.access(launcher, os.X_OK):
        raise ValueError("Release launcher is missing or not executable")
    manifest = json.loads((install_root / "bundle-manifest.json").read_text(encoding="utf-8"))
    version = str(manifest["version"])
    reported = run(launcher, os.environ.copy(), "version", parse_json=False)
    if reported != version:
        raise AssertionError(f"Launcher reports {reported!r}; expected {version!r}")

    config_root = scratch / "config-home"
    config_root.mkdir()
    test_path = scratch / "test-bin"
    test_path.mkdir()
    git_path = shutil.which("git")
    if not git_path:
        raise ValueError("Git is required for the fresh-install smoke test")
    (test_path / "git").symlink_to(git_path)
    env = os.environ.copy()
    for key in tuple(env):
        if key.startswith("REVIEW_TRACKER_"):
            env.pop(key)
    env.update(
        {
            "XDG_CONFIG_HOME": str(config_root),
            "XDG_DATA_HOME": str(scratch / "xdg-data"),
            "XDG_STATE_HOME": str(scratch / "xdg-state"),
            "XDG_CACHE_HOME": str(scratch / "xdg-cache"),
            "PATH": str(test_path),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_AUTHOR_NAME": "Release Smoke",
            "GIT_AUTHOR_EMAIL": "release-smoke@example.invalid",
            "GIT_COMMITTER_NAME": "Release Smoke",
            "GIT_COMMITTER_EMAIL": "release-smoke@example.invalid",
            "GIT_TERMINAL_PROMPT": "0",
            "PYTHONDONTWRITEBYTECODE": "1",
            "REVIEW_TRACKER_CONFIG": str(config_root / "review-tracker/config.toml"),
        }
    )
    repository = scratch / "tiny-rust-repository"
    repository.mkdir()
    git(repository, env, "init", "-b", "main")
    source = repository / "src/lib.rs"
    source.parent.mkdir(parents=True)
    source.write_text("pub fn reviewed() -> i32 {\n    1\n}\n", encoding="utf-8")
    git(repository, env, "add", "src/lib.rs")
    git(repository, env, "commit", "-m", "initial Rust source")

    port = allocate_local_port()
    config = Path(env["REVIEW_TRACKER_CONFIG"])
    run(
        launcher,
        env,
        "init",
        str(repository),
        "--config",
        str(config),
        "--port",
        str(port),
        parse_json=False,
    )
    config_text = config.read_text(encoding="utf-8")
    data_lines = list(re.finditer(r'(?m)^data_dir = "([^"]+)"$', config_text))
    if len(data_lines) != 1:
        raise AssertionError("Fresh config must contain exactly one service.data_dir")
    original_data_dir = data_lines[0].group(1)
    data_root = scratch / "review-data"
    snapshots = data_root / "snapshots"
    worktrees = data_root / "review-worktrees"
    replacement = "\n".join(
        (
            f"data_dir = {json.dumps(str(data_root))}",
            f"snapshots = {json.dumps(str(snapshots))}",
            f"worktrees = {json.dumps(str(worktrees))}",
        )
    )
    config_text, replacements = re.subn(
        r'(?m)^data_dir = "[^"]+"$', replacement, config_text
    )
    if replacements != 1 or original_data_dir in config_text:
        raise AssertionError("Could not isolate fresh config paths to the smoke directory")
    if not data_root.resolve().is_relative_to(scratch.resolve()):
        raise AssertionError("Smoke data path escaped its temporary directory")
    config.write_text(config_text, encoding="utf-8")

    config_view = run(launcher, env, "config", "show", "--config", str(config), "--json")
    if not isinstance(config_view, dict) or not config_view.get("service_id"):
        raise AssertionError("CLI config output did not include the new service identity")
    project_id = str(config_view["default_project"])
    service_id = str(config_view["service_id"])
    if not project_id or project_id == "None":
        raise AssertionError("Config initialization did not select its Rust project")

    plan = run(launcher, env, "preview", "--project", project_id, "--config", str(config))
    run(
        launcher,
        env,
        "advance",
        "--project",
        project_id,
        "--config",
        str(config),
        "--plan",
        str(plan["plan_id"]),
        "--actor",
        "Release Smoke",
    )
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    rev = current_revision(status)
    if rev["baseline"] != 1:
        raise AssertionError(f"First baseline id is {rev['baseline']}, expected 1")
    path = "source/src/lib.rs"
    run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "mark",
        "--config",
        str(config),
        input_data={**rev, "path": path, "start": 1, "end": 1, "kind": "human", "actor": "Release Smoke"},
    )
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    rev = current_revision(status)
    run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "stage_add",
        "--config",
        str(config),
        input_data={**rev, "path": path, "start": 2, "end": 3, "actor": "Release Smoke", "note": "staged smoke range"},
    )
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    rev = current_revision(status)
    run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "stage_commit",
        "--config",
        str(config),
        input_data=rev,
    )
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    rev = current_revision(status)
    run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "annotation_add",
        "--config",
        str(config),
        input_data={
            **rev,
            "target_baseline": rev["baseline"],
            "client_id": "fresh-install-smoke",
            "path": path,
            "start": 1,
            "end": 3,
            "actor": "Release Smoke",
            "comment": "Fresh installation annotation.",
        },
    )
    saved = run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "file",
        "--config",
        str(config),
        input_data={"baseline": rev["baseline"], "path": path},
    )
    if not isinstance(saved, dict) or saved.get("marks") != {"1": "human", "2": "human", "3": "human"}:
        raise AssertionError(f"Mark/stage flow did not persist all reviewed lines: {saved}")
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    if not status.get("annotations") or status["annotations"][0].get("comment") != "Fresh installation annotation.":
        raise AssertionError("Annotation was not retained in the project ledger")

    source.write_text("pub fn reviewed() -> i32 {\n    2\n}\n", encoding="utf-8")
    git(repository, env, "add", "src/lib.rs")
    git(repository, env, "commit", "-m", "change reviewed Rust line")
    plan = run(launcher, env, "preview", "--project", project_id, "--config", str(config))
    advanced = run(
        launcher,
        env,
        "advance",
        "--project",
        project_id,
        "--config",
        str(config),
        "--plan",
        str(plan["plan_id"]),
        "--actor",
        "Release Smoke",
    )
    if not isinstance(advanced, dict) or advanced.get("baseline") != 2:
        raise AssertionError(f"Second baseline was not applied: {advanced}")
    status = run(launcher, env, "status", "--project", project_id, "--config", str(config))
    rev = current_revision(status)
    if rev["baseline"] != 2:
        raise AssertionError("Second baseline did not survive status read")
    current_file = run(
        launcher,
        env,
        "request",
        "--project",
        project_id,
        "--action",
        "file",
        "--config",
        str(config),
        input_data={"baseline": 2, "path": path},
    )
    expected_marks = {"1": "human", "3": "human"}
    if not isinstance(current_file, dict) or current_file.get("marks") != expected_marks:
        raise AssertionError(f"Advance did not preserve only unchanged reviewed lines: {current_file}")
    if not status.get("annotations") or status["annotations"][0].get("baseline") != 1:
        raise AssertionError("Baseline-anchored annotation did not survive advance")

    runtime_record = data_root / "runtime.json"
    start_args = ("open", "--config", str(config), "--no-browser")
    try:
        run(launcher, env, *start_args, parse_json=False)
        first_record = wait_for_record(runtime_record, present=True)
        if not first_record:
            raise AssertionError("Service did not create a runtime record")
        require_smoke_loopback(str(first_record["control_url"]), port)
        require_smoke_loopback(str(first_record["url"]), port)
        health(str(first_record["control_url"]))
        landing_page(str(first_record["url"]))
        run(launcher, env, "stop", "--config", str(config), parse_json=False)
        wait_for_record(runtime_record, present=False)
        run(launcher, env, *start_args, parse_json=False)
        second_record = wait_for_record(runtime_record, present=True)
        if not second_record or second_record.get("instance_id") == first_record.get("instance_id"):
            raise AssertionError("Service restart did not create a fresh instance")
        require_smoke_loopback(str(second_record["control_url"]), port)
        require_smoke_loopback(str(second_record["url"]), port)
        health(str(second_record["control_url"]))
        landing_page(str(second_record["url"]))
        after_restart = run(launcher, env, "status", "--project", project_id, "--config", str(config))
        if current_revision(after_restart)["baseline"] != 2:
            raise AssertionError("Baseline state did not survive service restart")
        run(launcher, env, "stop", "--config", str(config), parse_json=False)
        wait_for_record(runtime_record, present=False)
    finally:
        if runtime_record.is_file():
            try:
                record = json.loads(runtime_record.read_text(encoding="utf-8"))
                run(launcher, env, "stop", "--config", str(config), parse_json=False)
                wait_for_record(runtime_record, present=False)
            except Exception:
                # This PID came from the temporary config created above. Never
                # use a process id or data path supplied by the host's config.
                try:
                    record = json.loads(runtime_record.read_text(encoding="utf-8"))
                    if record.get("service_id") == service_id:
                        os.kill(int(record["pid"]), signal.SIGTERM)
                        wait_for_record(runtime_record, present=False, timeout=5.0)
                except (OSError, ValueError, KeyError, TimeoutError):
                    pass

    print(
        json.dumps(
            {
                "version": version,
                "platform": manifest["platform"],
                "smoke": "passed",
                "checks": [
                    "CLI version",
                    "fresh config initialization",
                    "baseline creation",
                    "mark and staged review commit",
                    "baseline-anchored annotation",
                    "changed-line advance and unchanged-line credit",
                    "localhost service start, stop, restart, and persistent state",
                    "Astro server renders the generic landing page after start and restart",
                    "runtime requires only the bundled Node/Python engine and Git on PATH",
                ],
            },
            indent=2,
        )
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True, help="release tar.gz to extract and exercise")
    args = parser.parse_args()
    archive = args.archive.resolve(strict=True)
    if archive.suffixes[-2:] != [".tar", ".gz"]:
        raise ValueError("--archive must be a .tar.gz release archive")
    with tempfile.TemporaryDirectory(prefix="review-tracker-fresh-install-") as temporary:
        scratch = Path(temporary)
        install = safe_extract(archive, scratch / "unpacked")
        run_smoke(install, scratch)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Fresh-install smoke failed: {exc}", file=sys.stderr)
        sys.exit(1)
