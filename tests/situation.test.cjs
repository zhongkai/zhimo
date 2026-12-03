const {test}=require("node:test");
const assert=require("node:assert/strict");
const C=require("../web/core.js");
const S=require("../web/situation.js");
const scene=(id,text)=>({id,title:id,text});
test("a cursor sees inherited facts but cannot see the following paragraph or a sibling",()=>{
 const before=scene("old","林发现车票。"),here=scene("now","林交出车票。\n\n周承认撒谎。");
 const r=S.read([before,here],["林","周"],here.text.indexOf("周"));
 assert.deepEqual(r.people.map(x=>x.name),["林"]);assert.equal(r.events.at(-1).quote,"林交出车票。");
 assert.ok(!JSON.stringify(r).includes("撒谎"));
});
test("same-named Markdown tasks close on this route and reopening stays possible",()=>{
 const base=scene("a","- [ ] 查明船期"),left=scene("b","- [x] 查明船期"),right=scene("c","许伯来了。");
 assert.equal(S.read([base,left],[]).open.length,0);
 assert.equal(S.read([base,right],[]).open[0].quote,"查明船期");
 assert.equal(S.read([base,left,scene("d","- [ ] 查明船期")],[]).open[0].id,"d");
});
test("fenced examples are excluded and edited source offsets remain exact",()=>{
 const node=scene("s","😀 天亮。\n```md\n- [ ] 例子\n林决定回家。\n```\n\n> 林决定留在港口。");
 const read=()=>S.read([node],["林"]);
 assert.equal(read().open.length,0);
 let ref=read().people[0].ref;assert.equal(node.text.slice(ref.from,ref.to),"林决定留在港口。");
 node.text="许"+node.text.replace("留在港口","把信寄出");ref=read().people[0].ref;
 assert.equal(node.text.slice(ref.from,ref.to),"林决定把信寄出。");
});
test("free Markdown headings and fences survive export and re-import within a scene",()=>{
 const p=C.project("海灯","小说"),n=p.nodes[0];n.text="## 潮汐笔记\n\n- [ ] 查明船期\n\n```md\n# 示例\n```\n\n> 回港。";
 const n2=C.scene("守夜",n.id,"***夜深了***");n.next=n2.id;p.nodes.push(n2);
 const again=C.importText(p.title,"小说",C.exportText(p));
 assert.deepEqual(again.nodes.map(x=>[x.title,x.text]),p.nodes.map(x=>[x.title,x.text]));
 const external=C.importText("港口","小说","# 港口\n\n## 第一场\n\n### 小标题\n\n```\n## 代码\n```\n\n## 第二场\n\n结束");
 assert.equal(external.nodes.length,2);assert.match(external.nodes[0].text,/### 小标题/);
});

test('moving by paragraph preserves fenced blocks and positions evidence inside the manuscript',()=>{
 const source='林推开了门。\n\n```md\n- [ ] 不该出现\n\n周发现证据。\n```\n- [ ] 门钥匙\n周来了。';
 const rows=C.paragraphs(source).map((r,i)=>({...r,id:i,title:String(i)}));
 const reading=S.read(rows,['林','周'],0);
 assert.deepEqual(reading.people.map(p=>p.name),['林']);assert.deepEqual(reading.open.map(t=>t.quote),['门钥匙']);
 const ref=reading.open[0], base=rows[ref.id].from;assert.equal(source.slice(base+ref.from,base+ref.to),ref.quote);
});
