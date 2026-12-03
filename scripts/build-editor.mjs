import {build} from "esbuild";
import {readFile,writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const result=await build({absWorkingDir:root,entryPoints:["src/editor.js"],bundle:true,format:"iife",
  globalName:"ZhimoMarkdown",target:"es2020",minify:true,outfile:"web/editor.js",metafile:true,
  banner:{js:"/* CodeMirror and dependencies. License notices in editor-licenses.txt. */"}});
const libs=new Set(Object.keys(result.metafile.inputs).filter(s=>s.startsWith("node_modules/")).map(s=>{
 const names=s.slice("node_modules/".length).split("/");
 return names[0].startsWith("@")?names.slice(0,2).join("/"):names[0];
}));
const notices=[];
for(const name of [...libs].sort()){
 const dir=path.join(root,"node_modules",name);
 let license;
 for(const file of ["LICENSE","LICENSE.md","LICENSE.txt","license"]){
   try{license=await readFile(path.join(dir,file),"utf8");break;}catch{}
 }
 if(!license)throw Error("Missing license for "+name);
 notices.push(name+"\n"+license.trim());
}
await writeFile(path.join(root,"web/editor-licenses.txt"),notices.join("\n\n"));
