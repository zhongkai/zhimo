"use strict";
const C=DeskCore, $=s=>document.querySelector(s);
const esc=v=>String(v??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const safeURL=v=>{try{const u=new URL(v);return /^https?:$/.test(u.protocol)?u.href:"";}catch{return "";}};
const btn=(act,label,cls="button",extra="")=>`<button type="button" class="${cls}" data-act="${act}" ${extra}>${label}</button>`;
const attr=(name,value)=>'data-'+name+'="'+esc(value)+'"';
const offline=typeof window.ZHIMO_BUNDLE!=="undefined", storageKey="zhimo.portable.v1";
const webDirect=offline && location.protocol==="https:";
const D=$("#dialog");
let webSession;
let state,revision,models,cfg,view="desk",dirty=false,saveTask=null,saveTimer,checkTimer,conflict=false,chart="density",character="",filter="全部",keyword="",research={query:"",provider:"wiki",results:[],done:false},searchRun=0,toastTimer,options=null,fileJob=null,optionOrigin="",busyRead=null,dialogVersion=0;
const p=()=>state.projects.find(x=>x.id===state.active);
const n=()=>p().nodes.find(x=>x.id===p().current);
function icons(root=document){root.querySelectorAll("[data-icon]").forEach(el=>{el.innerHTML=icon(el.dataset.icon);el.removeAttribute("data-icon");});}
function toast(message){const el=$("#toast");el.textContent=message;el.classList.add("on");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("on"),3500);}
function modal(title,body,wide=false){dialogVersion++;D.classList.remove("palette");$("#dialog-title").textContent=title;$("#dialog-body").innerHTML=body;D.classList.toggle("wide",wide);if(!D.open)D.showModal();D.scrollTop=0;}
function feedback(message){let el=D.open && $("#dialog-body .feedback");if(el)el.textContent=message;else toast(message);}
function status(message){$("#save-status").textContent=message;}
function download(name,text,type){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
function stamp(){return new Date().toISOString().slice(0,19).replace(/[:T]/g,"-");}
function filePick(accept,job){fileJob=job;const input=$("#pick-file");input.accept=accept;input.value="";input.click();}
async function api(path,data){
  const r=await fetch(path,{method:data?"POST":"GET",headers:data?{"Content-Type":"application/json","X-Zhimo":"desk"}:{},body:data?JSON.stringify(data):undefined});
  const result=await r.json();if(!r.ok){const e=Error(result.error||"服务请求失败");e.status=r.status;throw e;}return result;
}
function saved(){return offline?"浏览器已保存":"本机已保存";}
function changed(){dirty=true;status("正在保存…");clearTimeout(saveTimer);saveTimer=setTimeout(()=>flush().catch(()=>{}),400);}
async function flush(){
  clearTimeout(saveTimer);if(conflict)throw Error("此窗口已有版本冲突，请先备份。");
  if(saveTask){await saveTask;if(dirty)await flush();return;}
  if(!dirty)return;
  saveTask=(async()=>{
    while(dirty){
      dirty=false;
      try{
        if(offline){
          const old=JSON.parse(localStorage.getItem(storageKey)||"null");
          if(old && old.revision!==revision){const e=Error("另一个窗口已有新稿，请备份后刷新。");e.status=409;throw e;}
          localStorage.setItem(storageKey,JSON.stringify({state,revision:revision+1}));revision++;
        }else{const r=await api("/api/state",{state,revision});revision=r.revision;}
      }catch(e){dirty=true;conflict=e.status===409;status(conflict?"版本冲突 · 请先备份再刷新":"保存失败 · 请备份或重试");toast(e.message);throw e;}
    }
    status(saved());
  })();
  try{await saveTask;}finally{saveTask=null;}
}
function treeHTML(work){
  const chosen=new Set(C.mainline(work).map(x=>x.id)), children=new Map();
  for(const s of work.nodes){if(!children.has(s.parent))children.set(s.parent,[]);children.get(s.parent).push(s);}
  const queue=[[children.get(null)[0],1,0]],rows=[];
  while(queue.length){
    const [s,depth,forks]=queue.pop(),main=chosen.has(s.id);
    rows.push(`<button class="treeitem ${s.id===work.current?"sel":""}" style="padding-left:${6+Math.min(forks,4)*12}px" data-act="node" ${attr("id",s.id)} title="${esc((main?"主线":"支线")+" · "+s.title)}"><span class="twig ${forks?"":"dot"} ${main?"":"hollow"}">${forks?icon("turn",12):""}</span><span class="num">${C.uid(depth)}</span><span class="treetext">${esc(s.title)}</span></button>`);
    const kids=children.get(s.id)||[];
    for(let i=kids.length-1;i>=0;i--)queue.push([kids[i],depth+1,forks+(kids.length>1?1:0)]);
  }
  return rows.join("");
}
let page=null, caret=null, readerTimer, refs=[];
const histories=new WeakMap();
function cursorOffset(){return caret?.scene===n().id?caret.pos:n().text.length;}
function prefixScene(s=n(),pos=cursorOffset()){return {...s,text:s.text.slice(0,Math.max(0,pos))};}
function sceneMap(work){return new Map(work.nodes.map(scene=>[scene.id,scene]));}
function branchPages(work){
 const saved=work.readingLeaf && C.path(work,work.readingLeaf);
 if(saved && saved.some(s=>s.id===work.current))return saved;
 const index=sceneMap(work),route=C.path(work,work.current),seen=new Set(route.map(s=>s.id));
 let next=route.at(-1).next;
 while(next && index.has(next) && !seen.has(next)){seen.add(next);const s=index.get(next);route.push(s);next=s.next;}
 return route;
}
function side(){
 const work=p(),scene=n();$("#work-label").textContent=work.title;document.title=work.title+" · 枝墨";
 $("#writing-actions").hidden=view!=="desk";
 if(view!=="desk" || page?.work!==work)return;
 const tip=page.route.at(-1),inBranch=!C.mainline(work).some(s=>s===tip);
 const counts=new Map();
 for(const x of work.nodes)counts.set(x.parent,(counts.get(x.parent)||0)+1);
 const fork=page.route.slice(0,-1).reverse().find(s=>counts.get(s.id)>1);
 $("#draft-switch").hidden=!fork;$("#draft-switch").dataset.id=fork?.id||"";
 $("#draft-adopt").hidden=!inBranch;$("#draft-adopt").dataset.id=tip.id;
 $("#writing-from").textContent="从光标处";
 const count=cursorOffset()===scene.text.length?counts.get(scene.id)||0:0;
 $("#branch-count").textContent=count?String(count):"";
}
function resizeText(){page?.editor?.requestMeasure();}
function cleanupPage(){
 if(!page)return;
 clearTimeout(readerTimer);
 if(page.editor){histories.set(page.route.at(-1),{ids:page.route.map(s=>s.id).join("/"),state:page.editor.state});page.editor.destroy();}
 page=null;
}
function wordcount(){if(page)$("#word-count").textContent=C.count(page.text)+" 字词";}
function visit(pos,edited=false){
 if(!page || page.work!==p())return;
 const preferred=page.route.indexOf(n()),i=C.cursorPart(page.spans,pos,preferred),scene=page.route[i],moved=p().current!==scene.id;
 p().current=scene.id;
 caret={scene:scene.id,pos:pos-page.spans[i].body,absolute:pos};
 if(moved||edited){p().readingLeaf=page.route.at(-1).id;changed();}
 if(edited){wordcount();scheduleRead();}
 clearTimeout(readerTimer);readerTimer=setTimeout(()=>{side();reader();},90);
}
function jumpTo(id,offset,selectEnd=offset,focus=true){
 if(!page)return;
 const i=page.route.findIndex(s=>s.id===id);if(i<0)return;
 const at=page.spans[i].body;
 ZhimoMarkdown.select(page.editor,at+offset,at+selectEnd,focus);
}
function center(){
 const work=p(),scene=n(),frame=$("#manuscript");
 if(page?.work===work && page.route.includes(scene)){frame.querySelector("h1").textContent=work.title;frame.querySelector(".ink-editor").classList.toggle("screenplay",work.format==="剧本");side();wordcount();return;}
 cleanupPage();const route=branchPages(work),flow=C.manuscript(route);
 frame.innerHTML='<article class="flow-paper"><h1 class="flow-title"></h1><div class="ink-editor"></div></article>';
 frame.querySelector("h1").textContent=work.title;
 const host=frame.querySelector(".ink-editor");host.classList.toggle("screenplay",work.format==="剧本");
 page={work,route,...flow,editor:null};
 const mounted=page,prior=histories.get(route.at(-1));
 const hooks={
   edit(text,pos,spans){if(page!==mounted)return;C.applyManuscript(route,spans,text);page.text=text;page.spans=spans;visit(pos,true);},
   caret(pos){if(page===mounted)visit(pos);},
   branch(){if(page===mounted && view==="desk")newScene();}
 };
 page.editor=ZhimoMarkdown.mount(host,flow,hooks,prior?.ids===route.map(s=>s.id).join("/")?prior.state:null);
 const offset=caret?.scene===scene.id?Math.min(scene.text.length,caret.pos):scene.text.length;
 jumpTo(scene.id,offset,offset,false);visit(page.spans[route.indexOf(scene)].body+offset);side();wordcount();
}
function readingPosition(){
 const pos=caret?.absolute??page.editor.state.selection.main.head;
 if(page.paragraphSource!==page.text){
   const previous=page.paragraphs||[];
   page.paragraphs=C.paragraphs(page.text).map((row,i)=>{
     const old=previous[i];
     return old && old.from===row.from && old.text===row.text?old:{...row,id:i+1,title:"第 "+(i+1)+" 段"};
   });
   page.paragraphSource=page.text;
 }
 const rows=page.paragraphs;
 let lo=0,hi=rows.length;
 while(lo+1<hi){const mid=(lo+hi)>>1;if(rows[mid].from<=pos)lo=mid;else hi=mid;}
 return {rows,index:lo,offset:Math.max(0,Math.min(pos-rows[lo].from,rows[lo].text.length))};
}
function readParagraphs(limit){
 const {rows,index,offset}=readingPosition();
 const path=rows.slice(Math.max(0,index+1-limit),index+1),last=path.at(-1);
 path[path.length-1]={...last,text:last.text.slice(0,offset),to:last.from+offset};
 return path;
}
function paragraphNotes(path){
 const row=path.at(-1);
 return C.observations(p(),n(),path.map(r=>C.inspect(r,p().cast))).map(note=>{
   const from=row.from+row.text.indexOf(note.quote);
   return {...note,ref:{absolute:true,from,to:from+note.quote.length,quote:note.quote}};
 });
}
function reader(){
 if(view!=="desk" || !page)return;
 const w=p(),s=n(),{rows,index,offset}=readingPosition(),para=index+1;
 const seen=StorySituation.read(rows.slice(0,para),w.cast,offset);
 refs=[];
 const source=(ref,markup,cls)=>{
   const base=rows[ref.id-1].from;
   const i=refs.push({...ref,absolute:true,from:base+ref.from,to:base+ref.to})-1;
   return btn("evidence",markup,cls,attr("i",i)+' title="定位到'+esc(ref.title)+'的原文"');
 };
 const section=(title,body)=>body?`<section class="margin-section"><h3>${title}</h3>${body}</section>`:"";
 const people=seen.people.map(({name,ref})=>source(ref,'<b>'+esc(name)+'</b><span>'+esc(ref.quote)+'</span>',"person-line")).join("");
 const events=seen.events.slice(-3).map(ref=>source(ref,'<small>'+esc(ref.title)+'</small><span>'+esc(ref.quote)+'</span>',"event-line")).join("");
 const threads=seen.open.slice(-5).map(ref=>source(ref,esc(ref.quote),"thread-line")).join("");
 const advice=s.review && s.review.key===currentFingerprint() && s.review.notes.find(x=>x.scene===s.id);
 marginNote=paragraphNotes(readParagraphs(2))[0];
 const body=section("人物动向",people)+section("情节经过",events)+section("待回收"+(seen.open.length>5?" · 最近 5 条":""),threads)+
 (!threads&&seen.question?section("文中疑问",source(seen.question,esc(seen.question.quote),"thread-line")):"")+
 (advice?section("读稿批注",btn("review",esc(advice.question),"thread-line")):
    marginNote?section("读稿批注",btn("margin-note",esc(marginNote.title),"thread-line")):"");
 $("#reader").innerHTML=`<div class="margin-head"><span class="margin-mark"></span><h2>写到这里</h2></div><div class="margin-location">第 ${para} 段</div>${body||'<p class="margin-empty">落笔后，这里会随正文积累人物和情节。</p>'}<div class="margin-more">${btn("analysis","读稿详情 "+icon("arrow",12),"minilink")}</div>`;
}
function jumpEvidence(ref){
 if(ref.absolute){
   if(ref.to>page.text.length || ref.quote && page.text.slice(ref.from,ref.to)!==ref.quote){toast("这句原文已经改动");return;}
   if(D.open)D.close();ZhimoMarkdown.select(page.editor,ref.from,ref.to);return;
 }
 const scene=p().nodes.find(s=>s.id===ref.id);if(!scene)return;
 let at=ref.from;if(scene.text.slice(at,ref.to)!==ref.quote)at=scene.text.indexOf(ref.quote);
 if(at<0){toast("这句原文已经改动");return;}
 go(ref.id);jumpTo(ref.id,at,at+ref.quote.length);
}
function focusQuote(id,quote){const scene=p().nodes.find(s=>s.id===id), from=scene?.text.indexOf(quote)??-1;if(from<0){toast("原文已经改动");return;}jumpEvidence({id,quote,from,to:from+quote.length});}
function catalog(){
 const kids=p().nodes.filter(x=>x.parent===n().id).length;
 return [
  ["tree","故事树","跳到书签与分支"],["works","切换或新建作品","手稿"],["newscene","从光标另写一版","新支线"],
  ["explore","比较故事走向",kids?kids+" 条已有支线":"试写两个方向"],["ai-explore","AI 续写","从光标续写两个方向"],["choose-active","将当前路径选入主线","作者抉择"],
  ["analysis","读稿详情","情节密度、人物弧光与提醒"],["review","模型细读","读到光标处"],
  ["intent","写作意图",""],["clip","摘入素材","选中的文字"],["assets","创意资产","跨作品素材"],["research","资料检索","联网查证"],
  ["history","抉择记录",""],["workinfo","作品与人物","跟踪人物、设置自动细读"],["files","导入与导出","Markdown、Fountain 和备份"],
  ["settings","模型设置","One API、BYOK 与搜索"],["toggle-context","显示或收起页边笔记",""],["md-help","Markdown 写法","语法和快捷键"]
 ];
}
function palette(){
 modal("命令",'<input id="cmd-query" class="cmd-query" aria-label="查找命令或书签" placeholder="查找命令或书签…" autocomplete="off"><div id="cmd-list"></div>');
 D.classList.add("palette");
 const field=$("#cmd-query"),list=$("#cmd-list");let index=0;
 function paint(){
   const needle=field.value.trim().toLowerCase(), cmds=catalog().filter(x=>x.join(" ").toLowerCase().includes(needle));
   const scenes=needle?p().nodes.filter(s=>s.title.toLowerCase().includes(needle)).slice(0,12):[];
   list.innerHTML=cmds.map(([a,label,detail])=>btn(a,'<span>'+esc(label)+'</span><small>'+esc(detail)+'</small>',"cmd-row")).join("")+
   scenes.map(s=>btn("node",'<span>'+esc(s.title)+'</span><small>书签</small>',"cmd-row",attr("id",s.id))).join("");
   if(!list.children.length)list.innerHTML='<p class="empty">没有匹配的命令或书签。</p>';
   index=0;mark();
 }
 function mark(){Array.from(list.querySelectorAll("button")).forEach((b,i)=>b.classList.toggle("chosen",i===index));}
 field.oninput=paint;field.onkeydown=e=>{
   if(e.isComposing || e.keyCode===229)return;
   const rows=list.querySelectorAll("button");if(!rows.length)return;
   if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();index=(index+(e.key==="ArrowDown"?1:-1)+rows.length)%rows.length;mark();rows[index].scrollIntoView?.({block:"nearest"});}
   if(e.key==="Enter"){e.preventDefault();rows[index].click();}
 };paint();field.focus();
}
function outline(){
 modal(p().title,'<div class="outline-list">'+treeHTML(p())+'</div><div class="outline-foot">'+btn("works","切换作品","ghost")+btn("newscene","从光标试写","ghost")+'</div>');
}
function toggleMargin(){
 const compact=window.matchMedia?.("(max-width: 760px)")?.matches;
 const frame=$("#workspace");if(compact)frame.classList.toggle("peek");else{frame.classList.toggle("alone");try{localStorage.setItem("zhimo.margin",frame.classList.contains("alone")?"off":"on");}catch{}}
 resizeText();
}
function semanticArc(){
 const review=n().review;if(!review || review.key!==currentFingerprint())return null;
 return review.arcs?.find(a=>a.character===character);
}
function arcPoint(arc,row){
 return arc?.points?.find(pt=>{
   const i=page.route.findIndex(s=>s.id===pt.scene);if(i<0)return false;
   const at=page.route[i].text.indexOf(pt.quote);
   return at>=0 && page.spans[i].body+at>=row.from && page.spans[i].body+at<row.to;
 });
}
function graph(series,route,who){
 const arc=chart==="arc" && semanticArc();
 const values=series.map((x,i)=>chart==="density"?x.density:arc?(arcPoint(arc,route[i])?.value??null):x.arcs[who]?.value??null);
 const low=chart==="density"?0:arc?-2:-1, high=chart==="density"?Math.max(2,Math.ceil(Math.max(...values.map(v=>v??0)))):arc?2:1;
 const coords=values.map((v,i)=>v===null?null:[25+(values.length===1?97:i*194/(values.length-1)),10+(high-v)*58/(high-low)]);
 let line="",last=false;
 for(const dot of coords){if(dot){line+=(last?"L":"M")+dot[0].toFixed(1)+" "+dot[1].toFixed(1);last=true;}else last=false;}
 const label=v=>chart==="density"||arc?v:v===1?"进":v===0?"·":"退";
 const unit=chart==="density"?"转折句 / 百字词":arc?arc.low+" → "+arc.high:"有行动证据的分句";
 const start=route[0].id-1;
 return `<svg class="chart" viewBox="0 0 232 90" role="img" aria-label="${esc(unit)}，选择数据点可看原文">${[0,.5,1].map(v=>`<path d="M25 ${10+v*58}H219" stroke="#dce1d5" stroke-dasharray="3 4"/><text x="0" y="${13+v*58}" class="axis">${label((high-(high-low)*v).toFixed(chart==="density"?1:0)*1)}</text>`).join("")}<path d="${line}" fill="none" stroke="#50755a" stroke-width="2"/>${coords.map((dot,i)=>dot?`<g class="hit" data-act="point" ${attr("id",route[i].id)} role="button" tabindex="0" aria-label="第${start+i+1}段，查看证据"><title>${esc(route[i].title)} · ${values[i].toFixed(1)}</title><circle cx="${dot[0]}" cy="${dot[1]}" r="10" fill="transparent"/><circle cx="${dot[0]}" cy="${dot[1]}" r="${i===coords.length-1?4:3}" fill="${i===coords.length-1?"#ad6548":"#6a876a"}" stroke="#fff" stroke-width="1"/></g>`:"").join("")}<text x="25" y="85" class="axis">第 ${C.uid(start+1)} 段</text>${route.length>1?`<text x="219" y="85" text-anchor="end" class="axis">第 ${C.uid(start+route.length)} 段</text>`:""}</svg><div class="legend"><span><i class="lkey"></i>${esc(unit)}</span>${btn("method",icon("info",13),"minilink",'aria-label="曲线读法"')}</div>`;
}
let visibleNotes=[],marginNote=null,autoTimer;
const attemptedReads=new Map();
function scheduleRead(){
 clearTimeout(autoTimer);
 if(offline || !cfg?.hasKey || !p().autoRead || view!=="desk")return;
 const w=p(),s=n();
 autoTimer=setTimeout(()=>{
   if(w!==p() || s!==n() || !w.autoRead || document.hidden || view!=="desk")return;
   if(D.open || busyRead){scheduleRead();return;}
   const key=currentFingerprint(), slot=w.id+"/"+s.id;
   if(C.count(prefixScene(s).text)<50 || s.review?.key===key || attemptedReads.get(slot)===key)return;
   attemptedReads.set(slot,key);askModel("review",true);
 },12000);
}
function showAnalysis(){
 const w=p(),s=n(),route=readParagraphs(16),series=route.map(x=>C.inspect(x,w.cast));
 if(!w.cast.includes(character))character=w.cast[0]||"";
 visibleNotes=paragraphNotes(route);
 const children=cursorOffset()===s.text.length?w.nodes.filter(x=>x.parent===s.id):[];
 const forks=children.length>=2;
 const reviewed=s.review && s.review.key===currentFingerprint();
 const modelNote=reviewed && s.review.notes.find(note=>note.scene===s.id);
 const trigger=forks||visibleNotes.length>0||Boolean(modelNote);
 modal("读稿详情",`<div class="analysis-inside">
 <section class="rsection"><div class="rtop">${icon("pulse")} 叙事曲线 <span class="count">${route.length} 段</span></div>
 <div class="plotbox"><div class="plottabs">${btn("chart-density","情节密度",chart==="density"?"sel":"")}${btn("chart-arc","人物弧光",chart==="arc"?"sel":"")}</div>
 ${chart==="arc" && w.cast.length?`<select class="inline-select" aria-label="选择人物" id="character">${w.cast.map(x=>`<option ${x===character?"selected":""}>${esc(x)}</option>`).join("")}</select>`:""}
 ${graph(series,route,character)}${chart==="arc" && !semanticArc() && !series.some(x=>x.arcs[character]?.value!=null)?'<p class="sub">此路径尚缺可归属的行动信号。</p>':""}</div></section>
 <section class="rsection"><div class="rtop">${icon("edit")} 写作提醒 <span class="count">${String(visibleNotes.length).padStart(2,"0")}</span></div>${visibleNotes.slice(0,2).map((x,i)=>`<div class="note"><strong>${esc(x.title)}</strong><p>${esc(x.body)}</p>${btn("note","看原文 "+icon("arrow",12),"minilink",attr("i",i))}</div>`).join("")||'<p class="sub">目前没有触发提醒。可随时请模型细读此条路径。</p>'}
 ${modelNote?`<div class="note"><strong>${esc(modelNote.type)} · 模型细读</strong><p>${esc(modelNote.question)}</p>${btn("review","看判断依据 "+icon("arrow",12),"minilink")}</div>`:""}
 ${btn("review",icon("spark",13)+(reviewed?" 查看模型细读":" 模型细读"),"minilink")}</section>
 <section class="rsection"><div class="rtop">${icon("branch")} 故事进化点</div><div class="forkcard"><h3>${forks?"这里有 "+children.length+" 条路":trigger?"值得试写的岔口":"从光标试写"}</h3><p>${forks?"从同一处出发，比较人物的选择，以及每种选择要付的代价。":trigger?esc(modelNote?.question||visibleNotes[0]?.title||"从这里尝试另一种选择。"):"保留当前手稿，在新的枝条上试一种可能。"}</p>${btn("explore","比较走向 "+icon("arrow",14),"primary")}</div></section>
 <section class="rsection"><div class="rtop">${icon("pin",15)} 写作意图 ${btn("intent",icon("edit",12),"minilink",'aria-label="编辑意图"')}</div><p class="intentline">${esc(s.intent||"写下你希望这里发生的变化。")}</p>${s.links.map(id=>{const a=state.assets.find(x=>x.id===id);return a?btn("asset",icon("link",11)+" "+esc(a.title),"attachment",attr("id",id)):"";}).join("")}</section></div>`);
 if($("#character"))$("#character").onchange=e=>{character=e.target.value;showAnalysis();};
}
function render(){
 $("#workspace").classList.toggle("other-view",view!=="desk");side();
 if(view==="desk"){center();reader();}
 else{cleanupPage();if(view==="assets")assets();else researchPane();$("#word-count").textContent="";}
 scheduleRead();
}
function go(id){
 if(!p().nodes.some(s=>s.id===id))return;
 if(D.open)D.close();
 p().current=id;caret=null;if(!page?.route.some(s=>s.id===id))delete p().readingLeaf;changed();view="desk";$("#workspace").classList.remove("peek");
 render();jumpTo(id,n().text.length);
}
function form(title,fields,submit,onSubmit){
 modal(title,`<form class="form" id="entry-form">${fields}<div class="feedback" role="status"></div><div class="actions">${btn("close","取消","ghost")}<button class="primary" type="submit">${esc(submit)}</button></div></form>`);
 $("#entry-form").onsubmit=async e=>{e.preventDefault();try{await onSubmit(new FormData(e.target));}catch(err){feedback(err.message);}};
}
const input=(label,key,value="",limit=160,required=false)=>`<label>${label}<input name="${key}" maxlength="${limit}" value="${esc(value)}" ${required?"required":""}></label>`;
const area=(label,key,value="")=>`<label>${label}<textarea name="${key}">${esc(value)}</textarea></label>`;
function finish(message){changed();D.close();render();if(message)toast(message);}
function works(){
 modal("我的手稿",`<div class="stacklist">${state.projects.map(x=>btn("openwork",'<strong>'+esc(x.title)+'</strong><span class="minor">'+esc(x.format)+' · '+C.count(C.manuscript(C.mainline(x)).text)+' 字词</span>',"listbtn",attr("id",x.id))).join("")}</div><div class="actions">${btn("import-text","导入旧稿")}${btn("newwork",icon("plus",14)+" 新建作品","primary")}</div>`);
}
function editWork(isNew){
 const w=p();form(isNew?"新建作品":"作品与人物",input("作品名","name",isNew?"":w.title,160,true)+`<label>文体<select name="format"><option>小说</option><option ${!isNew&&w.format==="剧本"?"selected":""}>剧本</option></select></label>`+input("跟踪人物（用顿号或逗号分隔）","cast",isNew?"":w.cast.join("、"),350)+(!offline?`<label class="autocheck"><input type="checkbox" name="auto" ${!isNew&&w.autoRead?"checked":""}> 停笔 12 秒后自动细读</label><small class="sub">有至少 50 个字词、已配置模型时生效。当前路径和引用素材会发送到所选服务，可能按次计费。</small>`:""),isNew?"创建作品":"保存",f=>{
 const names=[...new Set(String(f.get("cast")).split(/[,，、\n]/).map(x=>x.trim()).filter(Boolean))];if(names.some(x=>x.length>80))throw Error("单个人名请控制在 80 字以内。");
 const title=f.get("name").trim();if(!title)throw Error("请填写作品名。");
 if(isNew){const next=C.project(title,f.get("format"),names);next.autoRead=f.has("auto");state.projects.push(next);state.active=next.id;}else {cleanupPage();Object.assign(w,{title,format:f.get("format"),cast:names,...(offline?{}:{autoRead:f.has("auto")})});}
 view="desk";finish();
 });
}
function files(){modal("导入与导出",`<div class="stacklist">${btn("import-text","导入小说或剧本 <span class='minor'>TXT / MD / Fountain</span>","listbtn")}${btn("export","导出当前主线 <span class='minor'>"+(p().format==="剧本"?"Fountain":"Markdown")+"</span>","listbtn")}${btn("backup","备份全部作品、支线与素材 <span class='minor'>JSON</span>","listbtn")}${btn("restore","从备份追加作品和素材 <span class='minor'>JSON</span>","listbtn")}</div><p class="sub">重导备份会生成独立副本。可用它在便携版和本机写作台之间迁移。</p>`);}
function importBook(){filePick(".txt,.md,.fountain",async file=>{
 const raw=await file.text();if(!raw.trim())throw Error("文件没有正文。");
 form("导入旧稿",input("作品名","title",file.name.replace(/\.[^.]+$/,""),160,true)+`<label>文体<select name="format"><option>小说</option><option ${/\.fountain$/i.test(file.name)?"selected":""}>剧本</option></select></label><p class="sub">标题、段落及剧本场标保留在同一份正文中。</p>`,"导入",f=>{
 const title=f.get("title").trim();if(!title)throw Error("请填写作品名。");const next=C.importManuscript(title,f.get("format"),raw);state.projects.push(next);state.active=next.id;view="desk";finish("正文已导入");});
});}
function restore(){filePick(".json",async file=>{
 const raw=JSON.parse(await file.text()), s=raw.state||raw;
 if(s.version!==1||!Array.isArray(s.assets)||!Array.isArray(s.projects)||!s.projects.length)throw Error("无法识别这份枝墨备份。");
 const aset=new Map();
 for(const a of s.assets){if(typeof a.title!=="string"||!a.title.trim()||typeof a.body!=="string"||typeof a.kind!=="string"||!a.id||aset.has(a.id))throw Error("素材格式有误。");aset.set(a.id,C.id());}
 for(const w of s.projects){
   if(!w.title?.trim()||!["小说","剧本"].includes(w.format)||!Array.isArray(w.cast)||!w.cast.every(x=>typeof x==="string"&&x.trim()&&x.length<=80)||!Array.isArray(w.decisions)||!Array.isArray(w.nodes))throw Error("作品格式有误。");
   const ix=new Map(w.nodes.map(x=>[x.id,x]));
   if(ix.size!==w.nodes.length||!ix.has(w.current)||w.nodes.filter(x=>x.parent===null).length!==1)throw Error("故事树格式有误。");
   const done=new Set();
   for(const x of w.nodes){
     if(!x.title?.trim()||typeof x.text!=="string"||typeof x.intent!=="string"||(x.flowJoin!==undefined && (typeof x.flowJoin!=="string" || /\S/.test(x.flowJoin)))||!Array.isArray(x.muted)||!Array.isArray(x.links)||x.links.some(v=>!aset.has(v))||(x.next!==null&&ix.get(x.next)?.parent!==x.id))throw Error("有场景或引用不完整。");
     let cur=x;const seen=new Set();while(cur&&!done.has(cur.id)){if(seen.has(cur.id)||cur.parent!==null&&!ix.has(cur.parent))throw Error("故事树存在断链或循环。");seen.add(cur.id);cur=ix.get(cur.parent);}for(const k of seen)done.add(k);
     x.links=x.links.map(v=>aset.get(v));delete x.review;
   }
   w.id=C.id();
 }
 for(const a of s.assets)a.id=aset.get(a.id);
 state.assets.push(...s.assets);state.projects.push(...s.projects);state.active=s.projects[0].id;view="desk";finish("已追加 "+s.projects.length+" 部作品");});}
function assets(){
 $("#manuscript").innerHTML=`<div class="panehead"><div class="eyebrow">素材柜</div><div class="row"><h1>创意资产</h1>${btn("newasset",icon("plus",14)+" 新建素材","primary")}</div><p class="sub">所有作品共用。把人物、意象和旧稿挂到需要它们的场景。</p></div><div class="searchbar"><input id="asset-search" aria-label="搜索素材" placeholder="搜索标题、内容或来源" value="${esc(keyword)}"></div><div class="filters">${["全部","人物","意象","旧稿","设定","资料"].map(k=>btn("filter",k,k===filter?"sel":"",attr("v",k))).join("")}</div><div id="asset-list" class="assetsgrid"></div><div class="actions">${btn("import-asset","从文本文件收进素材柜","ghost")}</div>`;
 function list(){const items=state.assets.filter(a=>(filter==="全部"||a.kind===filter)&&[a.title,a.body,a.origin].join(" ").toLowerCase().includes(keyword.toLowerCase()));$("#asset-list").innerHTML=items.map(a=>`<article class="asset"><small>${esc(a.kind)}　/　${esc(a.origin||"个人收藏")}</small><h3>${esc(a.title)}</h3><p class="excerpt">${esc(a.body)}</p><footer>${btn("asset","打开","minilink",attr("id",a.id))}${btn("linkasset",n().links.includes(a.id)?"解除此处引用":"引用到此处","minilink",attr("id",a.id))}</footer></article>`).join("")||'<p class="empty">没有找到素材。</p>';}
 $("#asset-search").oninput=e=>{keyword=e.target.value;list();};list();
}
function assetDetail(id){
 const a=state.assets.find(x=>x.id===id);if(!a)return;
 modal(a.title,`<span class="chip">${esc(a.kind)}</span><p class="sub">${esc(a.origin||"个人素材")} ${esc(a.source||"")}</p><div class="prewrap">${esc(a.body)}</div>${safeURL(a.url)?`<p><a href="${esc(safeURL(a.url))}" target="_blank" rel="noreferrer">查看原始来源 ↗</a></p>`:""}<div class="actions">${btn("editasset","编辑素材","button",attr("id",id))}${btn("linkasset",n().links.includes(id)?"解除此处引用":"引用到当前场景","soft",attr("id",id))}</div>`);
}
function editAsset(a,initial={}){
 const data=a||initial;form(a?"编辑素材":"新建素材",input("标题","title",data.title||"",200,true)+`<label>类别<select name="kind">${["人物","意象","旧稿","设定","资料"].map(k=>`<option ${k===data.kind?"selected":""}>${k}</option>`).join("")}</select></label>`+area("内容","body",data.body||"")+input("来源网址（可选）","url",data.url||"",1500),"保存素材",f=>{
 const title=f.get("title").trim(),url=f.get("url").trim();if(!title)throw Error("请填写素材标题。");if(url&&!safeURL(url))throw Error("来源需要使用 http 或 https 网址。");
 const fields={title,body:f.get("body"),kind:f.get("kind"),url};
 if(a)Object.assign(a,fields);else state.assets.push({id:C.id(),origin:p().title,source:initial.source||"",...fields});finish("素材已保存");});
}
function researchPane(){
 $("#manuscript").innerHTML=`<div class="panehead"><div class="eyebrow">写作资料</div><h1>资料检索</h1><p class="sub">从一个要核实的细节开始。选中的资料会连同网址和检索日期一起收进素材柜。</p></div><form id="search-form" class="searchbar"><input required maxlength="240" id="query" aria-label="检索词" placeholder="例如：磁带引带的用途" value="${esc(research.query)}"><select id="search-provider" aria-label="搜索来源"><option value="wiki">维基百科</option><option value="brave" ${research.provider==="brave"?"selected":""}>Brave 全网</option></select><button class="primary" type="submit">检索</button></form><div id="search-info" class="sub" role="status"></div><div id="results"></div><div class="actions">${btn("manual-source","手工收录网页","ghost")}</div>`;
 const resultPane=()=>{$("#results").innerHTML=research.results.map((r,i)=>`<article class="result"><small>${esc(new URL(safeURL(r.url)).hostname)}</small><h3>${esc(r.title)}</h3><p>${esc(r.body)}</p><footer><a href="${esc(safeURL(r.url))}" target="_blank" rel="noreferrer">阅读原文 ↗</a>${btn("collect",state.assets.some(a=>a.url===r.url)?"已收录":"收进素材柜","minilink",attr("i",i))}</footer></article>`).join("");$("#search-info").textContent=research.done?(research.results.length+" 条检索结果"):"";};
 resultPane();
 $("#search-form").onsubmit=async e=>{
 e.preventDefault();const query=$("#query").value.trim(),provider=$("#search-provider").value;if(!query)return;
 const run=++searchRun;research={query,provider,results:[],done:false};$("#results").innerHTML="";$("#search-info").textContent="正在检索…";
 try{
 let hits;
 if(offline){
   if(provider==="brave")throw Error("Brave 全网检索请从本机写作台打开。也可在浏览器检索后手工收录。");
   const lang=/[\u3400-\u9fff]/.test(query)?"zh":"en",host="https://"+lang+".wikipedia.org";
   const params=new URLSearchParams({action:"query",list:"search",srsearch:query,srlimit:"8",format:"json",origin:"*"});
   const r=await fetch(host+"/w/api.php?"+params,{signal:AbortSignal.timeout(18000)});if(!r.ok)throw Error("百科暂时无法访问。");
   const data=await r.json();hits=data.query.search.map(x=>({title:x.title,body:new DOMParser().parseFromString(x.snippet,"text/html").body.textContent,url:host+"/wiki/"+encodeURIComponent(x.title)}));
 }else hits=(await api("/api/search",{query,provider})).results;
 if(run!==searchRun)return;research.results=hits.filter(r=>safeURL(r.url));research.done=true;if(view==="research")resultPane();
 }catch(err){if(run===searchRun&&view==="research")$("#search-info").innerHTML=esc(err.message)+'　<a target="_blank" rel="noreferrer" href="https://www.bing.com/search?q='+encodeURIComponent(query)+'">在浏览器检索 ↗</a>';}
 };
}
function gatewayNotice(headerNames){
 const origin=esc(location.origin);
 const headers=headerNames
   ? "本次请求的 <code>Access-Control-Allow-Headers</code> 应包含 <code>"+esc(headerNames.join(", "))+"</code>。"
   : "在 <code>Access-Control-Allow-Headers</code> 中列出允许的请求头。One API 和 OpenAI 兼容接口需要 <code>Authorization, Content-Type</code>。Anthropic 需要 <code>Content-Type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access</code>。使用额外请求头时，也要放行对应的头名。";
 return `<section aria-label="网页版模型连接条件"><p><strong>网页版直连需要网关允许跨域。</strong> 请先确认网关允许来源 <code>${origin}</code>。即使 curl 能用，浏览器也需要这项许可。网关未放行时，可以<a href="https://github.com/zhongkai/zhimo#打开就能试" target="_blank" rel="noreferrer">使用本机版</a>。</p>
 <details${headerNames?" open":""}><summary>给网关管理员的 CORS 配置</summary><p class="sub">让网关直接响应无需 Key 的 <code>OPTIONS</code> 预检，并返回 <code>Access-Control-Allow-Methods: POST</code>。${headers} 预检和实际请求的响应（含错误响应）都应返回 <code>Access-Control-Allow-Origin: ${origin}</code>。这些是网关的响应设置，页面中的「额外请求头」只用于发给模型的请求。</p></details></section>`;
}
function settings(pendingTask=""){
 const taskLabel={explore:"续写",review:"细读",compare:"对读"}[pendingTask];
 if(offline && !webDirect){modal("模型设置",`<p class="prewrap">当前是便携版，稿件保存在这个浏览器。模型调用和 Brave 全网搜索由本机服务转发。</p><p class="sub"><a href="https://github.com/zhongkai/zhimo" target="_blank" rel="noreferrer">下载完整项目</a>，解压后双击「打开枝墨.command」，或运行 <code>python3 server.py --open</code>。第一次打开后可在这里选择 One API 或 BYOK，填写地址、模型 ID 和自己的 Key。</p><div class="actions">${btn("backup","备份便携版手稿")}${btn("close","知道了","primary")}</div>`);return;}
 if(webDirect && webSession.locked()){
   modal("解锁此浏览器的模型配置",`<form id="unlock-form" class="form">${gatewayNotice()}<label>本机解锁口令<input type="password" name="pass" autocomplete="off" required></label>
   <p class="sub">此浏览器已记住加密配置。解锁后可以继续使用原来的模型。</p><div class="feedback" role="status"></div>
   <div class="actions">${btn("forget","清除已保存的模型配置","ghost")}<button class="primary" type="submit">${taskLabel?"解锁并"+taskLabel:"解锁设置"}</button></div></form>`);
   const form=$("#unlock-form"),version=dialogVersion;
   form.onsubmit=async e=>{
     e.preventDefault();const submit=form.querySelector("[type=submit]");submit.disabled=true;
     try{cfg=await webSession.unlock(form.elements.pass.value);form.elements.pass.value="";
       if(!D.open||dialogVersion!==version)return;
       if(taskLabel)await askModel(pendingTask);else settings();
     }catch(err){feedback(err.message);}finally{submit.disabled=false;}
   };return;
 }
 modal(webDirect?"连接自己的模型":"模型与检索设置",`<form id="provider-form" class="form">${webDirect?gatewayNotice():""}<label>请求方式<select id="mode"><option value="oneapi">One API 网关</option><option value="compatible">BYOK · OpenAI 兼容接口</option><option value="anthropic">BYOK · Anthropic Messages</option></select></label>
 <label>服务地址（API 根地址或完整接口地址）<input id="base" autocomplete="off" value="${esc(cfg.base)}" placeholder="https://你的网关/v1"></label>
 <label id="catalog-wrap">网关模型<select id="catalog">${models.map(m=>`<option value="${esc(m)}">${esc(m)}</option>`).join("")}<option value="">自定义 / 部署别名</option></select></label>
 <label>实际请求的模型 ID<input id="model-id" required value="${esc(cfg.model)}" maxlength="200"></label>
 <label>模型 Key<input id="model-key" type="password" autocomplete="new-password" placeholder="${cfg.hasKey?"此地址已配置，留空沿用":"输入自己的 Key"}"></label>
 ${webDirect?`<p class="sub">点击 AI 操作时，浏览器把 Key、当前故事路径和引用素材直接发给上方模型服务；对读时还会发送待比较的支线。GitHub 仅托管页面。默认仅本标签页使用，刷新即清除。拥有此站点访问权限的扩展或同源脚本可能读取使用中的 Key。</p>
 <label class="autocheck"><input id="remember-model" type="checkbox" ${cfg.remembered?"checked":""}> 记住在此浏览器（加密保存）</label>
 <label id="pass-wrap" style="display:none">本机解锁口令<input id="vault-pass" type="password" autocomplete="new-password" minlength="8" placeholder="至少 8 位"><small>模型配置加密保存在本浏览器，下次打开时用此口令解锁。口令不会保存。</small></label>`:""}
 <details id="gateway-options"><summary>高级请求参数</summary>
 ${webDirect||cfg.modelTimeout!==undefined?`<label>等待模型响应（秒）<input id="model-timeout" type="number" min="10" max="300" step="1" required></label>
 <label id="json-mode-wrap">JSON 输出方式<select id="json-mode"><option value="auto">自动适配</option><option value="prompt">仅用提示词</option></select><small>自动模式先请求 JSON 输出。网关明确拒绝该格式时，枝墨用提示词再请求一次。额外请求体中的 response_format 优先。</small></label>`:`<p class="sub">当前本机进程仍使用旧版参数。下次重启后可设置等待时间和 JSON 输出方式。</p>`}
 <label>额外请求头（JSON）<textarea id="extra-headers" spellcheck="false" autocomplete="off"></textarea><small id="headers-hint"></small></label>
 <label>额外请求体（JSON）<textarea id="extra-body" spellcheck="false" placeholder='{"temperature": 0.7}'></textarea><small>按顶层字段合并，保留嵌套 JSON。通常可留空。thinking 等参数按当前模型文档填写，枝墨会原样发送。</small></label></details>
 ${webDirect?"":`<label>Brave Search Key（全网检索，可选）<input id="brave-key" type="password" autocomplete="new-password" placeholder="${cfg.hasBrave?"已配置，留空沿用":"维基百科无需 Key"}"></label><p class="sub">Key 只保留在本机服务进程内。${taskLabel?"将向所选模型发送当前故事路径和引用素材。":"模型 Key 绑定请求方式和地址。"}</p>`}<div class="feedback" role="status"></div><div class="actions">${btn("forget",webDirect?"清除浏览器模型配置":"清除当前凭据","ghost")}<button class="primary" type="submit">${taskLabel?"保存并"+taskLabel:"保存设置"}</button></div></form>`);
 if(webDirect){
   $("#remember-model").onchange=e=>{
     const needsPass=e.target.checked&&!cfg.remembered;
     $("#pass-wrap").style.display=needsPass?"":"none";$("#vault-pass").required=needsPass;
     if(!needsPass)$("#vault-pass").value="";
   };
 }
 const mode=$("#mode"),catalog=$("#catalog"),model=$("#model-id"),base=$("#base");
 mode.value=cfg.mode;catalog.value=models.includes(cfg.model)?cfg.model:"";
 let lastAddress,lastProfile;
 function sync(){
   $("#catalog-wrap").style.display=mode.value==="oneapi"?"":"none";
   const address=JSON.stringify([mode.value,base.value.trim()]),profile=JSON.stringify([address,model.value.trim()]);
   const same=mode.value===cfg.mode&&base.value.trim()===cfg.base;
   if(address!==lastAddress){
     $("#model-key").value="";$("#extra-headers").value="";
     $("#model-key").placeholder=same&&cfg.hasKey?"此地址已配置，留空沿用":"输入该服务的 Key";
     $("#extra-headers").placeholder=same&&cfg.hasExtraHeaders?"已配置，留空沿用":'{"X-Client-Context": {"source": "desk"}}';
     $("#headers-hint").textContent=webDirect?"对象会转成单行 JSON，随 Key 一起保存或清除。留空沿用此地址的设置，填 {} 清除。":"对象会转成单行 JSON。请求头只保存在本机进程，留空沿用此地址的设置，填 {} 清除。";
     lastAddress=address;
   }
   if(profile!==lastProfile){
     const current=same&&model.value.trim()===cfg.model;
     const fields=current?cfg.extraBody:null;
     if($("#model-timeout")){
       $("#model-timeout").value=current?(cfg.modelTimeout??120):120;
       $("#json-mode").value=current?(cfg.jsonMode??"auto"):"auto";
       $("#json-mode-wrap").style.display=mode.value==="anthropic"?"none":"";
     }
     $("#extra-body").value=fields&&Object.keys(fields).length?JSON.stringify(fields,null,2):"";
     lastProfile=profile;
   }
 }
 sync();mode.onchange=()=>{const same=mode.value===cfg.mode;base.value=same?cfg.base:mode.value==="anthropic"?"https://api.anthropic.com/v1":mode.value==="compatible"?"https://api.openai.com/v1":"";model.value=same?cfg.model:mode.value==="oneapi"?models[0]:"";catalog.value=models.includes(model.value)?model.value:"";sync();};
 catalog.onchange=()=>{model.value=catalog.value;sync();model.focus();};model.oninput=()=>{catalog.value=models.includes(model.value)?model.value:"";sync();};
 base.oninput=sync;
 function jsonField(selector,label){
   const field=$(selector);
   try{
     const obj=JSON.parse(field.value.trim()||"{}");if(obj&&typeof obj==="object"&&!Array.isArray(obj))return obj;
   }catch{}
   $("#gateway-options").open=true;field.focus();throw Error(label+"须为有效的 JSON 对象。");
 }
 $("#provider-form").onsubmit=async e=>{e.preventDefault();const body={mode:mode.value,base:base.value.trim(),model:model.value.trim()};if($("#model-key").value)body.key=$("#model-key").value;if($("#brave-key")?.value)body.brave=$("#brave-key").value;
 const formVersion=dialogVersion;
 const submit=e.target.querySelector('[type="submit"]');submit.disabled=true;
 try{
   if($("#model-timeout")){
     body.modelTimeout=Number($("#model-timeout").value);
     body.jsonMode=$("#json-mode").value;
   }
   if($("#extra-headers").value.trim())body.extraHeaders=jsonField("#extra-headers","额外请求头");
   body.extraBody=jsonField("#extra-body","额外请求体");
   cfg=webDirect?await webSession.save(body,$("#remember-model").checked,$("#vault-pass").value):await api("/api/settings",body);
   if(webDirect){for(const field of e.target.querySelectorAll('input[type=password],#extra-headers'))field.value="";}
   if(!D.open||dialogVersion!==formVersion)return;
   if(taskLabel){
     if(!cfg.hasKey){feedback("请填写这个模型服务的 Key，再开始"+taskLabel+"。");return;}
     await askModel(pendingTask);
   }else{D.close();scheduleRead();toast("设置已保存");}
 }catch(err){feedback(err.message);}finally{submit.disabled=false;}};
}
function openDraft(id){go(id);jumpTo(id,n().text.length);}
function commitFork(w,s,pos){
 const visible=w===p() && page?.route.includes(s);
 const active=visible?{id:w.current,offset:cursorOffset(),leaf:page.route.at(-1).id}:null;
 const tail=C.splitAt(w,s,pos);
 if(tail){
   if(w.readingLeaf===s.id)w.readingLeaf=tail.id;
   if(visible){
     w.readingLeaf=active.leaf===s.id?tail.id:active.leaf;
     const after=active.id===s.id && active.offset>pos;
     w.current=after?tail.id:active.id;
     caret={scene:w.current,pos:after?active.offset-Math.max(0,pos):active.id===s.id?Math.min(active.offset,s.text.length):active.offset};
     cleanupPage();center();
   }
   changed();
 }
 return tail;
}
function newScene(){
 const w=p(),s=n(),pos=cursorOffset();commitFork(w,s,pos);
 const child=C.scene("自由试写",s.id);child.flowJoin="";child.inline=true;
 w.nodes.push(child);changed();openDraft(child.id);
}
function currentFingerprint(){return C.fingerprint(p(),n(),state.assets,cursorOffset());}
function comparisonBasis(w,s){return C.fingerprint(w,s,state.assets)+C.digest(JSON.stringify(w.nodes.filter(x=>x.parent===s.id).map(x=>[x.id,x.text,x.title,x.intent])));}
function sceneOptions(fresh=[]){
 const kids=cursorOffset()===n().text.length?p().nodes.filter(x=>x.parent===n().id):[];
 const basis=comparisonBasis(p(),n());
 options=kids.length?kids.map(x=>({id:x.id,move:x.intent||"作者自定走向。",near:"待对读",later:"待对读",setup:"待对读",tradeoff:"待对读",...(x.plan||{}),...(x.comparison?.basis===basis?x.comparison.row:{}),title:x.title,draft:x.text})):C.suggestions(p(),prefixScene());
 if(fresh.length)options.sort((a,b)=>Number(fresh.includes(b.id))-Number(fresh.includes(a.id)));
 optionOrigin=kids.length?(kids.every(x=>x.comparison?.basis===basis)?"模型对读 · "+kids[0].comparison.model:"已保存分支"):"离线写作练习";showOptions(fresh);
}
function showOptions(fresh){
 const rows=[["move","人物选择"],["near","眼下会怎样"],["later","再往后会怎样"],["setup","需要的铺垫"],["tradeoff","节奏与人物的取舍"]];
 const s=n();
 const cards=options.map((o,i)=>`<article class="option">
   <span class="chip ${i%2?"tan":""}">${fresh.includes(o.id)?"本次 AI 续写":"走向 "+(i+1)}${s.next && o.id===s.next?" · 主线":""}</span>
   <h3>${esc(o.title)}</h3><p class="draft-excerpt">${esc(o.draft||"这份试写还没有正文。")}</p>
   <div class="row draft-choices">${btn("try","打开试写","primary",attr("i",i))}${btn("choose","选入主线","button",attr("i",i))}</div>
   <details class="draft-details"><summary>比较情节与人物</summary><dl>${rows.map(([k,t])=>`<dt>${t}</dt><dd>${esc(o[k])}</dd>`).join("")}</dl></details>
 </article>`).join("");
 modal("比较故事走向",`<p class="flowhint">从当前光标继续 · ${esc(optionOrigin)}</p><div class="options">${cards}</div><div class="feedback" role="status"></div>
   <div class="actions">${btn("blank-draft","自己接写","ghost")}${btn("ai-explore",icon("spark",14)+" AI 续写")}${(!offline||webDirect)&&options.length>=2&&options.every(o=>o.id)?btn("ai-compare","模型对读支线"):""}</div>`,true);
}
function retainOptions(){
 if(options.some(o=>!o.id))commitFork(p(),n(),cursorOffset());
 for(const o of options){
 if(o.id)continue;const s=C.scene(o.title,n().id,o.draft);s.flowJoin="";s.inline=true;s.intent=o.move;s.plan=Object.fromEntries(["title","move","near","later","setup","tradeoff","draft"].map(k=>[k,o[k]]));p().nodes.push(s);o.id=s.id;
 }changed();
}
function choose(target,getTarget){
 form("作者抉择",'<p class="flowhint">选择「'+esc(target)+'」后，从起点通向它的路径会进入主线。其他分支仍可打开和改写。</p>'+area("我为什么选择这条路（可选）","reason"),"确认选入主线",f=>{const id=getTarget();C.adopt(p(),id,f.get("reason"));cleanupPage();go(id);toast("主线已更新，选择已记入抉择记录");});
}
function reviewPanel(){
 const review=n().review;if(!review||review.key!==currentFingerprint())return askModel("review");
 modal("模型细读",`<p class="flowhint">${esc(review.model)} · 已细读至光标处</p>${review.notes.map((x,i)=>`<div class="fullnote"><span class="chip">${esc(x.type)}</span><blockquote class="sourcetext">${esc(x.quote)}</blockquote><p>${esc(x.reading)}</p><p class="sub">${esc(x.question)}</p>${btn("review-quote","定位到手稿 "+icon("arrow",12),"minilink",attr("i",i))}</div>`).join("")}<div class="actions">${btn("refresh-review","重新细读")}</div>`);
}
async function askModel(task,background=false){
 if(offline&&!webDirect && task==="explore"){
   modal("AI 续写",'<p>在网页版或本机版连接模型后，可以从光标处续写。此处仍可直接试写分支。</p><div class="actions">'+btn("explore","试写分支","primary")+'</div>');return;
 }
 if((offline&&!webDirect)||!cfg.hasKey){if(!background)settings(task);return;}
 if(busyRead){if(!background)feedback("正在等待模型响应。");return;}
 const w=p(),s=n();let pos=cursorOffset(),legacySplit=null,rollback=null;
 const partial=pos<s.text.length;
 if(partial && !webDirect && !cfg.cursorRead){
   if(task==="review"){if(!background)modal("从光标细读","<p>当前本机进程仍在使用旧版细读接口。重启本机服务后，就能单独细读到光标处。页边笔记已实时更新。</p>");return;}
   if(task==="explore"){
     const original={text:s.text,next:s.next,join:s.flowJoin,leaf:w.readingLeaf,offset:pos};
     legacySplit=commitFork(w,s,pos);pos=s.text.length;
     const saved=JSON.stringify(w.nodes);
     rollback=()=>{
       if(JSON.stringify(w.nodes)!==saved)return;
       for(const child of w.nodes)if(child.parent===legacySplit.id)child.parent=s.id;
       w.nodes.splice(w.nodes.indexOf(legacySplit),1);s.text=original.text;s.next=original.next;
       if(original.join===undefined)delete s.flowJoin;else s.flowJoin=original.join;
       if(w.readingLeaf===legacySplit.id)w.readingLeaf=original.leaf||s.id;
       if(w.current===legacySplit.id)w.current=s.id;
       if(w===p()){cleanupPage();caret={scene:s.id,pos:original.offset};render();}
       changed();
     };
   }
 }
 const guard=C.fingerprint(w,s,state.assets),readKey=C.fingerprint(w,s,state.assets,pos),childKey=comparisonBasis(w,s);
 const route=C.path(w,s.id);route[route.length-1]=prefixScene(s,pos);
 let trigger=null;
 if(task==="explore"){
   const recent=readParagraphs(2),last=route.at(-1);
   trigger=C.observations(w,last,recent.map(row=>C.inspect(row,w.cast)))[0];
   if(legacySplit && last.text.length){
     trigger={quote:last.text.slice(-48),title:"请从引文最后一个字接下去，按当前节奏续写半句或几段。"};
   }
 }
 busyRead={};
 if(!background)modal(task==="review"?"细读到光标处":"从光标处推演",'<p class="sub" role="status">正在阅读光标之前的正文及引用素材…</p>');
 const modalAt=dialogVersion;
 try{
   await flush();
   if(C.fingerprint(w,s,state.assets)!==guard)throw Error("手稿已经变化，请重新发起。");
   const result=webDirect?await webSession.read(task,BrowserModel.context(route,w,state.assets,task,trigger),window.ZHIMO_BUNDLE.prompts):
     await api("/api/read",{task,project:w.id,scene:s.id,revision,...(task!=="compare"&&cfg.cursorRead?{until:[...route.at(-1).text].length}:{}),...(trigger?{trigger:{quote:trigger.quote,question:trigger.title}}:{})});
   const same=w===p()&&s===n()&&cursorOffset()===pos,show=!background&&same&&D.open&&dialogVersion===modalAt;
   if(C.fingerprint(w,s,state.assets)!==guard || task==="compare" && comparisonBasis(w,s)!==childKey){if(show)D.close();toast("手稿已经变化，请重新评读");return;}
   if(task==="review"){s.review={...result,key:readKey};changed();if(show)reviewPanel();else if(!background)toast("细读完成");}
   else if(task==="compare"){for(const row of result.assessments){const child=w.nodes.find(x=>x.id===row.id);if(child)child.comparison={basis:childKey,row,model:result.model};}changed();if(show)sceneOptions();else toast("支线对读已保存");}
   else {
     if(!legacySplit)commitFork(w,s,pos);
     const fresh=result.options.map(o=>{const child=C.scene(o.title,s.id,o.draft);child.inline=true;child.flowJoin="";child.plan=o;child.intent=o.move;return child;});
     w.nodes.push(...fresh);changed();
     if(show){w.current=s.id;caret={scene:s.id,pos:s.text.length,absolute:page.spans[page.route.indexOf(s)].body+s.text.length};sceneOptions(fresh.map(child=>child.id));}
     else toast("两份试写已保存在原来的分岔处");
   }
   side();reader();
 }catch(e){if(rollback)rollback();if(!background&&D.open&&dialogVersion===modalAt)modal("请求未完成",'<p class="feedback">'+esc(e.message)+'</p>'+(webDirect&&e.preflightHeaders?gatewayNotice(e.preflightHeaders):"")+'<div class="actions">'+btn("settings","检查模型设置")+btn("close","回到手稿","primary")+"</div>");else toast(e.message);}
 finally{busyRead=null;}
}
function point(id){
 const row=readParagraphs(16).find(r=>r.id===Number(id));if(!row)return;
 const report=C.inspect(row,p().cast),arc=chart==="arc"&&semanticArc(),mark=arcPoint(arc,row);
 const quotes=mark?[mark.quote]:chart==="density"?report.turns:(report.arcs[character]?.marks.map(m=>m.quote)||[]);
 modal(row.title,quotes.map(q=>'<blockquote class="sourcetext">'+esc(q)+'</blockquote>').join("")+
   (mark?'<p>'+esc(mark.reading)+'</p>':"")+'<div class="actions">'+btn("paragraph","定位这段","primary",attr("id",id))+'</div>');
}
function openNote(i){const x=visibleNotes[i];if(!x)return;modal(x.title,'<blockquote class="sourcetext">'+esc(x.quote)+'</blockquote><p class="sub">'+esc(x.body)+'</p><div class="intentbox"><small>写作意图</small><p>'+esc(n().intent||"未填写")+'</p></div><div class="actions">'+btn("mute","此处有意如此","ghost",attr("i",i))+btn("locate","定位原文","primary",attr("i",i))+'</div>');}
async function action(el){
 const a=el.dataset.act,id=el.dataset.id,i=Number(el.dataset.i);
 if(el.closest(".cmd-row") && D.open)D.close();
 if(["desk","assets","research"].includes(a)){view=a;$("#workspace").classList.remove("peek");if(D.open)D.close();render();return;}
 switch(a){
 case "close":D.close();break;
 case "commands":palette();break;
 case "tree":outline();break;
 case "analysis":showAnalysis();break;
 case "margin-note":if(marginNote){visibleNotes=[marginNote];openNote(0);}break;
 case "evidence":if(refs[i])jumpEvidence(refs[i]);break;
 case "toggle-context":toggleMargin();break;
 case "md-help":modal("在稿纸上写 Markdown",'<div class="md-guide"><p><code># 标题</code> 到 <code>###### 标题</code> 可直接写进正文。</p><p><code>**粗体**</code>、<code>*斜体*</code>、<code>&gt; 引用</code>、有序或无序列表都直接写进正文。将光标移回一行即可看见排版符号。</p><p><code>- [ ] 查明船期</code> 会记入页边。勾成 <code>- [x] 查明船期</code>，或在后文写下同名的完成项，就会从待回收中移除。</p><p>⌘ / Ctrl + B 加粗，⌘ / Ctrl + I 斜体，⌘ / Ctrl + K 查找命令和书签，⌘ / Ctrl + Enter 从光标另写一版。整条路径可连续选择、编辑和撤销。</p></div>');break;
 case "node":go(id);break;
 case "works":works();break;
 case "openwork":state.active=id;view="desk";finish();break;
 case "newwork":editWork(true);break;
 case "workinfo":editWork(false);break;
 case "intent":form("写作意图",area("写到结尾时，你希望什么发生变化？","intent",n().intent),"保存",f=>{n().intent=f.get("intent");finish();});break;
 case "files":files();break;
 case "backup":download("枝墨-全稿-"+stamp()+".json",JSON.stringify(state,null,2),"application/json");break;
 case "restore":restore();break;
 case "import-text":importBook();break;
 case "export":download(p().title.replace(/[\\/:*?"<>|]/g,"_")+(p().format==="剧本"?".fountain":".md"),C.exportText(p()),"text/plain;charset=utf-8");break;
 case "chart-density":chart="density";showAnalysis();break;
 case "chart-arc":chart="arc";showAnalysis();break;
 case "point":point(id);break;
 case "paragraph":{const row=readParagraphs(16).find(r=>r.id===Number(id));if(row)jumpEvidence({absolute:true,...row});break;}
 case "method":modal("怎样读这两条曲线",'<p class="sub">沿当前分支读到光标，显示最近 16 个自然段。点击数据点可以查看命中的原文。</p><h3>情节密度</h3><p class="sub">每百字词出现显式转折或决定的句数。同一句多次命中只计一次。一个汉字或一个英文词各计一个单位。安静的动作也可能改变一切，本地词表会漏掉这类变化。</p><h3>人物弧光</h3><p class="sub">本地曲线观察行动主动性。在包含姓名的分句里查找决定、拒绝或退让等措辞，取主动（+1）和退让（−1）的均值。没有证据就断线。完成模型细读后，有证据的人物会切换为专属的信念或关系轴，−2 到 +2 表示该轴上的相对位置。点击点可读原文和解释。</p>');break;
 case "note":openNote(i);break;
 case "mute":{const x=visibleNotes[i];if(x)n().muted.push(x.key+"|"+x.quote);finish("已保留你的写法");break;}
 case "locate":{const x=visibleNotes[i];if(x?.ref)jumpEvidence(x.ref);else if(x)focusQuote(n().id,x.quote);break;}
 case "history":modal("抉择记录",p().decisions.length?p().decisions.slice().reverse().map(d=>{const s=p().nodes.find(x=>x.id===d.to);return '<div class="decision"><small class="minor">'+esc(new Date(d.at).toLocaleString("zh-CN"))+'</small><h3>'+esc(s?.title||"场景")+'</h3><p>'+esc(d.reason||"作者选入主线。")+'</p>'+btn("node","查看这一枝","minilink",attr("id",d.to))+'</div>';}).join(""):'<p class="empty">还没有择定过分支。比较两条走向并选入主线后，你的选择和理由会留在这里。</p>');break;
 case "newscene":newScene();break;
 case "blank-draft":newScene(true);break;
 case "compare-parent":go(id);sceneOptions();break;
 case "explore":sceneOptions();break;
 case "try":retainOptions();openDraft(options[i].id);break;
 case "choose":{const o=options[i];choose(o.title,()=>{retainOptions();return o.id;});break;}
 case "choose-active":choose(n().title,()=>n().id);break;
 case "choose-scene":{const scene=p().nodes.find(x=>x.id===id);if(scene)choose(scene.title,()=>id);break;}
 case "ai-explore":await askModel("explore");break;
 case "ai-compare":await askModel("compare");break;
 case "review":await reviewPanel();break;
 case "refresh-review":await askModel("review");break;
 case "review-quote":{const x=n().review.notes[i];focusQuote(x.scene,x.quote);break;}
 case "filter":filter=el.dataset.v;assets();break;
 case "asset":assetDetail(id);break;
 case "newasset":editAsset(null);break;
 case "clip":{const ed=page?.editor, sel=ed?.state.selection.main;const excerpt=(sel?ed.state.doc.sliceString(sel.from,sel.to).trim():"")||n().text.trim();if(!excerpt){toast("先写下或选中一段文字");break;}editAsset(null,{title:n().title,body:excerpt,kind:"旧稿",source:"摘自「"+n().title+"」"});break;}
 case "editasset":editAsset(state.assets.find(x=>x.id===id));break;
 case "import-asset":filePick(".txt,.md,.fountain",async f=>editAsset(null,{title:f.name.replace(/\.[^.]+$/,""),body:await f.text(),kind:"旧稿"}));break;
 case "linkasset":{const s=n();if(s.links.includes(id))s.links=s.links.filter(x=>x!==id);else s.links.push(id);changed();if(D.open)assetDetail(id);if(view==="assets")assets();reader();toast(s.links.includes(id)?"已引用到「"+s.title+"」":"已解除此处引用");break;}
 case "collect":{const r=research.results[i];if(state.assets.some(a=>a.url===r.url)){toast("这条来源已经收录");break;}state.assets.push({...r,id:C.id(),kind:"资料",source:new Date().toLocaleDateString("zh-CN"),origin:research.provider==="brave"?"Brave Search":"维基百科"});changed();researchPane();toast("资料已收录");break;}
 case "manual-source":editAsset(null,{kind:"资料"});break;
 case "settings":settings();break;
 case "forget":{if(webDirect){cfg=webSession.forget();settings();toast("本浏览器的模型配置已清除");break;}cfg=await api("/api/settings",{mode:cfg.mode,base:cfg.base,model:cfg.model,key:"",brave:"",extraHeaders:{}});settings();toast("已清除当前模型地址的凭据、额外请求头和 Brave Key");break;}
 }
}
document.addEventListener("click",e=>{const el=e.target.closest("[data-act]");if(!el||!state)return;e.preventDefault();action(el).catch(err=>feedback(err.message));});
document.addEventListener("keydown",e=>{
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="s"){e.preventDefault();flush().then(()=>toast(saved())).catch(()=>{});}
 if(e.isComposing || e.keyCode===229)return;
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k" && (!D.open || D.classList.contains("palette"))){e.preventDefault();if(D.open)D.close();else palette();}
 if(e.key==="Escape"&&!D.open)$("#workspace").classList.remove("peek");
 if(e.key==="Enter"&&e.target.matches("g[data-act]"))action(e.target);
});
D.addEventListener("close",()=>{
 if(webDirect && !D.open && D.querySelector("#provider-form, #unlock-form"))$("#dialog-body").replaceChildren();
});
D.addEventListener("click",e=>{if(e.target===D){const r=D.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)D.close();}});
$("#pick-file").onchange=async e=>{const f=e.target.files[0];if(!f||!fileJob)return;const job=fileJob;fileJob=null;try{if(f.size>20*1024*1024)throw Error("单次导入请小于 20 MiB。");await job(f);}catch(err){feedback(err.message);}};
window.addEventListener("resize",()=>requestAnimationFrame(resizeText));
document.addEventListener("visibilitychange",()=>{if(document.hidden&&dirty)flush().catch(()=>{});});
window.addEventListener("beforeunload",e=>{if(dirty||saveTask){e.preventDefault();e.returnValue="";}});
(async()=>{
 icons();try{
 let snapshot;
 if(offline){snapshot=JSON.parse(localStorage.getItem(storageKey)||"null")||{revision:0,state:window.ZHIMO_BUNDLE.seed};models=window.ZHIMO_BUNDLE.models;cfg={mode:"oneapi",base:"",model:"gpt-6-sol",hasKey:false};}
 else [snapshot,cfg,models]=await Promise.all([api("/api/state"),api("/api/settings"),api("/models.json")]);
 if(webDirect){webSession=BrowserModel.session(localStorage);cfg=webSession.info();
   window.addEventListener("storage",e=>{
     if((e.key===BrowserModel.storageKey || e.key===null) && cfg.remembered){
       cfg=webSession.lock();if(D.open)D.close();toast("浏览器中的模型配置已更新，请重新连接。");
     }
   });
 }
 state=snapshot.state;revision=snapshot.revision;
 try{if(localStorage.getItem("zhimo.margin")==="off")$("#workspace").classList.add("alone");}catch{}
 if(!/Mac|iPhone|iPad/.test(navigator.platform))$("#mod-k").textContent="Ctrl K";
 render();status(saved());
 }catch(err){$("#manuscript").innerHTML='<h2>手稿没有打开</h2><p class="sub">'+esc(err.message)+'</p><p class="sub">本机版请通过启动器打开。便携版需要浏览器允许本地存储。</p>';status("未载入");}
})();
