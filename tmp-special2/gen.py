import json, os, pathlib, urllib.request
d = pathlib.Path(__file__).parent
parts = []
for n in ["brief.md", "timeline.md", "status-podcast.md"]:
    parts.append(f"<file name=\"{n}\">\n{(d/n).read_text()}\n</file>")
body = {"model": "claude-fable-5-2", "max_tokens": 32000,
        "messages": [{"role": "user", "content": "\n\n".join(parts) + "\n\nWrite the script now, following brief.md."}]}
req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=json.dumps(body).encode(),
    headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01", "content-type": "application/json"})
r = json.load(urllib.request.urlopen(req, timeout=600))
print("STOP", r.get("stop_reason"), r.get("model"), [c.get("type") for c in r["content"]], r.get("usage"))
print("=====SCRIPT BEGIN"); print("".join(c.get("text","") for c in r["content"])); print("=====SCRIPT END")
