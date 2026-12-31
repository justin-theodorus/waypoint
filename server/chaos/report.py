"""What a run of the chaos tests did and found, as JSON for programs and Markdown for people."""

import json
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    # What the servers run in.
    stack: str
    servers: int
    members: int
    changes_per_second: float
    rounds: int
    fault_seconds: float
    seed: int


@dataclass(frozen=True)
class FaultResult:
    description: str
    # While it was broken.
    seconds: float
    operations_made: int
    # Until every member who was online had caught up again. None if that took too long.
    recovery_seconds: float | None
    # From when it broke until then.
    lost_connections: int


@dataclass(frozen=True)
class ScenarioResult:
    name: str
    round_number: int
    faults: Sequence[FaultResult]
    operations_made: int
    operations_made_offline: int
    operations_acknowledged: int
    # How often a member went offline and came back.
    returns: int
    problems: Sequence[str]

    @property
    def passed(self) -> bool:
        return not self.problems


@dataclass(frozen=True)
class Report:
    started_at: str
    commit: str
    settings: Settings
    scenarios: Sequence[ScenarioResult]
    # Why the run ended early, if it did.
    stopped_by: str | None = None

    @property
    def passed(self) -> bool:
        return (
            self.stopped_by is None
            and bool(self.scenarios)
            and all(scenario.passed for scenario in self.scenarios)
        )


def write_report(report: Report, path: Path) -> None:
    """Write both, next to each other."""
    passed = {"passed": report.passed}
    path.with_suffix(".json").write_text(json.dumps({**passed, **asdict(report)}, indent=2) + "\n")
    path.with_suffix(".md").write_text(render(report))


def render(report: Report) -> str:
    settings = report.settings
    lines = [
        "# Chaos test",
        "",
        f"**{_verdict(report.passed)}.** {report.started_at}, commit {report.commit}.",
        "",
        f"{settings.members} members made {settings.changes_per_second:g} changes per second each "
        f"on {settings.servers} servers in {settings.stack}. Rounds: {settings.rounds}. "
        f"Each fault was given {settings.fault_seconds:g} seconds or longer. "
        f"Seed: {settings.seed}.",
        "",
        "| Scenario | Round | Result | Operations made | Made offline | Acknowledged | Returns |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    lines += [
        f"| {each.name} | {each.round_number} | {_verdict(each.passed)} | {each.operations_made} "
        f"| {each.operations_made_offline} | {each.operations_acknowledged} | {each.returns} |"
        for each in report.scenarios
    ]
    if report.stopped_by:
        lines += ["", f"The run ended early: {report.stopped_by}"]
    for scenario in report.scenarios:
        lines += [
            "",
            f"## {scenario.name}, round {scenario.round_number}",
            "",
            "| What was broken | For | Operations made | Connections lost | Recovery |",
            "| --- | --- | --- | --- | --- |",
        ]
        lines += [
            f"| {fault.description} | {fault.seconds:.1f} s "
            f"| {fault.operations_made} | {fault.lost_connections} | {_recovery(fault)} |"
            for fault in scenario.faults
        ]
        if scenario.problems:
            lines += ["", "Problems:", "", *(f"- {problem}" for problem in scenario.problems)]
    return "\n".join(lines) + "\n"


def _verdict(passed: bool) -> str:
    return "Passed" if passed else "Failed"


def _recovery(fault: FaultResult) -> str:
    return "never" if fault.recovery_seconds is None else f"{fault.recovery_seconds:.1f} s"
