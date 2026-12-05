#!/usr/bin/env python3
"""Dev-only: lets the hub's autopilot (dev-record.js) move the real mouse.

Screen recorders such as Screen Studio follow the system's own pointer (and zoom in
on its clicks), not one drawn in the page. Run this, then start the autopilot in the
hub (Alt+Shift+P): it finds this helper and moves and clicks with the real mouse
instead of its drawn cursor.

    python3 scripts/autopilot-mouse.py
    python3 scripts/autopilot-mouse.py --dry-run   # prints the moves instead

macOS only. The app you run it from (Terminal, iTerm...) needs Accessibility access:
System Settings > Privacy & Security > Accessibility. Hands off the mouse while it
runs; moving it stops the autopilot.

It listens on 127.0.0.1:4819 and takes commands only from extension pages
(chrome-extension://...), one per WebSocket message: "m x y" (move, or drag while
the button is down), "d x y" (button down), "u x y" (button up), in screen points.
"""

import base64
import ctypes
import hashlib
import socket
import struct
import sys
import threading

PORT = 4819

# ----- The mouse, through CoreGraphics -----

app_services = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
core_foundation = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")


class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


app_services.CGEventCreateMouseEvent.restype = ctypes.c_void_p
app_services.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32]
app_services.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
app_services.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
app_services.AXIsProcessTrusted.restype = ctypes.c_bool
core_foundation.CFRelease.argtypes = [ctypes.c_void_p]

HID_TAP = 0
MOVED, DOWN, UP, DRAGGED = 5, 1, 2, 6
CLICK_STATE = 1  # kCGMouseEventClickState

pressed = False
DRY_RUN = "--dry-run" in sys.argv  # print the commands instead of moving the mouse


def post(kind, x, y):
    if DRY_RUN:
        print({MOVED: "move", DOWN: "down", UP: "up", DRAGGED: "drag"}[kind], round(x), round(y), flush=True)
        return
    event = app_services.CGEventCreateMouseEvent(None, kind, CGPoint(x, y), 0)  # left button
    if kind in (DOWN, UP):
        app_services.CGEventSetIntegerValueField(event, CLICK_STATE, 1)
    app_services.CGEventPost(HID_TAP, event)
    core_foundation.CFRelease(event)


def command(text):
    global pressed
    parts = text.split()
    if len(parts) != 3 or parts[0] not in ("m", "d", "u"):
        return
    x, y = float(parts[1]), float(parts[2])
    if parts[0] == "m":
        post(DRAGGED if pressed else MOVED, x, y)
    elif parts[0] == "d":
        pressed = True
        post(DOWN, x, y)
    else:
        pressed = False
        post(UP, x, y)


# ----- A minimal WebSocket server -----

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def read_exact(conn, n):
    data = b""
    while len(data) < n:
        chunk = conn.recv(n - len(data))
        if not chunk:
            raise ConnectionError
        data += chunk
    return data


def send_frame(conn, opcode, payload=b""):
    conn.sendall(bytes([0x80 | opcode, len(payload)]) + payload)


def serve(conn):
    global pressed
    try:
        request = b""
        while b"\r\n\r\n" not in request:
            chunk = conn.recv(4096)
            if not chunk:
                return
            request += chunk
        headers = {}
        for line in request.decode("latin-1").split("\r\n")[1:]:
            if ":" in line:
                name, value = line.split(":", 1)
                headers[name.strip().lower()] = value.strip()
        # Only the extension's own pages: a website must never get to move the mouse.
        if not headers.get("origin", "").startswith("chrome-extension://") or "sec-websocket-key" not in headers:
            conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            return
        accept = base64.b64encode(hashlib.sha1((headers["sec-websocket-key"] + GUID).encode()).digest()).decode()
        conn.sendall(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n".encode()
        )
        print("autopilot connected", flush=True)
        while True:
            head = read_exact(conn, 2)
            opcode = head[0] & 0x0F
            length = head[1] & 0x7F
            if length == 126:
                length = struct.unpack(">H", read_exact(conn, 2))[0]
            elif length == 127:
                length = struct.unpack(">Q", read_exact(conn, 8))[0]
            mask = read_exact(conn, 4) if head[1] & 0x80 else b"\0\0\0\0"
            payload = bytes(b ^ mask[i % 4] for i, b in enumerate(read_exact(conn, length)))
            if opcode == 8:
                send_frame(conn, 8)
                return
            if opcode == 9:
                send_frame(conn, 10, payload[:125])
            elif opcode == 1:
                command(payload.decode())
    except (ConnectionError, OSError):
        pass
    finally:
        if pressed:  # never leave the button held
            pressed = False
            post(UP, *mouse_at())
        conn.close()
        print("autopilot disconnected", flush=True)


def mouse_at():
    app_services.CGEventCreate.restype = ctypes.c_void_p
    app_services.CGEventCreate.argtypes = [ctypes.c_void_p]
    app_services.CGEventGetLocation.restype = CGPoint
    app_services.CGEventGetLocation.argtypes = [ctypes.c_void_p]
    event = app_services.CGEventCreate(None)
    point = app_services.CGEventGetLocation(event)
    core_foundation.CFRelease(event)
    return point.x, point.y


def main():
    if sys.platform != "darwin":
        sys.exit("macOS only.")
    if not DRY_RUN and not app_services.AXIsProcessTrusted():
        print(
            "This app needs Accessibility access to move the mouse: System Settings > "
            "Privacy & Security > Accessibility. Turn it on for the app you ran this from, "
            "then run it again.",
            flush=True,
        )
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", PORT))
    server.listen()
    print(f"Waiting for the autopilot on 127.0.0.1:{PORT} (Alt+Shift+P in the hub). Ctrl+C to quit.", flush=True)
    try:
        while True:
            conn, _ = server.accept()
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            threading.Thread(target=serve, args=(conn,), daemon=True).start()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
