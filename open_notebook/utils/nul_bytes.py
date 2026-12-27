from typing import Any


def contains_nul_byte(value: Any) -> bool:
    pending = [value]
    seen: set[int] = set()
    while pending:
        current = pending.pop()
        if isinstance(current, str):
            if "\x00" in current:
                return True
            continue
        if not isinstance(current, (dict, list, tuple)):
            continue
        current_id = id(current)
        if current_id in seen:
            continue
        seen.add(current_id)
        if isinstance(current, dict):
            pending.extend(current.keys())
            pending.extend(current.values())
        else:
            pending.extend(current)
    return False
