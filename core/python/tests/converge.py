"""Do a very large number of random runs of the convergence test, and report how many converged.

It stops at the first run that does not converge, and shows how to repeat that run.

Usage: uv run python core/python/tests/converge.py [runs] [--jobs N] [--both-languages]
"""

import argparse
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

TESTS = Path(__file__).with_name("test_convergence.py")
DEFAULT_RUNS = 100_000
# Hypothesis remembers every run of a process, so one process for all of them would fill the memory.
RUNS_PER_BATCH = 500
# What Hypothesis itself counted. Later phases only make a failure smaller.
COUNTS = re.compile(r"during generate phase .*?(\d+) passing, (\d+) failing", re.DOTALL)


def positive_integer(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def run_batch(test: str, runs: int) -> tuple[int, int, str]:
    """Do some runs in a new process. Returns how many converged, how many did not, and why."""
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--hypothesis-show-statistics", f"{TESTS}::{test}"],
        env={**os.environ, "WAYPOINT_CONVERGENCE_RUNS": str(runs)},
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    counts = COUNTS.search(result.stdout)
    if counts is None:
        raise RuntimeError(f"the convergence test did not run:\n{result.stdout}")
    converged, failed = int(counts[1]), int(counts[2])
    if result.returncode == 0 and converged == runs and failed == 0:
        return converged, 0, ""
    # A failure that Hypothesis remembered from before is not counted as generated.
    return converged, max(failed, 1), result.stdout


def main() -> int:
    parser = argparse.ArgumentParser(description="Report how many random runs converge.")
    parser.add_argument("runs", nargs="?", type=positive_integer, default=DEFAULT_RUNS)
    parser.add_argument("--jobs", type=positive_integer, default=max(1, (os.cpu_count() or 1) // 2))
    parser.add_argument(
        "--both-languages",
        action="store_true",
        help="some replicas run in TypeScript, which needs Node.js",
    )
    arguments = parser.parse_args()
    test = "TestCrossLanguageConvergence" if arguments.both_languages else "TestConvergence"
    runs: int = arguments.runs
    batches = [min(RUNS_PER_BATCH, runs - start) for start in range(0, runs, RUNS_PER_BATCH)]

    converged = 0
    failed = 0
    with ThreadPoolExecutor(arguments.jobs) as pool:
        for batch in as_completed([pool.submit(run_batch, test, size) for size in batches]):
            batch_converged, failed, output = batch.result()
            converged += batch_converged
            if failed:
                print(output, flush=True)
                pool.shutdown(wait=False, cancel_futures=True)
                break
            print(f"{converged} of {runs} runs done", file=sys.stderr, flush=True)

    print(f"{converged} random runs converged, {failed} did not")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
