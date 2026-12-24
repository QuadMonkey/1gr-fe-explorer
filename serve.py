from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import webbrowser

ROOT = Path(__file__).resolve().parent / "app"


class ExplorerHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".glb": "model/gltf-binary",
        ".gltf": "model/gltf+json",
        ".json": "application/json",
        ".css": "text/css",
        ".html": "text/html",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    ThreadingHTTPServer.allow_reuse_address = False  # Windows would let two servers share a port
    try:
        server = ThreadingHTTPServer(("127.0.0.1", 8123), ExplorerHandler)
    except OSError as error:
        sys.exit(f"Could not open port 8123 (is the Explorer already running?): {error}")
    print("1GR-FE Explorer: http://localhost:8123", flush=True)
    if "--open" in sys.argv:
        webbrowser.open("http://localhost:8123")
    print("Press Ctrl+C to stop the server.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
