/* The options of a Windows start file as {name: value}; variables are filled in, flags count as "on". */

const NAMES: Record<string, string> = {
  m: "model", c: "ctx-size", np: "parallel", b: "batch-size", ub: "ubatch-size", t: "threads", tb: "threads-batch", n: "predict",
  "n-predict": "predict", ngl: "n-gpu-layers", "gpu-layers": "n-gpu-layers", fa: "flash-attn", ctk: "cache-type-k", ctv: "cache-type-v", kvu: "kv-unified", kvo: "kv-offload",
  cram: "cache-ram", cdisk: "cache-disk", ctxcp: "ctx-checkpoints", "swa-checkpoints": "ctx-checkpoints", cms: "checkpoint-min-step", ot: "override-tensor",
  cmoe: "cpu-moe", ncmoe: "n-cpu-moe", ncffn: "n-cpu-ffn", sm: "split-mode", ts: "tensor-split", mg: "main-gpu", dev: "device", lm: "load-mode", lzm: "lazy-mode",
  mm: "mmproj", hf: "hf-repo", hfr: "hf-repo", a: "alias", s: "seed", temperature: "temp", sps: "slot-prompt-similarity", cb: "cont-batching", rea: "reasoning",
  ctkd: "spec-draft-type-k", "cache-type-k-draft": "spec-draft-type-k", ctvd: "spec-draft-type-v", "cache-type-v-draft": "spec-draft-type-v", md: "spec-draft-model",
  "model-draft": "spec-draft-model", ngld: "spec-draft-ngl", "draft-max": "spec-draft-n-max", draft: "spec-draft-n-max", "draft-n": "spec-draft-n-max",
  "draft-min": "spec-draft-n-min", "draft-n-min": "spec-draft-n-min", "draft-p-min": "spec-draft-p-min", lv: "verbosity",
};
/** They say nothing about speed, or are nobody's business. */
const LEFT_OUT = new Set(["api-key", "api-key-file", "path", "log-file", "host", "port", "alias", "metrics", "slots", "props", "hf-token", "hft"]);
/** Those of them that stand alone. What follows any other goes with it, also a key that begins with a dash. */
const ALONE = new Set(["metrics", "slots", "props"]);
/** The server takes --api_key for --api-key. */
const nameOf = (word: string): string => { const own = word.replace(/_/g, "-"); return NAMES[own] ?? own; };
/** Not to be shown, nor kept. */
export const isPrivate = (option: string): boolean => LEFT_OUT.has(nameOf(option));
export type Options = Record<string, string>;

export function readOptions(text: string): Options | null {
  const vars: Record<string, string> = Object.create(null);
  const fill = (s: string) => s.replace(/%([^%\s]+)%/g, (_m, k: string) => vars[k.toLowerCase()] ?? "");
  let command = "";
  for (const raw of text.replace(/\^[ \t]*\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.trim(), set = /^@?set\s+"?([^=\s"]+)=([^"]*)"?$/i.exec(line);
    if (/^@?rem\b|^::/i.test(line)) continue;
    if (set) { vars[set[1]!.toLowerCase()] = fill(set[2]!).trim(); continue; }
    const full = fill(line);
    if (/llama/i.test(full) && full.length > command.length) command = full;    /* not the one that only asks for the version */
  }
  const words = (command.match(/(?:[^\s"]|"[^"]*")+/g) ?? []).map((w) => w.replace(/"/g, "")), out: Options = {};
  for (let i = 1; i < words.length; i++) {
    const m = /^--?([a-z][\w-]*)$/i.exec(words[i]!);
    if (!m) continue;
    const name = nameOf(m[1]!), next = words[i + 1];
    if (LEFT_OUT.has(name)) { if (!ALONE.has(name)) i++; continue; }
    const value = next !== undefined && !/^--?[a-z]/i.test(next) ? words[++i]! : "on";
    out[name] = out[name] ? out[name] + ", " + value : value;
  }
  return Object.keys(out).length ? out : null;
}

const LABELS: Record<string, string> = {
  "ctx-size": "context", parallel: "slots", "spec-type": "draft", "spec-draft-n-max": "draft max", "spec-draft-n-min": "draft min", "ubatch-size": "ubatch", "batch-size": "batch",
  "n-gpu-layers": "GPU layers", "cache-ram": "cache RAM", "cache-type-k": "K cache", "cache-type-v": "V cache", "spec-draft-type-k": "draft K cache", "spec-draft-type-v": "draft V cache",
};
export const optionLabel = (k: string): string => LABELS[k] ?? k.replace(/-/g, " ");
/** A path only by the name of the file. */
export const fileName = (v: string): string => v.split(/[\\/]/).pop()!.replace(/\.gguf$/i, "");
