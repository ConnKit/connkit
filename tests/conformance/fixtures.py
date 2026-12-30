"""An independent v1 validator, checked against the shared fixtures. Uses only Python's standard library."""
import json
import math
import pathlib

FIXTURES = pathlib.Path(__file__).resolve().parents[2] / "packages/protocol/fixtures"
RELAY_FIELDS = {"from", "seq", "epoch", "receivedAt", "estimatedSentAt", "uncertaintyMs"}
KEEP = {"hello": ["ticket"], "ping": ["t1"], "send": ["event", "data", "to", "requestId"],
        "leave": ["requestId"], "kick": ["requestId", "member"], "close": ["requestId"]}


def is_id(x):
    return isinstance(x, str) and 0 < len(x.encode("utf-16-le")) // 2 <= 128


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def no_constant(name):
    raise ValueError(name)


def classify(text):
    try:
        raw = json.loads(text, parse_constant=no_constant)
    except ValueError:
        return {"ok": False, "code": "MALFORMED"}
    if not isinstance(raw, dict):
        return {"ok": False, "code": "MALFORMED"}
    request = raw.get("requestId")
    valid_request = is_id(request)

    def fail(code):
        return {"ok": False, "code": code, **({"requestId": request} if valid_request else {})}

    if not is_number(raw.get("v")) or raw["v"] != 1:
        return fail("VERSION_UNSUPPORTED")
    if "requestId" in raw and not valid_request:
        return fail("MALFORMED")
    op = raw.get("op")
    if op not in KEEP:
        return fail("UNKNOWN_OP" if isinstance(op, str) else "MALFORMED")
    if op == "send":
        if RELAY_FIELDS & raw.keys():
            return fail("FORBIDDEN")
        event, to = raw.get("event"), raw.get("to", "all")
        targeted = isinstance(to, dict) and list(to) == ["member"] and is_id(to["member"])
        if not isinstance(event, str) or not event or "data" not in raw or not (to == "all" or targeted):
            return fail("MALFORMED")
        data = json.dumps(raw["data"], ensure_ascii=False, separators=(",", ":"))
        if len(event.encode()) > 64 or len(data.encode()) > 16 * 1024:
            return fail("TOO_LARGE")
    elif (op == "hello" and not is_id(raw.get("ticket"))
          or op == "ping" and not is_number(raw.get("t1"))
          or op in {"leave", "kick", "close"} and not valid_request
          or op == "kick" and not is_id(raw.get("member"))):
        return fail("MALFORMED")
    return {"ok": True, "frame": {"v": 1, "op": op, **{key: raw[key] for key in KEEP[op] if key in raw}}}


cases = json.loads((FIXTURES / "client-frames.json").read_text(encoding="utf-8"))["cases"]
for case in cases:
    assert classify(case["text"]) == case["result"], case["name"]

steps = json.loads((FIXTURES / "room.json").read_text(encoding="utf-8"))["steps"]
last_at = last_seq = 0
for step in steps:
    assert step["at"] >= last_at, step["name"]
    last_at = step["at"]
    for actor, frames in step["expect"].items():
        for frame in frames:
            assert frame["v"] == 1, step["name"]
            if frame["op"] == "message":
                assert frame["from"] == step["actor"] and frame["receivedAt"] == step["at"], step["name"]
                assert ("seq" in frame) == (actor == "host"), step["name"]
                if "seq" in frame:
                    assert frame["seq"] == last_seq + 1, step["name"]
                    last_seq = frame["seq"]
print(f"Python agrees with {len(cases)} client frames and {len(steps)} room steps")
