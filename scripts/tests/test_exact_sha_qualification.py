"""Synthetic tests for MP-CI-QUAL-01 exact-SHA qualification and nightly main matrix.

No network access and no owner data. Proves SHA validation, nightly skip/fail
behavior, honest NOT_RUN receipts, workflow security constraints, and strict
isolation from required PR checks and MP-10C 100K provenance.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

try:
    import yaml  # type: ignore
except ImportError:
    yaml = None

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import exact_sha_qualification as qual
import mp10c_ci_gate as mp10c
import mp10c_native_contract as native_contract
import windows_product_gate as win_gate


def run_git(cwd: Path, *args: str) -> str:
    return subprocess.check_output(
        ["git", *args], cwd=cwd, text=True, stderr=subprocess.DEVNULL
    ).strip()


def make_repo() -> tuple[tempfile.TemporaryDirectory, Path, str, str, str]:
    """Create a synthetic repo with commits on main, a feature branch, and an orphan commit."""
    tmp = tempfile.TemporaryDirectory()
    root = Path(tmp.name)
    run_git(root, "init", "-q", "-b", "main")
    run_git(root, "config", "user.name", "Synthetic Test")
    run_git(root, "config", "user.email", "synthetic@example.invalid")
    run_git(root, "config", "commit.gpgsign", "false")

    (root / "file.txt").write_text("v1\n", encoding="utf-8")
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "initial on main")
    main_sha = run_git(root, "rev-parse", "HEAD")

    run_git(root, "checkout", "-q", "-b", "feature/no-pr")
    (root / "file.txt").write_text("v2\n", encoding="utf-8")
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "feature commit without PR")
    feature_sha = run_git(root, "rev-parse", "HEAD")

    # Create a detached commit that is not reachable from any branch or tag.
    run_git(root, "checkout", "-q", "--detach", main_sha)
    (root / "file.txt").write_text("orphan\n", encoding="utf-8")
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "dangling commit")
    orphan_sha = run_git(root, "rev-parse", "HEAD")

    run_git(root, "checkout", "-q", "main")
    return tmp, root, main_sha, feature_sha, orphan_sha


def nightly_run(
    *,
    run_id: int = 500,
    run_number: int = 17,
    run_attempt: int = 1,
    head_sha: str,
    event: str = "schedule",
    head_branch: str = "main",
    status: str = "completed",
    conclusion: str = "success",
    path: str = qual.WORKFLOW_PATH,
    repo: str = "abadikaapp/abadika",
) -> dict:
    return {
        "id": run_id,
        "run_number": run_number,
        "run_attempt": run_attempt,
        "event": event,
        "path": path,
        "status": status,
        "conclusion": conclusion,
        "head_sha": head_sha,
        "head_branch": head_branch,
        "html_url": f"https://github.com/{repo}/actions/runs/{run_id}",
        "repository": {"full_name": repo, "id": 1},
        "head_repository": {"full_name": repo, "id": 1},
    }


def nightly_jobs(
    *,
    run_id: int = 500,
    run_attempt: int = 1,
    overrides: dict[str, tuple[str, str]] | None = None,
) -> dict:
    overrides = overrides or {}
    jobs = []
    for name in qual.NIGHTLY_REQUIRED_JOB_NAMES:
        status, conclusion = overrides.get(name, ("completed", "success"))
        jobs.append(
            {
                "name": name,
                "run_id": run_id,
                "run_attempt": run_attempt,
                "status": status,
                "conclusion": conclusion,
            }
        )
    return {"total_count": len(jobs), "jobs": jobs}


class WorkflowContractTests(unittest.TestCase):
    def setUp(self):
        self.raw = (ROOT / qual.WORKFLOW_PATH).read_text(encoding="utf-8")
        self.workflow = native_contract.parse_workflow_yaml(
            self.raw, source_path=qual.WORKFLOW_PATH
        )
        if yaml is not None:
            pyyaml_parsed = yaml.safe_load(self.raw)
            self.assertEqual(
                set(pyyaml_parsed["jobs"]),
                set(self.workflow["jobs"]),
            )
        self.triggers = self.workflow.get("on", self.workflow.get(True))
        self.jobs = self.workflow["jobs"]

    def test_triggers_have_one_required_sha_input_optional_100k_and_nightly_schedule(self):
        self.assertEqual(set(self.triggers), {"workflow_dispatch", "schedule"})
        inputs = self.triggers["workflow_dispatch"]["inputs"]
        self.assertEqual(set(inputs), {"commit_sha", "run_100k"})
        self.assertIs(inputs["commit_sha"]["required"], True)
        self.assertEqual(inputs["commit_sha"]["type"], "string")
        self.assertIs(inputs["run_100k"]["required"], False)
        self.assertEqual(inputs["run_100k"]["type"], "boolean")
        self.assertIs(inputs["run_100k"]["default"], False)
        self.assertTrue(self.triggers["schedule"])
        self.assertIn("cron", self.triggers["schedule"][0])

    def test_security_readonly_pinned_no_cache_no_secrets_no_shell_interpolation(self):
        self.assertEqual(
            self.workflow["permissions"],
            {"contents": "read", "actions": "read"},
        )
        self.assertNotRegex(self.raw, r"\$\{\{\s*secrets\.")
        self.assertNotIn("secrets.", str(self.workflow))
        self.assertNotIn("Swatinem/rust-cache", self.raw)
        self.assertNotIn("actions/cache", self.raw)
        for job_id, job in self.jobs.items():
            for step in job["steps"]:
                if "uses" in step:
                    self.assertRegex(step["uses"], r"@[0-9a-f]{40}$")
                    if step["uses"].startswith("actions/checkout@"):
                        self.assertIs(step["with"]["persist-credentials"], False)
                    if step["uses"].startswith("actions/setup-node@"):
                        self.assertNotIn("cache", step.get("with", {}))
                if "run" in step:
                    self.assertNotIn(
                        "${{",
                        step["run"],
                        f"Job {job_id} step {step.get('name')} must pass inputs/outputs via env, not shell interpolation",
                    )

    def test_every_execution_job_checks_out_and_verifies_exact_sha(self):
        for job_id in ("linux", "windows", "document-smoke", "document-scale"):
            job = self.jobs[job_id]
            self.assertEqual(
                job["env"]["EXPECTED_SHA"],
                "${{ needs.resolve.outputs.target-sha }}",
            )
            checkout = job["steps"][0]
            self.assertTrue(checkout["uses"].startswith("actions/checkout@"))
            self.assertEqual(
                checkout["with"]["ref"],
                "${{ needs.resolve.outputs.target-sha }}",
            )
            verify = job["steps"][1]
            self.assertEqual(verify["name"], "Verify checked-out exact SHA")
            self.assertIn("git rev-parse HEAD", verify["run"])
            self.assertIn("EXPECTED_SHA", verify["run"])

    def test_100k_job_requires_opt_in_and_receipt_runs_always(self):
        self.assertEqual(
            self.jobs["document-scale"]["if"],
            "needs.resolve.outputs.run-matrix == 'true' && needs.resolve.outputs.run-100k == 'true'",
        )
        receipt = self.jobs["receipt"]
        self.assertEqual(receipt["if"], "always()")
        self.assertEqual(
            set(receipt["needs"]),
            {"resolve", "linux", "windows", "document-smoke", "document-scale"},
        )
        upload = next(
            step
            for step in receipt["steps"]
            if step.get("uses", "").startswith("actions/upload-artifact@")
        )
        self.assertEqual(upload["if"], "always()")
        self.assertTrue(
            upload["with"]["name"].startswith("exact-sha-qualification-receipt-")
        )

    def test_workflow_never_mints_mp10c_provenance_or_collides_with_required_checks(self):
        for forbidden in (
            "mp10c-provenance.json",
            "mp10c-qualified-100000",
            "mp10c-raw-100000",
            "mp10c_ci_gate.py attest",
            "mp10c_native_contract.py attest",
            "windows-product-proof-",
            "windows_product_gate.py proof",
        ):
            self.assertNotIn(forbidden, self.raw)

        pr_check_names = {
            "Fast developer feedback",
            "Fast Rust compile and vault feedback",
            "Native execution evidence",
            "Verify Windows product",
            "Windows Product / candidate result",
            "Windows Product / trusted acceptance",
            "Windows approved documents / 100 files",
            "Windows approved documents / 100000 files",
            "100K qualification accepted",
        }
        exact_sha_job_names = {job["name"] for job in self.jobs.values()}
        self.assertTrue(exact_sha_job_names.isdisjoint(pr_check_names))
        self.assertEqual(
            set(qual.NIGHTLY_REQUIRED_JOB_NAMES),
            exact_sha_job_names - {"Resolve exact SHA and nightly policy"},
        )


class ShaValidationTests(unittest.TestCase):
    def setUp(self):
        self.tmp, self.root, self.main_sha, self.feature_sha, self.orphan_sha = make_repo()
        self.addCleanup(self.tmp.cleanup)

    def test_accepts_full_40_char_commits_on_any_branch_without_pr(self):
        self.assertEqual(
            qual.verify_commit_in_repository(self.main_sha, str(self.root)),
            self.main_sha,
        )
        self.assertEqual(
            qual.verify_commit_in_repository(self.feature_sha, str(self.root)),
            self.feature_sha,
        )

    def test_refuses_short_sha_branch_name_injection_and_missing_or_foreign_commits(self):
        tree_sha = run_git(self.root, "rev-parse", f"{self.main_sha}^{{tree}}")
        for bad in (
            "",
            self.main_sha[:7],
            self.main_sha[:39],
            self.main_sha.upper(),
            "main",
            "feature/no-pr",
            "HEAD",
            "refs/heads/main",
            f" {self.main_sha}",
            f"{self.main_sha}; echo pwn",
            "0" * 40,
            "f" * 40,
            tree_sha,
            self.orphan_sha,
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    qual.verify_commit_in_repository(bad, str(self.root))

    def test_verify_checked_out_sha_matches_exact_head_only(self):
        self.assertEqual(
            qual.verify_checked_out_sha(self.main_sha, str(self.root)),
            self.main_sha,
        )
        with self.assertRaises(ValueError):
            qual.verify_checked_out_sha(self.feature_sha, str(self.root))
        with self.assertRaises(ValueError):
            qual.verify_checked_out_sha(self.main_sha[:12], str(self.root))


class PlanAndNightlyTests(unittest.TestCase):
    def setUp(self):
        self.tmp, self.root, self.main_sha, self.feature_sha, _ = make_repo()
        self.addCleanup(self.tmp.cleanup)

    def test_manual_dispatch_defaults_100k_off_and_never_skips(self):
        decision = qual.plan_run(
            event="workflow_dispatch",
            input_commit_sha=self.feature_sha,
            input_run_100k="",
            github_sha=self.main_sha,
            github_ref="refs/heads/main",
            repo="abadikaapp/abadika",
            root=str(self.root),
            find_prior=lambda: self.fail("manual dispatch must never consult nightly skip"),
        )
        self.assertEqual(decision["target_sha"], self.feature_sha)
        self.assertTrue(decision["run_matrix"])
        self.assertFalse(decision["run_100k"])
        self.assertFalse(decision["skipped_already_qualified"])

    def test_manual_dispatch_supports_100k_opt_in_and_rejects_bad_boolean(self):
        decision = qual.plan_run(
            event="workflow_dispatch",
            input_commit_sha=self.feature_sha,
            input_run_100k="true",
            github_sha=self.main_sha,
            github_ref="refs/heads/main",
            repo="abadikaapp/abadika",
            root=str(self.root),
        )
        self.assertTrue(decision["run_100k"])
        with self.assertRaises(ValueError):
            qual.plan_run(
                event="workflow_dispatch",
                input_commit_sha=self.feature_sha,
                input_run_100k="yes",
                github_sha=self.main_sha,
                github_ref="refs/heads/main",
                repo="abadikaapp/abadika",
                root=str(self.root),
            )

    def test_nightly_runs_full_matrix_including_100k_when_unqualified(self):
        decision = qual.plan_run(
            event="schedule",
            input_commit_sha="",
            input_run_100k="false",
            github_sha=self.main_sha,
            github_ref="refs/heads/main",
            repo="abadikaapp/abadika",
            root=str(self.root),
            find_prior=lambda: None,
        )
        self.assertEqual(decision["target_sha"], self.main_sha)
        self.assertTrue(decision["run_matrix"])
        self.assertTrue(decision["run_100k"])
        self.assertFalse(decision["skipped_already_qualified"])

    def test_nightly_refuses_non_main_ref(self):
        with self.assertRaises(ValueError):
            qual.plan_run(
                event="schedule",
                input_commit_sha="",
                input_run_100k="",
                github_sha=self.feature_sha,
                github_ref="refs/heads/feature/no-pr",
                repo="abadikaapp/abadika",
                root=str(self.root),
                find_prior=lambda: None,
            )

    def test_nightly_skips_only_when_exact_sha_has_complete_nightly_pass(self):
        complete_run = nightly_run(run_id=501, run_number=21, head_sha=self.main_sha)
        found = qual.find_complete_nightly_pass(
            repo="abadikaapp/abadika",
            target_sha=self.main_sha,
            token="synthetic",
            current_run_id=999,
            fetch_runs=lambda page: {"workflow_runs": [complete_run] if page == 1 else []},
            fetch_jobs=lambda run_id, attempt: nightly_jobs(run_id=run_id, run_attempt=attempt),
        )
        self.assertEqual(found["run_id"], 501)
        self.assertEqual(found["run_number"], 21)

        decision = qual.plan_run(
            event="schedule",
            input_commit_sha="",
            input_run_100k="",
            github_sha=self.main_sha,
            github_ref="refs/heads/main",
            repo="abadikaapp/abadika",
            root=str(self.root),
            find_prior=lambda: found,
        )
        self.assertFalse(decision["run_matrix"])
        self.assertTrue(decision["skipped_already_qualified"])
        self.assertEqual(decision["prior_nightly_run_id"], 501)

    def test_nightly_does_not_skip_for_skipped_failed_manual_different_sha_or_api_error(self):
        cases = [
            (
                "prior run was itself skipped",
                nightly_run(run_id=502, head_sha=self.main_sha),
                nightly_jobs(
                    run_id=502,
                    overrides={
                        "Exact-SHA / Windows documents (100000 files)": ("completed", "skipped")
                    },
                ),
            ),
            (
                "prior run failed 100k",
                nightly_run(run_id=503, head_sha=self.main_sha, conclusion="failure"),
                nightly_jobs(
                    run_id=503,
                    overrides={
                        "Exact-SHA / Windows documents (100000 files)": ("completed", "failure")
                    },
                ),
            ),
            (
                "prior run was manual dispatch",
                nightly_run(run_id=504, head_sha=self.main_sha, event="workflow_dispatch"),
                nightly_jobs(run_id=504),
            ),
            (
                "prior run had different SHA",
                nightly_run(run_id=505, head_sha=self.feature_sha),
                nightly_jobs(run_id=505),
            ),
            (
                "prior run is current run",
                nightly_run(run_id=999, head_sha=self.main_sha),
                nightly_jobs(run_id=999),
            ),
            (
                "prior run had non-main branch",
                nightly_run(run_id=506, head_sha=self.main_sha, head_branch="dev"),
                nightly_jobs(run_id=506),
            ),
        ]
        for label, run, jobs in cases:
            with self.subTest(case=label):
                found = qual.find_complete_nightly_pass(
                    repo="abadikaapp/abadika",
                    target_sha=self.main_sha,
                    token="synthetic",
                    current_run_id=999,
                    fetch_runs=lambda page, r=run: {"workflow_runs": [r] if page == 1 else []},
                    fetch_jobs=lambda run_id, attempt, j=jobs: j,
                )
                self.assertIsNone(found)

        # API outage fails closed (does not falsely skip).
        def boom(_page):
            raise OSError("network unavailable")

        self.assertIsNone(
            qual.find_complete_nightly_pass(
                repo="abadikaapp/abadika",
                target_sha=self.main_sha,
                token="synthetic",
                current_run_id=999,
                fetch_runs=boom,
                fetch_jobs=lambda *_: {},
            )
        )


class ReceiptTests(unittest.TestCase):
    def test_manual_without_100k_records_not_run_and_passes(self):
        sha = "a" * 40
        receipt, code = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="workflow_dispatch",
            target_sha=sha,
            run_id=1001,
            run_number=7,
            run_attempt=1,
            run_100k_requested=False,
            skipped_as_already_qualified=False,
            prior_nightly_run_id=None,
            prior_nightly_run_number=None,
            resolve_result="success",
            linux_result="success",
            windows_result="success",
            document_smoke_result="success",
            document_scale_result="skipped",
        )
        self.assertEqual(code, 0)
        self.assertEqual(receipt["overall_status"], "PASS")
        self.assertEqual(receipt["target_sha"], sha)
        self.assertEqual(receipt["run_number"], 7)
        self.assertEqual(receipt["jobs"]["document_scale_100k"], "NOT_RUN")
        self.assertIs(receipt["replaces_required_pr_checks"], False)
        self.assertIs(receipt["creates_mp10c_provenance"], False)

    def test_skipped_nightly_records_all_jobs_not_run_never_pass(self):
        sha = "b" * 40
        receipt, code = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="schedule",
            target_sha=sha,
            run_id=1002,
            run_number=8,
            run_attempt=1,
            run_100k_requested=True,
            skipped_as_already_qualified=True,
            prior_nightly_run_id=501,
            prior_nightly_run_number=21,
            resolve_result="success",
            linux_result="skipped",
            windows_result="skipped",
            document_smoke_result="skipped",
            document_scale_result="skipped",
        )
        self.assertEqual(code, 0)
        self.assertEqual(receipt["overall_status"], "SKIPPED_ALREADY_QUALIFIED")
        self.assertEqual(
            receipt["jobs"],
            {
                "linux": "NOT_RUN",
                "windows": "NOT_RUN",
                "document_smoke": "NOT_RUN",
                "document_scale_100k": "NOT_RUN",
            },
        )
        self.assertEqual(receipt["prior_nightly_run_id"], 501)
        self.assertEqual(receipt["prior_nightly_run_number"], 21)

    def test_any_required_failure_or_unexpected_skip_fails_visibly(self):
        sha = "c" * 40
        # Nightly with 100K failed -> exit 1
        receipt, code = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="schedule",
            target_sha=sha,
            run_id=1003,
            run_number=9,
            run_attempt=1,
            run_100k_requested=True,
            skipped_as_already_qualified=False,
            prior_nightly_run_id=None,
            prior_nightly_run_number=None,
            resolve_result="success",
            linux_result="success",
            windows_result="success",
            document_smoke_result="success",
            document_scale_result="failure",
        )
        self.assertEqual(code, 1)
        self.assertEqual(receipt["overall_status"], "FAIL")
        self.assertEqual(receipt["jobs"]["document_scale_100k"], "FAIL")

        # Nightly with 100K skipped when NOT already qualified -> NOT_RUN and FAIL
        receipt2, code2 = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="schedule",
            target_sha=sha,
            run_id=1004,
            run_number=10,
            run_attempt=1,
            run_100k_requested=True,
            skipped_as_already_qualified=False,
            prior_nightly_run_id=None,
            prior_nightly_run_number=None,
            resolve_result="success",
            linux_result="success",
            windows_result="success",
            document_smoke_result="success",
            document_scale_result="skipped",
        )
        self.assertEqual(code2, 1)
        self.assertEqual(receipt2["overall_status"], "FAIL")
        self.assertEqual(receipt2["jobs"]["document_scale_100k"], "NOT_RUN")

        # Resolve failed (bad SHA input) -> FAIL, all jobs NOT_RUN
        receipt3, code3 = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="workflow_dispatch",
            target_sha="",
            run_id=1005,
            run_number=11,
            run_attempt=1,
            run_100k_requested=False,
            skipped_as_already_qualified=False,
            prior_nightly_run_id=None,
            prior_nightly_run_number=None,
            resolve_result="failure",
            linux_result="skipped",
            windows_result="skipped",
            document_smoke_result="skipped",
            document_scale_result="skipped",
        )
        self.assertEqual(code3, 1)
        self.assertEqual(receipt3["overall_status"], "FAIL")
        self.assertIsNone(receipt3["target_sha"])
        self.assertEqual(receipt3["resolve"], "FAIL")
        self.assertTrue(all(v == "NOT_RUN" for v in receipt3["jobs"].values()))


class IsolationFromPrAndMp10cTests(unittest.TestCase):
    """Prove Requirement 4: exact-SHA receipts never replace PR checks or 100K provenance."""

    def test_exact_sha_receipt_is_never_accepted_as_mp10c_100k_provenance(self):
        sha = "d" * 40
        desired_fp = "e" * 64
        receipt, code = qual.build_receipt(
            repo="abadikaapp/abadika",
            event="schedule",
            target_sha=sha,
            run_id=777,
            run_number=33,
            run_attempt=1,
            run_100k_requested=True,
            skipped_as_already_qualified=False,
            prior_nightly_run_id=None,
            prior_nightly_run_number=None,
            resolve_result="success",
            linux_result="success",
            windows_result="success",
            document_smoke_result="success",
            document_scale_result="success",
        )
        self.assertEqual(code, 0)

        raw_100k = json.dumps(
            {
                "schema": "mind-place-mp10c-document-scale/v1",
                "fixture": "synthetic-only",
                "mode": "real-approved-root-index",
                "platform": "windows",
                "target_files": 100000,
                "indexed_files": 100000,
                "extracted_chunks": 1000000,
                "approved_roots": 10,
                "production_files_per_root_cap": 10000,
                "raw_bytes_unchanged": True,
                "sqlite_and_fts_integrity": "pass",
                "fixture_sha256": "c" * 64,
            }
        ).encode("utf-8")

        for event in ("workflow_dispatch", "schedule"):
            run = nightly_run(run_id=777, run_number=33, head_sha=sha, event=event)
            # Even with full API stubs, mp10c_ci_gate must reject the run outright.
            result = mp10c.validated_candidate(
                run,
                token="synthetic",
                repo="abadikaapp/abadika",
                pr=199,
                desired=desired_fp,
            )
            self.assertIsNone(result)

            # Even feeding the exact-SHA receipt directly to validate_proof must fail.
            artifact = {
                "id": 999,
                "name": mp10c.artifact_name(mp10c.ARTIFACT, 1),
                "expired": False,
                "workflow_run": {"id": 777},
            }
            with self.assertRaises(ValueError):
                mp10c.validate_proof(
                    receipt,
                    raw_100k,
                    run=run,
                    artifact=artifact,
                    pr=199,
                    repo="abadikaapp/abadika",
                    desired=desired_fp,
                )

    def test_exact_sha_run_never_replaces_required_pr_checks(self):
        sha = "a" * 40
        base_sha = "b" * 40
        checkout_sha = "c" * 40
        repo = "abadikaapp/abadika"
        candidate = {
            "pr": 199,
            "head": sha,
            "branch": "agent/wp24-exact-sha-qualification",
            "head_repo": repo,
            "head_repo_id": 1,
            "base_repo": repo,
            "base_repo_id": 1,
            "base_branch": "dev",
            "base_sha": base_sha,
            "checkout_sha": checkout_sha,
        }
        exact_run = nightly_run(
            run_id=888,
            run_number=44,
            head_sha=sha,
            event="workflow_dispatch",
            head_branch=candidate["branch"],
        )
        # Cannot satisfy mp10c native PR prerequisites.
        with self.assertRaises(ValueError):
            mp10c.require_prerequisites(
                [exact_run],
                candidate,
                repo=repo,
                vault=False,
                contract_fingerprint="f" * 64,
                fetch_jobs=lambda run: nightly_jobs(run_id=run["id"], run_attempt=run["run_attempt"]),
                fetch_evidence=lambda run: {},
                workflow_sources={
                    native_contract.CI_WORKFLOW: (ROOT / native_contract.CI_WORKFLOW).read_bytes(),
                    native_contract.PRODUCT_WORKFLOW: (
                        ROOT / native_contract.PRODUCT_WORKFLOW
                    ).read_bytes(),
                },
            )

        # Cannot satisfy Windows Product independent verifier either.
        class StubApi:
            def __init__(self, r):
                self.repo = repo
                self._run = r

            def request(self, path, **_kwargs):
                return self._run

        with self.assertRaises(win_gate.Rejected):
            win_gate.verify_run(
                StubApi(exact_run),
                sources=None,
                run_id=888,
                current={"pr": 199, "head": sha, "base": base_sha, "source": checkout_sha},
                identity="f" * 64,
                policy_root=ROOT,
            )


if __name__ == "__main__":
    unittest.main()
