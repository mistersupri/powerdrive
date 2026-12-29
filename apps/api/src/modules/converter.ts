import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { audit } from "../lib/audit.ts";
import { badRequest, forbidden, notFound } from "../lib/errors.ts";
import { ROOT, type RemoteFile } from "../providers/types.ts";
import { logActivity, touchFolder, actorOf } from "./activity.ts";
import { collaboraUrl } from "./collabora.ts";
import { bustListCache, indexItems, toEntry, uniqueName } from "./files.ts";
import { appEnabled } from "./plugins.ts";
import { can, requireStorage, type AuthCtx } from "./permissions.ts";
import { mapProviderError, providerFor } from "./storages.ts";

/**
 * File converter. Pictures go through sharp, audio and video through ffmpeg, and Office documents to PDF through the workspace's Collabora Online (if it is set up).
 * The result is a new file beside the original (or in a folder you name); the original is never touched. Work runs in the background, a couple of jobs at a time, and
 * the person polls its progress. Jobs live in memory: a restart forgets the list, but never a finished file.
 */
const IMAGE_IN = new Set(["jpg", "jpeg", "png", "webp", "avif", "gif", "tif", "tiff", "svg", "heic", "heif"]);
const VIDEO_IN = new Set(["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "flv", "3gp", "mpg", "mpeg", "ts", "mts"]);
const AUDIO_IN = new Set(["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac", "wma"]);
const DOC_IN = new Set(["docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "pptx", "ppt", "odp"]);
export const OUT = {
  image: { png: "image/png", jpg: "image/jpeg", webp: "image/webp", avif: "image/avif", gif: "image/gif", tiff: "image/tiff" },
  video: { mp4: "video/mp4", webm: "video/webm", gif: "image/gif", mp3: "audio/mpeg", m4a: "audio/mp4" },
  audio: { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg" },
  document: { pdf: "application/pdf" },
} as const;
export type Kind = keyof typeof OUT;
export const kindOf = (name: string): Kind | null => {
  const e = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return IMAGE_IN.has(e) ? "image" : VIDEO_IN.has(e) ? "video" : AUDIO_IN.has(e) ? "audio" : DOC_IN.has(e) ? "document" : null;
};
const MAX_IMAGE = 200 * 1024 * 1024; const MAX_DOC = 100 * 1024 * 1024;

export interface ConvertOptions { quality?: number; width?: number; height?: number; maxHeight?: number; bitrate?: number }
export interface Job {
  id: string; workspaceId: string; userId: string; storageId: string; input: string; format: string; kind: Kind; status: "queued" | "running" | "done" | "failed"; progress: number;
  error?: string; output?: ReturnType<typeof toEntry>; createdAt: number;
}
const jobs = new Map<string, Job>();
const isAdmin = (ctx: AuthCtx) => ctx.role === "OWNER" || ctx.role === "ADMIN";

let ffmpegOk: boolean | null = null;
export const ffmpegAvailable = () => ffmpegOk !== null ? Promise.resolve(ffmpegOk) : new Promise<boolean>((res) => {
  const c = spawn("ffmpeg", ["-version"], { stdio: "ignore" }); c.on("error", () => res((ffmpegOk = false))); c.on("close", (code) => res((ffmpegOk = code === 0)));
});
export const formatsFor = (name: string, ws: string) => { const k = kindOf(name); return k ? { kind: k, formats: Object.keys(OUT[k]).filter((f) => !(k === "document" && !collaboraUrl(ws))) } : { kind: null, formats: [] as string[] }; };

/* A small queue: two conversions at a time, the rest wait. */
const LIMIT = 2; let running = 0; const waiting: (() => void)[] = [];
const slot = () => new Promise<() => void>((res) => { const go = () => { running++; res(() => { running--; waiting.shift()?.(); }); }; running < LIMIT ? go() : waiting.push(go); });

const clamp = (n: number | undefined, lo: number, hi: number, d: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n!))) : d);

export interface StartInput { storageId: string; fileId: string; format: string; parentId?: string; options?: ConvertOptions }
export async function startConversion(ctx: AuthCtx, input: StartInput): Promise<Job> {
  if (!appEnabled(ctx.workspaceId, "converter")) throw forbidden("Aplikasi Konverter belum dinyalakan oleh admin.");
  const row = requireStorage(ctx, input.storageId, "READ"); const p = providerFor(row);
  let f: RemoteFile; try { f = await p.stat(input.fileId); } catch (e) { return mapProviderError(e, input.storageId); }
  if (f.isFolder) throw badRequest("Pilih sebuah file, bukan folder.");
  const kind = kindOf(f.name); if (!kind) throw badRequest("Jenis file ini belum bisa dikonversi.");
  const fmt = input.format.toLowerCase(); if (!(fmt in OUT[kind])) throw badRequest(`Format ${fmt} tidak tersedia untuk file ini.`);
  if (kind === "document" && !collaboraUrl(ctx.workspaceId)) throw badRequest("Konversi dokumen butuh Collabora Online. Aktifkan dan isi alamatnya di Aplikasi → Collabora Online.");
  if ((kind === "video" || kind === "audio") && !(await ffmpegAvailable())) throw badRequest("ffmpeg belum terpasang di server, jadi video dan audio belum bisa dikonversi.");
  if (kind === "image" && (f.size ?? 0) > MAX_IMAGE) throw badRequest("Gambar terlalu besar (maksimal 200 MB).");
  if (kind === "document" && (f.size ?? 0) > MAX_DOC) throw badRequest("Dokumen terlalu besar (maksimal 100 MB).");
  const parent = input.parentId ? input.parentId : (f.parentId ?? ROOT);
  if (!can(ctx, input.storageId, "UPLOAD")) throw forbidden("Anda tidak punya izin menambah file di penyimpanan ini.");
  const job: Job = { id: crypto.randomBytes(8).toString("hex"), workspaceId: ctx.workspaceId, userId: ctx.userId, storageId: input.storageId, input: f.name, format: fmt, kind, status: "queued", progress: 0, createdAt: Date.now() };
  jobs.set(job.id, job);
  const opts = input.options ?? {};
  void (async () => {
    const release = await slot(); job.status = "running";
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "sd-conv-"));
    try {
      const out = path.join(tmp, `out.${fmt}`);
      if (kind === "image") await convertImage(p, f, out, fmt, opts);
      else if (kind === "document") await convertDocument(ctx.workspaceId, p, f, out);
      else await convertMedia(p, f, tmp, out, kind, fmt, opts, (x) => { job.progress = x; });
      const stat = await fsp.stat(out);
      const base = f.name.replace(/\.[^.]+$/, "") || f.name; const name = await uniqueName(p, parent, `${base}.${fmt}`);
      const written = await p.write({ parentId: parent, name, size: stat.size, mimeType: (OUT[kind] as Record<string, string>)[fmt]!, stream: fs.createReadStream(out) });
      indexItems(input.storageId, parent, [written], { source: "upload" }); bustListCache(input.storageId); touchFolder(input.storageId, parent, actorOf(ctx)); logActivity(ctx, input.storageId, written.id, "create", { name, convertedFrom: f.name });
      audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "file.convert", resourceType: "file", resourceId: written.id, metadata: { storageId: input.storageId, from: f.name, to: name }, ip: ctx.ip });
      job.output = toEntry(input.storageId, written); job.progress = 1; job.status = "done";
    } catch (e) { job.status = "failed"; job.error = ((e as Error).message || "Konversi gagal.").slice(0, 300); }
    finally { release(); await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); setTimeout(() => jobs.delete(job.id), 30 * 60_000).unref(); }
  })();
  return job;
}

export const listJobs = (ctx: AuthCtx): Job[] => [...jobs.values()].filter((j) => j.workspaceId === ctx.workspaceId && (j.userId === ctx.userId || isAdmin(ctx))).sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
export function getJob(ctx: AuthCtx, id: string): Job { const j = jobs.get(id); if (!j || j.workspaceId !== ctx.workspaceId || (j.userId !== ctx.userId && !isAdmin(ctx))) throw notFound("Tugas konversi tidak ditemukan."); return j; }

async function convertImage(p: ReturnType<typeof providerFor>, f: RemoteFile, out: string, fmt: string, o: ConvertOptions) {
  const q = clamp(o.quality, 1, 100, 82); const r = await p.read(f.id);
  let img = sharp({ limitInputPixels: 268_000_000, animated: fmt === "gif" || fmt === "webp" }).rotate();
  const w = clamp(o.width, 0, 16000, 0), h = clamp(o.height, 0, 16000, 0);
  if (w || h) img = img.resize({ width: w || undefined, height: h || undefined, fit: "inside", withoutEnlargement: true });
  const fmtOpts = fmt === "jpg" ? img.jpeg({ quality: q, mozjpeg: true }) : fmt === "png" ? img.png({ compressionLevel: 9 }) : fmt === "webp" ? img.webp({ quality: q }) : fmt === "avif" ? img.avif({ quality: q }) : fmt === "gif" ? img.gif() : img.tiff({ quality: q });
  await pipeline(r.stream, fmtOpts, fs.createWriteStream(out));
}

async function convertDocument(ws: string, p: ReturnType<typeof providerFor>, f: RemoteFile, out: string) {
  const base = collaboraUrl(ws)!; const r = await p.read(f.id); const chunks: Buffer[] = [];
  for await (const c of r.stream) chunks.push(c as Buffer);
  const form = new FormData(); form.append("data", new Blob([Buffer.concat(chunks)]), f.name);
  const res = await fetch(`${base}/cool/convert-to/pdf`, { method: "POST", body: form, signal: AbortSignal.timeout(5 * 60_000) }).catch((e) => { throw new Error(`Collabora tidak dapat dihubungi: ${(e as Error).message}`); });
  if (!res.ok || !res.body) throw new Error(`Collabora menolak konversi (kode ${res.status}). Pastikan server ini diizinkan di pengaturan Collabora.`);
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(out));
}

/** Video and audio through ffmpeg. The source is read in place when it is on this server, else copied to a temporary file first (ffmpeg needs to seek). */
async function convertMedia(p: ReturnType<typeof providerFor>, f: RemoteFile, tmp: string, out: string, kind: Kind, fmt: string, o: ConvertOptions, progress: (x: number) => void) {
  let src: string;
  if (p.localPath) src = p.localPath(f.id);
  else { src = path.join(tmp, `src${path.extname(f.name)}`); const r = await p.read(f.id); let got = 0; r.stream.on("data", (c: Buffer) => { got += c.length; if (f.size) progress(Math.min(0.25, (got / f.size) * 0.25)); }); await pipeline(r.stream, fs.createWriteStream(src)); }
  const base = p.localPath ? 0 : 0.25; const dur = await duration(src);
  const q = clamp(o.quality, 1, 100, 60); const crf = Math.round(36 - (q / 100) * 16); // quality 100 → crf 20, 1 → crf 36
  const mh = clamp(o.maxHeight, 0, 4320, 0); const scale = mh ? `scale=-2:'min(${mh},ih)'` : null;
  const abr = `${clamp(o.bitrate, 64, 512, 192)}k`;
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", src];
  if (fmt === "mp3" || fmt === "m4a" || fmt === "wav" || fmt === "flac" || fmt === "ogg") {
    args.push("-vn"); args.push(...(fmt === "mp3" ? ["-c:a", "libmp3lame", "-b:a", abr] : fmt === "m4a" ? ["-c:a", "aac", "-b:a", abr] : fmt === "wav" ? ["-c:a", "pcm_s16le"] : fmt === "flac" ? ["-c:a", "flac"] : ["-c:a", "libvorbis", "-b:a", abr]));
  } else if (fmt === "gif") {
    args.push("-an", "-vf", `fps=12,${scale ?? "scale=480:-2"},split[a][b];[a]palettegen[p];[b][p]paletteuse`, "-t", "30");
  } else if (fmt === "webm") {
    args.push("-map", "0:v:0", "-map", "0:a:0?", ...(scale ? ["-vf", scale] : []), "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(crf + 4), "-row-mt", "1", "-deadline", "good", "-cpu-used", "5", "-c:a", "libopus", "-b:a", "128k");
  } else { // mp4
    args.push("-map", "0:v:0", "-map", "0:a:0?", "-vf", (scale ? scale + "," : "") + "format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart");
  }
  args.push("-progress", "pipe:1", "-nostats", out);
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] }); let err = ""; let buf = "";
    child.stderr.on("data", (c) => { err = (err + c).slice(-2000); });
    child.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const m = /^out_time_(?:us|ms)=(\d+)/.exec(line); if (m && dur > 0) progress(Math.max(base, Math.min(0.99, base + (1 - base) * (Number(m[1]) / 1e6 / dur)))); } });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Konversi terlalu lama dan dihentikan.")); }, 60 * 60_000); timer.unref();
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Konversi gagal: ${err.trim().split("\n").pop() || `kode ${code}`}`)); });
  });
}
function duration(src: string): Promise<number> {
  return new Promise((res) => { const c = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], { stdio: ["ignore", "pipe", "ignore"] }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("error", () => res(0)); c.on("close", () => { const n = Number(o.trim()); res(Number.isFinite(n) ? n : 0); }); });
}
