import json, os, pathlib, sys, urllib.request
ctx = pathlib.Path(sys.argv[1])
order = ["brief.md", "status-podcast.md", "spaces-history.md", "2026-11.md", "STATUS.md", "window-report.md", "ecosystem-context.md", "reviewed-nov30-transcript.txt"]
parts = []
for name in order:
    parts.append(f"<file name=\"{name}\">\n{(ctx / name).read_text()}\n</file>")
parts.append("Write the special episode script now, following brief.md.")
body = {
    "model": "claude-fable-5-2",
    "max_tokens": 32000,
    "output_config": {"effort": "high"},
    "messages": [{"role": "user", "content": "\n\n".join(parts)}],
}
req = urllib.request.Request(
    "https://api.anthropic.com/v1/messages",
    data=json.dumps(body).encode(),
    headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01", "content-type": "application/json"},
)
with urllib.request.urlopen(req, timeout=1800) as r:
    resp = json.load(r)
print("STOP", resp.get("stop_reason"), json.dumps(resp.get("usage")))
text = "".join(b.get("text", "") for b in resp.get("content", []) if b.get("type") == "text")
print("=====SCRIPT BEGIN")
print(text)
print("=====SCRIPT END")
