"""Loopback-only motion fixtures using the built client and disposable tables."""

import json
import sys
import threading
from pathlib import Path

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "qa"))
from seed22 import Studio, legal, seed
from werkzeug.serving import make_server
from werkzeug.wrappers import Response


def main():
    host = Studio(base / "build/qa/capture23", base, 0)

    def app(env, respond):
        path = env.get("PATH_INFO", "")
        kind = path.rsplit("/", 1)[-1]
        if path not in ("/capture/raid", "/capture/pirate", "/capture/card"):
            return host(env, respond)
        if env["REMOTE_ADDR"] != "127.0.0.1" or env["HTTP_HOST"] != "127.0.0.1:15864":
            return Response("Loopback only", 403)(env, respond)
        row = seed(host, True)
        t = host.sea.extensions["tables"]
        r = t.store.read(row["route"].split("/")[-1])
        if kind in ("raid", "pirate"):
            t._play(r, row["index"], {"kind": "knight"})
            targets = legal(t.store.chart(r["match"]), r["game"], row["index"])
            k = "robber" if kind == "raid" else "pirate"
            tile = next((j for j, victims in targets[k] if len(victims) == 1), targets[k][-1][0])
            print(kind, tile, flush=True)
        page = (base / "build/app/voyage/static/index.html").read_text(encoding="utf-8")
        # The capture tool opens a fresh context for every run.
        entry = f"""<script>
        localStorage.setItem({json.dumps(row["seatKey"])}, {json.dumps(row["token"])});
        history.replaceState(null,'',{json.dumps(row["route"])});
        </script>"""
        page = page.replace("<body>", "<body>" + entry)
        return Response(
            page, content_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store"}
        )(env, respond)

    http = make_server("127.0.0.1", 15864, app, threaded=True)
    threading.Thread(target=http.serve_forever, daemon=True).start()
    print("Capture profile ready", flush=True)
    try:
        host.stop.wait()
    finally:
        http.shutdown()
        http.server_close()
        host.shutdown()


if __name__ == "__main__":
    main()
