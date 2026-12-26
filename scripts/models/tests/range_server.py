# Minimal static server that honours HTTP Range requests (like AWS S3).
import http.server, os, re, sys, functools
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        path = self.translate_path(self.path); rng = self.headers.get("Range")
        if not os.path.isfile(path): return self.send_error(404)
        data = open(path, "rb").read()
        if rng:
            m = re.match(r"bytes=(\d+)-(\d*)", rng); s = int(m.group(1)); e = int(m.group(2)) if m.group(2) else len(data) - 1
            chunk = data[s:e + 1]; self.send_response(206); self.send_header("Content-Range", f"bytes {s}-{e}/{len(data)}")
        else: chunk = data; self.send_response(200)
        self.send_header("Content-Length", str(len(chunk))); self.end_headers(); self.wfile.write(chunk)
http.server.ThreadingHTTPServer(("", int(sys.argv[2])), functools.partial(H, directory=sys.argv[1])).serve_forever()
