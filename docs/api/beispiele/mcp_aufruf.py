#!/usr/bin/env python3
"""Den MCP-Server mit einem Key ansprechen, ohne Bibliothek: Werkzeuge auflisten, eines aufrufen.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_KEY=cfk_...
    python3 mcp_aufruf.py my_agenda '{"days": 7}'

Für einen echten Assistenten nimmst du besser ein fertiges SDK des Model Context Protocol.
"""

import json
import os
import sys
import urllib.error
import urllib.request

VERSION = "2025-11-25"


def send(method: str, params: dict) -> dict:
    request = urllib.request.Request(
        f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/mcp",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_KEY']}", "Content-Type": "application/json",
                 "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": VERSION})
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            out = json.load(answer)
    except urllib.error.HTTPError as e:
        sys.exit(f"{e.code} {e.read().decode()}")
    if "error" in out:
        sys.exit(f"Fehler des Protokolls: {out['error']['message']}")
    return out["result"]


for tool in send("tools/list", {})["tools"]:
    print(f"{tool['name']}: {tool['description']}")

if len(sys.argv) > 1:
    result = send("tools/call", {"name": sys.argv[1], "arguments": json.loads(sys.argv[2])})
    if result.get("isError"):
        sys.exit(result["content"][0]["text"])
    print(json.dumps(result["structuredContent"], ensure_ascii=False, indent=2))
