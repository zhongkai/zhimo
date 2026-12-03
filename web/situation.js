"use strict";
// Every item carries the exact UTF-16 offsets CodeMirror uses for selections.
const StorySituation = (() => {
  const cache = new WeakMap();
  const change = /原来|发现|决定|认出|拒绝|答应|才听出|交给|交出|承认|失去|带走|听出|按下|写在|推开|递给|不再|却|直到|\b(?:decided|refused|discovered|recognized|lost|revealed)\b/i;
  const taskKey = s => s.normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
  function index(scene,names,limit=scene.text.length,initialFence=""){
    const full=limit>=scene.text.length, key=JSON.stringify([names,initialFence]), hit=cache.get(scene);
    if(full && hit && hit.source===scene.text && hit.key===key)return hit.index;
    const source=scene.text.slice(0,limit), people=new Map(), beats=[], questions=[], tasks=[];
    let fence=initialFence, last=null;
    for(const line of source.matchAll(/[^\n]+/g)){
      const raw=line[0], marker=/^\s*(`{3,}|~{3,})/.exec(raw);
      if(marker){if(!fence)fence=marker[1];else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length)fence="";continue;}
      if(fence || /^\s{0,3}#{1,6}\s/.test(raw))continue;
      const base=line.index;
      const link=(start,text)=>({id:scene.id,title:scene.title,from:base+start,to:base+start+text.length,quote:text});
      const task=/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+?)\s*$/.exec(raw);
      if(task){const body=task[2];tasks.push({key:taskKey(body),done:task[1]!==" ",ref:link(raw.lastIndexOf(body),body)});continue;}
      for(const m of raw.matchAll(/[^。！？!?\.]+[。！？!?\.]*/g)){
        const clean=m[0].replace(/^[\s>*_\-]+/,"").trimEnd();
        if(!clean)continue;
        const ref=link(m.index+m[0].indexOf(clean),clean);last=ref;
        for(const name of names)if(clean.includes(name))people.set(name,ref);
        if(change.test(clean))beats.push(ref);
        if(/[？?]/.test(clean))questions.push(ref);
      }
    }
    const output={fence,people,beat:beats.at(-1)||last,question:questions.at(-1),tasks};
    if(full)cache.set(scene,{source:scene.text,key,index:output});
    return output;
  }
  function read(route,names,offset){
    const people=new Map(), events=[], open=new Map();let question=null,fence="";
    for(let i=0;i<route.length;i++){
      const scene=route[i], limit=i===route.length-1?Math.max(0,Math.min(offset??scene.text.length,scene.text.length)):scene.text.length;
      const snapshot=index(scene,names,limit,fence);fence=snapshot.fence;
      for(const [name,ref] of snapshot.people)people.set(name,ref);
      if(snapshot.beat)events.push(snapshot.beat);
      if(snapshot.question)question=snapshot.question;
      for(const item of snapshot.tasks){
        if(item.done)open.delete(item.key);
        else open.set(item.key,item.ref);
      }
    }
    return {people:[...people].map(([name,ref])=>({name,ref})),events,open:[...open.values()],question};
  }
  return {read};
})();
if(typeof module!=="undefined")module.exports=StorySituation;
