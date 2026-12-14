#!/usr/bin/env python3
"""🔮 Oracle: a bot written in Python, without a single line of cryptography, thanks to the HTTP bridge.

1. Start this program (it listens on 127.0.0.1:5001):
     python3 bots/examples/oracle.py
2. Start the bridge, which acts as the Echo bot and forwards every message to us:
     deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/kit/bridge.js \\
       --name Oracle --avatar 🔮 --description "Ask a question, the oracle knows everything." \\
       --command "ask:Ask the oracle a question" --command "dice:Roll a die (e.g. /dice 20)" \\
       --command "flip:Heads or tails" --webhook http://127.0.0.1:5001/

Each event arrives as JSON; we answer directly with {"text": ..., "buttons": [[label, data]]}.
"""
import json
import random
from http.server import BaseHTTPRequestHandler, HTTPServer

ANSWERS = [
    "It is certain. ✨", "Without a doubt.", "The stars say yes. 🌟", "Ask your grandmother.",
    "Better not tell you now… 🤫", "Concentrate and ask again.", "Don't count on it. 🙅",
    "Signs point to yes.", "Very doubtful.", "Yes, but only on Tuesdays.", "42.",
]


def answer(event):
    kind, command = event.get("type"), event.get("command")
    args = (event.get("args") or "").strip()
    who = (event.get("from") or {}).get("name", "traveler")

    if kind == "join":
        return {"text": "🔮 The oracle awakens. Ask your question: /ask Will I win the lottery?"}
    if command == "ask" or (kind == "button" and event.get("data") == "again"):
        q = f"“{args}”\n" if args else ""
        return {"text": f"🔮 {q}{random.choice(ANSWERS)}", "buttons": [["Another one 🔮", "again"]]}
    if command == "dice":
        faces = int(args) if args.isdigit() and 1 < int(args) <= 1000 else 6
        return {"text": f"🎲 {who} rolls a {faces}-sided die… {random.randint(1, faces)}!", "buttons": [["Roll again 🎲", f"dice:{faces}"]]}
    if kind == "button" and (event.get("data") or "").startswith("dice:"):
        faces = int(event["data"].split(":")[1])
        return {"text": f"🎲 {who} rolls again… {random.randint(1, faces)}!", "buttons": [["Roll again 🎲", f"dice:{faces}"]]}
    if command == "flip":
        return {"text": f"🪙 {random.choice(['Heads!', 'Tails!', 'On its edge… no, really.'])}"}
    if kind == "message":
        return {"text": "🔮 The oracle only answers questions: /ask …, or /dice, or /flip."}
    return None


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        event = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        reply = answer(event)
        body = json.dumps(reply or {}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    print("🔮 Oracle (webhook) on http://127.0.0.1:5001/")
    HTTPServer(("127.0.0.1", 5001), Handler).serve_forever()
