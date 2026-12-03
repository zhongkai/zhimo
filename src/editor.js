import { EditorState, EditorSelection, Transaction, StateEffect, Facet, StateField } from "@codemirror/state";
import { EditorView, Decoration, ViewPlugin, keymap, placeholder, drawSelection } from "@codemirror/view";
import { history, invertedEffects, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";

const inline = {
  StrongEmphasis: "md-strong", Emphasis: "md-em", InlineCode: "md-code",
  Strikethrough: "md-strike", Link: "md-link", CodeText: "md-code"
};
const punctuation = new Set(["HeaderMark", "EmphasisMark", "QuoteMark", "CodeMark", "LinkMark", "StrikethroughMark"]);
function formatPage(view) {
  const ranges = [], doc = view.state.doc, selection = view.state.selection.main;
  const first = doc.lineAt(selection.from).number, last = doc.lineAt(selection.to).number;
  const blockLines = new Set();
  const addLine = (line, cls) => {
    const key = line.from + "/" + cls;
    if (blockLines.has(key)) return;
    blockLines.add(key);
    ranges.push(Decoration.line({class: cls}).range(line.from));
  };
  for (const {from, to} of view.visibleRanges) {
    syntaxTree(view.state).iterate({from,to,enter(node) {
      const {name,from:start,to:end} = node;
      if (end <= start) return;
      const line = doc.lineAt(start), active = view.hasFocus && line.number >= first && line.number <= last;
      if (/^ATXHeading[1-6]$/.test(name)) addLine(line,"md-heading md-h"+name.slice(-1));
      if (name === "QuoteMark") addLine(line,"md-quote");
      if (name === "ListMark" || name === "TaskMarker") ranges.push(Decoration.mark({class:"md-listmark"}).range(start,end));
      if (inline[name]) ranges.push(Decoration.mark({class:inline[name]}).range(start,end));
      const parent=node.node.parent;
      const address=(name==="URL" || name==="LinkTitle") && parent?.name==="Link" && doc.sliceString(parent.from,parent.from+1)==="[";
      if (punctuation.has(name) || address) {
        if (active) ranges.push(Decoration.mark({class:"md-punct"}).range(start,end));
        else {
          const skipSpace = (name === "HeaderMark" || name === "QuoteMark") && doc.sliceString(end,end+1) === " ";
          ranges.push(Decoration.replace({}).range(start,end+(skipSpace?1:0)));
        }
      }
    }});
  }
  return Decoration.set(ranges,true);
}
const typography = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = formatPage(view); }
  update(v) {
    if (v.docChanged || v.selectionSet || v.viewportChanged || v.focusChanged || syntaxTree(v.startState)!==syntaxTree(v.state)) this.decorations=formatPage(v.view);
  }
},{decorations:v=>v.decorations});
function surround(marker) {
  return view => {
    const {from,to} = view.state.selection.main, doc=view.state.doc;
    const remove = from >= marker.length && doc.sliceString(from-marker.length,from)===marker && doc.sliceString(to,to+marker.length)===marker;
    const word = doc.sliceString(from,to);
    const at = remove?from-marker.length:from+marker.length;
    view.dispatch({changes:{from:remove?from-marker.length:from,to:remove?to+marker.length:to,insert:remove?word:marker+word+marker},
      selection:EditorSelection.range(at,at+word.length),annotations:Transaction.userEvent.of("input.format")});
    return true;
  };
}
const initialSpans=Facet.define(), restoreSpans=StateEffect.define();
const boundaries=StateField.define({
  create:state=>state.facet(initialSpans)[0],
  update(old,tr){
    for(let i=tr.effects.length-1;i>=0;i--)if(tr.effects[i].is(restoreSpans))return tr.effects[i].value;
    if(!tr.docChanged)return old;
    const starts=old.map(({start,body},i)=>i?tr.changes.mapPos(start,body>start?1:-1):0);
    for(let i=1;i<starts.length;i++)starts[i]=Math.max(starts[i-1],starts[i]);
    return old.map(({body},i)=>{
      const start=starts[i],end=starts[i+1]??tr.newDoc.length;
      const mapped=i?Math.min(end,Math.max(start,tr.changes.mapPos(body,-1))):0;
      const leading=tr.newDoc.sliceString(start,mapped).match(/^\s*/)[0].length;
      return {start,body:start+leading};
    });
  }
});
export function mount(host, flow, hooks, previous) {
  // The callbacks look up the mounted view. States kept for undo never capture an obsolete manuscript.
  const extensions = [
    initialSpans.of(flow.spans), boundaries,
    invertedEffects.of(tr=>tr.docChanged?[restoreSpans.of(tr.startState.field(boundaries))]:[]),
    markdown({base:markdownLanguage}), history(), drawSelection(), typography, EditorView.lineWrapping,
    placeholder("从这里写起…"),
    EditorView.contentAttributes.of({role:"textbox","aria-multiline":"true","aria-label":"Markdown 正文",spellcheck:"false"}),
    keymap.of([{key:"Mod-Enter",run:()=>{queueMicrotask(hooks.branch);return true;}},...markdownKeymap, {key:"Mod-b",run:surround("**")},{key:"Mod-i",run:surround("*")},
      ...historyKeymap,...defaultKeymap]),
    EditorView.updateListener.of(u=>{
      if(u.docChanged) hooks.edit(u.state.doc.toString(),u.state.selection.main.head,u.state.field(boundaries));
      else if(u.view.hasFocus && (u.selectionSet || u.focusChanged)) hooks.caret(u.state.selection.main.head);
    })
  ];
  const start = previous && previous.doc.toString()===flow.text && JSON.stringify(previous.field(boundaries))===JSON.stringify(flow.spans)
    ? previous.update({effects:StateEffect.reconfigure.of(extensions)}).state
    : EditorState.create({doc:flow.text,extensions});
  return new EditorView({state:start,parent:host});
}
export function select(view, from, to=from, focus=true) {
  view.dispatch({selection:{anchor:from,head:to},effects:EditorView.scrollIntoView(from,{y:"nearest"})});
  if(focus)view.focus();
}
