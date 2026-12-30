/* src/ -> one index.html without any dependency.
 *   node build.mjs            writes dist/index.html
 *   node build.mjs --engine   also writes dist/engine.html, a page with the engine alone, for the tests */
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* a real path, also on Windows and in folders with spaces or other letters in their name */
const at = (path) => fileURLToPath(new URL(path, import.meta.url)), date = new Date().toISOString().slice(0, 10);
const bundle = async (entry) => (await build({ entryPoints: [at(entry)], absWorkingDir: at("."), bundle: true, write: false, format: "iife", target: "chrome120", charset: "utf8", legalComments: "none", treeShaking: true, logLevel: "warning", define: { __BUILT__: JSON.stringify(date) } })).outputFiles[0].text;
/* inside a <script> the text may not contain its end */
const safe = (js) => js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
mkdirSync(at("dist"), { recursive: true });
const read = (path) => readFileSync(at(path), "utf8"), kb = (text) => (text.length / 1024).toFixed(0);
const engine = safe(await bundle("src/engine/worker.ts")), page = safe(await bundle("src/ui/app.ts")), css = read("src/ui/style.css");
const html = read("src/index.html").replace("/*CSS*/", () => css).replace("/*ENGINE*/", () => engine).replace("/*PAGE*/", () => page).replace("{{built}}", date);
writeFileSync(at("dist/index.html"), html);
console.log(`dist/index.html ${kb(html)} KB (engine ${kb(engine)}, page ${kb(page)}, css ${kb(css)})`);
if (process.argv.includes("--engine")) {
  writeFileSync(at("dist/engine.html"), `<!doctype html><meta charset="utf-8"><title>engine</title><script type="text/plain" id="engine">${engine}</script><script>
const q=new URLSearchParams(location.search),server=q.get("server"),store=Object.entries(localStorage);
window.got={};window.count={};window.notes=[];window.saves=0;window.answers=new Map();let n=0;
const w=new Worker(URL.createObjectURL(new Blob([document.getElementById("engine").textContent],{type:"text/javascript"})));
w.onerror=(e)=>{(window.errors??=[]).push(e.message+" "+e.lineno)};
w.onmessage=({data:m})=>{const k=m.type==="table"?m.table.name:m.type;count[k]=(count[k]||0)+1;got[k]=m.type==="table"?m.table:m;
  if(m.type==="save"){saves++;if(m.value===null)localStorage.removeItem(m.key);else localStorage.setItem(m.key,m.value)}
  if(m.type==="note"||m.type==="sound")notes.push(m);if(m.type==="answer"){answers.get(m.id)?.(m.answer);answers.delete(m.id)}};
window.view={period:q.get("period")==="run"?"run":Number(q.get("period")||300),range:null,stage:2100,spark:600,big:null,only:null,sort:{key:"t",down:true},log:false,sensors:false};
window.set=(v)=>w.postMessage({type:"view",view:Object.assign(view,v)});window.tell=(m)=>w.postMessage(m);
window.ask=(question)=>new Promise((ok)=>{answers.set(++n,ok);w.postMessage({type:"ask",id:n,question})});
w.postMessage({type:"start",params:{server,key:new URLSearchParams(location.hash.slice(1)).get("key")||"",monitor:q.get("monitor"),log:q.get("log"),poll:Number(q.get("poll")||1000),bases:[server+"/"]},store,writer:true,hidden:false,view});
</script>`);
  console.log(`dist/engine.html ${kb(engine)} KB`);
}
