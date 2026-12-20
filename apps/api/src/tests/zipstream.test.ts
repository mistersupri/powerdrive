import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { planZip, splitEntries, uniqueNames, zipLength, zipStream } from "../modules/zipstream.ts";
import type { RemoteFile, StorageProvider } from "../providers/types.ts";

/** A tiny in-memory storage: a tree of folders and files with random contents. */
function fakeStorage() {
  const content = new Map<string, Buffer>(); const kids = new Map<string, RemoteFile[]>();
  let n = 0;
  const file = (parent: string, name: string, size: number, knownSize = true): RemoteFile => {
    const id = `f${++n}`; content.set(id, size ? crypto.randomBytes(size) : Buffer.alloc(0));
    const f: RemoteFile = { id, parentId: parent, name, isFolder: false, mimeType: null, size: knownSize ? size : null, modifiedAt: "2026-03-04T05:06:08Z", createdAt: null, checksum: null, version: "1", hasThumbnail: false };
    kids.set(parent, [...(kids.get(parent) ?? []), f]); return f;
  };
  const folder = (parent: string, name: string): RemoteFile => {
    const id = `d${++n}`; kids.set(id, []);
    const f: RemoteFile = { id, parentId: parent, name, isFolder: true, mimeType: null, size: null, modifiedAt: "2026-03-04T05:06:08Z", createdAt: null, checksum: null, version: "1", hasThumbnail: false };
    kids.set(parent, [...(kids.get(parent) ?? []), f]); return f;
  };
  const p = {
    async list(id: string, o: { pageToken?: string | null; limit?: number } = {}) { const all = kids.get(id) ?? []; const s = Number(o.pageToken ?? 0), l = o.limit ?? 200; return { items: all.slice(s, s + l), nextPageToken: s + l < all.length ? String(s + l) : null }; },
    async read(id: string) { const b = content.get(id)!; return { stream: Readable.from([b.subarray(0, Math.ceil(b.length / 2)), b.subarray(Math.ceil(b.length / 2))].filter((x) => x.length)), size: b.length, mimeType: null }; },
  } as unknown as StorageProvider;
  return { p, file, folder, content };
}
const bufferOf = async (s: Readable) => { const parts: Buffer[] = []; for await (const c of s) parts.push(c as Buffer); return Buffer.concat(parts); };
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** Reads a ZIP with Python's zipfile, an extractor that shares no code with ours. */
function readWithPython(zip: Buffer): { names: string[]; hashes: Record<string, string>; ok: boolean; error?: string } {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zt-")), "t.zip"); fs.writeFileSync(f, zip);
  const code = "import zipfile,sys,json,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nbad=z.testzip()\nprint(json.dumps({'ok': bad is None, 'names': z.namelist(), 'hashes': {n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if not n.endswith('/')}}))";
  const r = spawnSync("python3", ["-I", "-c", code, f], { encoding: "utf8" });
  if (r.status !== 0) return { names: [], hashes: {}, ok: false, error: r.stderr };
  return JSON.parse(r.stdout);
}
const hasPython = spawnSync("python3", ["--version"]).status === 0;
const hasUnzip = spawnSync("unzip", ["-v"]).status === 0;

describe("stored ZIP writer", { skip: !hasPython && "python3 is needed to check the output with an independent reader" }, () => {
  it("produces a valid archive of exactly the announced length, with folders, empty files and unicode names", async () => {
    const s = fakeStorage(); const root = "root";
    const a = s.file(root, "foto 😀 é.jpg", 300_000); const empty = s.file(root, "kosong.txt", 0);
    const d = s.folder(root, "Album"); const inner = s.file(d.id, "dalam.bin", 70_000); const sub = s.folder(d.id, "Sub"); const deep = s.file(sub.id, "dalam-sekali.txt", 5);
    s.folder(root, "Folder kosong");
    const plan = await planZip(s.p, [a, empty, d]);
    assert.equal(plan.files, 4); assert.equal(plan.folders, 2, "Album and Sub were walked");
    assert.deepEqual(plan.entries.map((e) => e.name).sort(), ["Album/Sub/dalam-sekali.txt", "Album/dalam.bin", "foto 😀 é.jpg", "kosong.txt"]);
    const buf = await bufferOf(zipStream(s.p, plan.entries));
    assert.equal(buf.length, zipLength(plan.entries), "the announced Content-Length is exact");
    const z = readWithPython(buf); assert.equal(z.error, undefined); assert.equal(z.ok, true);
    assert.equal(z.hashes["foto 😀 é.jpg"], sha(s.content.get(a.id)!)); assert.equal(z.hashes["Album/dalam.bin"], sha(s.content.get(inner.id)!));
    // A second, unrelated reader (the system's unzip) agrees.
    if (hasUnzip) { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zu-")), "t.zip"); fs.writeFileSync(f, buf); const u = spawnSync("unzip", ["-tq", f], { encoding: "utf8" }); assert.equal(u.status, 0, u.stdout + u.stderr); }
    assert.equal(z.hashes["Album/Sub/dalam-sekali.txt"], sha(s.content.get(deep.id)!)); assert.equal(z.hashes["kosong.txt"], sha(Buffer.alloc(0)));
  });
  it("lists an empty folder as a folder entry and writes a valid empty archive", async () => {
    const s = fakeStorage(); const e = s.folder("root", "Kosong"); const f = s.folder("root", "Ada"); s.file(f.id, "x.txt", 3);
    const plan = await planZip(s.p, [e, f]); const z = readWithPython(await bufferOf(zipStream(s.p, plan.entries)));
    assert.deepEqual(z.names.sort(), ["Ada/x.txt", "Kosong/"]);
    const none = await bufferOf(zipStream(s.p, [])); assert.equal(none.length, zipLength([])); assert.equal(readWithPython(none).ok, true);
  });
  it("gives equal top-level names distinct names inside the ZIP", () => { assert.deepEqual(uniqueNames(["a.txt", "a.txt", "b", "b"]), ["a.txt", "a (2).txt", "b", "b (2)"]); });
  it("has no length when a size is unknown, and refuses to finish a file that changed size", async () => {
    const s = fakeStorage(); const g = s.file("root", "dokumen-google", 1000, false); const h = s.file("root", "biasa.bin", 1000);
    const plan = await planZip(s.p, [g, h]); assert.equal(plan.unknownSizes, 1); assert.equal(zipLength(plan.entries), null);
    assert.equal(readWithPython(await bufferOf(zipStream(s.p, plan.entries))).ok, true, "still a valid archive without an announced length");
    const wrong = plan.entries.map((e) => (e.name === "biasa.bin" ? { ...e, size: 999 } : e));
    await assert.rejects(bufferOf(zipStream(s.p, wrong)), /berubah/);
  });
  it("splits a selection into parts of whole files, each a valid archive of exact length", async () => {
    const s = fakeStorage(); const files = [400_000, 300_000, 900_000, 100_000, 100_000].map((n, i) => s.file("root", `p${i}.bin`, n));
    const plan = await planZip(s.p, files); const parts = splitEntries(plan.entries, 500_000);
    assert.deepEqual(parts.map((x) => x.map((e) => e.name)), [["p0.bin"], ["p1.bin"], ["p2.bin"], ["p3.bin", "p4.bin"]]);
    for (const part of parts) { const b = await bufferOf(zipStream(s.p, part)); assert.equal(b.length, zipLength(part)); assert.equal(readWithPython(b).ok, true); }
    assert.equal(splitEntries(plan.entries, 0).length, 1); assert.equal(splitEntries([], 100).length, 1);
  });
  it("stops reading the current file when the receiver goes away", async () => {
    const s = fakeStorage(); const big = s.file("root", "besar.bin", 5_000_000); const plan = await planZip(s.p, [big]);
    let closed = false; const origRead = s.p.read.bind(s.p);
    (s.p as any).read = async (id: string) => { const r = await origRead(id); r.stream.on("close", () => { closed = true; }); return r; };
    const stream = zipStream(s.p, plan.entries); for await (const _ of stream) { break; } stream.destroy();
    await new Promise((r) => setTimeout(r, 50)); assert.equal(closed, true);
  });
});
