/* src/ -> one index.html without any dependency.
 *   npm run build                writes dist/index.html
 *   npm run build -- --dev       the same with names and line breaks, for a look with the developer tools
 *   npm run build -- --engine    also writes dist/engine.html, a page with the engine alone, to try it out by hand
 * What is made smaller is only the code: white space, comments and the names of local variables. The names of properties stay, for they are
 * also those of what is stored and of the messages between page and engine. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";

const TARGET = "chrome120";
/* a real path, also on Windows and in folders with spaces or other letters in their name */
const at = (path: string): string => fileURLToPath(new URL("../" + path, import.meta.url)), read = (path: string): string => readFileSync(at(path), "utf8");
/** Inside a <script> the text may not contain its end. */
const safe = (js: string): string => js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
async function bundle(entry: string, minify: boolean): Promise<string> {
  const { outputFiles } = await build({ entryPoints: [at(entry)], absWorkingDir: at("."), bundle: true, write: false, minify, format: "iife", target: TARGET, charset: "utf8", legalComments: "none", logLevel: "warning" });
  return safe(outputFiles[0]!.text.trim());
}
/** The tag of a release, else the last tag and what has come after it: so one can say which page it was that did something wrong. */
function version(): string {
  if (process.env["GITHUB_REF_TYPE"] === "tag") return process.env["GITHUB_REF_NAME"] ?? "";
  try { return execFileSync("git", ["describe", "--tags", "--always", "--dirty"], { cwd: at("."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "no version"; }       /* a copy without git */
}

/** Whatever should ever get into the page by mistake: nothing runs but these two scripts, and nothing is loaded. Whom they ask stands in the address of the page and can
 * be anybody, so that stays open. The engine is among them for a browser that allows no worker. */
function policy(...scripts: string[]): string {
  const known = scripts.map((js) => `'sha256-${createHash("sha256").update(js).digest("base64")}'`);
  return ["default-src 'none'", `script-src ${known.join(" ")}`, "worker-src blob:", "style-src 'unsafe-inline'", "img-src data:", "connect-src http: https:", "base-uri 'none'", "form-action 'none'"].join("; ");
}

export interface Parts { html: string; engine: string; page: string; css: string }
export async function make({ minify = true } = {}): Promise<Parts> {
  const [engine, page, { code }] = await Promise.all([bundle("src/engine/worker.ts", minify), bundle("src/ui/app.ts", minify), transform(read("src/ui/style.css"), { loader: "css", minify, target: TARGET, charset: "utf8" })]), css = code.trim();
  const parts: Record<string, string> = { "/*CSS*/": css, "/*ENGINE*/": engine, "/*PAGE*/": page, "{{policy}}": policy(page, engine), "{{built}}": new Date().toISOString().slice(0, 10), "{{version}}": version() };
  /* all at once: a place that stands in one of the parts is none */
  const html = read("src/index.html").replace(/\/\*(?:CSS|ENGINE|PAGE)\*\/|\{\{\w+\}\}/g, (place) => parts[place]!);
  return { html, engine, page, css };
}

/** The engine in a worker, and what it says in `got`, `count` and `notes`; `set`, `tell` and `ask` speak to it. */
const alone = (engine: string): string => `<!doctype html><meta charset="utf-8"><title>engine</title><script type="text/plain" id="engine">${engine}</script><script>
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
</script>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { html, engine, page, css } = await make({ minify: !process.argv.includes("--dev") }), kb = (text: string): string => (Buffer.byteLength(text) / 1024).toFixed(0);
  mkdirSync(at("dist"), { recursive: true });
  writeFileSync(at("dist/index.html"), html);
  console.log(`dist/index.html ${kb(html)} KB (engine ${kb(engine)}, page ${kb(page)}, css ${kb(css)}), ${(gzipSync(html).length / 1024).toFixed(0)} KB to download`);
  if (process.argv.includes("--engine")) { writeFileSync(at("dist/engine.html"), alone(engine)); console.log(`dist/engine.html ${kb(engine)} KB`); }
}
