#!/usr/bin/env python3
"""MP-CI-QUAL-01: exact-SHA qualification (manual dispatch) and nightly main matrix.

This helper validates a full 40-character commit SHA belonging to this
repository, checks whether a scheduled nightly run on `main` already has a
complete nightly pass for that exact SHA, verifies exact checkouts, and writes
one honest qualification receipt where any unexecuted job is recorded as
NOT_RUN.

This workflow and its receipt NEVER replace a required PR check and NEVER mint
the MP-10C 100K provenance accepted by scripts/mp10c_ci_gate.py.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

SCHEMA = "abadika-exact-sha-qualification/v1"
WORKFLOW_FILE = "exact-sha-qualification.yml"
WORKFLOW_PATH = ".github/workflows/" + WORKFLOW_FILE
ARTIFACT_PREFIX = "exact-sha-qualification-receipt"
RECEIPT_FILENAME = "exact-sha-qualification-receipt.json"
HEX40 = re.compile(r"^[0-9a-f]{40}$")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

NIGHTLY_REQUIRED_JOB_NAMES = (
    "Exact-SHA / Linux checks",
    "Exact-SHA / Native Windows checks",
    "Exact-SHA / Windows documents (100 files)",
    "Exact-SHA / Windows documents (100000 files)",
    "Exact-SHA / Qualification receipt",
)

MATRIX_JOB_KEYS = (
    "linux",
    "windows",
    "document_smoke",
    "document_scale_100k",
)


def validate_full_sha(value: object, label: str = "commit_sha") -> str:
    """Require an exact 40-character lowercase hexadecimal commit SHA."""
    if not isinstance(value, str) or not HEX40.fullmatch(value):
        raise ValueError(
            f"Invalid {label}: expected a full 40-character lowercase hexadecimal commit SHA"
        )
    return value


def parse_bool_input(value: object, *, default: bool = False) -> bool:
    """Parse a workflow boolean input strictly; fail closed on unknown values."""
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered == "":
            return default
        if lowered == "true":
            return True
        if lowered == "false":
            return False
    raise ValueError(f"Invalid boolean input: {value!r}")


def verify_commit_in_repository(
    commit_sha: object,
    root: str = ".",
    *,
    ref_namespaces: tuple[str, ...] = ("refs/remotes/origin", "refs/tags", "refs/heads"),
) -> str:
    """Verify commit_sha is a full 40-char commit SHA belonging to this repository."""
    sha = validate_full_sha(commit_sha)
    kind = subprocess.run(
        ["git", "cat-file", "-t", sha],
        cwd=root,
        capture_output=True,
        text=True,
    )
    if kind.returncode != 0 or kind.stdout.strip() != "commit":
        raise ValueError(f"Commit {sha} does not exist as a commit object in this repository")

    resolved = subprocess.run(
        ["git", "rev-parse", "--verify", f"{sha}^{{commit}}"],
        cwd=root,
        capture_output=True,
        text=True,
    )
    if resolved.returncode != 0 or resolved.stdout.strip() != sha:
        raise ValueError(f"Commit {sha} could not be resolved to an exact commit in this repository")

    containing = subprocess.run(
        ["git", "for-each-ref", "--format=%(refname)", "--contains", sha, *ref_namespaces],
        cwd=root,
        capture_output=True,
        text=True,
    )
    refs = [line.strip() for line in containing.stdout.splitlines() if line.strip()]
    if containing.returncode != 0 or not refs:
        raise ValueError(
            f"Commit {sha} is not reachable from any branch or tag in this repository"
        )
    return sha


def verify_checked_out_sha(expected_sha: object, root: str = ".") -> str:
    """Verify HEAD in the current checkout equals expected_sha."""
    expected = validate_full_sha(expected_sha, label="expected_sha")
    actual = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, text=True
    ).strip()
    if actual != expected:
        raise ValueError(
            f"Checked-out commit {actual} does not match expected exact SHA {expected}"
        )
    return actual


class StripAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith("https://"):
            raise ValueError("Refusing insecure redirect")
        next_request = super().redirect_request(req, fp, code, msg, headers, newurl)
        if next_request and (
            urllib.parse.urlsplit(req.full_url).netloc
            != urllib.parse.urlsplit(newurl).netloc
        ):
            next_request.remove_header("Authorization")
        return next_request


def api_json(url: str, token: str) -> dict:
    if not token:
        raise ValueError("Missing GitHub token")
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "abadika-exact-sha-qualification",
        },
    )
    opener = urllib.request.build_opener(StripAuthOnRedirect)
    with opener.open(request, timeout=30) as response:
        payload = response.read(2 * 1024 * 1024 + 1)
    if len(payload) > 2 * 1024 * 1024:
        raise ValueError("Oversized GitHub API response")
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise ValueError("Malformed GitHub API response")
    return data


def _is_complete_nightly_run(
    run: dict,
    *,
    repo: str,
    target_sha: str,
    current_run_id: int | None,
    fetch_jobs,
) -> dict | None:
    """Return prior nightly metadata only when every matrix job succeeded on that exact SHA."""
    run_id = run.get("id")
    run_attempt = run.get("run_attempt")
    run_number = run.get("run_number")
    if (
        type(run_id) is not int
        or run_id <= 0
        or type(run_attempt) is not int
        or run_attempt <= 0
        or type(run_number) is not int
        or run_number <= 0
    ):
        return None
    if current_run_id is not None and run_id == current_run_id:
        return None
    if (
        run.get("event") != "schedule"
        or run.get("path") != WORKFLOW_PATH
        or run.get("status") != "completed"
        or run.get("conclusion") != "success"
        or run.get("head_sha") != target_sha
        or run.get("head_branch") != "main"
    ):
        return None
    run_repo = run.get("repository")
    if isinstance(run_repo, dict) and run_repo.get("full_name") != repo:
        return None

    jobs_payload = fetch_jobs(run_id, run_attempt)
    if not isinstance(jobs_payload, dict):
        return None
    jobs = jobs_payload.get("jobs")
    total_count = jobs_payload.get("total_count")
    if (
        not isinstance(jobs, list)
        or type(total_count) is not int
        or total_count != len(jobs)
        or any(not isinstance(job, dict) for job in jobs)
    ):
        return None

    for required_name in NIGHTLY_REQUIRED_JOB_NAMES:
        matches = [job for job in jobs if job.get("name") == required_name]
        if len(matches) != 1:
            return None
        job = matches[0]
        if (
            type(job.get("run_id")) is not int
            or job["run_id"] != run_id
            or type(job.get("run_attempt")) is not int
            or job["run_attempt"] != run_attempt
            or job.get("status") != "completed"
            or job.get("conclusion") != "success"
        ):
            return None

    return {
        "run_id": run_id,
        "run_number": run_number,
        "run_attempt": run_attempt,
        "html_url": run.get("html_url", ""),
    }


def find_complete_nightly_pass(
    *,
    repo: str,
    target_sha: str,
    token: str,
    current_run_id: int | None = None,
    fetch_runs=None,
    fetch_jobs=None,
) -> dict | None:
    """Find a verified prior complete nightly pass for target_sha on main.

    Fail closed: API errors or incomplete listings return None so the nightly
    matrix runs instead of falsely skipping.
    """
    if not REPO_RE.fullmatch(repo):
        raise ValueError("Invalid repository name")
    validate_full_sha(target_sha, label="target_sha")

    if fetch_runs is None:
        base = f"https://api.github.com/repos/{repo}/actions/workflows/{WORKFLOW_FILE}/runs"
        fetch_runs = lambda page: api_json(
            f"{base}?event=schedule&status=success&per_page=100&page={page}", token
        )
    if fetch_jobs is None:
        fetch_jobs = lambda run_id, attempt: api_json(
            f"https://api.github.com/repos/{repo}/actions/runs/{run_id}"
            f"/attempts/{attempt}/jobs?per_page=100",
            token,
        )

    try:
        for page in range(1, 4):
            response = fetch_runs(page)
            runs = response.get("workflow_runs")
            if not isinstance(runs, list):
                return None
            for run in runs:
                if not isinstance(run, dict):
                    continue
                matched = _is_complete_nightly_run(
                    run,
                    repo=repo,
                    target_sha=target_sha,
                    current_run_id=current_run_id,
                    fetch_jobs=fetch_jobs,
                )
                if matched is not None:
                    return matched
            if len(runs) < 100:
                break
    except (OSError, ValueError, KeyError, TypeError, urllib.error.URLError, TimeoutError):
        return None
    return None


def plan_run(
    *,
    event: str,
    input_commit_sha: object,
    input_run_100k: object,
    github_sha: object,
    github_ref: object,
    repo: str,
    current_run_id: int | None = None,
    root: str = ".",
    token: str = "",
    find_prior=None,
) -> dict:
    """Resolve the exact SHA and execution matrix for dispatch or nightly runs."""
    if not REPO_RE.fullmatch(repo or ""):
        raise ValueError("Invalid repository name")

    if event == "workflow_dispatch":
        target_sha = verify_commit_in_repository(input_commit_sha, root=root)
        run_100k = parse_bool_input(input_run_100k, default=False)
        return {
            "target_sha": target_sha,
            "run_matrix": True,
            "run_100k": run_100k,
            "skipped_already_qualified": False,
            "prior_nightly_run_id": None,
            "prior_nightly_run_number": None,
        }

    if event == "schedule":
        if github_ref != "refs/heads/main":
            raise ValueError(
                f"Nightly qualification must target refs/heads/main, got {github_ref!r}"
            )
        target_sha = verify_commit_in_repository(github_sha, root=root)
        finder = find_prior or (
            lambda: find_complete_nightly_pass(
                repo=repo,
                target_sha=target_sha,
                token=token,
                current_run_id=current_run_id,
            )
        )
        prior = finder()
        if prior is not None:
            return {
                "target_sha": target_sha,
                "run_matrix": False,
                "run_100k": True,
                "skipped_already_qualified": True,
                "prior_nightly_run_id": prior["run_id"],
                "prior_nightly_run_number": prior["run_number"],
            }
        return {
            "target_sha": target_sha,
            "run_matrix": True,
            "run_100k": True,
            "skipped_already_qualified": False,
            "prior_nightly_run_id": None,
            "prior_nightly_run_number": None,
        }

    raise ValueError(f"Unsupported event for exact-SHA qualification: {event!r}")


def normalize_job_result(raw: object) -> str:
    """Map a GitHub Actions job result to PASS/FAIL/CANCELLED/NOT_RUN.

    A skipped or missing job is ALWAYS NOT_RUN, never PASS.
    """
    if raw is None:
        return "NOT_RUN"
    if not isinstance(raw, str):
        return "FAIL"
    value = raw.strip().lower()
    if value == "success":
        return "PASS"
    if value == "failure":
        return "FAIL"
    if value == "cancelled":
        return "CANCELLED"
    if value in {"", "skipped"}:
        return "NOT_RUN"
    return "FAIL"


def _optional_positive_int(value: object) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, int) and not isinstance(value, bool):
        return value if value > 0 else None
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value.strip()):
        return int(value.strip())
    return None


def build_receipt(
    *,
    repo: str,
    event: str,
    target_sha: object,
    run_id: int,
    run_number: int,
    run_attempt: int,
    run_100k_requested: bool,
    skipped_as_already_qualified: bool,
    prior_nightly_run_id: int | None,
    prior_nightly_run_number: int | None,
    resolve_result: object,
    linux_result: object,
    windows_result: object,
    document_smoke_result: object,
    document_scale_result: object,
) -> tuple[dict, int]:
    """Build one qualification receipt and return (receipt, exit_code)."""
    normalized_sha = (
        target_sha
        if isinstance(target_sha, str) and HEX40.fullmatch(target_sha)
        else None
    )
    resolve_status = normalize_job_result(resolve_result)
    jobs = {
        "linux": normalize_job_result(linux_result),
        "windows": normalize_job_result(windows_result),
        "document_smoke": normalize_job_result(document_smoke_result),
        "document_scale_100k": normalize_job_result(document_scale_result),
    }

    if resolve_status != "PASS" or normalized_sha is None:
        overall_status = "FAIL"
        exit_code = 1
    elif skipped_as_already_qualified:
        if (
            event == "schedule"
            and prior_nightly_run_id is not None
            and prior_nightly_run_id > 0
            and prior_nightly_run_number is not None
            and prior_nightly_run_number > 0
            and all(status == "NOT_RUN" for status in jobs.values())
        ):
            overall_status = "SKIPPED_ALREADY_QUALIFIED"
            exit_code = 0
        else:
            overall_status = "FAIL"
            exit_code = 1
    else:
        required_keys = ["linux", "windows", "document_smoke"]
        if run_100k_requested or event == "schedule":
            required_keys.append("document_scale_100k")
        if all(jobs[key] == "PASS" for key in required_keys):
            overall_status = "PASS"
            exit_code = 0
        else:
            overall_status = "FAIL"
            exit_code = 1

    receipt = {
        "schema": SCHEMA,
        "repository": repo,
        "workflow": WORKFLOW_PATH,
        "event": event,
        "target_sha": normalized_sha,
        "run_id": run_id,
        "run_number": run_number,
        "run_attempt": run_attempt,
        "run_100k_requested": bool(run_100k_requested or event == "schedule"),
        "skipped_as_already_qualified": bool(skipped_as_already_qualified),
        "prior_nightly_run_id": prior_nightly_run_id,
        "prior_nightly_run_number": prior_nightly_run_number,
        "resolve": resolve_status,
        "jobs": jobs,
        "overall_status": overall_status,
        "replaces_required_pr_checks": False,
        "creates_mp10c_provenance": False,
    }
    return receipt, exit_code


def write_github_output(path: str, values: dict[str, str]) -> None:
    with open(path, "a", encoding="utf-8") as handle:
        for key, value in values.items():
            if "\n" in value or "\r" in value:
                raise ValueError(f"Multiline GitHub output refused for {key}")
            handle.write(f"{key}={value}\n")


def format_summary(receipt: dict) -> str:
    lines = [
        "## Exact-SHA qualification receipt",
        "",
        f"- Target SHA: `{receipt['target_sha'] or 'INVALID'}`",
        f"- Event: `{receipt['event']}`",
        f"- Run: `#{receipt['run_number']}` (id `{receipt['run_id']}`, attempt `{receipt['run_attempt']}`)",
        f"- Overall status: **{receipt['overall_status']}**",
        f"- Replaces required PR checks: `{receipt['replaces_required_pr_checks']}`",
        f"- Creates MP-10C 100K provenance: `{receipt['creates_mp10c_provenance']}`",
    ]
    if receipt["skipped_as_already_qualified"]:
        lines.append(
            f"- Prior complete nightly pass: run `#{receipt['prior_nightly_run_number']}` "
            f"(id `{receipt['prior_nightly_run_id']}`)"
        )
    lines.extend([
        "",
        "| Job | Result |",
        "| --- | --- |",
        f"| Resolve | `{receipt['resolve']}` |",
        f"| Linux checks | `{receipt['jobs']['linux']}` |",
        f"| Native Windows checks | `{receipt['jobs']['windows']}` |",
        f"| Windows documents (100 files) | `{receipt['jobs']['document_smoke']}` |",
        f"| Windows documents (100000 files) | `{receipt['jobs']['document_scale_100k']}` |",
    ])
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    plan_parser = subparsers.add_parser("plan")
    plan_parser.add_argument("--output", required=True)

    subparsers.add_parser("verify-checkout")

    receipt_parser = subparsers.add_parser("receipt")
    receipt_parser.add_argument("--output", required=True)
    receipt_parser.add_argument("--github-output")
    receipt_parser.add_argument(
        "--defer-exit",
        action="store_true",
        help="Write receipt and exit-code output before enforcing verdict in a later step",
    )

    args = parser.parse_args(argv)

    if args.command == "plan":
        event = os.environ.get("EVENT_NAME", os.environ.get("GITHUB_EVENT_NAME", ""))
        repo = os.environ.get("GITHUB_REPOSITORY", "")
        run_id = _optional_positive_int(os.environ.get("GITHUB_RUN_ID"))
        decision = plan_run(
            event=event,
            input_commit_sha=os.environ.get("INPUT_COMMIT_SHA", ""),
            input_run_100k=os.environ.get("INPUT_RUN_100K", ""),
            github_sha=os.environ.get("GITHUB_SHA", ""),
            github_ref=os.environ.get("GITHUB_REF", ""),
            repo=repo,
            current_run_id=run_id,
            root=".",
            token=os.environ.get("GH_TOKEN", ""),
        )
        write_github_output(
            args.output,
            {
                "target-sha": decision["target_sha"],
                "run-matrix": str(decision["run_matrix"]).lower(),
                "run-100k": str(decision["run_100k"]).lower(),
                "skipped-already-qualified": str(
                    decision["skipped_already_qualified"]
                ).lower(),
                "prior-nightly-run-id": str(decision["prior_nightly_run_id"] or ""),
                "prior-nightly-run-number": str(
                    decision["prior_nightly_run_number"] or ""
                ),
            },
        )
        print(json.dumps(decision, sort_keys=True))
        return 0

    if args.command == "verify-checkout":
        verified = verify_checked_out_sha(os.environ.get("EXPECTED_SHA", ""), root=".")
        print(f"Verified exact checkout SHA: {verified}")
        return 0

    receipt, exit_code = build_receipt(
        repo=os.environ.get("GITHUB_REPOSITORY", ""),
        event=os.environ.get("EVENT_NAME", os.environ.get("GITHUB_EVENT_NAME", "")),
        target_sha=os.environ.get("TARGET_SHA", ""),
        run_id=int(os.environ["GITHUB_RUN_ID"]),
        run_number=int(os.environ["GITHUB_RUN_NUMBER"]),
        run_attempt=int(os.environ.get("GITHUB_RUN_ATTEMPT", "1")),
        run_100k_requested=parse_bool_input(
            os.environ.get("RUN_100K_REQUESTED", ""), default=False
        ),
        skipped_as_already_qualified=parse_bool_input(
            os.environ.get("SKIPPED_ALREADY_QUALIFIED", ""), default=False
        ),
        prior_nightly_run_id=_optional_positive_int(
            os.environ.get("PRIOR_NIGHTLY_RUN_ID", "")
        ),
        prior_nightly_run_number=_optional_positive_int(
            os.environ.get("PRIOR_NIGHTLY_RUN_NUMBER", "")
        ),
        resolve_result=os.environ.get("RESOLVE_RESULT", ""),
        linux_result=os.environ.get("LINUX_RESULT", ""),
        windows_result=os.environ.get("WINDOWS_RESULT", ""),
        document_smoke_result=os.environ.get("DOCUMENT_SMOKE_RESULT", ""),
        document_scale_result=os.environ.get("DOCUMENT_SCALE_RESULT", ""),
    )
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(receipt, indent=2, sort_keys=True) + "\n"
    output_path.write_text(rendered, encoding="utf-8")
    print(rendered, end="")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(format_summary(receipt))
    if args.github_output:
        write_github_output(
            args.github_output,
            {
                "overall-status": receipt["overall_status"],
                "exit-code": str(exit_code),
            },
        )
    if args.defer_exit:
        return 0
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
