#!/usr/bin/env python3
"""Read-only preflight for the legacy GoPlay events.txt feed.

This deliberately performs no database writes and never attempts to bypass
upstream access controls. A failed/empty/invalid feed exits non-zero.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import urllib.error
import urllib.request

FEED_URL = os.environ.get("EVENTS_FEED_URL", "https://pabbdyzone.shop/events.txt")
KEY = b"cz14RStkN01PVE5w"
IV = b"WTlEvckd2UR41sdk"


def decrypt_payload(raw: str) -> str:
    clean = raw.strip().replace("\r", "").replace("\n", "")
    if clean.startswith(("[", "{")):
        return clean

    from Crypto.Cipher import AES
    step1 = bytearray(base64.b64decode(clean, validate=True))
    for i in range(0, len(step1) - 1, 2):
        step1[i], step1[i + 1] = step1[i + 1], step1[i]
    step1.reverse()
    step2 = base64.b64decode(bytes(step1), validate=True)
    if not step2 or len(step2) % AES.block_size:
        raise ValueError("Decrypted input is not a valid AES block payload")
    dec = AES.new(KEY, AES.MODE_CBC, IV).decrypt(step2)
    pad = dec[-1]
    if 1 <= pad <= AES.block_size and dec[-pad:] == bytes([pad]) * pad:
        dec = dec[:-pad]
    return dec.decode("utf-8")


def main() -> int:
    req = urllib.request.Request(
        FEED_URL,
        headers={
            "User-Agent": "GoPlay-Feed-Preflight/1.0",
            "Cache-Control": "no-cache",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            status = response.status
            raw_bytes = response.read(5_000_001)
    except urllib.error.HTTPError as exc:
        print(f"FEED_PREFLIGHT status=HTTP_{exc.code} result=BLOCKED")
        return 2
    except Exception as exc:
        print(f"FEED_PREFLIGHT result=NETWORK_ERROR error={type(exc).__name__}")
        return 2

    if status != 200:
        print(f"FEED_PREFLIGHT status=HTTP_{status} result=BLOCKED")
        return 2
    if len(raw_bytes) > 5_000_000:
        print("FEED_PREFLIGHT result=REJECTED reason=payload_too_large")
        return 2
    if not raw_bytes.strip():
        print("FEED_PREFLIGHT result=REJECTED reason=empty_payload")
        return 2

    try:
        decoded = decrypt_payload(raw_bytes.decode("ascii").strip())
        payload = json.loads(decoded)
    except Exception as exc:
        print(f"FEED_PREFLIGHT result=DECODE_ERROR error={type(exc).__name__}")
        return 2

    if not isinstance(payload, list) or not payload:
        print("FEED_PREFLIGHT result=REJECTED reason=expected_nonempty_array")
        return 2

    valid = 0
    for item in payload:
        if not isinstance(item, dict):
            continue
        event = item.get("event", item)
        if isinstance(event, str):
            try:
                event = json.loads(event)
            except Exception:
                continue
        if isinstance(event, dict) and (
            event.get("teamAName") or event.get("teamA")
        ) and (event.get("teamBName") or event.get("teamB")):
            valid += 1

    if valid == 0:
        print(f"FEED_PREFLIGHT result=REJECTED raw_records={len(payload)} valid_events=0")
        return 2

    print(f"FEED_PREFLIGHT status=HTTP_200 result=READY raw_records={len(payload)} valid_events={valid}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
