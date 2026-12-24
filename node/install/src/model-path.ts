/**
 * A model the operator points to: a GGUF file, or a model folder (MLX or Hugging Face format).
 *
 * Read-only: a GGUF file's header metadata (the first MiB at most: architecture, name, size label, file type), a
 * folder's config.json and file listing. Weights are never read or loaded. The result is matched to a catalogue model
 * the same way as models found on the machine (local-models.ts), with the quantization the file really has.
 */
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

import type { Hardware } from "./hardware";
import { quantOf as quantOfName } from "./local-models";
import { classify, ggufAccepted, ggufParts, type LocalModel } from "./local-models";

export type ModelFormat = "gguf" | "mlx" | "hf";

export interface PathModel extends LocalModel {
  format: ModelFormat;
  /** What the file says about itself (GGUF metadata or config.json), for the operator. */
  meta: { architecture: string | null; name: string | null; sizeLabel: string | null; parameters: number | null };
  /** The model it was made from, when the file says. */
  base: string | null;
  /** Every weights file, for the fingerprint. */
  files: string[];
  /** The longest context the model was made for, and the memory each token of context takes (null when not stated). */
  contextLength: number | null;
  kvBytesPerToken: number | null;
}

/** `org/repo` of the model a GGUF says it was made from. */
export function baseOf(meta: Record<string, unknown>): string | null {
  const url = meta["general.base_model.0.repo_url"];
  return typeof url === "string" ? (/^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/?$/.exec(url)?.[1] ?? null) : null;
}

/** Context length and KV-cache size from GGUF metadata (also Ollama's `model_info`, which has the same keys). */
export function contextFacts(meta: Record<string, unknown>): { contextLength: number | null; kvBytesPerToken: number | null } {
  const n = (k: string) => {
    const v = meta[`${String(meta["general.architecture"])}.${k}`];
    return typeof v === "number" && v > 0 ? v : null;
  };
  const [layers, embd, heads] = [n("block_count"), n("embedding_length"), n("attention.head_count")];
  const head = embd && heads ? embd / heads : null;
  const [key, value] = [n("attention.key_length") ?? head, n("attention.value_length") ?? head];
  // Keys and values, 16 bits each, for every layer.
  const kv = layers && heads && key && value ? layers * (n("attention.head_count_kv") ?? heads) * (key + value) * 2 : null;
  return { contextLength: n("context_length"), kvBytesPerToken: kv };
}

/** `~`, `~/x`, relative and quoted paths (as a terminal's drag-and-drop or tab completion leaves them). */
export function expandPath(p: string, cwd = process.cwd(), home = homedir()): string {
  let s = p.trim().replace(/^(['"])(.*)\1$/, "$2").replace(/\\ /g, " ");
  if (s === "~") s = home;
  else if (s.startsWith("~/")) s = join(home, s.slice(2));
  return isAbsolute(s) ? s : resolve(cwd, s);
}

/** llama.cpp's `general.file_type` (LLAMA_FTYPE_MOSTLY_*). */
const FILE_TYPE: Record<number, string> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1", 10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L",
  14: "Q4_K_S", 15: "Q4_K_M", 16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 19: "IQ2_XXS", 20: "IQ2_XS", 21: "Q2_K_S", 22: "IQ3_XS",
  23: "IQ3_XXS", 24: "IQ1_S", 25: "IQ4_NL", 26: "IQ3_S", 27: "IQ3_M", 28: "IQ2_S", 29: "IQ2_M", 30: "IQ4_XS", 31: "IQ1_M",
  32: "BF16", 36: "TQ1_0", 37: "TQ2_0", 38: "MXFP4",
};

/** Parse GGUF header key-values from a buffer; stops quietly where the buffer ends (big arrays come after general.*). */
export function ggufMeta(buf: Buffer): Record<string, string | number | boolean> | null {
  if (buf.length < 24 || buf.toString("latin1", 0, 4) !== "GGUF") return null;
  const version = buf.readUInt32LE(4);
  if (version < 2) return null;
  let o = 8;
  o += 8; // tensor count
  const kvCount = Number(buf.readBigUInt64LE(o));
  o += 8;
  const out: Record<string, string | number | boolean> = {};
  const need = (n: number) => {
    if (o + n > buf.length) throw new RangeError("end of header buffer");
  };
  const str = () => {
    need(8);
    const n = Number(buf.readBigUInt64LE(o));
    o += 8;
    need(n);
    const s = buf.toString("utf8", o, o + n);
    o += n;
    return s;
  };
  const SIZES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
  const scalar = (t: number): string | number | boolean => {
    if (t === 8) return str();
    const sz = SIZES[t];
    if (sz === undefined) throw new Error(`GGUF value type ${t}`);
    need(sz);
    const v =
      t === 0 ? buf.readUInt8(o) : t === 1 ? buf.readInt8(o) : t === 2 ? buf.readUInt16LE(o) : t === 3 ? buf.readInt16LE(o) : t === 4 ? buf.readUInt32LE(o) : t === 5 ? buf.readInt32LE(o) : t === 6 ? buf.readFloatLE(o) : t === 7 ? buf.readUInt8(o) !== 0 : t === 10 ? Number(buf.readBigUInt64LE(o)) : t === 11 ? Number(buf.readBigInt64LE(o)) : buf.readDoubleLE(o);
    o += sz;
    return v;
  };
  try {
    for (let i = 0; i < kvCount; i++) {
      const key = str();
      need(4);
      const t = buf.readUInt32LE(o);
      o += 4;
      if (t === 9) {
        need(12);
        const et = buf.readUInt32LE(o);
        const n = Number(buf.readBigUInt64LE(o + 4));
        o += 12;
        if (et === 8) for (let k = 0; k < n; k++) str();
        else {
          const sz = SIZES[et];
          if (sz === undefined) break;
          need(sz * n);
          o += sz * n;
        }
        continue;
      }
      out[key] = scalar(t);
    }
  } catch {
    /* the buffer ended inside the tokenizer arrays: general.* keys are already read */
  }
  return out;
}

export class ModelPathError extends Error {}

async function readHead(path: string, bytes: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function inspectGguf(path: string, size: number, hw: Hardware | null | undefined): Promise<PathModel> {
  const head = await readHead(path, 1 << 20);
  const meta = ggufMeta(head);
  if (!meta) throw new ModelPathError(`${path} is not a GGUF file (no GGUF header). Point at a .gguf file, a model folder, or the URL of a running inference server.`);
  const ft = typeof meta["general.file_type"] === "number" ? FILE_TYPE[meta["general.file_type"] as number] ?? null : null;
  const name = (meta["general.name"] as string) ?? null;
  const baseName = (meta["general.basename"] as string) ?? null;
  const sizeLabel = (meta["general.size_label"] as string) ?? null;
  const arch = (meta["general.architecture"] as string) ?? null;
  const file = basename(path);
  const split = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(file);
  if (split && split[1] !== "00001") throw new ModelPathError(`${file} is part ${Number(split[1])} of a split GGUF; point at the first part (…-00001-of-${split[2]}.gguf)`);
  const files = ggufParts(path);
  for (const f of files.slice(1)) {
    const part = await stat(f).catch(() => null);
    if (!part) throw new ModelPathError(`${file} is split into ${files.length} files and ${basename(f)} is missing`);
    size += part.size;
  }
  // Name the model from its own metadata first ("Qwen3 8B"), then the file name.
  const label = [baseName && sizeLabel ? `${baseName} ${sizeLabel}` : null, name, file].filter(Boolean).join(" ");
  const m = classify({ source: "gguf", name: label, path, url: null, quantization: ft ?? quantOfName(file), bytes: size, repo: null }, hw);
  const ok = !!m.model && ggufAccepted(m.model.id, m.quantization);
  const note = ok ? `${m.model!.label} ${m.quantization}, the same model and quantization as the catalogue's GGUF build; quickstart imports it into Ollama (no download; admission checks it)` : m.note;
  return { ...m, servable: ok, note, name: file, format: "gguf", meta: { architecture: arch, name: name ?? baseName, sizeLabel, parameters: typeof meta["general.parameter_count"] === "number" ? (meta["general.parameter_count"] as number) : null }, base: baseOf(meta), files, ...contextFacts(meta) };
}

async function inspectFolder(path: string, hw: Hardware | null | undefined): Promise<PathModel> {
  const files = await readdir(path);
  const ggufs = files.filter((f) => /\.gguf$/i.test(f) && !/mmproj/i.test(f));
  if (ggufs.length === 1) return inspectModelPath(join(path, ggufs[0]!), hw);
  if (ggufs.length > 1) throw new ModelPathError(`${path} holds ${ggufs.length} GGUF files; point at one of them: ${ggufs.slice(0, 6).join(", ")}${ggufs.length > 6 ? ", …" : ""}`);
  if (!files.includes("config.json")) throw new ModelPathError(`${path} has no config.json and no .gguf file, so it is not a model folder`);
  let cfg: { model_type?: string; architectures?: string[]; quantization?: { bits?: number }; quantization_config?: { bits?: number; quant_method?: string }; torch_dtype?: string; _name_or_path?: string; max_position_embeddings?: number; text_config?: { max_position_embeddings?: number } } = {};
  try {
    cfg = JSON.parse(await readFile(join(path, "config.json"), "utf8"));
  } catch {
    throw new ModelPathError(`${join(path, "config.json")} is not valid JSON`);
  }
  const weights = files.filter((f) => f.endsWith(".safetensors"));
  if (!weights.length) throw new ModelPathError(`${path} has a config.json but no .safetensors weights`);
  let bytes = 0;
  for (const f of weights) bytes += (await stat(join(path, f))).size;
  const mlx = !!cfg.quantization || /mlx/i.test(path);
  const quant = cfg.quantization?.bits ? `${cfg.quantization.bits}bit` : cfg.quantization_config?.quant_method ? cfg.quantization_config.quant_method.toUpperCase() : (cfg.torch_dtype ?? null);
  const folder = basename(path);
  const label = `${cfg._name_or_path ?? ""} ${folder}`.trim();
  const m = classify({ source: mlx ? "mlx" : "vllm", name: label, path, url: null, quantization: quant, bytes, repo: null }, hw);
  const note = mlx
    ? m.note
    : m.model
      ? `${m.model.label} (${quant ?? "unknown dtype"}) in Hugging Face format: serve it with vLLM (\`vllm serve ${path} --served-model-name <repo>\`), then run quickstart --engine-url http://127.0.0.1:8000`
      : m.note;
  return { ...m, name: folder, source: mlx ? "mlx" : "hf", servable: false, note, format: mlx ? "mlx" : "hf", meta: { architecture: cfg.architectures?.[0] ?? cfg.model_type ?? null, name: cfg._name_or_path ?? null, sizeLabel: null, parameters: null }, base: null, files: weights.sort().map((f) => join(path, f)), contextLength: cfg.max_position_embeddings ?? cfg.text_config?.max_position_embeddings ?? null, kvBytesPerToken: null };
}

/** Inspect a path without loading anything. Throws ModelPathError with a plain reason for anything that is not a model. */
export async function inspectModelPath(input: string, hw?: Hardware | null): Promise<PathModel> {
  const path = expandPath(input);
  let st;
  try {
    st = await stat(path);
  } catch {
    throw new ModelPathError(`${path} does not exist`);
  }
  try {
    if (st.isDirectory()) await readdir(path);
    else (await open(path, "r")).close();
  } catch {
    throw new ModelPathError(`${path} is not readable by this user`);
  }
  if (st.isDirectory()) return inspectFolder(path, hw);
  if (!st.isFile()) throw new ModelPathError(`${path} is not a file or folder`);
  if (/\.(safetensors|bin|pt|pth|onnx)$/i.test(path)) throw new ModelPathError(`${basename(path)} is one weights file; point at its model folder (with config.json) or at a .gguf file`);
  return inspectGguf(path, st.size, hw);
}
