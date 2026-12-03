const { test }=require('node:test');
const assert=require('node:assert/strict');
const C=require('../web/core.js');
const seed=()=>structuredClone(require('../web/seed.json'));
test('choosing a branch retains its sibling and excludes it from export',()=>{
 const p=seed().projects[0];C.adopt(p,'s6','先还人情');
 assert.deepEqual(C.mainline(p).map(x=>x.id),['s1','s2','s3','s4','s6']);
 assert.equal(p.nodes.length,6);assert.equal(p.decisions[0].reason,'先还人情');
 assert.ok(!C.exportText(p).includes('把磁带交给渡工'));
 C.adopt(p,'s5','改为公开');
 assert.equal(p.nodes.length,6);assert.equal(p.decisions.length,2);
});
test('deep choice updates every ancestor',()=>{
 const p=seed().projects[0],n=C.scene('三天之后','s6');p.nodes.push(n);C.adopt(p,n.id,'检验代价');
 assert.deepEqual(C.mainline(p).slice(-2).map(x=>x.id),['s6',n.id]);
});
test('arcs only use attributed evidence; omitted characters have gaps',()=>{
 const r=C.inspect({text:'沈遥决定举手。许伯没有回答。她决定出门。'},['沈遥','许伯','老王']);
 assert.equal(r.arcs['沈遥'].value,1);assert.equal(r.arcs['许伯'].value,-1);assert.equal(r.arcs['老王'].value,null);
 assert.equal(r.turns.length,2);assert.ok(r.arcs['沈遥'].marks[0].quote.includes('沈遥'));
});
test('muting an observation is scoped to its original wording',()=>{
 const p=seed().projects[0],n=p.nodes[3],r=C.path(p,n.id).map(x=>C.inspect(x,p.cast));
 const notes=C.observations(p,n,r),a=notes[0];assert.ok(a&&n.text.includes(a.quote));
 n.muted.push(a.key+'|'+a.quote);assert.ok(!C.observations(p,n,r).some(x=>x.key===a.key));
});
test('review validity follows the same branch and linked assets',()=>{
 const {projects:[p],assets}=seed(),n=p.nodes[3],key=C.fingerprint(p,n,assets);
 p.nodes[5].text+='旁枝改动';assert.equal(C.fingerprint(p,n,assets),key);
 assets[0].body+='新增背景';assert.notEqual(C.fingerprint(p,n,assets),key);
});
test('Markdown and Fountain imports maintain scene order and body',()=>{
 const p=C.importText('潮线','小说','# 潮线\n\n## 甲\n甲的正文。\n\n## 乙\n乙的正文。');
 assert.deepEqual(p.nodes.map(n=>n.title),['甲','乙']);assert.equal(C.mainline(p).length,2);
 const f=C.importText('旧船','剧本','Title: 旧船\n\nINT. CABIN - DAY\n\nA cup falls.\n\nEXT. DOCK - NIGHT\n\nA bell rings.');
 assert.equal(f.nodes.length,2);assert.match(C.exportText(f),/EXT. DOCK - NIGHT/);
 const again=C.importText('旧船','剧本',C.exportText(f));assert.deepEqual(again.nodes.map(n=>n.text),f.nodes.map(n=>n.text));
});
test('offline proposals preserve text and give alternative consequences',()=>{
 const p=seed().projects[0],before=JSON.stringify(p),opts=C.suggestions(p,p.nodes[3]);
 assert.equal(opts.length,2);assert.notEqual(opts[0].later,opts[1].later);assert.equal(JSON.stringify(p),before);
});
