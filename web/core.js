"use strict";
const DeskCore = (() => {
  const id = () => globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
  const count = text => (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+/gu) || []).length;
  const sentenceList = text => (text.match(/[^。！？!?.\n]+[。！？!?.]?/g) || []).map(s => s.trim()).filter(Boolean);
  const event = /却|原来|直到|才知道|才听出|才发现|决定|答应|拒绝|承认|拆开|揭开|认出|发现|失去|交给|烧掉|交出|改口|推开|递给|最后|第一次|\b(?:decided|refused|realized|discovered|confessed|lost|instead)\b/i;
  const advance = /决定|主动|推开|递给|承认|坚持|拒绝|交出|选择|按下|问道|追问|要求|提出|答应|\b(?:chose|decided|insisted|refused|asked)\b/i;
  const withdraw = /不敢|没敢|退回|退让|忍住|回避|低下头|没有回答|不再问|放弃|\b(?:avoided|retreated|withdrew|hesitated)\b/i;
  const uid = n => String(n).padStart(2, "0");
  function scene(title, parent=null, text="") {
    return {id:id(), parent, title, text, intent:"", links:[], muted:[], next:null, plan:null};
  }
  function project(title, format, cast=[]) {
    const first = scene("正文");
    first.inline=true;
    return {id:id(), title, format, cast, current:first.id, nodes:[first], decisions:[]};
  }
  function path(p, target) {
    const byId = new Map(p.nodes.map(n => [n.id,n]));
    const result = [], seen = new Set();
    let n = byId.get(target);
    while (n && !seen.has(n.id)) {
      seen.add(n.id); result.push(n); n = byId.get(n.parent);
    }
    return result.reverse();
  }
  function mainline(p) {
    const byId = new Map(p.nodes.map(n => [n.id,n]));
    const list=[], seen=new Set();
    let n=p.nodes.find(n => n.parent === null);
    while (n && !seen.has(n.id)) {
      list.push(n); seen.add(n.id); n=byId.get(n.next);
    }
    return list;
  }
  function adopt(p, target, reason) {
    const route = path(p,target);
    if (!route.length) throw Error("场景不存在。");
    const previous = mainline(p).map(n => n.id);
    for (let i=1;i<route.length;i++) route[i-1].next=route[i].id;
    p.current=target;
    p.decisions.push({at:new Date().toISOString(),to:target,previous,reason:reason.trim()});
  }
  function inspect(n, cast) {
    const segments=sentenceList(n.text);
    const turns=segments.filter(s => event.test(s));
    const words=count(n.text);
    const density=words ? Math.round(1000*turns.length/words)/10 : null;
    const arcs={};
    for (const name of cast) {
      const marks=[];
      for (const sentence of segments) {
        for (const part of sentence.split(/[，,；;]/)) {
          const offset=part.indexOf(name);
          if (offset<0) continue;
          const tail=part.slice(offset+name.length, offset+name.length+40);
          if (!tail.trim() || cast.some(other => other!==name && tail.includes(other))) continue;
          const sign=withdraw.test(tail) ? -1 : advance.test(tail) ? 1 : 0;
          if (sign) marks.push({sign,quote:sentence});
        }
      }
      arcs[name]={value:marks.length ? marks.reduce((v,m)=>v+m.sign,0)/marks.length : null,marks};
    }
    return {turns,words,density,arcs,segments};
  }
  function observations(p,n,series) {
    const current=series.at(-1), notes=[];
    if (!current.words) return notes;
    const add=(key,title,body,quote)=>notes.push({key,title,body,quote});
    const near=series.slice(-2);
    if (near.length===2 && near.every(s=>s.words>=60 && s.turns.length===0))
      add("still","这两段的变化发生在哪里？","相邻两段都没有命中显式转折词。可以检查关系是否已悄悄改变，也可以保留这段平静。",current.segments.at(-1));
    if (current.words>=70 && n.intent && !advance.test(current.segments.slice(-2).join("")))
      add("cost","选择的代价落在谁身上？","对照此处意图，看看结尾的动作是否已经让一种选择变得更难。",current.segments.at(-1));
    if (current.turns.length>=3 && current.density>=4)
      add("dense","读者有时间消化变化吗？","这一段有多处显式转折。挑最重要的一处，看看它的后果有没有写出来。",current.turns.at(-1));
    const withheld=current.segments.find(s=>/没有回答|沉默|没说|没有开口|攥在手里/.test(s));
    if (withheld) add("subtext","人物把哪句话咽了回去？","读一遍这个动作。读者能从它推断出人物想保护什么吗？",withheld);
    if (!notes.length && current.words>=45 && current.turns.length===0)
      add("quiet","这一段读完后，有什么变了？","此处没有命中显式转折词。可以写下这一段前后的区别，亦可有意留白。",current.segments.at(-1));
    return notes.filter(x=>!n.muted.includes(x.key+"|"+x.quote));
  }
  function suggestions(p,n) {
    const who=p.cast.find(name=>n.text.includes(name)) || p.cast[0] || "主人公";
    const anchor=sentenceList(n.text).at(-1)?.slice(0,55) || n.intent || n.title;
    const script=p.format==="剧本";
    const recent=n.text.slice(-600)+" "+n.intent;
    if(/期限|截止|来不及|明早|最后一班|拆除|拆塔|倒计时/.test(recent)){
      return [
        {title:"赶在期限之前",move:who+"把一个还没核实的判断交出去，争取现在就有人行动。",near:"对方若立刻照办，那个尚未核实的细节就会影响另一个人的生活。",later:"一旦发现判断有误，主人公还要说服一个已经付出代价的人改口。",setup:"交代期限到来后，哪件小事将再也做不了。",tradeoff:"外部行动加快，人物要承担判断出错的风险。",draft:(script?"外景 · 门前 · 晨\n\n":"")+who+"没有等到回音。门刚开了一条缝，那份本来要再核一遍的东西已经从缝里递了进去。",anchor},
        {title:"有意错过期限",move:who+"放弃眼前的机会，先去核实最不愿意面对的一件事。",near:"如果因此错过期限，原来的办法会失效，主人公得亲自向受影响的人解释。",later:"一次看似软弱的拖延，可能换来足以改变证词的细节。",setup:"让读者看见一个具体的人正在等这个决定。",tradeoff:"外部行动暂缓，人物与责任的关系更清楚。",draft:(script?"内景 · 等候室 · 晨\n\n":"")+who+"看着分针越过刻度。直到那扇门在眼前合上，才把口袋里的纸拿出来，翻到背面。",anchor}
      ];
    }
    if(/分手|道歉|和解|原谅|背叛|婚礼|离婚|争吵/.test(recent)){
      return [
        {title:"当面把话说清",move:who+"把一直由旁人转述的话，当面说给当事人听。",near:"如果对方接受这个版本，两人可以暂时联手，但必须面对仍然被蒙在鼓里的人。",later:"下一次当事人独自复述，两个版本之间的差异可能伤害刚恢复的信任。",setup:"先让读者知道哪一个词最可能被误解。",tradeoff:"人物获得主动，原先的暧昧随之减少。",draft:(script?"内景 · 房间 · 夜\n\n":"")+who+"把第三把椅子推回桌底。今天这句话，只想让坐在对面的人听一遍。",anchor},
        {title:"先替对方做一件事",move:who+"暂时搁下解释，接手一件原本属于对方的琐事。",near:"对方若接受帮助，就要在欠人情和继续生气之间做选择。",later:"主人公也许会发现，对方要的恰恰是那个迟到的解释。",setup:"挑一件只有熟悉对方生活的人才知道怎么做的小事。",tradeoff:"关系靠行动推进，误解得到继续生长的时间。",draft:(script?"内景 · 厨房 · 夜\n\n":"")+who+"挽起袖口，去拧那只漏了很久的水龙头。身后的人想说什么，先把抹布递了过来。",anchor}
      ];
    }
    return [
      {title:"让旁人知道",move:who+"从刚才的事情里挑出一个可验证的细节，交给一位见证人。",near:"若证人认得这个细节，下一场就多了一个不能被轻易说服的人。",later:"当证人再把消息告诉第三人，主人公可能失去收回它的机会。",setup:"先交代证人凭什么能认出这个细节。",tradeoff:"调查可以加速，私人关系可能更难挽回。",draft:script ? "内景 · 门口 · 日\n\n"+who+"把门打开。\n\n"+who+"\n你也看一眼。":"\u201c你也看一眼。\u201d"+who+"叫住正要离开的人。那人已经握住门把手，却没有马上转过身。",anchor},
      {title:"让秘密留下",move:who+"暂时隐去一个事实，替在场的人承担后果。",near:"如果对方接受这次包庇，两人就有了一笔不能明说的人情债。",later:"下一次有人来查证时，隐瞒本身可能比那个秘密更难解释。",setup:"写清对方一旦说出实情，会失去什么。",tradeoff:"亲密关系得到篇幅，外部行动需要一个期限。",draft:script ? "内景 · 房间 · 日\n\n"+who+"把椅子拉近。\n\n"+who+"\n这件事，到我这里。":who+"拉过一把椅子坐下，把到了嘴边的话换成了另一句。\u201c今天我陪你等。\u201d",anchor}
    ];
  }
  const chapterTitle=/^第[〇零一二三四五六七八九十百千\d]+[场章回节].*$/;
  function markdownChunks(raw) {
    const lines=raw.replace(/\r\n?/g,"\n").split("\n");
    const first=lines.findIndex(line=>line.trim());
    if(first<0)return [["开场",""]];
    let fence="", level=7;
    const heads=lines.map((line,i)=>{
      const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line);
      if(marker){
        if(!fence)fence=marker[1];
        else if(marker[1][0]===fence[0] && marker[1].length>=fence.length && !line.slice(marker[0].length).trim())fence="";
        return null;
      }
      if(fence)return null;
      const match=/^(#{1,6})\s+(.+?)\s*$/.exec(line);
      if(!match)return chapterTitle.test(line)?{level:0,title:line}:null;
      if(i!==first)level=Math.min(level,match[1].length);
      return {level:match[1].length,title:match[2]};
    });
    const hasWorkTitle=heads[first]?.level===1 && heads.slice(first+1).some(h=>h?.level===2);
    if(!hasWorkTitle && heads[first]?.level)level=Math.min(level,heads[first].level);
    const start=hasWorkTitle?first+1:0;
    const marker=heads.slice(start).find(h=>h?.level===2)?.title.match(/ (<!-- zhimo:scene\d* -->)$/)?.[1];
    const chunks=[];let name=null,body=[];
    function flush(){const text=body.join("\n").replace(/^\n+|\n+$/g,"");if(name!==null||text.trim())chunks.push([name||"开场",text]);body=[];}
    for(let i=start;i<lines.length;i++){
      const head=heads[i];
      const boundary=head && (marker?head.level===2 && head.title.endsWith(" "+marker):head.level===0 || head.level===level);
      if(boundary){flush();name=(marker?head.title.slice(0,-marker.length-1):head.title).slice(0,160);}
      else body.push(lines[i]);
    }
    flush();return chunks.length?chunks:[["开场",""]];
  }
  function fountainChunks(raw) {
    const chunks=[];
    const source=raw.replace(/\r/g,"").split("\n");
    const first=source.findIndex(line=>line.trim());
    if(first>=0 && /^Title:\s*/i.test(source[first])) source.splice(first,1);
    let head=null, lines=[];
    const flush=()=>{const body=lines.join("\n").trim();if(head!==null || body) chunks.push([head||"开场",body]);lines=[];};
    for (const line of source) {
      const novel=/^#{1,3}\s+(.+)|^(第[〇零一二三四五六七八九十百千\d]+[场章回节].*)$/.exec(line);
      const script=/^(?:INT\.?\/EXT\.?|INT\.|EXT\.|I\/E\.|内景|外景|内外景|[内外][.．])/i.test(line);
      if (novel || script) {
        // A Fountain section can be followed immediately by its own slug line.
        if(script && head!==null && !lines.join("").trim()){lines.push(line);continue;}
        flush(); head=(novel?.[1] || novel?.[2] || line).slice(0,160);
        if(script)lines.push(line);
      } else lines.push(line);
    }
    flush();if(!chunks.length)chunks.push(["开场",""]);
    return chunks;
  }
  function importText(title,format,raw) {
    const p=project(title,format),chunks=format==="剧本"?fountainChunks(raw):markdownChunks(raw);
    p.nodes=[];
    for (const [name,body] of chunks) {
      const prev=p.nodes.at(-1), n=scene(name,prev?.id || null,body);
      if(prev) prev.next=n.id;
      p.nodes.push(n);
    }
    p.current=p.nodes[0].id;
    return p;
  }
  // Offsets use UTF-16, matching CodeMirror. Existing manuscripts use a blank line between nodes.
  function manuscript(route) {
    const spans=[],chunks=[];let pos=0;
    for(const n of route){
      const join=spans.length ? n.flowJoin ?? "\n\n" : "";
      spans.push({start:pos,body:pos+join.length});
      chunks.push(join,n.text);pos+=join.length+n.text.length;
    }
    return {text:chunks.join(""),spans};
  }
  function cursorPart(spans,position,preferred=-1){
    if(preferred>=0 && spans[preferred].body===position && position===(spans[preferred+1]?.start??Infinity))return preferred;
    let i=0;
    while(i+1<spans.length && spans[i+1].start<position)i++;
    if(preferred>i && spans[preferred].start===position)return preferred;
    return i;
  }
  function applyManuscript(route,spans,text){
    for(let i=0;i<route.length;i++){
      const n=route[i],{start,body}=spans[i], join=text.slice(start,body);
      if(i && join!==(n.flowJoin??"\n\n")){
        if(!n.inline && join==="\n\n")delete n.flowJoin;
        else n.flowJoin=join;
      }
      n.text=text.slice(body,spans[i+1]?.start??text.length);
    }
  }
  function paragraphs(text){
    const rows=[];let start=0;
    for(const m of text.matchAll(/\n(?:[^\S\n]*\n)*/g)){
      rows.push({from:start,to:m.index,text:text.slice(start,m.index)});start=m.index+m[0].length;
    }
    rows.push({from:start,to:text.length,text:text.slice(start)});
    return rows;
  }
  function splitAt(work,node,offset){
    if(offset>=node.text.length)return null;
    const join=node.parent===null?"":node.flowJoin??"\n\n";
    const cut=Math.max(-join.length,offset);
    const tail=scene("原稿后文",node.id,node.text.slice(Math.max(0,cut)));
    tail.flowJoin=cut<0?join.slice(join.length+cut):"";
    tail.inline=true;tail.next=node.next;
    tail.links=[...node.links];tail.intent=node.intent;
    for(const child of work.nodes)if(child.parent===node.id)child.parent=tail.id;
    if(cut<0)node.flowJoin=join.slice(0,join.length+cut);
    node.text=node.text.slice(0,Math.max(0,cut));node.next=tail.id;
    work.nodes.push(tail);
    return tail;
  }
  function importManuscript(title,format,raw){
    const work=project(title,format),text=raw.replace(/\r\n?/g,"\n");
    const heading=format==="剧本"?"Title: "+title:"# "+title;
    work.nodes[0].text=text.startsWith(heading+"\n\n")?text.slice(heading.length+2):text;
    return work;
  }
  function fingerprint(p,n,assets,until=n.text.length) {
    const route=path(p,n.id), used=new Set(route.flatMap(s=>s.links));
    const input=JSON.stringify([p.title,p.format,p.cast,route.map(s=>[s.id,s.title,s.id===n.id?s.text.slice(0,Math.max(0,until)):s.text,s.intent,s.links]),assets.filter(a=>used.has(a.id))]);
    return digest(input);
  }
  function digest(input){
    let value=2166136261;
    for(let i=0;i<input.length;i++) value=Math.imul(value^input.charCodeAt(i),16777619);
    return input.length+"-"+(value>>>0).toString(16);
  }
  function exportText(p) {
    const source=mainline(p),route=[];
    if(source[0]?.inline && source.every(n=>n.inline))return (p.format==="剧本"?"Title: ":"# ")+p.title+"\n\n"+manuscript(source).text;
    // Recover legacy chapter headings only at intact blank-line boundaries.
    // An inline fork can fall between the two newlines of such a boundary.
    const sections=[];
    for(const n of source){
      const join=sections.length?(n.flowJoin??"\n\n"):"";
      if(n.inline && sections.length)sections.at(-1).text+=join+n.text;
      else sections.push({title:n.title,text:join+n.text});
    }
    for(const section of sections){
      if(!route.length)route.push(section);
      else if(section.text.startsWith("\n\n"))route.push({...section,text:section.text.slice(2)});
      else route.at(-1).text+=section.text;
    }
    if(p.format==="剧本")return "Title: "+p.title+"\n\n"+route.map(n=>"# "+n.title+"\n\n"+n.text).join("\n\n");
    let marker="";
    if(route.some(n=>n.text.split("\n").some(line=>/^#{1,2}\s/.test(line)||chapterTitle.test(line)))){
      let serial=0;do{marker=" <!-- zhimo:scene"+(serial++||"")+" -->";}while(route.some(n=>n.text.includes(marker)||n.title.includes(marker)));
    }
    return "# "+p.title+"\n\n"+route.map(n=>"## "+n.title+marker+"\n\n"+n.text).join("\n\n");

  }
  return {manuscript,cursorPart,applyManuscript,paragraphs,splitAt,importManuscript,id,count,uid,digest,scene,project,path,mainline,adopt,inspect,observations,suggestions,importText,fingerprint,exportText};
})();
if (typeof module!=="undefined") module.exports=DeskCore;
