#!/usr/bin/env python3
"""Compute the nearest-rank API request p95 from journalctl --output=json."""

import json
import math
import sys


def duration(line):
    try:
        message = json.loads(line)["MESSAGE"]
        record = json.loads(message)
    except (ValueError, KeyError, TypeError):
        return None
    if not isinstance(record, dict) or record.get("evt") != "http.request":
        return None
    route = record.get("route")
    milliseconds = record.get("durationMs")
    if (
        isinstance(route, str)
        and route.startswith("/api/")
        and type(milliseconds) in (int, float)
        and 0 <= milliseconds < math.inf
    ):
        return milliseconds
    return None


if __name__ == "__main__":
    samples = sorted(value for line in sys.stdin if (value := duration(line)) is not None)
    if not samples:
        sys.exit("API request sample is empty in the selected journal window")
    count = len(samples)
    print(f"requests {count} API p95 ms {samples[(95 * count + 99) // 100 - 1]}")
