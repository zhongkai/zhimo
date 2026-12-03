import copy
import io
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from engine import Problem, context, endpoint, model_call, search_web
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
