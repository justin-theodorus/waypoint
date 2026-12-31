"""Operations and snapshots as JSON (ADR 0009)."""

from typing import Any

from waypoint_core.operations import (
    FORMAT_VERSION,
    AddDay,
    AddExpense,
    AddStop,
    AddTraveller,
    Change,
    CorrectExpense,
    DeleteDay,
    DeleteExpense,
    DeleteStop,
    DeleteTraveller,
    EqualSplit,
    ExactSplit,
    InvalidOperationError,
    Location,
    MoveDay,
    MoveStop,
    Operation,
    OperationId,
    Place,
    RestoreDay,
    RestoreExpense,
    RestoreStop,
    RestoreTraveller,
    Revision,
    SetStopField,
    SetStopLocation,
    SetTravellerMember,
    SetTravellerName,
    SetTripField,
    SetVote,
    Share,
    Snapshot,
    Split,
    Timestamp,
    require_known_format,
)


def operation_to_json(operation: Operation) -> dict[str, object]:
    """The operation as a JSON object, with its keys always in the same order (ADR 0009)."""
    return {
        "format_version": operation.format_version,
        "id": _id_to_json(operation.id),
        "timestamp": _timestamp_to_json(operation.timestamp),
        "author": operation.author,
        "change": _change_to_json(operation.change),
    }


def operation_from_json(value: object) -> Operation:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid operation."""
    operation = _read_versioned_object(
        "operation", value, ("format_version", "id", "timestamp", "author", "change")
    )
    return Operation(
        id=_read_id("id", operation["id"]),
        timestamp=_read_timestamp("timestamp", operation["timestamp"]),
        author=operation["author"],
        change=_read_change(operation["change"]),
        format_version=operation["format_version"],
    )


def snapshot_to_json(snapshot: Snapshot) -> dict[str, object]:
    """The snapshot as a JSON object."""
    return {
        "format_version": FORMAT_VERSION,
        "version_vector": dict(sorted(snapshot.version_vector.items())),
        "latest_timestamp": _timestamp_to_json(snapshot.latest_timestamp),
        "operations": [operation_to_json(operation) for operation in snapshot.operations],
    }


def snapshot_from_json(value: object) -> Snapshot:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid snapshot."""
    snapshot = _read_versioned_object(
        "snapshot", value, ("format_version", "version_vector", "latest_timestamp", "operations")
    )
    version_vector, operations = snapshot["version_vector"], snapshot["operations"]
    if not isinstance(version_vector, dict) or not isinstance(operations, list):
        raise InvalidOperationError("a snapshot needs a version vector and a list of operations")
    return Snapshot(
        version_vector=version_vector,
        latest_timestamp=_read_timestamp("latest_timestamp", snapshot["latest_timestamp"]),
        operations=tuple(map(operation_from_json, operations)),
    )


def _change_to_json(change: Change) -> dict[str, object]:
    match change:
        case SetTripField(field, value):
            return {"type": "set_trip_field", "field": field, "value": value}
        case AddDay(place):
            return {"type": "add_day", "place": _place_to_json(place)}
        case MoveDay(day, place):
            return {"type": "move_day", "day": _id_to_json(day), "place": _place_to_json(place)}
        case DeleteDay(day):
            return {"type": "delete_day", "day": _id_to_json(day)}
        case RestoreDay(day):
            return {"type": "restore_day", "day": _id_to_json(day)}
        case AddStop(target_day, place):
            return {
                "type": "add_stop",
                "day": _optional_id_to_json(target_day),
                "place": _place_to_json(place),
            }
        case MoveStop(stop, target_day, place):
            return {
                "type": "move_stop",
                "stop": _id_to_json(stop),
                "day": _optional_id_to_json(target_day),
                "place": _place_to_json(place),
            }
        case SetStopField(stop, stop_field, text):
            return {
                "type": "set_stop_field",
                "stop": _id_to_json(stop),
                "field": stop_field,
                "value": text,
            }
        case SetStopLocation(stop, location):
            return {
                "type": "set_stop_location",
                "stop": _id_to_json(stop),
                "location": None if location is None else _location_to_json(location),
            }
        case SetVote(stop, vote):
            return {"type": "set_vote", "stop": _id_to_json(stop), "value": vote}
        case DeleteStop(stop):
            return {"type": "delete_stop", "stop": _id_to_json(stop)}
        case RestoreStop(stop):
            return {"type": "restore_stop", "stop": _id_to_json(stop)}
        case AddTraveller(name):
            return {"type": "add_traveller", "name": name}
        case SetTravellerName(traveller, name):
            return {
                "type": "set_traveller_name",
                "traveller": _id_to_json(traveller),
                "name": name,
            }
        case SetTravellerMember(traveller, member):
            return {
                "type": "set_traveller_member",
                "traveller": _id_to_json(traveller),
                "member": member,
            }
        case DeleteTraveller(traveller):
            return {"type": "delete_traveller", "traveller": _id_to_json(traveller)}
        case RestoreTraveller(traveller):
            return {"type": "restore_traveller", "traveller": _id_to_json(traveller)}
        case AddExpense(revision):
            return {"type": "add_expense", "revision": _revision_to_json(revision)}
        case CorrectExpense(expense, revision):
            return {
                "type": "correct_expense",
                "expense": _id_to_json(expense),
                "revision": _revision_to_json(revision),
            }
        case DeleteExpense(expense):
            return {"type": "delete_expense", "expense": _id_to_json(expense)}
        case RestoreExpense(expense):
            return {"type": "restore_expense", "expense": _id_to_json(expense)}


def _optional_id_to_json(operation_id: OperationId | None) -> dict[str, object] | None:
    return None if operation_id is None else _id_to_json(operation_id)


def _id_to_json(operation_id: OperationId) -> dict[str, object]:
    return {"replica_id": operation_id.replica_id, "seq": operation_id.seq}


def _timestamp_to_json(timestamp: Timestamp) -> dict[str, object]:
    return {"wall_ms": timestamp.wall_ms, "counter": timestamp.counter}


def _place_to_json(place: Place) -> dict[str, object]:
    return {"parent": _optional_id_to_json(place.parent), "side": place.side}


def _location_to_json(location: Location) -> dict[str, object]:
    return {"latitude_e6": location.latitude_e6, "longitude_e6": location.longitude_e6}


def _revision_to_json(revision: Revision) -> dict[str, object]:
    return {
        "description": revision.description,
        "amount": revision.amount,
        "currency": revision.currency,
        "payer": _id_to_json(revision.payer),
        "split": _split_to_json(revision.split),
    }


def _split_to_json(split: Split) -> dict[str, object]:
    match split:
        case EqualSplit(travellers):
            return {"type": "equal", "travellers": [_id_to_json(each) for each in travellers]}
        case ExactSplit(shares):
            return {
                "type": "exact",
                "shares": [
                    {"traveller": _id_to_json(share.traveller), "amount": share.amount}
                    for share in shares
                ],
            }


def _read_change(value: object) -> Change:
    match value.get("type") if isinstance(value, dict) else None:
        case "set_trip_field":
            change = _read_object("change", value, ("type", "field", "value"))
            return SetTripField(change["field"], change["value"])
        case "add_day":
            change = _read_object("change", value, ("type", "place"))
            return AddDay(_read_place(change["place"]))
        case "move_day":
            change = _read_object("change", value, ("type", "day", "place"))
            return MoveDay(_read_id("day", change["day"]), _read_place(change["place"]))
        case "delete_day":
            change = _read_object("change", value, ("type", "day"))
            return DeleteDay(_read_id("day", change["day"]))
        case "restore_day":
            change = _read_object("change", value, ("type", "day"))
            return RestoreDay(_read_id("day", change["day"]))
        case "add_stop":
            change = _read_object("change", value, ("type", "day", "place"))
            return AddStop(_read_optional_id("day", change["day"]), _read_place(change["place"]))
        case "move_stop":
            change = _read_object("change", value, ("type", "stop", "day", "place"))
            return MoveStop(
                _read_id("stop", change["stop"]),
                _read_optional_id("day", change["day"]),
                _read_place(change["place"]),
            )
        case "set_stop_field":
            change = _read_object("change", value, ("type", "stop", "field", "value"))
            return SetStopField(_read_id("stop", change["stop"]), change["field"], change["value"])
        case "set_stop_location":
            change = _read_object("change", value, ("type", "stop", "location"))
            return SetStopLocation(
                _read_id("stop", change["stop"]), _read_location(change["location"])
            )
        case "set_vote":
            change = _read_object("change", value, ("type", "stop", "value"))
            return SetVote(_read_id("stop", change["stop"]), change["value"])
        case "delete_stop":
            change = _read_object("change", value, ("type", "stop"))
            return DeleteStop(_read_id("stop", change["stop"]))
        case "restore_stop":
            change = _read_object("change", value, ("type", "stop"))
            return RestoreStop(_read_id("stop", change["stop"]))
        case "add_traveller":
            change = _read_object("change", value, ("type", "name"))
            return AddTraveller(change["name"])
        case "set_traveller_name":
            change = _read_object("change", value, ("type", "traveller", "name"))
            return SetTravellerName(_read_id("traveller", change["traveller"]), change["name"])
        case "set_traveller_member":
            change = _read_object("change", value, ("type", "traveller", "member"))
            return SetTravellerMember(_read_id("traveller", change["traveller"]), change["member"])
        case "delete_traveller":
            change = _read_object("change", value, ("type", "traveller"))
            return DeleteTraveller(_read_id("traveller", change["traveller"]))
        case "restore_traveller":
            change = _read_object("change", value, ("type", "traveller"))
            return RestoreTraveller(_read_id("traveller", change["traveller"]))
        case "add_expense":
            change = _read_object("change", value, ("type", "revision"))
            return AddExpense(_read_revision(change["revision"]))
        case "correct_expense":
            change = _read_object("change", value, ("type", "expense", "revision"))
            return CorrectExpense(
                _read_id("expense", change["expense"]), _read_revision(change["revision"])
            )
        case "delete_expense":
            change = _read_object("change", value, ("type", "expense"))
            return DeleteExpense(_read_id("expense", change["expense"]))
        case "restore_expense":
            change = _read_object("change", value, ("type", "expense"))
            return RestoreExpense(_read_id("expense", change["expense"]))
        case _:
            raise InvalidOperationError("unknown change type")


def _read_id(name: str, value: object) -> OperationId:
    operation_id = _read_object(name, value, ("replica_id", "seq"))
    return OperationId(operation_id["replica_id"], operation_id["seq"])


def _read_optional_id(name: str, value: object) -> OperationId | None:
    return None if value is None else _read_id(name, value)


def _read_timestamp(name: str, value: object) -> Timestamp:
    timestamp = _read_object(name, value, ("wall_ms", "counter"))
    return Timestamp(timestamp["wall_ms"], timestamp["counter"])


def _read_place(value: object) -> Place:
    place = _read_object("place", value, ("parent", "side"))
    return Place(_read_optional_id("parent", place["parent"]), place["side"])


def _read_location(value: object) -> Location | None:
    if value is None:
        return None
    location = _read_object("location", value, ("latitude_e6", "longitude_e6"))
    return Location(location["latitude_e6"], location["longitude_e6"])


def _read_revision(value: object) -> Revision:
    keys = ("description", "amount", "currency", "payer", "split")
    revision = _read_object("revision", value, keys)
    return Revision(
        description=revision["description"],
        amount=revision["amount"],
        currency=revision["currency"],
        payer=_read_id("payer", revision["payer"]),
        split=_read_split(revision["split"]),
    )


def _read_split(value: object) -> Split:
    match value.get("type") if isinstance(value, dict) else None:
        case "equal":
            split = _read_object("split", value, ("type", "travellers"))
            travellers = _read_list("travellers", split["travellers"])
            return EqualSplit(tuple(_read_id("traveller", each) for each in travellers))
        case "exact":
            split = _read_object("split", value, ("type", "shares"))
            return ExactSplit(tuple(map(_read_share, _read_list("shares", split["shares"]))))
        case _:
            raise InvalidOperationError("unknown split type")


def _read_share(value: object) -> Share:
    share = _read_object("share", value, ("traveller", "amount"))
    return Share(_read_id("traveller", share["traveller"]), share["amount"])


def _read_list(name: str, value: object) -> list[object]:
    if not isinstance(value, list):
        raise InvalidOperationError(f"{name} must be a list")
    return value


# The values are Any because the dataclasses check them.
def _read_object(name: str, value: object, keys: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict) or value.keys() != set(keys):
        raise InvalidOperationError(f"{name} must be an object with the keys {', '.join(keys)}")
    return value


def _read_versioned_object(name: str, value: object, keys: tuple[str, ...]) -> dict[str, Any]:
    # First, because a newer format may have a different shape.
    if isinstance(value, dict):
        require_known_format(value.get("format_version"))
    return _read_object(name, value, keys)
