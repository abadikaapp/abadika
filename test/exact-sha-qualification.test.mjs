import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function findPython() {
  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  for (const bin of candidates) {
    const probe = spawnSync(bin, ["--version"], { encoding: "utf8", windowsHide: true });
    if (probe.status === 0) return bin;
  }
  throw new Error("No Python interpreter available to execute MP-CI-QUAL-01 unit tests");
}

test("MP-CI-QUAL-01 exact-SHA qualification, nightly skip, and isolation unit suite", () => {
  const python = findPython();
  const result = spawnSync(
    python,
    ["-m", "unittest", "discover", "-s", "scripts/tests", "-p", "test_exact_sha_*.py", "-v"],
    { cwd: repositoryRoot, encoding: "utf8", windowsHide: true },
  );
  assert.equal(
    result.status,
    0,
    `Exact-SHA qualification tests failed.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
});
