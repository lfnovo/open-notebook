from typing import Any


def contains_nul_byte(value: Any) -> bool:
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, dict):
        return any(
            contains_nul_byte(k) or contains_nul_byte(v) for k, v in value.items()
        )
    if isinstance(value, (list, tuple)):
        return any(contains_nul_byte(v) for v in value)
    return False
