import os
import time
import uuid


def uuid7() -> uuid.UUID:
    """Time-ordered UUIDv7 (RFC 9562), matching the API's ids (system-architecture §6)."""
    ms = time.time_ns() // 1_000_000
    rand = int.from_bytes(os.urandom(10), "big")
    value = (ms & ((1 << 48) - 1)) << 80 | 0x7 << 76 | (rand >> 68 & 0xFFF) << 64 | 0b10 << 62
    value |= rand & ((1 << 62) - 1)
    return uuid.UUID(int=value)
