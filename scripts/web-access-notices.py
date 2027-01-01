"""Licence notices of the web access helper (MP-WP40).

Run from the repository root with Go on PATH:
  python3 scripts/web-access-notices.py          write the notices file
  python3 scripts/web-access-notices.py --check  fail if it is out of date
Fails on a module without a licence file or with a copyleft licence.
"""
import os
import pathlib
import re
import subprocess
import sys

HELPER = pathlib.Path("helpers/web-access")
OUTPUT = HELPER / "THIRD-PARTY-NOTICES.txt"
COPYLEFT = re.compile(r"GNU (AFFERO |LESSER )?GENERAL PUBLIC LICENSE|Mozilla Public License|Eclipse Public License", re.I)


def modules():
    env = dict(os.environ, GOOS="windows", GOARCH="amd64", CGO_ENABLED="0")
    listed = subprocess.run(
        ["go", "list", "-deps", "-tags", "ts_omit_logtail", "-f",
         "{{with .Module}}{{.Path}}|{{.Version}}|{{.Dir}}{{end}}", "."],
        cwd=HELPER, env=env, check=True, capture_output=True, text=True, encoding="utf-8",
    ).stdout.splitlines()
    return sorted({tuple(line.split("|", 2)) for line in listed if line and "|" in line and line.split("|")[1]})


def main():
    parts = ["Third-party software in abadika-web-access.exe\n"]
    for path, version, directory in modules():
        # Sort by name: Path order differs between Windows and Linux.
        files = sorted(
            (
                f for f in pathlib.Path(directory).iterdir()
                if f.is_file() and re.match(r"(LICEN[CS]E|COPYING|NOTICE|PATENTS)", f.name, re.I)
            ),
            key=lambda f: f.name,
        )
        if not any(re.match(r"(LICEN[CS]E|COPYING)", f.name, re.I) for f in files):
            sys.exit(f"no licence file: {path} {version}")
        parts.append(f"\n{'=' * 72}\n{path} {version}\n{'=' * 72}\n")
        for file in files:
            text = file.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n")
            if COPYLEFT.search(text):
                sys.exit(f"copyleft licence: {path} {version} ({file.name})")
            parts.append(text.rstrip() + "\n")
    notices = "".join(parts)
    if "--check" in sys.argv:
        if OUTPUT.read_text(encoding="utf-8") != notices:
            sys.exit(f"{OUTPUT} is out of date")
    else:
        OUTPUT.write_text(notices, encoding="utf-8", newline="\n")
    print(f"{len(parts)} sections checked")


if __name__ == "__main__":
    main()
