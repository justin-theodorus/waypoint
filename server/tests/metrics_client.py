"""Reads what a server measures, as Prometheus does."""

import time
from collections.abc import Mapping

import httpx
import pytest
from prometheus_client.parser import text_string_to_metric_families

from .conftest import Server, StartServer

ANY_FREE_PORT = "127.0.0.1:0"
# Longer than the time between two readings of the operation log.
METRIC_TIMEOUT_SECONDS = 10


def start_measured(start_server: StartServer, **env: str) -> Server:
    server = start_server(WAYPOINT_METRICS_ADDRESS=ANY_FREE_PORT, **env)
    server.wait_for_log("Messages from other servers get through")
    return server


def read_metrics_text(server: Server) -> str:
    address = server.wait_for_log(r"Metrics are served at (\S+)")
    response = httpx.get(f"http://{address}/metrics")
    assert response.status_code == 200
    return response.text


def read_metric(server: Server, name: str, labels: Mapping[str, str]) -> float:
    for family in text_string_to_metric_families(read_metrics_text(server)):
        for sample in family.samples:
            if sample.name == name and sample.labels == labels:
                return sample.value
    pytest.fail(f"there is no metric {name} with labels {labels}")


def wait_for_metric(server: Server, name: str, expected: float, **labels: str) -> None:
    """A server may count something just after the replica has heard of it."""
    deadline = time.monotonic() + METRIC_TIMEOUT_SECONDS
    while (value := read_metric(server, name, labels)) != expected:
        assert time.monotonic() < deadline, f"{name} is {value} and not {expected}"
        time.sleep(0.05)
