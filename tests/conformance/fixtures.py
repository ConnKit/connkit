"""An independent v1 validator, checked against the shared fixtures. Uses only Python's standard library."""
import json
import math
import pathlib
import re

FIXTURES = pathlib.Path(__file__).resolve().parents[2] / "packages/protocol/fixtures"
RELAY_FIELDS = {"from", "seq", "epoch", "receivedAt", "estimatedSentAt", "uncertaintyMs"}
KEEP = {"hello": ["ticket"], "ping": ["t1"], "send": ["event", "data", "to", "requestId"],
        "leave": ["requestId"], "kick": ["requestId", "member"], "close": ["requestId"],
        "mark": ["requestId", "clockEpoch", "deadline"], "timing": ["requestId"],
        "checkpoint": ["requestId", "revision", "schema", "data"], "state": ["requestId", "revision", "schema", "data"],
        "load": ["requestId", "kind"], "ready": ["requestId"], "transfer": ["requestId"], "recovery": ["requestId", "action"],
        "group": ["requestId", "member", "group", "action"], "collection.list": ["requestId"],
        "collection.create": ["requestId", "key", "target", "prompt", "durationMs", "kind", "choices", "maxBytes", "maxPerMember"],
        "collection.get": ["requestId", "collection", "ifRevision"], "collection.close": ["requestId", "collection"],
        "collection.read": ["requestId", "collection", "after", "until", "limit"],
        "collection.submit": ["requestId", "collection", "submission", "data"]}
DATA_BYTES = {"send": 16 * 1024, "checkpoint": 256 * 1024, "state": 32 * 1024, "collection.create": 4 * 1024, "collection.submit": 2 * 1024}


def is_id(x):
    return isinstance(x, str) and 0 < len(x.encode("utf-16-le")) // 2 <= 128


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def is_count(x, least=0, most=2 ** 53 - 1):
    return is_number(x) and x == int(x) and least <= x <= most


def is_text(x, most):
    return isinstance(x, str) and 0 < len(x.encode()) <= most


def is_target(x):
    return x == "all" or isinstance(x, dict) and (list(x) == ["member"] and is_id(x["member"]) or list(x) == ["group"] and is_text(x["group"], 64))


def is_kind(x):
    if x.get("kind") == "choice":
        choices = x.get("choices")
        return isinstance(choices, list) and 0 < len(choices) <= 64 and all(is_text(c, 64) for c in choices) and len(set(choices)) == len(choices)
    return x.get("kind") == "payload" and is_count(x.get("maxBytes"), 1, 2048) and is_count(x.get("maxPerMember"), 1, 100)


# Beyond `requestId`, which all of these need.
VALID = {
    "checkpoint": lambda x: is_count(x.get("revision")) and is_count(x.get("schema")) and "data" in x,
    "state": lambda x: is_count(x.get("revision")) and is_count(x.get("schema")) and "data" in x,
    "load": lambda x: x.get("kind") in ("checkpoint", "state"),
    "ready": lambda x: True, "transfer": lambda x: True, "collection.list": lambda x: True,
    "recovery": lambda x: x.get("action") in ("issue", "revoke"),
    "group": lambda x: is_id(x.get("member")) and is_text(x.get("group"), 64) and x.get("action") in ("add", "remove"),
    "collection.create": lambda x: is_id(x.get("key")) and is_target(x.get("target")) and is_kind(x) and "prompt" in x and is_count(x.get("durationMs"), 1, 86400000),
    "collection.get": lambda x: is_id(x.get("collection")) and is_count(x.get("ifRevision", 0)),
    "collection.close": lambda x: is_id(x.get("collection")),
    "collection.read": lambda x: is_id(x.get("collection")) and is_count(x.get("limit"), 1, 100) and is_id(x.get("after", "-")) and is_id(x.get("until", "-")),
    "collection.submit": lambda x: is_id(x.get("collection")) and is_id(x.get("submission")) and "data" in x,
}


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
        if not isinstance(event, str) or not event or "data" not in raw or not is_target(to):
            return fail("MALFORMED")
        if len(event.encode()) > 64:
            return fail("TOO_LARGE")
    elif op in VALID:
        if not valid_request or not VALID[op](raw):
            return fail("MALFORMED")
    elif (op == "hello" and not is_id(raw.get("ticket"))
          or op == "ping" and not is_number(raw.get("t1"))
          or op in {"leave", "kick", "close", "mark", "timing"} and not valid_request
          or op == "kick" and not is_id(raw.get("member"))
          or op == "mark" and not (is_id(raw.get("clockEpoch")) and is_number(raw.get("deadline")))):
        return fail("MALFORMED")
    if op in DATA_BYTES:
        data = json.dumps(raw["prompt" if op == "collection.create" else "data"], ensure_ascii=False, separators=(",", ":"))
        if len(data.encode()) > DATA_BYTES[op]:
            return fail("TOO_LARGE")
    return {"ok": True, "frame": {"v": 1, "op": op, **{key: raw[key] for key in KEEP[op] if key in raw}}}


def refusal(text, registry):
    """What an HTTP answer that is not a success says, or None if it says nothing about the request."""
    try:
        raw = json.loads(text, parse_constant=no_constant)
    except ValueError:
        return None
    code = raw.get("code") if isinstance(raw, dict) else None
    if not isinstance(code, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", code, re.ASCII):
        return None
    said = raw["retryable"] if isinstance(raw.get("retryable"), bool) else None
    if code in registry:
        return {"code": code, "retryable": registry[code] if said is None else said}
    return None if said is None else {"code": "INTERNAL", "retryable": said, "unknown": code}


refusals = json.loads((FIXTURES / "refusals.json").read_text(encoding="utf-8"))
for case in refusals["cases"]:
    assert refusal(case["text"], refusals["retryable"]) == case["result"], case["name"]

cases = json.loads((FIXTURES / "client-frames.json").read_text(encoding="utf-8"))["cases"]
for case in cases:
    assert classify(case["text"]) == case["result"], case["name"]

count = 0
for name in ("room", "recovery", "adoption", "collections", "joins"):
    steps = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))["steps"]
    last_at = last_seq = 0
    secrets = set()
    member = {}
    for step in steps:
        where = f"{name}: {step['name']}"
        assert step["at"] >= last_at, where
        last_at = step["at"]
        if "send" in step and "enter" in step:
            assert classify(json.dumps(step["send"]))["ok"], where
        # What a step causes at connections that existed before it. The new one learns its member ID here.
        for actor, frames in step["expect"].items():
            for frame in frames:
                assert frame["v"] == 1, where
                if frame["op"] == "welcome":
                    assert frame["at"] == step["at"] and frame["resume"] not in secrets, where
                    secrets.add(frame["resume"])
                    member[actor] = frame["id"]
        for actor, frames in step["expect"].items():
            deadline = None
            for frame in frames:
                if frame["op"] == "message":
                    to_host = member[actor] == "host"
                    assert frame["from"] == member[step["actor"]] and frame["receivedAt"] == step["at"], where
                    assert ("seq" in frame) == to_host == ("estimatedSentAt" in frame) == ("uncertaintyMs" in frame), where
                    assert deadline is None or frame["receivedAt"] > deadline, where
                    if to_host:
                        assert frame["seq"] == last_seq + 1, where
                        last_seq = frame["seq"]
                if frame["op"] == "marked":
                    assert frame["seq"] == last_seq and frame["deadline"] < step["at"], where
                    deadline = frame["deadline"]
    count += len(steps)
print(f"Python agrees with {len(cases)} client frames and {count} room steps")
