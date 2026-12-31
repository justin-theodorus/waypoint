from waypoint_core.operations import Operation, OperationId, Timestamp


class Registers[Key, Value]:
    """Last-writer-wins values by key. The later timestamp wins, then the higher replica ID."""

    def __init__(self) -> None:
        self._winners: dict[Key, tuple[tuple[Timestamp, OperationId], Value]] = {}

    def write(self, key: Key, value: Value, operation: Operation) -> None:
        """Record the value that this operation gives, unless a later one already won."""
        precedence = (operation.timestamp, operation.id)
        winner = self._winners.get(key)
        if winner is None or precedence > winner[0]:
            self._winners[key] = (precedence, value)

    def get(self, key: Key) -> Value | None:
        winner = self._winners.get(key)
        return None if winner is None else winner[1]

    def winner_ids(self) -> list[OperationId]:
        """The operations that gave the current values."""
        return [operation_id for (_, operation_id), _ in self._winners.values()]

    def values(self) -> dict[Key, Value]:
        return {key: value for key, (_, value) in self._winners.items()}
