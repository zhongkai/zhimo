"use strict";

// Included in the portable build. The local Python server uses its own adapters.
const BrowserModel = (() => {
  const storageKey = "zhimo.browser-model.v1";
  const modes = ["oneapi", "compatible", "anthropic"];
  const planFields = ["move", "near", "later", "setup", "tradeoff"];
  const blockedHeaders = new Set(("authorization x-api-key anthropic-version anthropic-dangerous-direct-browser-access host content-length content-type accept accept-encoding transfer-encoding connection cookie cookie2 expect trailer te upgrade user-agent origin referer").split(" "));
  function check(ok, message) { if (!ok) throw Error(message); }
  function address(base, mode) {
    let url;
    try { url = new URL(base); } catch { throw Error("请填写完整的 HTTPS 模型服务地址。"); }
    check(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
      "服务地址须使用 HTTPS，且不含账号、查询参数或片段。");
    const route = mode === "anthropic" ? "/messages" : "/chat/completions";
    let path = url.pathname.replace(/\/+$/, "") || "/v1";
    if (path.endsWith("/messages") || path.endsWith("/chat/completions")) {
      check(path.endsWith(route), "完整接口地址与所选请求方式不符。");
    } else { path += route; }
    return url.origin + path;
  }
  function object(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function headerFields(source) {
    const headers = new Headers();
    check(object(source), "额外请求头须为 JSON 对象。");
    for (const [name, value] of Object.entries(source)) {
      const lower = name.toLowerCase();
      check(!blockedHeaders.has(lower) && !/^(sec-|proxy-|access-control-)/.test(lower) && !headers.has(name),
        "额外请求头含协议保留字段或重复名称。");
      let text = value;
      if (value && typeof value === "object") {
        text = JSON.stringify(value).replace(/[^\x20-\x7e]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
      }
      check(typeof text === "string" && /^[\x20-\x7e]*$/.test(text), "请求头值须为单行 ASCII 文本或 JSON 对象。");
      headers.set(name, text);
    }
    return headers;
  }
  function profile(body, previous) {
    check(modes.includes(body.mode), "请选择请求方式。");
    const target = address(body.base, body.mode);
    const same = previous && previous.mode === body.mode && address(previous.base, previous.mode) === target;
    const key = String(body.key ?? (same ? previous.key : "")).trim();
    check(key && /^[\x21-\x7e]+$/.test(key), "请填写此地址使用的有效 Key。");
    const model = String(body.model || "").trim();
    check(model && model.length <= 200, "请填写模型 ID。");
    const extraHeaders = body.extraHeaders ?? (same ? previous.extraHeaders : {});
    headerFields(extraHeaders);
    const extraBody = body.extraBody ?? {};
    check(object(extraBody) && !["model","messages","system","stream"].some(k => Object.hasOwn(extraBody,k)),
      "额外请求体须为 JSON 对象；model、messages、system、stream 由枝墨填写。");
    return {base:body.base.trim(), mode:body.mode, model, key, extraHeaders, extraBody};
  }
  const bytes64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""));
  const from64 = value => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
  async function derive(pass, salt) {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000}, material,
      {name:"AES-GCM",length:256}, false, ["encrypt","decrypt"]);
  }
  function session(store) {
    let active = null, cipherKey = null, salt = null, revision = 0;
    const info = () => ({mode:active?.mode || "oneapi",base:active?.base || "",model:active?.model || "gpt-6-sol",
      hasKey:!!active, hasExtraHeaders:!!active && Object.keys(active.extraHeaders).length>0,
      extraBody:active?.extraBody || {}, remembered:!!cipherKey});
    return {
      info, locked:() => !active && !!store.getItem(storageKey),
      async save(body, remember, pass) {
        const next = profile(body, active);
        const version = ++revision, stored = store.getItem(storageKey);
        let nextKey = null, nextSalt = null;
        if (remember) {
          check(cipherKey || pass?.length >= 8, "请设置至少 8 位的本机解锁口令。");
          nextSalt = salt || crypto.getRandomValues(new Uint8Array(16));
          nextKey = cipherKey || await derive(pass, nextSalt);
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const encrypted = await crypto.subtle.encrypt({name:"AES-GCM",iv}, nextKey, new TextEncoder().encode(JSON.stringify(next)));
          check(version===revision && stored===store.getItem(storageKey),"配置已在其他操作中更改，请重新保存。");
          store.setItem(storageKey, JSON.stringify({salt:bytes64(nextSalt),iv:bytes64(iv),data:bytes64(new Uint8Array(encrypted))}));
        } else { store.removeItem(storageKey); }
        active = next; cipherKey = nextKey; salt = nextSalt;
        return info();
      },
      async unlock(pass) {
        const version = ++revision, stored = store.getItem(storageKey);
        try {
          const box = JSON.parse(stored), nextSalt = from64(box.salt);
          const nextKey = await derive(pass, nextSalt);
          const plain = await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(box.iv)}, nextKey, from64(box.data));
          const next = profile(JSON.parse(new TextDecoder().decode(plain)), null);
          check(version===revision && stored===store.getItem(storageKey),"配置已更改。");
          active = next; cipherKey = nextKey; salt = nextSalt;
        } catch { throw Error("解锁失败。请核对口令，或清除已保存的模型配置后重新填写。"); }
        return info();
      },
      lock() { revision++; active = null; cipherKey = null; salt = null; return info(); },
      forget() { store.removeItem(storageKey); return this.lock(); },
      read(task,ctx,prompts) {
        check(active, "请先连接自己的模型。");
        return request(active,task,ctx,prompts);
      }
    };
  }
  function context(route, work, assets, task, trigger) {
    const scenes = [], linked = new Set();
    let budget = 42000;
    for (const scene of route.slice(-30).reverse()) {
      if (budget <= 0) break;
      const take = Math.min(budget,7000), raw = scene.text;
      let text = raw;
      if (raw.length > take) {
        const half = Math.floor((take-5)/2);
        text = half > 0 ? raw.slice(0,half)+"\n[…]\n"+raw.slice(-half) : raw.slice(0,take);
      }
      scenes.unshift({id:scene.id,title:scene.title,intent:scene.intent,text});
      for (const id of scene.links) linked.add(id);
      budget -= text.length;
    }
    const ctx = {work:work.title,form:work.format,cast:work.cast,scenes,linked_assets:assets.filter(a=>linked.has(a.id)).slice(0,16)
      .map(a=>({title:a.title,kind:a.kind,body:a.body.slice(0,1100),url:a.url||""}))};
    if (trigger?.quote && scenes.at(-1)?.text.includes(trigger.quote)) ctx.editor_question={quote:trigger.quote,question:trigger.title};
    if (task === "compare") {
      const kids = work.nodes.filter(n=>n.parent===scenes.at(-1).id);
      check(kids.length>=2 && kids.length<=12,"一次可对读同一场景的 2 至 12 条支线。");
      ctx.alternatives = kids.map(n=>({id:n.id,title:n.title,intent:n.intent,text:n.text.slice(0,2500)}));
    }
    return ctx;
  }
  const invalid = "模型回复缺少完整方案或可核对的原文，可以重试或换一个模型。";
  const short = (v,limit) => typeof v === "string" && !!v.trim() && v.length<=limit;
  const pick = (row,keys) => Object.fromEntries(keys.map(k=>[k,row[k]]));
  function result(task,obj,ctx) {
    if (task === "explore") {
      const rows = obj?.options, keys = ["title",...planFields,"draft"];
      check(Array.isArray(rows) && rows.length===2 && rows.every(o=>keys.every(k=>short(o?.[k], k==="draft"?4000:k==="title"?140:1600))) && rows[0].title.trim()!==rows[1].title.trim(), invalid);
      return {options:rows.map(o=>pick(o,keys))};
    }
    if (task === "compare") {
      const expected = new Set(ctx.alternatives.map(n=>n.id)), rows=obj?.assessments;
      check(Array.isArray(rows) && rows.length===expected.size && rows.every(r=>expected.delete(r?.id) && planFields.every(k=>short(r[k],2000))),invalid);
      return {assessments:rows.map(r=>pick(r,["id",...planFields]))};
    }
    const scenes = new Map(ctx.scenes.map(s=>[s.id,s.text]));
    const evidence = n=>short(n?.quote,2000) && !n.quote.includes("[…]") && scenes.get(n.scene)?.includes(n.quote) && short(n.reading,2000);
    const notes = (Array.isArray(obj?.notes)?obj.notes:[]).slice(0,8).filter(n=>evidence(n) &&
      short(n.question,2000) && ["情节密度","人物弧光","叙事承诺"].includes(n.type)).map(n=>pick(n,["scene","quote","type","reading","question"]));
    check(notes.length,invalid);
    const arcs=[];
    for (const a of (Array.isArray(obj.arcs)?obj.arcs:[]).slice(0,2)) {
      if (!ctx.cast.includes(a?.character)||!short(a.low,100)||!short(a.high,100)||!Array.isArray(a.points)) continue;
      const seen=new Set();
      const points=a.points.filter(p=>evidence(p) && Number.isInteger(p.value) && Math.abs(p.value)<=2 && !seen.has(p.scene) && seen.add(p.scene))
        .map(p=>pick(p,["scene","value","quote","reading"]));
      if(points.length)arcs.push({...pick(a,["character","low","high"]),points});
    }
    return {notes,arcs};
  }
  async function request(cfg,task,ctx,prompts) {
    const url=address(cfg.base,cfg.mode), headers=headerFields(cfg.extraHeaders);
    const user=prompts.tasks[task]+"\n以下是手稿和资料的 JSON：\n"+JSON.stringify(ctx);
    const messages=[{role:"user",content:user}];
    const payload={...cfg.extraBody,model:cfg.model,messages};
    headers.set("Content-Type","application/json");
    if(cfg.mode==="anthropic") {
      headers.set("x-api-key",cfg.key); headers.set("anthropic-version","2023-06-01");
      headers.set("anthropic-dangerous-direct-browser-access","true");
      payload.system=prompts.system; payload.max_tokens ??= 4096;
    } else { headers.set("Authorization","Bearer "+cfg.key); messages.unshift({role:"system",content:prompts.system}); }
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),60000);
    try {
      let reply;
      try {
        reply=await fetch(url,{method:"POST",mode:"cors",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",
          cache:"no-store",headers,body:JSON.stringify(payload),signal:controller.signal});
      } catch (e) {
        if(controller.signal.aborted) throw Error("模型请求超过 60 秒，请稍后重试。");
        const error=Error("浏览器未能读取模型响应。请先核对 HTTPS 地址和网络。使用内网网关时，请确认当前设备已连入内网。网关的跨域策略也可能导致此错误。");
        error.preflightHeaders=Array.from(headers.keys());
        throw error;
      }
      check(reply.ok, "模型网关返回 HTTP "+reply.status+"。请核对地址、模型权限、Key 和额度。");
      let wire, answer, obj;
      try {
        wire=await reply.json();
        answer=cfg.mode==="anthropic"?wire.content.filter(b=>b.type==="text").map(b=>b.text).join(""):wire.choices[0].message.content;
        obj=JSON.parse(answer.trim().replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi,""));
      } catch {throw Error(controller.signal.aborted?"模型响应超时。":invalid);}
      return {...result(task,obj,ctx),model:cfg.model,scenes:ctx.scenes.length};
    } finally {clearTimeout(timer);}
  }
  return {session,context,result,storageKey};
})();
if (typeof module!=="undefined") module.exports=BrowserModel;
