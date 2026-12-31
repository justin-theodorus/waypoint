"""The report of the chaos tests says what was broken and what came of it."""

import json
from dataclasses import replace
from pathlib import Path

import pytest

from ..chaos.report import FaultResult, Report, ScenarioResult, Settings, write_report

PASSED = ScenarioResult(
    name="restart-redis",
    round_number=1,
    faults=[
        FaultResult(
            description="Redis was killed and started again",
            seconds=5.25,
            operations_made=80,
            recovery_seconds=1.5,
            lost_connections=2,
        )
    ],
    operations_made=200,
    operations_made_offline=30,
    operations_acknowledged=200,
    returns=4,
    problems=[],
)
REPORT = Report(
    started_at="2027-01-01 12:00:00 UTC",
    commit="abc1234",
    settings=Settings(
        stack="Docker Compose",
        servers=2,
        members=8,
        changes_per_second=2,
        rounds=1,
        fault_seconds=5,
        seed=7,
    ),
    scenarios=[PASSED],
)


def test_names_what_was_broken_the_operations_and_the_result(tmp_path: Path) -> None:
    write_report(REPORT, tmp_path / "run.md")

    text = (tmp_path / "run.md").read_text()
    assert "**Passed.**" in text
    assert "on 2 servers in Docker Compose." in text
    assert "| restart-redis | 1 | Passed | 200 | 30 | 200 | 4 |" in text
    assert "| Redis was killed and started again | 5.2 s | 80 | 2 | 1.5 s |" in text
    data = json.loads((tmp_path / "run.json").read_text())
    assert data["passed"] is True
    assert data["scenarios"][0]["operations_made"] == 200


@pytest.mark.parametrize(
    ("report", "reason"),
    [
        (
            replace(REPORT, scenarios=[PASSED, replace(PASSED, problems=["an operation is gone"])]),
            "- an operation is gone",
        ),
        (replace(REPORT, stopped_by="it was interrupted"), "it was interrupted"),
        (replace(REPORT, scenarios=[]), "Failed"),
    ],
)
def test_fails_unless_everything_ran_and_passed(
    tmp_path: Path, report: Report, reason: str
) -> None:
    write_report(report, tmp_path / "run.md")

    text = (tmp_path / "run.md").read_text()
    assert "**Failed.**" in text
    assert reason in text
    assert json.loads((tmp_path / "run.json").read_text())["passed"] is False
