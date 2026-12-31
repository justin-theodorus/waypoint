import re

_HEX_ID = re.compile(r"[0-9a-f]+")


def is_hex_id(value: str) -> bool:
    """Whether value is written the way operations write IDs: lowercase hexadecimal (ADR 0009)."""
    return _HEX_ID.fullmatch(value) is not None
