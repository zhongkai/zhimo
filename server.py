#!/usr/bin/env python3
"""Local, single-author writing server. Python 3.9+; standard library only."""
import argparse
from contextlib import contextmanager
import json
import mimetypes
import os
from pathlib import Path
import sqlite3
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
import webbrowser

from engine import (DEFAULT, MODES, Problem, context, endpoint, extra_body, extra_headers,
                    model_call, model_preferences, model_url, require, search_web, short)

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
LIMIT = 24 * 1024 * 1024


def validate(state):
    try:
        require(isinstance(state,dict) and state["version"] == 1, "无法识别手稿格式。")
        projects, assets = state["projects"], state["assets"]
        def ids(items):
            require(isinstance(items,list), "列表格式有误。")
            keys = {item["id"] for item in items}
            require(len(keys) == len(items) and all(short(k,100) for k in keys), "存在重复或无效的标识。")
            return keys
        require(state["active"] in ids(projects), "缺少当前作品。")
        asset_ids = ids(assets)
        for a in assets:
            require(short(a["title"], 300) and isinstance(a["body"],str) and short(a["kind"],40), "素材格式有误。")
        for p in projects:
            ns = p["nodes"]
            keys = ids(ns)
            require(short(p["title"],180) and p["format"] in ("小说","剧本") and p["current"] in keys, "作品信息有误。")
            require(isinstance(p["cast"],list) and all(short(c,80) for c in p["cast"]), "人物名称无效。")
            require(isinstance(p["decisions"],list), "缺少抉择记录。")
            index = {n["id"]:n for n in ns}
            require(sum(n["parent"] is None for n in ns) == 1, "每部作品需要一个起点。")
            reached = set()
            for n in ns:
                require(short(n["title"],180) and isinstance(n["text"],str) and isinstance(n["intent"],str), "场景格式有误。")
                require(isinstance(n["muted"],list) and isinstance(n["links"],list) and set(n["links"]) <= asset_ids, "素材引用无效。")
                join = n.get("flowJoin", "")
                require(isinstance(join, str) and not join.strip(), "段落间隔格式有误。")
                child = n["next"]
                require(child is None or child in keys and index[child]["parent"] == n["id"], "主线指向无效。")
                cursor, visited = n["id"], set()
                while cursor is not None and cursor not in reached:
                    require(cursor in keys and cursor not in visited, "故事树存在断链或循环。")
                    visited.add(cursor)
                    cursor = index[cursor]["parent"]
                reached.update(visited)
    except (KeyError, TypeError, AttributeError, IndexError):
        raise Problem("手稿数据不完整。") from None


class Desk:
    def __init__(self, directory):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.db = directory / "desk.sqlite3"
        self.lock = threading.RLock()
        self.keys = {}
        self.gateway_headers = {}
        self.brave = os.getenv("ZHIMO_BRAVE_KEY","")
        self.config = DEFAULT.copy()
        with self.connect() as db:
            db.execute("CREATE TABLE IF NOT EXISTS desk (id INTEGER PRIMARY KEY, rev INTEGER, body TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS prefs (id INTEGER PRIMARY KEY, body TEXT)")
            db.execute("INSERT OR IGNORE INTO desk VALUES (1, 0, ?)", ((WEB/"seed.json").read_text(encoding="utf8"),))
            cfg = db.execute("SELECT body FROM prefs WHERE id=1").fetchone()
            if cfg:
                self.config.update(json.loads(cfg[0]))
        env_base = os.getenv("ZHIMO_ONEAPI_BASE")
        if env_base:
            env = {"mode":"oneapi","base":endpoint(env_base),"model":os.getenv("ZHIMO_MODEL","gpt-6-sol")}
            model_url(env["base"], env["mode"])
            scope = ("oneapi", env["base"])
            self.keys[scope] = os.getenv("ZHIMO_ONEAPI_KEY","")
            try:
                headers = json.loads(os.getenv("ZHIMO_ONEAPI_HEADERS", "{}"))
                extra_headers(headers)
                self.gateway_headers[scope] = headers
                same = all(self.config.get(k) == v for k,v in env.items())
                env["extraBody"] = self.config.get("extraBody", {}) if same else {}
                env.update(model_preferences({}, self.config if same else DEFAULT))
                if "ZHIMO_ONEAPI_BODY" in os.environ:
                    env["extraBody"] = extra_body(json.loads(os.environ["ZHIMO_ONEAPI_BODY"]))
            except ValueError:
                raise Problem("网关环境变量中的额外请求头和请求体须为有效 JSON。") from None
            self.config = env

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.db, timeout=10)
        try:
            with db:
                yield db
        finally:
            db.close()

    def read(self):
        with self.connect() as db:
            rev, raw = db.execute("SELECT rev,body FROM desk WHERE id=1").fetchone()
        return {"revision":rev, "state":json.loads(raw)}

    def save(self, body):
        validate(body["state"])
        rev = body["revision"]
        with self.connect() as db:
            changed = db.execute("UPDATE desk SET rev=rev+1,body=? WHERE id=1 AND rev=?",
                                 (json.dumps(body["state"], ensure_ascii=False),rev)).rowcount
            if not changed:
                raise Problem("另一个窗口已修改手稿，请下载本窗口备份后重新载入。",409)
        return {"revision":rev+1}

    def settings(self):
        with self.lock:
            c = self.config.copy()
            scope = (c["mode"], c["base"])
            return {**c,"hasKey":bool(self.keys.get(scope)), "hasExtraHeaders":bool(self.gateway_headers.get(scope)),
                    "cursorRead":True, "hasBrave":bool(self.brave)}

    def configure(self, body):
        mode = body.get("mode")
        require(mode in MODES and short(body.get("model"),200),"请选择服务并填写模型 ID。")
        base = endpoint(body["base"]) if body.get("base") else ""
        require(base or not body.get("key"), "填写模型 Key 时也需要指定服务地址。")
        cfg = {"base":base, "mode":mode, "model":body["model"].strip()}
        if base:
            model_url(base, mode)
        headers = body.get("extraHeaders")
        if "extraHeaders" in body:
            extra_headers(headers)
        require(base or not headers, "请先填写额外请求头对应的服务地址。")
        fields = extra_body(body["extraBody"]) if "extraBody" in body else None
        secrets = {}
        for name in ("key", "brave"):
            if name in body:
                value = body[name].strip()
                require(len(value) < 4096 and all(ord(ch) >= 32 for ch in value), "Key 格式有误。")
                secrets[name] = value
        with self.lock:
            same = all(self.config.get(k) == v for k,v in cfg.items())
            cfg.update(model_preferences(body, self.config if same else DEFAULT))
            if fields is None:
                fields = self.config.get("extraBody", {}) if same else {}
            cfg["extraBody"] = fields
            with self.connect() as db:
                db.execute("INSERT OR REPLACE INTO prefs VALUES (1,?)",(json.dumps(cfg),))
            self.config = cfg
            if "key" in secrets:
                self.keys[(mode,base)] = secrets["key"]
            if headers is not None:
                self.gateway_headers[(mode, base)] = headers
            if "brave" in secrets:
                self.brave = secrets["brave"]
            return self.settings()

    def post(self, path, data):
        if path == "/api/state":
            return self.save(data)
        if path == "/api/settings":
            return self.configure(data)
        if path == "/api/search":
            return {"results":search_web(data["query"],data["provider"],self.brave)}
        if path == "/api/read":
            snapshot = self.read()
            if snapshot["revision"] != data["revision"]:
                raise Problem("稿件版本已变化，请刷新后重新评读。",409)
            with self.lock:
                cfg = self.config.copy()
                scope = (cfg["mode"],cfg["base"])
                key = self.keys.get(scope)
                cfg["extraHeaders"] = self.gateway_headers.get(scope, {})
            ctx = context(snapshot["state"],data["project"],data["scene"],data.get("until"))
            trigger = data.get("trigger")
            if data["task"] == "explore" and isinstance(trigger, dict):
                quote = trigger.get("quote")
                if short(quote) and quote in ctx["scenes"][-1]["text"] and short(trigger.get("question")):
                    ctx["editor_question"] = {"quote":quote, "question":trigger["question"]}
            if data["task"] == "compare":
                project = next(p for p in snapshot["state"]["projects"] if p["id"] == data["project"])
                children = [n for n in project["nodes"] if n["parent"] == data["scene"]]
                require(2 <= len(children) <= 12, "一次可对读同一场景的 2 至 12 条支线。")
                ctx["alternatives"] = [{k:n[k][:2500] for k in ("id","title","intent","text")} for n in children]
            return {**model_call(cfg,key,data["task"],ctx),"model":cfg["model"],"scenes":len(ctx["scenes"])}
        raise Problem("找不到这个操作。",404)


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_):
        pass

    def reply(self, status, data, mime="application/json; charset=utf-8"):
        raw = data if isinstance(data,bytes) else json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(raw)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(raw)

    def dispatch(self, write):
        try:
            host = self.headers.get("Host","")
            port = self.server.server_port
            require(host in (f"127.0.0.1:{port}",f"localhost:{port}"),"请从本机服务地址打开。")
            path = urlsplit(self.path).path
            if write:
                require(self.headers.get("Origin") == "http://"+host and self.headers.get("X-Zhimo") == "desk",
                        "请求须来自当前写作台。")
                size = int(self.headers.get("Content-Length",0))
                require(0 < size <= LIMIT, "单次存档上限为 24 MiB，请先导出备份。")
                data = json.loads(self.rfile.read(size))
                result = self.server.desk.post(path,data)
            elif path == "/api/state":
                result = self.server.desk.read()
            elif path == "/api/settings":
                result = self.server.desk.settings()
            elif path in ("/","/index.html","/style.css","/app.js","/core.js","/models.json","/seed.json","/icons.js","/situation.js","/editor.js","/editor-licenses.txt"):
                file = WEB / (path[1:] or "index.html")
                self.reply(200,file.read_bytes(),(mimetypes.guess_type(file)[0] or "text/plain")+"; charset=utf-8")
                return
            else:
                raise Problem("找不到此资源。",404)
            self.reply(200,result)
        except Problem as exc:
            self.reply(exc.status,{"error":str(exc)})
        except (KeyError, TypeError, AttributeError, ValueError):
            self.reply(400,{"error":"请求格式有误。"})
        except (OSError, sqlite3.Error):
            self.reply(500,{"error":"无法读写本地手稿。请检查磁盘和目录权限。"})
    def do_GET(self):
        self.dispatch(False)
    def do_POST(self):
        self.dispatch(True)


def main():
    cli = argparse.ArgumentParser(description="枝墨 · 本地写作台")
    cli.add_argument("--port",type=int,default=7863)
    cli.add_argument("--open",action="store_true")
    cli.add_argument("--data-dir",type=Path,default=Path(os.getenv("ZHIMO_DATA",ROOT/".zhimo")))
    args = cli.parse_args()
    try:
        server = ThreadingHTTPServer(("127.0.0.1",args.port),Handler)
    except OSError as exc:
        sys.exit(f"无法启动本机服务（{exc}）。可用 --port 7864 更换端口。")
    server.desk = Desk(args.data_dir)
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"枝墨写作台  {url}\n稿件目录  {args.data_dir}\n按 Ctrl+C 关闭。",flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
