from bisect import insort
from collections.abc import Iterator

from waypoint_core.operations import OperationId, Place


class FugueList:
    """Places in an order that every replica agrees on, whatever order they arrive in (ADR 0005).

    The places form a tree, read by visiting the left children of a place, the place itself and
    then its right children. Places are never removed, because others may hang from them.
    """

    def __init__(self) -> None:
        # The key None is the start of the list. Children are sorted by ID.
        self._left: dict[OperationId | None, list[OperationId]] = {}
        self._right: dict[OperationId | None, list[OperationId]] = {None: []}

    def __contains__(self, place_id: OperationId | None) -> bool:
        return place_id in self._right

    def __iter__(self) -> Iterator[OperationId]:
        # Not recursive, because places added one after another make the tree deep.
        pending = [(place_id, False) for place_id in reversed(self._right[None])]
        while pending:
            place_id, is_left_done = pending.pop()
            if is_left_done:
                yield place_id
                pending.extend((child, False) for child in reversed(self._right[place_id]))
            else:
                pending.append((place_id, True))
                pending.extend((child, False) for child in reversed(self._left[place_id]))

    def add(self, place_id: OperationId, place: Place) -> None:
        """Add a place whose parent is already here."""
        children = self._left if place.side == "left" else self._right
        insort(children[place.parent], place_id)
        self._left[place_id] = []
        self._right[place_id] = []

    def place_after(self, place_id: OperationId | None) -> Place:
        """Where to add a place so that it comes directly after this one, or first if None."""
        right = self._right[place_id]
        if not right:
            return Place(place_id, "right")
        following = right[0]
        while left := self._left[following]:
            following = left[0]
        return Place(following, "left")
