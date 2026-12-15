#!/usr/bin/env python3
"""
Alcheire - Birim Test Çalistiricisi
tests/unit/ altindaki tüm güncel birim test modüllerini kesfeder ve calistirir.
"""

import argparse
import os
import sys
import time
import unittest

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
UNIT_DIR = os.path.join(TESTS_DIR, "unit")
PROJECT_ROOT = os.path.abspath(os.path.join(TESTS_DIR, ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

from tests.test_harness import (
    LIBRARY_ROOT,
    POSTERS_DIR,
    stop_test_server,
)


def print_banner() -> None:
    print("=" * 80)
    print("  ALCHEIRE - BIRIM TEST PAKETI CALISTIRICISI")
    print("=" * 80)
    print(f"  Platform OS     : {sys.platform}")
    print(f"  Python Version  : {sys.version.split()[0]}")
    print(f"  Project Root    : {PROJECT_ROOT}")
    print(f"  Media Library   : {LIBRARY_ROOT}")
    print(f"  Poster Cache    : {POSTERS_DIR}")
    print("  Mode            : isolated in-process fixtures")
    print("=" * 80)
    print()


def main() -> None:
    parser = argparse.ArgumentParser(description="Alcheire Unit Test Suite Runner")
    parser.add_argument("--server-url", type=str, default=None, help="Optional live server URL")
    parser.add_argument("-v", "--verbose", action="store_true", help="Verbose unittest output")
    args = parser.parse_args()

    if args.server_url:
        os.environ["ASH_TEST_URL"] = args.server_url

    print_banner()

    unit_files = sorted(
        fn for fn in os.listdir(UNIT_DIR)
        if fn.startswith("test_") and fn.endswith(".py")
    )

    loader = unittest.TestLoader()
    runner = unittest.TextTestRunner(verbosity=2 if args.verbose else 1)

    total_run = 0
    total_passed = 0
    total_failed = 0
    total_errors = 0
    total_skipped = 0
    results_summary = []
    t_start = time.time()

    for fn in unit_files:
        mod_name = f"tests.unit.{os.path.splitext(fn)[0]}"
        print(f"\n[RUNNING] {mod_name} ...")
        t0 = time.time()
        suite = loader.loadTestsFromName(mod_name)
        res = runner.run(suite)
        elapsed = time.time() - t0

        run_count = res.testsRun
        fail_count = len(res.failures)
        err_count = len(res.errors)
        skip_count = len(res.skipped)
        pass_count = run_count - fail_count - err_count - skip_count

        total_run += run_count
        total_passed += pass_count
        total_failed += fail_count
        total_errors += err_count
        total_skipped += skip_count

        results_summary.append({
            "module": mod_name,
            "run": run_count,
            "passed": pass_count,
            "failed": fail_count + err_count,
            "skipped": skip_count,
            "status": "PASS" if (fail_count == 0 and err_count == 0) else "FAIL",
            "time": elapsed,
        })

    total_elapsed = time.time() - t_start

    print("\n" + "=" * 80)
    print("  TEST EXECUTION SUMMARY REPORT")
    print("=" * 80)
    print(f"{'Unit Module':<44} {'Run':<5} {'Pass':<5} {'Fail':<5} {'Skip':<5} {'Time':<7} {'Status'}")
    print("-" * 80)
    for r in results_summary:
        print(
            f"{r['module']:<44} {r['run']:<5} {r['passed']:<5} {r['failed']:<5} "
            f"{r['skipped']:<5} {r['time']:>5.2f}s  {r['status']}"
        )
    print("-" * 80)
    print(
        f"TOTALS: {total_run} tests run | {total_passed} passed | "
        f"{total_failed} failed | {total_errors} errors | {total_skipped} skipped"
    )
    print(f"Total Elapsed Time: {total_elapsed:.2f} seconds")
    print("=" * 80)

    if total_failed == 0 and total_errors == 0:
        print("  >>> OVERALL RESULT: ALL UNIT TESTS PASSED SUCCESSFULLY! <<<\n")
        sys.exit(0)
    else:
        print(f"  >>> OVERALL RESULT: {total_failed + total_errors} TEST FAILURES DETECTED! <<<\n")
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    finally:
        stop_test_server()
