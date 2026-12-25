#!/usr/bin/env python3
"""Открывает эмулятор: http://localhost:8064 . Запуск: python3 server.py"""
import functools, http.server, os
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm", ".js": "text/javascript"}
    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()
    def log_message(self, *a): pass
d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
print("Откройте в браузере: http://localhost:8064   (остановить: Ctrl+C)")
http.server.ThreadingHTTPServer(("127.0.0.1", 8064), functools.partial(H, directory=d)).serve_forever()
