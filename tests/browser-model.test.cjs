const {test} = require("node:test");
const assert = require("node:assert/strict");
const {webcrypto} = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto=webcrypto;
const app=require("../web/browser-model.js"), core=require("../web/core.js"), seed=require("../web/seed.json");
function storage() {
  const data=new Map();
  return {getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k)};
}
const config={mode:"oneapi",base:"https://example.test/v1",model:"fiction",key:"fixture-only",
  extraHeaders:{"writer_context":{username:"demo"}},extraBody:{thinking:{type:"disable"}}};
const prompts={system:"fiction editor",tasks:{explore:"two scenes",review:"review",compare:"compare"}};
const work=seed.projects[0], route=core.path(work,"s4");
const ctx=app.context(route,work,seed.assets,"explore"), options=work.nodes.slice(-2).map(n=>n.plan);
test("tab-only, encrypted reload, explicit unlock and forget",async()=>{
  const store=storage(), tab=app.session(store);
  await tab.save(config,false,"");
  assert.equal(store.getItem(app.storageKey),null);
  await tab.save(config,true,"sample passphrase");
  const disk=store.getItem(app.storageKey);for(const text of ["fixture-only","example.test","sample passphrase","writer_context"])assert.ok(!disk.includes(text));
  const reopened=app.session(store);assert.equal(reopened.locked(),true);assert.equal(reopened.info().hasKey,false);
  await assert.rejects(reopened.unlock("incorrect"));await reopened.unlock("sample passphrase");assert.equal(reopened.info().hasExtraHeaders,true);
  await assert.rejects(reopened.save({mode:"oneapi",base:"https://new.test",model:"fiction"},true,""),/Key/);
  await reopened.save({...config,key:undefined},false,"");assert.equal(store.getItem(app.storageKey),null);
  reopened.forget();assert.equal(reopened.info().hasKey,false);
});
test("only the scoped HTTPS destination receives credentials, context and options",async t=>{
  const tab=app.session(storage());await tab.save(config,false);
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,"https://example.test/v1/chat/completions");
    assert.equal(init.mode,"cors");assert.equal(init.credentials,"omit");assert.equal(init.redirect,"error");
    assert.equal(init.headers.get("Authorization"),"Bearer fixture-only");
    assert.deepEqual(JSON.parse(init.headers.get("writer_context")),{username:"demo"});
    const payload=JSON.parse(init.body);assert.deepEqual(payload.thinking,config.extraBody.thinking);
    const sent=JSON.parse(payload.messages[1].content.split("JSON：\n").at(-1));
    assert.deepEqual(sent.scenes.map(s=>s.id),["s1","s2","s3","s4"]);
    const links=new Set(route.flatMap(s=>s.links));
    assert.deepEqual(sent.linked_assets.map(a=>a.title),seed.assets.filter(a=>links.has(a.id)).map(a=>a.title));
    return Response.json({choices:[{message:{content:JSON.stringify({options})}}]});
  });
  assert.equal((await tab.read("explore",ctx,prompts)).options.length,2);
  for(const variant of [{base:"http://bad.test"},{base:"https://user:pass@bad.test"},{extraHeaders:{Authorization:"x"}},{extraBody:{messages:[]}}]){
    await assert.rejects(tab.save({...config,...variant},false));
  }
});
test("Anthropic browser protocol and grounded review",async t=>{
  const tab=app.session(storage());await tab.save({...config,mode:"anthropic",base:"https://example.test/v1/messages"},false);
  const note={scene:"s4",type:"人物弧光",quote:"十七分钟。",reading:"她选择记录。",question:"谁会看到？"};
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,"https://example.test/v1/messages");assert.equal(init.headers.get("x-api-key"),config.key);
    assert.equal(init.headers.get("anthropic-dangerous-direct-browser-access"),"true");
    assert.equal(init.headers.has("Authorization"),false);assert.equal(JSON.parse(init.body).system,prompts.system);
    return Response.json({content:[{type:"text",text:JSON.stringify({notes:[note,{...note,quote:"未写的话"}]})}]});
  });
  assert.deepEqual((await tab.read("review",ctx,prompts)).notes,[note]);
});
test("comparisons use only actual candidate IDs and sanitize model results",()=>{
  const compare=app.context(route,work,seed.assets,"compare");
  const assessments=compare.alternatives.map(a=>({id:a.id,...Object.fromEntries(["move","near","later","setup","tradeoff"].map(k=>[k,"说明"]))}));
  assert.deepEqual(app.result("compare",{assessments},compare).assessments,assessments);
  assert.throws(()=>app.result("compare",{assessments:[assessments[0],assessments[0]]},compare));
  assert.throws(()=>app.result("explore",{options:[{},{}]},ctx));
});

test("cross-origin connection hints contain only actual header names and stay out of HTTP errors",async t=>{
  const tab=app.session(storage());await tab.save(config,false);
  const stub=t.mock.method(globalThis,"fetch",async()=>{throw new TypeError("Failed to fetch");});
  await assert.rejects(tab.read("explore",ctx,prompts),err=>{
    assert.deepEqual(err.preflightHeaders.sort(),["authorization","content-type","writer_context"]);
    assert.match(err.message,/跨域/);
    for(const value of [config.key,config.extraHeaders.writer_context.username])assert.ok(!JSON.stringify(err).includes(value)&&!err.message.includes(value));
    return true;
  });
  stub.mock.mockImplementation(async()=>new Response(null,{status:401}));
  await assert.rejects(tab.read("explore",ctx,prompts),err=>err.message.includes("401")&&!err.preflightHeaders);
});

test("automatic JSON negotiation retries once and preserves all user fields",async t=>{
  const tab=app.session(storage()); await tab.save({...config,modelTimeout:155},false);
  const sent=[];
  t.mock.method(globalThis,"fetch",async(url,req)=>{
    sent.push(JSON.parse(req.body));
    if(sent.length===1) return new Response("Unsupported parameter: 'response_format'",{status:422});
    return Response.json({choices:[{message:{content:[{type:"text",text:JSON.stringify({options})}]}}]});
  });
  assert.equal((await tab.read("explore",ctx,prompts)).options.length,2);
  assert.equal(sent.length,2);
  const {response_format,...expected}=sent[0];
  assert.deepEqual(response_format,{type:"json_object"});
  assert.deepEqual(sent[1],expected);
  assert.deepEqual(sent[1].thinking,config.extraBody.thinking);
});

test("manual parameters, prompt mode, Anthropic and unrelated failures send one request",async t=>{
  const tab=app.session(storage()), schema={type:"json_schema",json_schema:{name:"writer"}};
  let sent,reply;
  t.mock.method(globalThis,"fetch",async(url,req)=>{sent.push(JSON.parse(req.body));return reply;});
  for(const [cfg,status,param] of [
    [{extraBody:{response_format:schema}},400,"response_format"],[{jsonMode:"prompt"},422,"response_format"],
    [{mode:"anthropic"},400,"response_format"],[{},400,"thinking"],[{},401,"response_format"],
    [{},403,"response_format"],[{},429,"response_format"],[{},503,"response_format"],[{},400,""]
  ]){
    sent=[];reply=Response.json({error:{param,code:"unsupported_parameter",message:config.key}},{status});
    await tab.save({...config,jsonMode:"auto",...cfg},false);
    await assert.rejects(tab.read("explore",ctx,prompts),e=>e.message.includes(String(status))&&!e.message.includes(config.key));
    assert.equal(sent.length,1);
    if(cfg.jsonMode==="prompt"||cfg.mode==="anthropic")assert.equal(sent[0].response_format,undefined);
    if(cfg.extraBody)assert.deepEqual(sent[0].response_format,schema);
  }
  for(const [cause,content,hint] of [["length","partial",/token/],["stop","oops",/JSON/],["stop","{}",/完整方案/]]){
    sent=[];reply=Response.json({choices:[{finish_reason:cause,message:{content}}]});
    await assert.rejects(tab.read("explore",ctx,prompts),hint);assert.equal(sent.length,1);
  }
});

test("custom wait survives encrypted reload and an elapsed timer sends no second request",async t=>{
  const store=storage(),tab=app.session(store);
  await tab.save({...config,modelTimeout:175,jsonMode:"prompt"},true,"fixture passphrase");
  const fresh=app.session(store);await fresh.unlock("fixture passphrase");
  assert.equal(fresh.info().modelTimeout,175);assert.equal(fresh.info().jsonMode,"prompt");
  for(const bad of [{modelTimeout:9},{modelTimeout:"10"},{modelTimeout:301},{jsonMode:"invalid"}]){
    await assert.rejects(fresh.save({...config,...bad},false));
  }
  let wait;
  t.mock.method(globalThis,"setTimeout",(fire,ms)=>{wait=ms;queueMicrotask(fire);return 1;});
  const fetch=t.mock.method(globalThis,"fetch",async(url,{signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true});
  }));
  await assert.rejects(fresh.read("explore",ctx,prompts),/175 秒/);
  assert.equal(wait,175000);assert.equal(fetch.mock.callCount(),1);
});
