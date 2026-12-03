import copy
from email.parser import BytesParser
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from urllib.error import HTTPError, URLError
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from engine import GatewayError, Problem, context, endpoint, model_call, search_web
from server import Desk, Handler, validate


class WritingDeskTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.desk = Desk(Path(self.temp.name))
        self.snapshot = self.desk.read()
        self.state = self.snapshot["state"]
        self.ctx = context(self.state,"fog","s4")
        self.cfg = {"mode":"oneapi","base":"https://example.test/v1","model":"gpt-6-sol"}
        self.key = "test-fixture-only"

    def reply(self, data, mode="oneapi", task="review"):
        cfg = {**self.cfg,"mode":mode}
        content=json.dumps(data,ensure_ascii=False)
        wire = {"content":[{"type":"text","text":content}]} if mode=="anthropic" else {"choices":[{"message":{"content":content}}]}
        with patch("engine.remote",return_value=wire) as upstream:
            answer=model_call(cfg,self.key,task,self.ctx)
        return answer, upstream.call_args.args

    def note(self):
        return {"scene":"s4","quote":"十七分钟。","type":"人物弧光","reading":"沈遥把听见的沉默换算成了时间。","question":"她愿意让谁看这个数？"}

    def test_full_catalog(self):
        rows=json.loads((ROOT/"web/models.json").read_text())
        self.assertTrue(all(isinstance(model, str) and model for model in rows))
        self.assertEqual(len(rows), len(set(rows)))
        self.assertIn("gpt-6-sol", rows)

    def test_save_restart_and_conflict(self):
        self.state["projects"][0]["nodes"][0]["text"]="重写。"
        self.assertEqual(self.desk.save(self.snapshot)["revision"],1)
        self.assertEqual(Desk(Path(self.temp.name)).read()["state"],self.state)
        with self.assertRaises(Problem) as err:self.desk.save(self.snapshot)
        self.assertEqual(err.exception.status,409)

    def test_no_unchosen_sibling_or_unlinked_asset_in_context(self):
        self.assertEqual([s["id"] for s in self.ctx["scenes"]],["s1","s2","s3","s4"])
        self.assertNotIn("海边的收据",{a["title"] for a in self.ctx["linked_assets"]})
        self.assertNotIn("s6",[s["id"] for s in context(self.state,"fog","s5")["scenes"]])

    def test_read_uses_unicode_cursor_before_the_context_budget(self):
        node = self.state["projects"][0]["nodes"][3]
        node["text"] = "风😀起" + "雨" * 8000 + "未来的秘密"
        saved = self.desk.save(self.snapshot)
        self.assertTrue(self.desk.settings()["cursorRead"])
        for until, expected in [(0, ""), (2, "风😀"), (8003, None)]:
            with patch("server.model_call", return_value={"options": []}) as upstream:
                status, _ = self.http("/api/read", {"task":"explore", "project":"fog", "scene":"s4",
                                                    "revision":saved["revision"], "until":until})
                self.assertEqual(status, 200)
                ctx = upstream.call_args.args[-1]
                self.assertEqual([s["id"] for s in ctx["scenes"]], ["s1","s2","s3","s4"])
                self.assertNotIn("未来的秘密", ctx["scenes"][-1]["text"])
                if expected is not None:
                    self.assertEqual(ctx["scenes"][-1]["text"], expected)
        for invalid in (-1, True, len(node["text"]) + 1):
            with self.assertRaises(Problem):
                context(self.state, "fog", "s4", invalid)

    def test_invalid_graph_cannot_overwrite_good_copy(self):
        for change in ({"parent":"s5"},{"next":"s6"},{"links":["absent"]}):
            data=copy.deepcopy(self.snapshot)
            data["state"]["projects"][0]["nodes"][1].update(change)
            with self.assertRaises(Problem):self.desk.save(data)
        self.assertEqual(self.desk.read()["revision"],0)

    def test_credentials_scoped_and_ephemeral(self):
        self.desk.configure({**self.cfg,"key":self.key})
        self.assertTrue(self.desk.settings()["hasKey"])
        self.assertNotIn(self.key,json.dumps(self.desk.settings()))
        self.assertNotIn(self.key.encode(),self.desk.db.read_bytes())
        self.assertFalse(self.desk.configure({**self.cfg,"base":"https://other.test"})["hasKey"])
        self.assertFalse(Desk(Path(self.temp.name)).settings()["hasKey"])

    def test_bad_settings_are_atomic(self):
        with self.assertRaises(Problem):self.desk.configure({**self.cfg,"key":"a\nb"})
        self.assertEqual(self.desk.settings()["base"],"")
        for value in ("http://external.test","https://name:pw@example.test/v1","https://example.test?secret=x"):
            with self.assertRaises(Problem):endpoint(value)
        self.assertEqual(endpoint("http://localhost:3000"),"http://localhost:3000/v1")

    def test_gateway_settings_reach_chat_request_on_the_wire(self):
        base = "http://127.0.0.1:8100/v1/chat/completions"
        identity = {"username":"fixture-writer","source":"desk"}
        fields = {"thinking":{"type":"disable"}, "temperature":0.25}
        status, result = self.http("/api/settings", {**self.cfg,"base":base,"model":"custom-test",
                                  "key":self.key,"extraHeaders":{"writer_context":identity},"extraBody":fields})
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(result)["hasExtraHeaders"])
        self.assertNotIn(b"fixture-writer", result)
        wire = io.BytesIO()
        plans = [n["plan"] for n in self.state["projects"][0]["nodes"][-2:]]
        answer = json.dumps({"choices":[{"message":{"content":json.dumps({"options":plans})}}]}).encode()
        response = b"HTTP/1.1 200 OK\r\nContent-Length: "+str(len(answer)).encode()+b"\r\n\r\n"+answer
        sock = types.SimpleNamespace(sendall=wire.write, makefile=lambda *_:io.BytesIO(response), close=lambda:None)
        with patch.dict(os.environ, {"no_proxy":"*"}), patch("http.client.HTTPConnection.connect", lambda conn:setattr(conn,"sock",sock)):
            status, result = self.http("/api/read", {"task":"explore","project":"fog","scene":"s4","revision":0})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(result)["options"], plans)
        first, rest = wire.getvalue().split(b"\r\n", 1)
        raw_headers, raw_body = rest.split(b"\r\n\r\n", 1)
        headers = BytesParser().parsebytes(raw_headers)
        self.assertEqual(first,b"POST /v1/chat/completions HTTP/1.1")
        self.assertEqual(headers["Authorization"], "Bearer "+self.key)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(json.loads(headers["writer_context"]), identity)
        payload = json.loads(raw_body)
        self.assertEqual(payload, {**fields,"model":"custom-test","messages":payload["messages"],"response_format":{"type":"json_object"}})
        self.assertEqual([m["role"] for m in payload["messages"]], ["system","user"])

    def test_extension_scope_lifetime_and_clearing(self):
        headers = {"X-Desk":"private-label"}
        fields = {"temperature":0.75}
        self.desk.configure({**self.cfg,"extraHeaders":headers,"extraBody":fields})
        self.assertTrue(self.desk.configure(self.cfg)["hasExtraHeaders"])
        self.assertNotIn(b"private-label",self.desk.db.read_bytes())
        restarted = Desk(Path(self.temp.name)).settings()
        self.assertEqual(restarted["extraBody"],fields)
        self.assertFalse(restarted["hasExtraHeaders"])
        other = self.desk.configure({**self.cfg,"base":"https://other.test/v1"})
        self.assertFalse(other["hasExtraHeaders"])
        self.assertEqual(other["extraBody"],{})
        self.assertTrue(self.desk.configure(self.cfg)["hasExtraHeaders"])
        self.assertFalse(self.desk.configure({**self.cfg,"extraHeaders":{}})["hasExtraHeaders"])

    def test_invalid_request_extensions_leave_configuration_alone(self):
        initial=self.desk.settings()
        for bad in ({"extraHeaders":{"AUTHORIZATION":"override"}},{"extraHeaders":{"X-Desk":"a\nb"}},
                    {"extraHeaders":{"x-desk":"a","X-Desk":"b"}},{"extraHeaders":[]},
                    {"extraBody":{"messages":[]}},{"extraBody":{"stream":True}},{"extraBody":None},
                    {"mode":"anthropic","base":"https://example.test/v1/chat/completions"}):
            with self.subTest(bad=bad), self.assertRaises(Problem):
                self.desk.configure({**self.cfg,**bad})
            self.assertEqual(self.desk.settings(),initial)

    def test_gateway_environment_extensions(self):
        env={"ZHIMO_ONEAPI_BASE":self.cfg["base"],"ZHIMO_ONEAPI_KEY":self.key,"ZHIMO_MODEL":"custom-test",
             "ZHIMO_ONEAPI_HEADERS":'{"writer_context":{"username":"env-writer"}}',
             "ZHIMO_ONEAPI_BODY":'{"thinking":{"type":"disable"}}'}
        with patch.dict(os.environ,env):
            desk=Desk(Path(self.temp.name))
        upstream={"choices":[{"message":{"content":json.dumps({"notes":[self.note()]})}}]}
        with patch("engine.remote",return_value=upstream) as request:
            desk.post("/api/read",{"task":"review","project":"fog","scene":"s4","revision":0})
        url,headers,payload=request.call_args.args
        self.assertEqual(url,self.cfg["base"]+"/chat/completions")
        self.assertEqual(json.loads(headers["writer_context"]),{"username":"env-writer"})
        self.assertEqual(payload["thinking"],{"type":"disable"})

    def test_auto_json_falls_back_only_for_an_explicit_format_rejection(self):
        wire = {"choices":[{"message":{"content":[{"type":"text","text":json.dumps({"notes":[self.note()]})}]}}]}
        detail = {"error":{"param":"response_format","code":"unsupported_parameter","message":self.key}}
        refused = GatewayError(400,detail)
        cfg = {**self.cfg,"modelTimeout":165,"extraBody":{"thinking":{"type":"provider-option"}}}
        with patch("engine.remote", side_effect=[refused,wire]) as send:
            result = model_call(cfg,self.key,"review",self.ctx)
        self.assertEqual(result["notes"],[self.note()])
        first,second = send.call_args_list
        self.assertEqual(first.args[2]["response_format"],{"type":"json_object"})
        self.assertEqual(second.args[2],{k:v for k,v in first.args[2].items() if k!="response_format"})
        self.assertEqual(first.kwargs,second.kwargs)
        self.assertEqual(second.kwargs["timeout"],165)
        self.assertNotIn(self.key,str(refused))
        for status in (400,401,403,422,429,503):
            with self.subTest(status=status), patch("engine.remote",side_effect=GatewayError(status,{"error":{"param":"thinking","message":"unsupported parameter: response_format"}})) as send:
                with self.assertRaises(Problem) as err:
                    model_call(cfg,self.key,"review",self.ctx)
                self.assertEqual(send.call_count,1)
                self.assertEqual(err.exception.status,status)
        schema = {"type":"json_schema","json_schema":{"name":"writer"}}
        for change,expected in (({"jsonMode":"prompt"},None),({"extraBody":{"response_format":schema}},schema),({"mode":"anthropic"},None)):
            with self.subTest(change=change), patch("engine.remote", side_effect=refused) as send:
                with self.assertRaises(Problem):
                    model_call({**cfg,**change},self.key,"review",self.ctx)
                self.assertEqual(send.call_count,1)
                self.assertEqual(send.call_args.args[2].get("response_format"),expected)

    def test_existing_profile_gets_defaults_without_replacing_the_saved_request_body(self):
        legacy = {**self.cfg,"extraBody":{"response_format":{"type":"json_object"}}}
        with self.desk.connect() as db:
            db.execute("INSERT OR REPLACE INTO prefs VALUES (1,?)",(json.dumps(legacy),))
        settings = Desk(Path(self.temp.name)).settings()
        self.assertEqual((settings["jsonMode"],settings["modelTimeout"]),("auto",120))
        self.assertEqual(settings["extraBody"],legacy["extraBody"])
        self.assertFalse(settings["hasKey"])

    def test_timeout_and_bad_parameters_reach_local_ui_without_secrets(self):
        self.desk.configure({**self.cfg,"key":self.key,"modelTimeout":155,"jsonMode":"prompt"})
        old = Desk(Path(self.temp.name)).settings()
        self.assertEqual((old["modelTimeout"],old["jsonMode"]),(155,"prompt"))
        for cfg in ({"modelTimeout":True},{"modelTimeout":9},{"modelTimeout":301},{"jsonMode":"invalid"}):
            with self.assertRaises(Problem):
                self.desk.configure({**self.cfg,**cfg})
        self.assertEqual(self.desk.configure(self.cfg)["modelTimeout"],155)
        body = {"task":"review","project":"fog","scene":"s4","revision":0}
        errbody = json.dumps({"error":{"param":"thinking.type","message":self.key}}).encode()
        upstream = HTTPError(self.cfg["base"],422,"",{},io.BytesIO(errbody))
        for error,status,phrase in ((upstream,422,"thinking"),(TimeoutError(),504,"155"),(URLError(TimeoutError()),504,"155")):
            with patch("engine.build_opener") as opener:
                opener.return_value.open.side_effect = error
                code,raw = self.http("/api/read",body)
                self.assertEqual(code,status)
                msg=json.loads(raw)["error"]
                self.assertIn(phrase,msg)
                self.assertNotIn(self.key,msg)
                self.assertEqual(opener.return_value.open.call_count,1)
        for reason,content,phrase in (("length","partial","token"),("stop","oops","JSON"),("stop",'{"notes":[]}',"原文")):
            with patch("engine.remote",return_value={"choices":[{"finish_reason":reason,"message":{"content":content}}]}) as send:
                status,raw=self.http("/api/read",body)
                self.assertEqual(status,502)
                self.assertIn(phrase,json.loads(raw)["error"])
                self.assertEqual(send.call_count,1)

    def test_model_adapters_and_evidence(self):
        notes=[self.note(),{**self.note(),"quote":"不存在的句子。"}]
        arcs=[{"character":"沈遥","low":"保护母亲","high":"公开追查","points":[{"scene":"s4","value":1,"quote":"十七分钟。","reading":"留下可核对的书面记录。"},{"scene":"s4","value":9,"quote":"臆造","reading":"无效"}]}]
        for mode in ("oneapi","compatible","anthropic"):
            ans,(url,headers,payload)=self.reply({"notes":notes,"arcs":arcs},mode)
            self.assertEqual(ans["notes"],notes[:1])
            self.assertEqual(len(ans["arcs"][0]["points"]),1)
            self.assertEqual(payload["model"],"gpt-6-sol")
            self.assertEqual(headers.get("x-api-key") or headers.get("Authorization"),self.key if mode=="anthropic" else "Bearer "+self.key)
            self.assertTrue(url.endswith("/messages" if mode=="anthropic" else "/chat/completions"))

    def test_unverifiable_reading_and_incomplete_options(self):
        with self.assertRaises(Problem):self.reply({"notes":[{**self.note(),"quote":"虚构引文"}]})
        with self.assertRaises(Problem):self.reply({"options":[{},{}]},task="explore")
        opts=[n["plan"] for n in self.state["projects"][0]["nodes"][-2:]]
        self.assertEqual(self.reply({"options":opts},task="explore")[0]["options"],opts)

    def test_compare_existing_branches(self):
        self.desk.configure({**self.cfg,"key":self.key})
        rows=[dict(id=n["id"],**{k:n["plan"][k] for k in ("move","near","later","setup","tradeoff")}) for n in self.state["projects"][0]["nodes"][-2:]]
        wire={"choices":[{"message":{"content":json.dumps({"assessments":rows})}}]}
        with patch("engine.remote",return_value=wire) as remote:
            ans=self.desk.post("/api/read",dict(task="compare",project="fog",scene="s4",revision=0))
        self.assertEqual(ans["assessments"],rows)
        self.assertIn("替母亲守一次夜",remote.call_args.args[2]["messages"][1]["content"])
        self.assertEqual(self.desk.read(),self.snapshot)

    def test_web_results_keep_clean_text_and_source(self):
        with patch("engine.remote",return_value={"web":{"results":[{"title":"<b>海图</b>","description":"风 &amp; 浪","url":"https://example.test/chart"}]}}) as upstream:
            hits=search_web("航海图","brave",self.key)
        self.assertEqual(hits,[{"title":"海图","body":"风 & 浪","url":"https://example.test/chart"}])
        self.assertNotIn(self.key,upstream.call_args.args[0])
        with patch("engine.remote",return_value={"query":{"search":[{"title":"Magnetic tape","snippet":"<span>tape</span>"}]}}):
            self.assertEqual(search_web("tape","wiki","")[0]["url"],"https://en.wikipedia.org/wiki/Magnetic_tape")
        with self.assertRaises(Problem):search_web("tape","brave","")

    def http(self, path, data=None, origin="http://127.0.0.1:7863", host="127.0.0.1:7863"):
        body=b"" if data is None else json.dumps(data).encode()
        raw=f"{'GET' if data is None else 'POST'} {path} HTTP/1.0\r\nHost: {host}\r\nOrigin: {origin}\r\nX-Zhimo: desk\r\nContent-Length: {len(body)}\r\n\r\n".encode()+body
        buf=io.BytesIO()
        sock=types.SimpleNamespace(makefile=lambda *_:io.BytesIO(raw),sendall=buf.write)
        Handler(sock,("127.0.0.1",1),types.SimpleNamespace(server_port=7863,desk=self.desk))
        head, body=buf.getvalue().split(b"\r\n\r\n",1)
        return int(head.split()[1]),body

    def test_http_entrypoints(self):
        status,body=self.http("/")
        self.assertEqual(status,200)
        self.assertIn("枝墨".encode(),body)
        self.assertEqual(json.loads(self.http("/api/state")[1]),self.snapshot)
        self.assertEqual(self.http("/api/state",self.snapshot)[0],200)
        self.assertEqual(self.http("/api/state",self.snapshot)[0],409)
        for path in ("/core.js","/app.js","/icons.js","/situation.js","/editor.js","/editor-licenses.txt","/style.css","/models.json"):
            self.assertEqual(self.http(path)[0],200)
        self.assertEqual(self.http("/../server.py")[0],404)
        self.assertEqual(self.http("/api/state",{},origin="https://other.test")[0],400)
        self.assertEqual(self.http("/api/state",host="other.test:7863")[0],400)
