# shellcheck shell=bash
# shellcheck disable=SC2154  # what this reads is set by the test that sources it.
# Arctic's part of the suite's restore drill cleanup test. Not run by itself:
#   scripts/tests/restore-verify-cleanup.sh arctic
# sources this file and runs own_cases between its sixth and seventh case.

own_cases() {
  # ---- a SQLite snapshot is refused, before any container -------------------
  printf 'SQLite format 3\000file' > "$FIX/recall-20260801-013501.db"
  run_case sqlite_refused -- "$FIX/recall-20260801-013501.db"
  assert_eq "sqlite: exit 1" "$RC" 1
  assert_contains "sqlite: says it is no dump of Arctic's" "$(cat "$OUT")" "is not a dump of this product"
  assert_eq "sqlite: docker never called" "$([ -s "$CASE/state/log" ] && echo called || echo none)" "none"
  assert_clean "sqlite"

  # ---- a refusal before any container: scratch dir still goes ---------------
  start_case not_a_dump
  printf 'not a dump' > "$CASE/recall-20261011-013501.pgdump"
  case_env bash "$SCRIPT" "$CASE/recall-20261011-013501.pgdump" > "$OUT" 2>&1; RC=$?
  assert_eq "not a dump: exit 1" "$RC" 1
  assert_eq "not a dump: docker never called" "$([ -s "$CASE/state/log" ] && echo called || echo none)" "none"
  assert_clean "not a dump"
}
