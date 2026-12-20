import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { config } from "../config.ts";
import type { RemoteFile, StorageProvider } from "../providers/types.ts";

/**
 * Some videos cannot be played by a browser: an iPhone's .MOV is usually HEVC, and Chrome on Linux (and many Windows setups) can play its sound but draws
 * no picture. For those, a compatible copy (H.264 + AAC in an MP4 laid out for streaming) is made once, on request, kept in the cache and served with
 * normal range requests. One conversion runs at a time, at low priority, so it never starves the rest of the server.
 */
export interface CompatState { status: "working" | "ready" | "failed"; progress: number; error?: string }
interface Job extends CompatState { key: string; out: string; started: number }

const run = promisify(execFile);
const dir = path.join(config.cacheDir, "video");
const jobs = new Map<string, Job>();
const waiting: (() => void)[] = []; let active = 0;
const MAX_PARALLEL = 1;
const VERSION = "v1"; // bump when the conversion settings change, so old copies are not reused

export const compatKey = (storageId: string, f: RemoteFile) => crypto.createHash("sha1").update(`${VERSION}\0${storageId}\0${f.id}\0${f.version ?? ""}`).digest("hex");
export const compatPath = (key: string) => path.join(dir, key.slice(0, 2), `${key}.mp4`);

/** Where this video stands: converted already (found on disk), being converted, or not started. */
export async function compatState(storageId: string, f: RemoteFile): Promise<CompatState | null> {
  const key = compatKey(storageId, f); const j = jobs.get(key);
  if (j) return { status: j.status, progress: j.progress, error: j.error };
  if (await fsp.access(compatPath(key)).then(() => true, () => false)) return { status: "ready", progress: 1 };
  return null;
}

const slot = async () => { if (active >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r)); active++; };
const release = () => { active--; waiting.shift()?.(); };

/** Starts (or joins) the conversion. Returns at once; poll compatState for progress. */
export async function startCompat(storageId: string, p: StorageProvider, f: RemoteFile): Promise<CompatState> {
  const existing = await compatState(storageId, f);
  if (existing && existing.status !== "failed") return existing;
  const key = compatKey(storageId, f);
  if (f.size !== null && f.size > config.video.compatMaxSourceBytes) {
    const j: Job = { key, out: compatPath(key), started: Date.now(), status: "failed", progress: 0, error: "Video ini terlalu besar untuk dikonversi di server." };
    jobs.set(key, j); return j;
  }
  const job: Job = { key, out: compatPath(key), started: Date.now(), status: "working", progress: 0 };
  jobs.set(key, job);
  void (async () => {
    await slot();
    try { await convert(p, f, job); job.status = "ready"; job.progress = 1; }
    catch (e) { job.status = "failed"; job.error = (e as Error).message.slice(0, 300); }
    finally { release(); if (job.status === "ready") setTimeout(() => { if (jobs.get(key) === job) jobs.delete(key); }, 60_000).unref(); else setTimeout(() => { if (jobs.get(key) === job) jobs.delete(key); }, 5 * 60_000).unref(); }
  })();
  return job;
}

async function convert(p: StorageProvider, f: RemoteFile, job: Job) {
  await fsp.mkdir(path.dirname(job.out), { recursive: true });
  const tmpOut = `${job.out}.${crypto.randomBytes(4).toString("hex")}.tmp.mp4`; let tmpSrc: string | null = null;
  try {
    // A file on this server is read where it is. Anything else is copied to a temporary file first: the "moov" index of a phone video is often at the end, so ffmpeg needs to seek.
    let src: string;
    if (p.localPath) src = p.localPath(f.id);
    else {
      tmpSrc = `${job.out}.${crypto.randomBytes(4).toString("hex")}.src`; src = tmpSrc;
      const r = await p.read(f.id); let got = 0;
      r.stream.on("data", (c: Buffer) => { got += c.length; if (f.size) job.progress = Math.min(0.3, (got / f.size) * 0.3); });
      await pipeline(r.stream, fs.createWriteStream(tmpSrc));
    }
    const dur = await probeDuration(src);
    const base = tmpSrc ? 0.3 : 0;
    const vf = `scale='if(gt(ih,${config.video.compatMaxHeight}),-2,iw)':'if(gt(ih,${config.video.compatMaxHeight}),${config.video.compatMaxHeight},ih)',format=yuv420p`;
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high", "-threads", String(Math.max(1, Math.floor(os.cpus().length / 2))),
      "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", tmpOut];
    const nice = await run("nice", ["-n", "10", "true"]).then(() => true, () => false);
    await new Promise<void>((resolve, reject) => {
      const child = nice ? spawn("nice", ["-n", "10", "ffmpeg", ...args], { stdio: ["ignore", "pipe", "pipe"] }) : spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
      let err = ""; let buf = "";
      child.stderr.on("data", (c) => { err = (err + c).slice(-2000); });
      child.stdout.on("data", (c) => {
        buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
          if (m && dur > 0) job.progress = Math.max(job.progress, Math.min(0.99, base + (1 - base) * (Number(m[1]) / 1e6 / dur)));
        }
      });
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Konversi video terlalu lama dan dihentikan.")); }, 45 * 60_000); timer.unref();
      child.on("error", (e) => { clearTimeout(timer); reject((e as NodeJS.ErrnoException).code === "ENOENT" ? new Error("ffmpeg belum terpasang di server, jadi video ini tidak bisa dikonversi.") : e); });
      child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Konversi gagal: ${err.trim().split("\n").pop() || `kode ${code}`}`)); });
    });
    await fsp.rename(tmpOut, job.out);
  } finally {
    await fsp.rm(tmpOut, { force: true }).catch(() => {}); if (tmpSrc) await fsp.rm(tmpSrc, { force: true }).catch(() => {});
  }
}

async function probeDuration(src: string): Promise<number> {
  try { const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], { timeout: 30_000 }); const d = Number(String(stdout).trim()); return Number.isFinite(d) ? d : 0; }
  catch { return 0; }
}

/** Forgets converted copies nobody has played for a while. */
export async function pruneVideoCache(days = 14) {
  const cutoff = Date.now() - days * 86_400_000; let removed = 0;
  for (const s of await fsp.readdir(dir).catch(() => [] as string[])) for (const f of await fsp.readdir(path.join(dir, s)).catch(() => [] as string[])) {
    const fp = path.join(dir, s, f); const st = await fsp.stat(fp).catch(() => null);
    if (st && Math.max(st.atimeMs, st.mtimeMs) < cutoff) { await fsp.rm(fp, { force: true }); removed++; }
  }
  return removed;
}
