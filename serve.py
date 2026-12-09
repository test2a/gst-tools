#!/usr/bin/env python3
"""Serve the GSTR-1 Merger locally. No dependencies."""
import http.server
import os
import socketserver
import sys
import webbrowser

PORT = int(os.environ.get("PORT", "8000"))
os.chdir(os.path.dirname(os.path.abspath(__file__)))


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def main():
    with socketserver.TCPServer(("", PORT), Handler) as httpd:
        url = "http://localhost:%d/" % PORT
        print("GSTR-1 Merger running at %s" % url)
        print("Press Ctrl+C to stop.")
        try:
            webbrowser.open(url)
        except Exception:
            pass
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")


if __name__ == "__main__":
    main()
