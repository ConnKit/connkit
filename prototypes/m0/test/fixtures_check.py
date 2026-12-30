"""Reads the fixtures with no TypeScript, npm or Colyseus code involved."""
import json
import pathlib

path = pathlib.Path(__file__).parent.parent / "fixtures" / "buzzer.json"
fixture = json.loads(path.read_text(encoding="utf-8"))
last, actors, seq = 0, set(), 0
for step in fixture["steps"]:
    assert step["at"] >= last, step["name"]
    last = step["at"]
    if "enter" in step:
        assert step["send"]["op"] == "hello"
        actors.add(step["actor"])
    assert step["actor"] in actors and set(step["expect"]) <= actors, step["name"]
    for recipient, frames in step["expect"].items():
        for frame in frames:
            assert frame["v"] == 1 and frame["op"] in {"welcome", "message", "error"}
            assert json.loads(json.dumps(frame)) == frame
            if frame["op"] == "message":
                assert frame["from"] == step["actor"] and frame["receivedAt"] == step["at"]
                assert ("seq" in frame) == (recipient == "host")
                if "seq" in frame:
                    seq += 1
                    assert frame["seq"] == seq
print(f"{len(fixture['steps'])} steps valid")
