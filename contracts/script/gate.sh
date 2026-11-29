#!/usr/bin/env bash
# The security gate before any contract reaches a live chain (#251, ADR 0030), as CI's `contracts` job runs
# it after the build and the tests:
#
#   1. solhint with the security standards' rules: an error fails; its warnings are classes triaged in README.md.
#   2. Slither with the standards' config, against the triaged set in slither.db.json: any finding that is
#      not in it fails, of any severity, counted here from Slither's report and not left to its exit status.
#      An id there carries the finding's place in the source, so a change to `src` brings its findings back
#      until they are read again (`script/gate.sh triage` after reading them).
#      Each entry keeps Slither's own description: Slither compares a finding outside the set with every
#      description here, and without the field a new finding ended the run in a KeyError instead of its name.
#   3. The standards' pre-deployment gate (gate/check.py) with Robinhood Chain's profile, strict: every item
#      passes, or is waived with its reason in .evm-standards.json; none is left unanswered. A run writes what
#      steps 2 and the campaigns found into that file, and in CI the committed file must be what it writes.
#
#   script/gate.sh            run it (after `forge build`)
#   script/gate.sh triage     write slither.db.json from this tree's findings, once each has been read
#
# It needs Slither 0.11.3, PyYAML and node. Slither is handed a build of `src` alone, made here under the
# `gate` profile into folders of its own (foundry.toml says why), so it never touches the workspace's build.
# The invariant campaigns are run here unless INVARIANTS_PASSED=1 says the caller has just run them, as CI has.
set -euo pipefail
cd "$(dirname "$0")/.."

standards=lib/evm-security-standards
[ -f "$standards/gate/check.py" ] || { echo "the security standards are not fetched: run ./script/deps.sh" >&2; exit 2; }

# Built from nothing every time (`--force`, about half a minute for `src` alone). A build that compiles only
# what changed writes a second, partial build-info beside the last one, and Slither reads every file in the
# folder: after a change to `src` it then analysed the old source and the new together and reported findings
# of neither (met on 2026-11-28; CI builds from nothing and was never affected).
echo "== the sources alone, built for Slither"
FOUNDRY_PROFILE=gate forge build --force 2>&1 | tail -2

slither_args=(. --config-file "$standards/tooling/slither.config.json" --ignore-compile
  --foundry-out-directory out-gate --triage-database slither.db.json)

if [ "${1:-}" = triage ]; then
  # Every finding of this tree, as the set that has been read. Their classes and reasons are README.md's.
  FOUNDRY_PROFILE=gate slither "${slither_args[@]}" --triage-database /dev/null --json - --fail-none 2>/dev/null \
    | python3 -c 'import json,sys; r=json.load(sys.stdin)["results"].get("detectors",[]); json.dump([{"id":x["id"],"check":x["check"],"impact":x["impact"],"first_markdown_element":x.get("first_markdown_element",""),"description":x["description"]} for x in sorted(r,key=lambda x:(x["check"],x["id"]))],open("slither.db.json","w"),indent=1); print(len(r),"findings written to slither.db.json")'
  exit 0
fi

echo "== solhint"
npx --yes solhint@6.2.4 --config .solhint.json --quiet 'src/**/*.sol'

echo "== Slither against the triaged set"
triaged=$(python3 -c 'import json; print(len(json.load(open("slither.db.json"))))')
# Judged here, from Slither's own list of what the triaged set does not cover, and never by its exit status.
# The standards' config sets `fail_on` to medium, and Slither puts a config's value above `--fail-pedantic` on
# the command line, since that flag is its default: until 2026-11-28 a low or informational finding outside
# the set passed in silence, and when the Distributor's source moved, its six findings with it, this step
# printed them and went on to say "no finding beyond".
mkdir -p cache-gate
FOUNDRY_PROFILE=gate slither "${slither_args[@]}" --json - --fail-none 2>cache-gate/slither.log | python3 -c '
import json, sys
try:
    report = json.load(sys.stdin)
except Exception as e:
    sys.exit(f"Slither gave no report ({e}): read cache-gate/slither.log")
if not report.get("success"):
    sys.exit("Slither failed: " + str(report.get("error")))
found = report["results"].get("detectors", [])
for x in found:
    print("  outside the triaged set:", x["check"], "(" + x["impact"] + ")", x.get("first_markdown_element", ""))
    print("     ", x["description"].strip().splitlines()[0])
if found:
    sys.exit(f"{len(found)} finding(s) outside the triaged set: read each one, then script/gate.sh triage")
' || { tail -3 cache-gate/slither.log >&2; exit 1; }
echo "no finding beyond the $triaged triaged"

if [ -z "${INVARIANTS_PASSED:-}" ]; then
  echo "== the invariant campaigns"
  forge test --match-path 'test/invariant/**' | tail -3
fi

# What the tools found, recorded where the gate reads it. The wording is fixed, so a run leaves the file as
# it is committed.
python3 - "$triaged" <<'PY'
import json, sys
path = ".evm-standards.json"
cfg = json.load(open(path))
cfg["evidence"] = {
    "slither": {
        "clean": True,
        "summary": f"Slither 0.11.3 with the standards' config: no finding beyond the {sys.argv[1]} triaged in slither.db.json, each a class explained in README.md",
    },
    "forge-invariant": {
        "clean": True,
        "summary": "every invariant campaign under test/invariant passed, the whole-set campaign among them",
    },
}
json.dump(cfg, open(path, "w"), indent=2, ensure_ascii=False)
open(path, "a").write("\n")
PY
# The file the gate reads is the file a run writes, and in CI it must be the file that is committed: the
# evidence was written by this tree's own run and by nobody's hand (the review of #285).
if [ -n "${CI:-}" ] && ! git diff --quiet -- .evm-standards.json; then
  echo ".evm-standards.json is not what this run writes: run script/gate.sh and commit the file" >&2
  git --no-pager diff -- .evm-standards.json | head -40 >&2
  exit 1
fi

echo "== the pre-deployment gate, Robinhood Chain's profile, strict"
python3 "$standards/gate/check.py" --project . --strict
