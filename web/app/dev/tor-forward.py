#!/usr/bin/env python3
# Tests only: forwards 127.0.0.1:<port> to an onion relay through a Tor SOCKS proxy, so that a Deno
# client (which has no SOCKS support for WebSocket) can reach onion relays.
#   python3 web/app/dev/tor-forward.py 9250 9301=xxxx.onion 9302=yyyy.onion
import socket, struct, sys, threading
SOCKS = ("127.0.0.1", int(sys.argv[1]))
def pipe(a, b):
    try:
        while True:
            d = a.recv(65536)
            if not d: break
            b.sendall(d)
    except OSError: pass
    finally:
        for x in (a, b):
            try: x.shutdown(socket.SHUT_RDWR)
            except OSError: pass
def serve(port, onion):
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", port)); srv.listen(16)
    while True:
        c, _ = srv.accept()
        def handle(c=c):
            try:
                s = socket.create_connection(SOCKS, timeout=90)
                s.sendall(b"\x05\x01\x00"); s.recv(2)
                h = onion.encode(); s.sendall(b"\x05\x01\x00\x03" + bytes([len(h)]) + h + struct.pack(">H", 80))
                r = s.recv(10)
                if r[1] != 0: c.close(); return
                s.settimeout(None)
                threading.Thread(target=pipe, args=(c, s), daemon=True).start()
                pipe(s, c)
            except OSError: c.close()
        threading.Thread(target=handle, daemon=True).start()
for spec in sys.argv[2:]:
    port, onion = spec.split("=")
    threading.Thread(target=serve, args=(int(port), onion), daemon=True).start()
print("forwarding", sys.argv[2:], flush=True)
threading.Event().wait()
