import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { ProviderError, ROOT, type RemoteFile, type StorageProvider } from "../providers/types.ts";

/**
 * ZIP downloads without compression ("stored"). Photos, videos and most documents are compressed already, so deflating them only burned CPU
 * (about one core for the whole download). A stored ZIP also has a length that can be worked out before the first byte is sent, so the browser can show
 * the total size, the speed and the time left.
 *
 * Layout (always ZIP64, which every current extractor reads): per file a local header, the bytes, then a data descriptor carrying the CRC (the CRC is
 * only known after the bytes went by); then a central directory and the ZIP64 end records. Empty folders get an entry of their own.
 */
export interface ZipEntry { name: string; id: string | null; size: number | null; isDir: boolean; mtime: number }
export interface ZipPlan { entries: ZipEntry[]; files: number; folders: number; bytes: number; unknownSizes: number; truncated: boolean }

const MAX_NAME = 60_000;
const nameBytes = (e: ZipEntry) => Buffer.byteLength(e.isDir ? `${e.name}/` : e.name, "utf8");

/** Names of the items picked at the top level must differ from each other ("a.txt", "a (2).txt"). */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    let c = n, i = 2;
    while (used.has(c)) { const d = n.lastIndexOf("."); c = d > 0 ? `${n.slice(0, d)} (${i})${n.slice(d)}` : `${n} (${i})`; i++; }
    used.add(c); return c;
  });
}

/** Walks the selection (files and folders) and lists what a ZIP of it would contain. */
export async function planZip(p: StorageProvider, roots: RemoteFile[], o: { maxEntries?: number; deadlineMs?: number; signal?: AbortSignal } = {}): Promise<ZipPlan> {
  const max = o.maxEntries ?? 500_000; const until = o.deadlineMs ? Date.now() + o.deadlineMs : Infinity;
  const plan: ZipPlan = { entries: [], files: 0, folders: 0, bytes: 0, unknownSizes: 0, truncated: false };
  const full = () => plan.entries.length >= max || Date.now() > until || !!o.signal?.aborted;
  const names = uniqueNames(roots.map((r) => r.name));
  const addFile = (f: RemoteFile, name: string) => {
    plan.entries.push({ name, id: f.id, size: f.size, isDir: false, mtime: f.modifiedAt ? Date.parse(f.modifiedAt) || 0 : 0 });
    plan.files++; if (f.size === null) plan.unknownSizes++; else plan.bytes += f.size;
  };
  const walk = async (id: string, prefix: string, mtime: number) => {
    plan.folders++;
    let token: string | null = null; let any = false;
    do {
      const page = await p.list(id, { pageToken: token, limit: 500 });
      token = page.nextPageToken; if (page.items.length) any = true;
      for (const f of page.items) {
        if (full()) { plan.truncated = true; return; }
        const name = path.posix.join(prefix, f.name);
        if (f.isFolder) await walk(f.id, name, f.modifiedAt ? Date.parse(f.modifiedAt) || 0 : 0); else addFile(f, name);
        if (plan.truncated) return;
      }
    } while (token);
    if (!any && prefix) plan.entries.push({ name: prefix, id: null, size: 0, isDir: true, mtime });
  };
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i]!; if (full()) { plan.truncated = true; break; }
    if (r.isFolder) await walk(r.id === ROOT ? ROOT : r.id, names[i]!, r.modifiedAt ? Date.parse(r.modifiedAt) || 0 : 0); else addFile(r, names[i]!);
    if (plan.truncated) break;
  }
  return plan;
}

/** Splits a plan into parts of about `partBytes` each: whole files only, so a file bigger than that gets a part of its own. Always at least one part. */
export function splitEntries(entries: ZipEntry[], partBytes: number): ZipEntry[][] {
  if (!(partBytes > 0)) return [entries];
  const parts: ZipEntry[][] = [[]]; let used = 0;
  for (const e of entries) {
    const size = e.size ?? 0; const cur = parts[parts.length - 1]!;
    if (cur.length && used + size > partBytes) { parts.push([]); used = 0; }
    parts[parts.length - 1]!.push(e); used += size;
  }
  return parts;
}

/** Exact length of the ZIP these entries produce, or null when a file's size is not known beforehand (Google's own documents, for instance). */
export function zipLength(entries: ZipEntry[]): number | null {
  let total = 98; // zip64 end record (56) + locator (20) + end record (22)
  for (const e of entries) {
    const n = nameBytes(e);
    if (e.isDir) total += 30 + n; // local header only
    else { if (e.size === null) return null; total += 30 + n + 20 + e.size + 24; } // header + zip64 extra + data + descriptor
    total += 46 + n + 28; // central directory entry with its zip64 extra
  }
  return total;
}

const dosTime = (ms: number) => { const d = new Date(ms > 0 ? ms : Date.now()); const y = Math.max(1980, d.getUTCFullYear());
  return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() }; };

function localHeader(e: ZipEntry, name: Buffer): Buffer {
  const { time, date } = dosTime(e.mtime); const extra = e.isDir ? 0 : 20;
  const b = Buffer.alloc(30 + name.length + extra);
  b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(e.isDir ? 20 : 45, 4); b.writeUInt16LE(e.isDir ? 0x0800 : 0x0808, 6); b.writeUInt16LE(0, 8);
  b.writeUInt16LE(time, 10); b.writeUInt16LE(date, 12); /* crc and sizes stay 0: they follow the data */ b.writeUInt16LE(name.length, 26); b.writeUInt16LE(extra, 28);
  name.copy(b, 30);
  if (!e.isDir) { const o = 30 + name.length; b.writeUInt16LE(1, o); b.writeUInt16LE(16, o + 2); /* both sizes 0 for now */ }
  return b;
}
function centralEntry(e: ZipEntry, name: Buffer, crc: number, size: number, offset: number): Buffer {
  const { time, date } = dosTime(e.mtime); const b = Buffer.alloc(46 + name.length + 28);
  b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE((3 << 8) | 45, 4); b.writeUInt16LE(e.isDir ? 20 : 45, 6); b.writeUInt16LE(e.isDir ? 0x0800 : 0x0808, 8); b.writeUInt16LE(0, 10);
  b.writeUInt16LE(time, 12); b.writeUInt16LE(date, 14); b.writeUInt32LE(crc, 16); b.writeUInt32LE(0xffffffff, 20); b.writeUInt32LE(0xffffffff, 24);
  b.writeUInt16LE(name.length, 28); b.writeUInt16LE(28, 30); b.writeUInt16LE(0, 32); b.writeUInt16LE(0, 34); b.writeUInt16LE(0, 36);
  b.writeUInt32LE(e.isDir ? ((0o40755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, 38); b.writeUInt32LE(0xffffffff, 42);
  name.copy(b, 46); const o = 46 + name.length;
  b.writeUInt16LE(1, o); b.writeUInt16LE(24, o + 2); b.writeBigUInt64LE(BigInt(size), o + 4); b.writeBigUInt64LE(BigInt(size), o + 12); b.writeBigUInt64LE(BigInt(offset), o + 20);
  return b;
}
function endRecords(count: number, cdSize: number, cdOffset: number): Buffer {
  const b = Buffer.alloc(98);
  b.writeUInt32LE(0x06064b50, 0); b.writeBigUInt64LE(44n, 4); b.writeUInt16LE(45, 12); b.writeUInt16LE(45, 14); b.writeUInt32LE(0, 16); b.writeUInt32LE(0, 20);
  b.writeBigUInt64LE(BigInt(count), 24); b.writeBigUInt64LE(BigInt(count), 32); b.writeBigUInt64LE(BigInt(cdSize), 40); b.writeBigUInt64LE(BigInt(cdOffset), 48);
  b.writeUInt32LE(0x07064b50, 56); b.writeUInt32LE(0, 60); b.writeBigUInt64LE(BigInt(cdOffset + cdSize), 64); b.writeUInt32LE(1, 72);
  b.writeUInt32LE(0x06054b50, 76); b.writeUInt16LE(0, 80); b.writeUInt16LE(0, 82); b.writeUInt16LE(0xffff, 84); b.writeUInt16LE(0xffff, 86);
  b.writeUInt32LE(0xffffffff, 88); b.writeUInt32LE(0xffffffff, 92); b.writeUInt16LE(0, 96);
  return b;
}

/** Opens a file for the ZIP; one more try when the first attempt fails before any byte (a cloud hiccup should not spoil a long download). */
async function open(p: StorageProvider, id: string) {
  try { return await p.read(id); }
  catch (e) { if (e instanceof ProviderError && (e.kind === "not_found" || e.kind === "auth" || e.kind === "unsupported")) throw e; await new Promise((r) => setTimeout(r, 500)); return p.read(id); }
}

/** The ZIP as a stream, written in order and only as fast as the receiver takes it. Destroying the stream closes whatever file is being read. */
export function zipStream(p: StorageProvider, entries: ZipEntry[]): Readable {
  async function* gen(): AsyncGenerator<Buffer> {
    let offset = 0; const central: Buffer[] = [];
    for (const e of entries) {
      const name = Buffer.from(e.isDir ? `${e.name}/` : e.name, "utf8");
      if (name.length > MAX_NAME) throw new Error(`Nama terlalu panjang untuk ZIP: ${e.name.slice(0, 80)}…`);
      const start = offset; const head = localHeader(e, name); offset += head.length; yield head;
      let crc = 0; let size = 0;
      if (!e.isDir) {
        const r = await open(p, e.id!);
        try {
          for await (const chunk of r.stream as AsyncIterable<Buffer | string>) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            crc = zlib.crc32(buf, crc); size += buf.length; offset += buf.length; yield buf;
          }
        } finally { (r.stream as Readable).destroy?.(); }
        // The length announced to the browser was worked out from the sizes at planning time: a file that changed meanwhile would corrupt the ZIP, so stop.
        if (e.size !== null && size !== e.size) throw new Error(`Ukuran “${e.name}” berubah saat diunduh (${e.size} → ${size} byte). Unduh ulang.`);
        const d = Buffer.alloc(24); d.writeUInt32LE(0x08074b50, 0); d.writeUInt32LE(crc >>> 0, 4); d.writeBigUInt64LE(BigInt(size), 8); d.writeBigUInt64LE(BigInt(size), 16);
        offset += d.length; yield d;
      }
      central.push(centralEntry(e, name, crc >>> 0, size, start));
    }
    // The central directory comes after all the data, then the ZIP64 end records. It is kept in memory until now (about 100 bytes per entry).
    const cdOffset = offset; let cdSize = 0; for (const c of central) cdSize += c.length;
    for (let i = 0; i < central.length; i += 1000) yield Buffer.concat(central.slice(i, i + 1000));
    yield endRecords(entries.length, cdSize, cdOffset);
  }
  return Readable.from(gen(), { objectMode: false, highWaterMark: 1024 * 1024 });
}

/** "20261220-143205" in UTC; used when the browser or app did not say what time it is for the person. */
export const utcStamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");

/**
 * SuperDrive_{folder}_{date-time}.zip, with "_bagian-2-dari-3" for a split download. The folder is the one the person was looking at, and the time is theirs
 * (sent by the browser or app); both are cleaned up so the name is safe on every system.
 */
export function zipFileName(label: string | undefined, stamp: string | undefined, part?: { i: number; n: number }): string {
  const slug = (label ?? "").normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60).replace(/[-.]+$/g, "") || "item";
  const when = stamp && /^\d{8}-\d{6}$/.test(stamp) ? stamp : utcStamp();
  return `SuperDrive_${slug}_${when}${part && part.n > 1 ? `_bagian-${part.i}-dari-${part.n}` : ""}.zip`;
}
