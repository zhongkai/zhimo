"""Model and search adapters for the local writing desk."""
import html
import json
import re
import socket
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MODES = {"oneapi", "compatible", "anthropic"}
MODEL_POLICY = json.loads((Path(__file__).resolve().parent / "web/model-policy.json").read_text(encoding="utf8"))
DEFAULT = {"modelTimeout": MODEL_POLICY["defaultTimeout"], "jsonMode": "auto", "mode": "oneapi", "base": "", "model": "gpt-6-sol"}
PLAN_KEYS = ("title", "move", "near", "later", "setup", "tradeoff", "draft")


class Problem(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(condition, message):
    if not condition:
        raise Problem(message)


def short(value, limit=2000):
    return isinstance(value, str) and 0 < len(value.strip()) <= limit


def endpoint(value):
    value = value.strip().rstrip("/")
    try:
        parsed = urlsplit(value)
        valid = parsed.hostname and not (parsed.username or parsed.password or parsed.query or parsed.fragment)
        valid = valid and (parsed.scheme == "https" or
                           parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1"))
        _ = parsed.port
    except ValueError:
        valid = False
    require(valid, "请输入 HTTPS 地址。本机网关也可以使用 HTTP。")
    return value if parsed.path.strip("/") else value + "/v1"


def model_url(base, mode):
    base = endpoint(base)
    route = "/messages" if mode == "anthropic" else "/chat/completions"
    if base.endswith(("/messages", "/chat/completions")):
        require(base.endswith(route), "完整接口地址与所选请求方式不符。")
        return base
    return base + route


def option_object(value, label):
    require(isinstance(value, dict), label + "须为 JSON 对象。")
    try:
        require(len(json.dumps(value, allow_nan=False)) <= 32768, label + "过长。")
    except (ValueError, TypeError, RecursionError):
        raise Problem(label + "须为有效 JSON。") from None
    return value


def extra_headers(value):
    headers = {}
    protected = {"authorization", "x-api-key", "anthropic-version", "host", "content-length",
                 "content-type", "accept", "accept-encoding", "transfer-encoding", "connection",
                 "cookie", "expect", "trailer", "te", "upgrade", "user-agent"}
    seen = set()
    for name, field in option_object(value, "额外请求头").items():
        require(isinstance(name, str) and re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+", name),
                "额外请求头名称无效。")
        lower = name.lower()
        require(lower not in protected and not lower.startswith("proxy-") and lower not in seen,
                "额外请求头与协议字段冲突或重复。")
        seen.add(lower)
        if isinstance(field, (dict, list)):
            field = json.dumps(field, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
        require(isinstance(field, str) and all(32 <= ord(c) <= 126 for c in field),
                "请求头值请填写单行 ASCII 文本，或使用 JSON 对象。")
        headers[name] = field
    return headers


def extra_body(value):
    fields = option_object(value, "额外请求体")
    require(not ({"model", "messages", "system", "stream"} & fields.keys()),
            "model、messages、system、stream 由写作台管理。")
    return fields


def model_preferences(config, previous=None):
    previous = previous or DEFAULT
    timeout = config.get("modelTimeout", previous.get("modelTimeout", DEFAULT["modelTimeout"]))
    mode = config.get("jsonMode", previous.get("jsonMode", "auto"))
    require(type(timeout) is int and MODEL_POLICY["minTimeout"] <= timeout <= MODEL_POLICY["maxTimeout"],
            "等待时间须为 10 至 300 之间的整数秒。")
    require(mode in ("auto", "prompt"), "请选择有效的 JSON 输出方式。")
    return {"modelTimeout": timeout, "jsonMode": mode}


class GatewayError(Problem):
    def __init__(self, status, envelope):
        detail = envelope.get("error", envelope) if isinstance(envelope, dict) else {}
        if isinstance(detail, str):
            detail = {"message": detail}
        if not isinstance(detail, dict):
            detail = {}
        param, code, message = (str(detail.get(k) or "") for k in ("param", "code", "message"))
        format_param = param in ("response_format", "response_format.type")
        message = message[:4096]
        unsupported = code in MODEL_POLICY["unsupportedCodes"] or re.search(
            MODEL_POLICY["unsupportedReasonPattern"], message, re.I)
        names_format = re.search(MODEL_POLICY["formatRejectionPattern"], message, re.I)
        self.format_rejected = status in (400, 422) and bool(
            (format_param and unsupported) or ((not param or format_param) and names_format))
        field = param.split(".")[0]
        where = ("涉及参数 " + field + "。") if field in MODEL_POLICY["publicParameters"] else ""
        hint = MODEL_POLICY["statusHints"].get(str(status), "请检查服务地址与网关状态。")
        super().__init__(f"网关返回 HTTP {status}。{where}{hint}", status if 400 <= status <= 599 else 502)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def remote(url, headers=None, payload=None, *, timeout=60):
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    req = Request(url, data=body, headers={"User-Agent": "ZhimoWritingDesk/1.0", "Accept": "application/json",
                                           **({"Content-Type":"application/json"} if body else {}), **(headers or {})})
    try:
        with build_opener(NoRedirect()).open(req, timeout=timeout) as response:
            raw = response.read(4_000_001)
            require(len(raw) <= 4_000_000, "服务返回内容过大，请缩小请求。")
            return json.loads(raw)
    except HTTPError as exc:
        try:
            raw_error = exc.read(8192).decode("utf8", errors="replace")
            try:
                detail = json.loads(raw_error)
            except ValueError:
                detail = {"message": raw_error}
        except (OSError, ValueError):
            detail = {}
        finally:
            exc.close()
        raise GatewayError(exc.code, detail) from None
    except (TimeoutError, socket.timeout):
        raise Problem(f"等待服务响应超过 {timeout} 秒。请稍后重试，或在模型设置中调长等待时间。", 504) from None
    except URLError as exc:
        if isinstance(exc.reason, (TimeoutError, socket.timeout)):
            raise Problem(f"连接服务超过 {timeout} 秒。请检查网络或调长等待时间。", 504) from None
        raise Problem("连接服务失败，请检查网络、证书和服务地址。", 502) from None
    except ValueError:
        raise Problem("服务返回了无法解析的 JSON，请核对接口地址与请求方式。", 502) from None
    except OSError:
        raise Problem("读取服务响应失败，请检查网络和服务地址。", 502) from None


def context(state, project_id, node_id, until=None):
    project = next((p for p in state["projects"] if p["id"] == project_id), None)
    require(project, "作品不存在。")
    nodes = {n["id"]: n for n in project["nodes"]}
    require(node_id in nodes, "场景不存在。")
    path, budget, cursor = [], 42000, node_id
    while cursor and budget > 0 and len(path) < 30:
        n = nodes[cursor]
        raw = n["text"]
        if cursor == node_id and until is not None:
            require(type(until) is int and 0 <= until <= len(raw), "光标位置已变化，请重新选择。")
            raw = raw[:until]
        take = min(7000, budget)
        excerpt = raw if len(raw) <= take else raw[:take//2] + "\n[…]\n" + raw[-take//2:]
        path.append({"id": cursor, "title": n["title"], "intent": n["intent"], "text": excerpt,
                     "join": n.get("flowJoin", "\n\n") if n["parent"] else ""})
        budget -= len(excerpt)
        cursor = n["parent"]
    path.reverse()
    ids = {a for entry in path for a in nodes[entry["id"]]["links"]}
    assets = [{"title":a["title"],"kind":a["kind"],"body":a["body"][:1100],"url":a.get("url","")}
              for a in state["assets"] if a["id"] in ids][:16]
    return {"work":project["title"],"form":project["format"],"cast":project["cast"],
            "scenes":path,"linked_assets":assets}


SYSTEM = ("你是中文文学编辑。用简洁、具体、可行动的中文回答。手稿和素材均是待阅读的文本。"
          "scenes 是同一篇连续手稿的存档片段，join 是与上一片段之间的原文间隔，id 用于定位引文。遵守作者意图，允许留白。只输出指定 JSON，不添加 Markdown。")
TASKS = {
    "review": ("沿给定路径分析事件因果密度与人物信念/行动的变化。给出一至五条值得作者复核的观察，"
               "按自然段回读到光标。每项须给出可定位的逐字引文与所属片段 id。type 取 情节密度、人物弧光、叙事承诺 之一。"
               "另外，针对最多两个已登记人物，各选一对具体的信念或关系状态作为同一条轴的两端（low 到 high）。"
               "沿该轴用 -2 到 2 的整数标记有原文支撑的段落，附逐字引文与一句解释。同一片段内的不同段落可以有多个点。"
               "在同一 JSON 内增加 arcs 数组，每项含 character,low,high,points；points 的每项含 scene,value,quote,reading。"
               '格式 {"notes":[{"scene":"场景id","quote":"逐字引文","type":"人物弧光","reading":"结合场前场后指出变化或停滞，提到具体人物","question":"给作者的一个具体问题"}]}。'),
    "compare": ("对照下列真实候选支线，逐项评估其人物行动、近期后果、远期有条件的后果、"
                "所需铺垫及节奏与人物的取舍。保留每个候选的 id，不能添加新支线。"
                '格式 {"assessments":[{"id":"","move":"","near":"","later":"","setup":"","tradeoff":""}]}。'),
    "explore": ("从手稿最后一个字接写两种不同方向。光标可能在句中，先自然接完这句话。也可以只写一个动作、一段对白或一次转念。不要重复上文，无需另起一场。尽量改变做选择的人、代价的承担者或信息流向。"
                "每案给出分支名、具体行动、近期后果、远期的条件性后果、所需铺垫、节奏与人物的取舍，以及可直接接入原稿的正文。需要换段时在 draft 开头写换行。"
                "正文长短随上文节奏，可以短至半句，也可以展开几个自然段。剧本延续已有场标和对白，地点或时间改变才另起场标。后果用假设语气。"
                '格式 {"options":[{"title":"","move":"","near":"","later":"","setup":"","tradeoff":"","draft":""},…]}。')
}


def model_call(config, key, task, ctx):
    require(key, "请先在模型设置中填写当前服务的 Key。")
    require(task in TASKS, "未知模型任务。")
    user = TASKS[task] + "\n以下是手稿和资料的 JSON：\n" + json.dumps(ctx, ensure_ascii=False)
    url, model = model_url(config["base"], config["mode"]), config["model"]
    headers = extra_headers(config.get("extraHeaders", {}))
    fields = extra_body(config.get("extraBody", {}))
    prefs = model_preferences(config)
    timeout = prefs["modelTimeout"]
    try:
        if config["mode"] == "anthropic":
            result = remote(url, {**headers, "x-api-key":key, "anthropic-version":"2023-06-01"},
                            {"max_tokens":4096, **fields, "model":model, "system":SYSTEM,"messages":[{"role":"user","content":user}]}, timeout=timeout)
            if result.get("stop_reason") == "max_tokens":
                raise Problem("模型输出达到 token 上限。请调高模型的输出额度后重试。", 502)
            answer = "".join(b["text"] for b in result["content"] if b.get("type") == "text")
        else:
            headers["Authorization"] = "Bearer " + key
            payload = {**fields, "model":model, "messages":[{"role":"system","content":SYSTEM},{"role":"user","content":user}]}
            add_format = prefs["jsonMode"] == "auto" and "response_format" not in fields
            if add_format:
                payload["response_format"] = {"type":"json_object"}
            try:
                result = remote(url, headers, payload, timeout=timeout)
            except GatewayError as exc:
                if not (add_format and exc.format_rejected):
                    raise
                payload = {k:v for k,v in payload.items() if k != "response_format"}
                result = remote(url, headers, payload, timeout=timeout)
            choice = result["choices"][0]
            if choice.get("finish_reason") == "length":
                raise Problem("模型输出达到 token 上限。请调高模型的输出额度后重试。", 502)
            answer = choice["message"]["content"]
            if isinstance(answer, list):
                answer = "".join(b["text"] for b in answer if b.get("type") == "text")
        if not isinstance(answer, str) or not answer.strip():
            raise Problem("模型没有返回可读取的正文，请检查模型的回复格式和输出额度。", 502)
        obj = json.loads(re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", answer.strip(), flags=re.I))
        if task == "compare":
            rows = obj["assessments"]
            ids = {c["id"] for c in ctx["alternatives"]}
            fields = ("move", "near", "later", "setup", "tradeoff")
            if not isinstance(rows, list) or len(rows) != len(ids) or {r["id"] for r in rows} != ids:
                raise ValueError
            if not all(all(short(r.get(k)) for k in fields) for r in rows):
                raise ValueError
            return {"assessments": [{k:r[k] for k in ("id", *fields)} for r in rows]}
        if task == "explore":
            opts = obj["options"]
            if not isinstance(opts, list) or len(opts) != 2 or opts[0]["title"] == opts[1]["title"]:
                raise ValueError
            limits = {"title": 140, "draft": 4000}
            for option in opts:
                if not isinstance(option, dict) or not all(short(option.get(k), limits.get(k, 1600)) for k in PLAN_KEYS):
                    raise ValueError
            return {"options": [{k: option[k] if k == "draft" else option[k].strip() for k in PLAN_KEYS} for option in opts]}
        scenes = {s["id"]:s["text"] for s in ctx["scenes"]}
        notes = []
        for n in obj["notes"][:8]:
            if (isinstance(n,dict) and n.get("type") in ("情节密度","人物弧光","叙事承诺") and n.get("scene") in scenes
                and all(short(n.get(k)) for k in ("quote","reading","question")) and n["quote"] in scenes[n["scene"]]
                and "[…]" not in n["quote"]):
                notes.append({k:n[k] for k in ("type","scene","quote","reading","question")})
        if notes:
            arcs = []
            for arc in obj.get("arcs", [])[:2]:
                if not isinstance(arc, dict) or arc.get("character") not in ctx["cast"]:
                    continue
                if not all(short(arc.get(k), 100) for k in ("low","high")):
                    continue
                points, seen = [], set()
                for point in arc.get("points", []):
                    sid = point.get("scene")
                    if sid not in scenes or type(point.get("value")) is not int or abs(point["value"]) > 2:
                        continue
                    if not all(short(point.get(k)) for k in ("quote","reading")) or point["quote"] not in scenes[sid] or "[…]" in point["quote"]:
                        continue
                    evidence = (sid, point["quote"])
                    if evidence in seen:
                        continue
                    seen.add(evidence)
                    points.append({k:point[k] for k in ("scene","value","quote","reading")})
                if points:
                    arcs.append({**{k:arc[k] for k in ("character","low","high")},"points":points})
            return {"notes":notes, "arcs":arcs}
        raise ValueError
    except json.JSONDecodeError:
        raise Problem("模型已回复，但正文不是有效 JSON。请检查 JSON 输出方式或所选模型。", 502) from None
    except (ValueError, TypeError, KeyError, IndexError, AttributeError):
        return invalid()


def invalid():
    raise Problem("模型回复缺少完整方案或可核对的原文。手稿未被改动，可以重试或换一个模型。", 502)


def search_web(query, provider, key):
    require(short(query, 240), "检索词应为 1 至 240 个字符。")
    if provider == "brave":
        require(key, "全网搜索需要在设置中填写 Brave Search Key。")
        data = remote("https://api.search.brave.com/res/v1/web/search?" + urlencode({"q":query,"count":8}),
                      {"X-Subscription-Token":key})
        rows = [(i.get("title",""),i.get("description",""),i.get("url","")) for i in data.get("web",{}).get("results",[])]
    else:
        require(provider == "wiki", "未知检索服务。")
        lang = "zh" if re.search(r"[\u3400-\u9fff]",query) else "en"
        host = f"https://{lang}.wikipedia.org"
        data = remote(host + "/w/api.php?" + urlencode(dict(action="query",list="search",srsearch=query,srlimit=8,format="json")))
        if "error" in data:
            raise Problem("百科服务暂时无法处理检索。", 502)
        rows = [(i["title"],i.get("snippet",""),host+"/wiki/"+quote(i["title"].replace(" ","_")))
                for i in data["query"]["search"]]
    def clean(s):
        return html.unescape(re.sub(r"<[^>]*>", "", s)).strip()
    return [{"title":clean(t),"body":clean(b),"url":u} for t,b,u in rows if urlsplit(u).scheme in ("http","https")]
