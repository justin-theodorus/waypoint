import pytest
from waypoint_core import is_hex_id


@pytest.mark.parametrize("value", ["0", "deadbeef", "0123456789abcdef"])
def test_accepts_lowercase_hexadecimal(value: str) -> None:
    assert is_hex_id(value)


@pytest.mark.parametrize("value", ["", "DEADBEEF", "0x1f", "xyz", "dead beef", "beef\n", "\uff11"])
def test_rejects_anything_else(value: str) -> None:
    assert not is_hex_id(value)
