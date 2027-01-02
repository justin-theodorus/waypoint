"""What deploy/aws/stack.sh asks of AWS, with a stand-in for the AWS CLI that writes it down."""

import json
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest
from waypoint_server.settings import load_settings

ROOT = Path(__file__).parents[2]
DEPLOY = ROOT / "deploy/aws"

# 2027-01-02 in Singapore, which is 8 hours ahead of UTC.
AT_TEN = 1_798_855_200
DAILY_STOP = "cron(0 4 * * ? *)"

AWS = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["CALLS"], "a") as calls:
    print(json.dumps(args), file=calls)
outputs = {"MachineId": "i-1", "Address": "https://example.cloudfront.net"}
if args[1] == "describe-stacks":
    print(json.dumps({"Stacks": [{"Outputs": [
        {"OutputKey": key, "OutputValue": value} for key, value in outputs.items()
    ]}]}))
elif args[1] == "get-schedule":
    print(json.dumps({"Name": "waypoint-daily-stop", "State": "ENABLED", "Target": {"Arn": "a"}}))
elif args[1] == "describe-instances":
    print("i-1")
elif args[1] == "get-connection-status":
    print("connected")
elif args[1] == "start-session":
    print("Starting session with SessionId: x\\nended with " + os.environ.get("ENDED", "0"))
"""


@dataclass(frozen=True)
class Script:
    """stack.sh at a fixed time."""

    directory: Path

    def run(self, *args: str, now: int = AT_TEN, **env: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [DEPLOY / "stack.sh", *args],
            env={
                **os.environ,
                **env,
                "PATH": f"{self.directory}:{os.environ['PATH']}",
                "CALLS": str(self.directory / "calls"),
                "NOW": str(now),
            },
            capture_output=True,
            text=True,
            check=False,
        )

    def calls(self, command: str) -> list[list[str]]:
        written = self.directory / "calls"
        lines = written.read_text().splitlines() if written.exists() else []
        return [call for call in map(json.loads, lines) if call[1] == command]

    def daily_stop(self) -> str:
        """When the last call has put the daily stop."""
        call = self.calls("update-schedule")[-1]
        return str(json.loads(call[call.index("--cli-input-json") + 1])["ScheduleExpression"])


@pytest.fixture
def script(tmp_path: Path) -> Script:
    for name, content in (("aws", AWS), ("date", '#!/bin/sh\necho "$NOW"\n')):
        (tmp_path / name).write_text(content)
        (tmp_path / name).chmod(0o755)
    return Script(tmp_path)


def test_a_lease_that_ends_before_the_daily_stop_leaves_it_where_it_is(script: Script) -> None:
    assert script.run("lease", "5h").returncode == 0

    assert script.daily_stop() == DAILY_STOP
    assert len(script.calls("start-session")) == 1


def test_a_lease_past_the_daily_stop_has_to_say_so(script: Script) -> None:
    refused = script.run("lease", "20h")

    assert refused.returncode == 1
    assert "--past-daily-stop" in refused.stderr
    assert not script.calls("update-schedule")
    assert not script.calls("start-session")


def test_a_lease_past_the_daily_stop_moves_it_to_15_minutes_after_its_end(script: Script) -> None:
    assert script.run("lease", "20h", "--past-daily-stop").returncode == 0

    # 10:00 and 20 hours, and then 15 minutes.
    assert script.daily_stop() == "cron(15 6 * * ? *)"


def test_the_next_start_puts_the_daily_stop_back(script: Script) -> None:
    script.run("lease", "20h", "--past-daily-stop")

    assert script.run("start").returncode == 0

    assert script.daily_stop() == DAILY_STOP


@pytest.mark.parametrize("lease", ["24h", "0h", "5", "h", "-1h", "5h; reboot"])
def test_a_lease_has_a_clear_end(script: Script, lease: str) -> None:
    assert script.run("lease", lease, "--past-daily-stop").returncode == 1

    assert not script.calls("start-session")


def test_a_command_that_fails_on_the_machine_fails_here(script: Script) -> None:
    assert script.run("lease", "5h", ENDED="1").returncode == 1


def test_everything_is_deleted_only_on_purpose(script: Script) -> None:
    assert script.run("remove").returncode == 1

    assert not script.calls("delete-stack")


def test_the_smtp_address_is_made_the_way_ses_says(monkeypatch: pytest.MonkeyPatch) -> None:
    key = {"AccessKey": {"AccessKeyId": "AKIAIOSFODNN7EXAMPLE", "SecretAccessKey": "a/secret+key"}}
    made = subprocess.run(
        [sys.executable, "-I", DEPLOY / "ses_smtp_url.py", "ap-southeast-1"],
        input=json.dumps(key),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    monkeypatch.setenv("WAYPOINT_DATABASE_URL", "unused")
    monkeypatch.setenv("WAYPOINT_REDIS_URL", "unused")
    monkeypatch.setenv("WAYPOINT_SMTP_URL", made)
    monkeypatch.setenv("WAYPOINT_EMAIL_FROM", "waypoint@example.com")

    smtp = load_settings().smtp

    assert smtp is not None
    assert (smtp.host, smtp.port) == ("email-smtp.ap-southeast-1.amazonaws.com", 465)
    assert smtp.username == "AKIAIOSFODNN7EXAMPLE"
    # By the example of AWS, docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html.
    assert smtp.password == "BJ5jtyPjTHe7PP83OYCF4mutj3cWOJs7/7YS1oOPW/Me"
