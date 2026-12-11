"""Local-network Wi-Fi comparison, not a radio survey or an ISP speed test."""
import argparse
import concurrent.futures
import ipaddress
import json
import secrets
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request

ASSETS = Path(__file__).with_name("static")
PAYLOAD = secrets.token_bytes(512 * 1024)
TARGETS = ("https://www.gstatic.com/generate_204", "https://cp.cloudflare.com/generate_204")
FILES = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
         "/style.css": ("style.css", "text/css")}
PUBLIC_LIMIT = 12

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def internet_sample(url):
    tick = time.monotonic()
    try:
        with build_opener(NoRedirect()).open(Request(url, method="HEAD"), timeout=2.5) as response:
            if response.status == 204:
                return round((time.monotonic() - tick) * 1000)
    except (OSError, URLError, ValueError):
        return None
    return None

def fetch_internet(probe=internet_sample):
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        timings = list(pool.map(probe, TARGETS))
    return dict(zip(("Google", "Cloudflare"), timings))

class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 16
    def __init__(self, addr, *args, lan_ip=None, probe=fetch_internet):
        super().__init__(addr, *args)
        self.lan_ip = lan_ip
        self.port = self.server_address[1]
        self.hosts = {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}
        if lan_ip:
            self.hosts.add(f"{lan_ip}:{self.port}")
        self.probe = probe
        self.probe_lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(PUBLIC_LIMIT)
    def verify_request(self, request, client_address):
        request.settimeout(4)
        return True
    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise
    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass
    def send(self, code, body=b"", mime="application/octet-stream"):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        if body:
            try: self.wfile.write(body)
            except (OSError, TimeoutError): pass
    def json(self, data, code=200):
        self.send(code, json.dumps(data).encode(), "application/json")
    def allowed(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if (host not in self.server.hosts
            or origin not in (None, f"http://{host}")
            or self.headers.get("Sec-Fetch-Site") not in (None, "none", "same-origin")):
            self.send(403)
            return False
        return True
    def do_GET(self):
        if not self.allowed(): return
        path = self.path.partition("?")[0]
        if path in FILES:
            name, mime = FILES[path]
            self.send(200, (ASSETS / name).read_bytes(), mime + "; charset=utf-8")
        elif path == "/api/ping":
            self.send(204)
        elif path == "/api/download":
            self.send(200, PAYLOAD)
        elif path == "/api/config":
            url = f"http://{self.server.lan_ip}:{self.server.port}" if self.server.lan_ip else None
            self.json({"phoneUrl": url})
        elif path == "/qr.svg" and self.server.lan_ip:
            import io
            import qrcode
            from qrcode.image.svg import SvgPathFillImage
            out = io.BytesIO()
            qrcode.make(f"http://{self.server.lan_ip}:{self.server.port}", image_factory=SvgPathFillImage).save(out)
            self.send(200, out.getvalue(), "image/svg+xml")
        else:
            self.send(404)
    def do_POST(self):
        if not self.allowed(): return
        if self.path != "/api/internet":
            self.send(404)
            return
        if (self.headers.get("X-Wifi-Check") != "1" or self.headers.get("Content-Length", "0") != "0"
            or self.headers.get("Transfer-Encoding")):
            self.send(403)
            return
        if not self.server.probe_lock.acquire(blocking=False):
            self.json({"error":"busy"}, 429)
            return
        try:
            if time.monotonic() < getattr(self.server, "next_probe", 0):
                self.json({"error":"cooldown"}, 429)
                return
            self.server.next_probe = time.monotonic() + 8
            self.json(self.server.probe())
        finally:
            self.server.probe_lock.release()

def private_ipv4(value):
    try:
        ip = ipaddress.IPv4Address(value)
        if any(ip in ipaddress.IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            return str(ip)
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("Use the computer's private IPv4 address (10/8, 172.16/12, 192.168/16).")

def suggested_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("192.0.2.1", 9))  # routing lookup only; no datagram is sent
            return private_ipv4(sock.getsockname()[0])
    except (OSError, argparse.ArgumentTypeError):
        return None

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--lan", action="store_true", help="bind to the detected private LAN interface")
    mode.add_argument("--ip", type=private_ipv4, help="bind to this private LAN IPv4 address")
    parser.add_argument("--port", type=int, default=8765)
    opts = parser.parse_args()
    address = opts.ip or (suggested_ip() if opts.lan else None)
    if opts.lan and not address: parser.error("Couldn't detect a private IPv4 address. Try --ip with the computer's LAN IP.")
    try:
        server = Server((address or "127.0.0.1", opts.port), Handler, lan_ip=address)
    except (OSError, OverflowError) as exc:
        parser.error(str(exc))
    with server:
        print(f"Open http://{address or '127.0.0.1'}:{server.port}  •  Ctrl+C to stop", flush=True)
        try: server.serve_forever()
        except KeyboardInterrupt: pass

if __name__ == "__main__":
    main()
