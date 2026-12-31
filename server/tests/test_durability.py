import contextlib
import json
import random
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

import psycopg
import pytest
from waypoint_core import Operation, operation_to_json
from websockets.exceptions import ConnectionClosed

from .conftest import CreateUsers, Server, SignedInUser, StartServer
from .sync_client import Connection, create_trip, join_trip

ENDS = 8
EDITORS = 4
SECONDS_BETWEEN_EDITS = 0.005


@pytest.mark.parametrize("end", [Server.kill, Server.stop])
def test_every_acknowledged_operation_survives_the_end_of_a_server(
    start_server: StartServer,
    create_users: CreateUsers,
    postgres_url: str,
    end: Callable[[Server], None],
) -> None:
    [ada] = create_users(1)
    server = start_server()
    trip_id = create_trip(server, ada)
    acknowledged: list[Operation] = []

    for _ in range(ENDS):
        with ThreadPoolExecutor(max_workers=EDITORS) as pool:
            editing = [pool.submit(_edit_until_end, server, ada, trip_id) for _ in range(EDITORS)]
            ending = threading.Timer(random.uniform(0.1, 0.6), end, [server])
            ending.start()
            survived = [operation for each in editing for operation in each.result()]
            ending.join()
        acknowledged += survived

        server = start_server()
        with join_trip(server, ada, trip_id) as connection:
            opened = connection.replica
        with psycopg.connect(postgres_url) as postgres:
            rows = postgres.execute(
                "SELECT replica_id, seq, operation FROM operations WHERE trip_id = %s", [trip_id]
            ).fetchall()
        stored = {(replica_id, seq): operation for replica_id, seq, operation in rows}
        for operation in acknowledged:
            replica_id, seq = operation.id.replica_id, operation.id.seq
            assert stored.get((replica_id, seq)) == operation_to_json(operation)
            assert opened.version_vector().get(replica_id, 0) >= seq

    assert len(acknowledged) > ENDS


def _edit_until_end(server: Server, user: SignedInUser, trip_id: str) -> list[Operation]:
    """Add days without waiting for answers, and return those that were acknowledged."""
    sent: list[Operation] = []
    try:
        with (
            join_trip(server, user, trip_id) as connection,
            ThreadPoolExecutor(max_workers=1) as reader,
        ):
            acknowledged = reader.submit(_read_acknowledged, connection)
            with contextlib.suppress(ConnectionClosed):
                while True:
                    sent.append(connection.add_day())
                    connection.send_operations(sent[-1])
                    time.sleep(SECONDS_BETWEEN_EDITS)
            seqs = acknowledged.result()
    except (ConnectionClosed, OSError, EOFError):
        # Gone before this replica could join.
        return []
    return [operation for operation in sent if operation.id.seq in seqs]


def _read_acknowledged(connection: Connection) -> set[int]:
    """The sequence numbers in every ack that arrived, up to the last before the server ended."""
    seqs: set[int] = set()
    with contextlib.suppress(ConnectionClosed):
        while True:
            message = json.loads(connection.socket.recv())
            if message["type"] == "ack":
                seqs |= {each["seq"] for each in message["op_ids"]}
    return seqs
