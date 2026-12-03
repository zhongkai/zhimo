import { EditorState, EditorSelection, Transaction, StateEffect } from "@codemirror/state";
import { EditorView, Decoration, ViewPlugin, keymap, placeholder, drawSelection } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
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
export function mount(host, scene, hooks, previous) {
  // The callbacks look up the mounted view. States kept for undo never capture an obsolete manuscript.
  const extensions = [
    markdown({base:markdownLanguage}), history(), drawSelection(), typography, EditorView.lineWrapping,
    placeholder("从这里写起…"),
    EditorView.contentAttributes.of({role:"textbox","aria-multiline":"true","aria-label":"Markdown 正文",spellcheck:"false"}),
    keymap.of([{key:"Mod-Enter",run:()=>{queueMicrotask(hooks.branch);return true;}},...markdownKeymap, {key:"Mod-b",run:surround("**")},{key:"Mod-i",run:surround("*")},
      {key:"ArrowUp",run:v=>v.state.selection.main.empty && v.state.selection.main.head===0 && hooks.step(-1)},
      {key:"ArrowDown",run:v=>v.state.selection.main.empty && v.state.selection.main.head===v.state.doc.length && hooks.step(1)},
      ...historyKeymap,...defaultKeymap]),
    EditorView.updateListener.of(u=>{
      if(u.docChanged) hooks.edit(u.state.doc.toString(),u.state.selection.main.head);
      else if(u.view.hasFocus && (u.selectionSet || u.focusChanged)) hooks.caret(u.state.selection.main.head);
    })
  ];
  const start = previous && previous.doc.toString()===scene.text
    ? previous.update({effects:StateEffect.reconfigure.of(extensions)}).state
    : EditorState.create({doc:scene.text,extensions});
  return new EditorView({state:start,parent:host});
}
export function select(view, from, to=from) {
  view.dispatch({selection:{anchor:from,head:to},effects:EditorView.scrollIntoView(from,{y:"nearest"})});
  view.focus();
}
