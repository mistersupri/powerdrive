import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; let sid = ""; let ws = "";
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
before(async () => { t = await bootstrap(); await t.register("ana"); ws = (await t.call("ana", "GET", "/auth/me")).data.activeWorkspaceId; sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "D", root: "d" })).data.id; });
after(async () => { await t.engine.stop(); await t.app.close(); });

const put = async (name: string, body: Buffer) => {
  const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name, size: body.length });
  return (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, body, { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file as any;
};
const finish = async (id: string) => { let j: any; await t.wait(async () => { j = (await t.call("ana", "GET", `/converter/jobs/${id}`)).data; return j.status === "done" || j.status === "failed"; }, 60_000); return j; };
const png = (w = 200, h = 100) => sharp({ create: { width: w, height: h, channels: 3, background: "#3366cc" } }).png().toBuffer();

describe("converter", () => {
  it("is off until an admin switches it on", async () => {
    const f = await put("a.png", await png());
    assert.equal((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: f.id, format: "webp" })).status, 403);
    assert.equal((await t.call("ana", "PATCH", "/apps/converter/enabled", { enabled: true })).status, 200);
  });
  it("converts a picture beside the original, with a new name, and leaves the original alone", async () => {
    const f = await put("foto.png", await png(400, 200));
    const r = await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: f.id, format: "jpg", options: { quality: 70, width: 100 } }); assert.equal(r.status, 202, JSON.stringify(r.body));
    const j = await finish(r.data.id); assert.equal(j.status, "done", j.error); assert.equal(j.output.name, "foto.jpg");
    const dl = (await t.call("ana", "GET", `/files/${sid}/${j.output.id}/download`)).res;
    const meta = await sharp(dl.rawPayload).metadata(); assert.equal(meta.format, "jpeg"); assert.equal(meta.width, 100); assert.equal(meta.height, 50);
    const again = await finish((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: f.id, format: "jpg" })).data.id); assert.equal(again.output.name, "foto (2).jpg", "a taken name gets a number");
    const list = (await t.call("ana", "GET", `/files?storageId=${sid}&folderId=root`)).data.items as any[]; assert.ok(list.some((x) => x.name === "foto.png"));
  });
  it("lists the formats for a file and refuses what does not fit", async () => {
    const f = (await t.call("ana", "GET", "/converter/formats?name=x.png")).data; assert.equal(f.kind, "image"); assert.ok(f.formats.includes("webp") && !f.formats.includes("mp4"));
    assert.equal((await t.call("ana", "GET", "/converter/formats?name=x.docx")).data.formats.length, 0, "documents need Collabora");
    const p = await put("b.png", await png());
    assert.equal((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: p.id, format: "mp4" })).status, 400);
    const txt = await put("n.txt", Buffer.from("hi")); assert.equal((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: txt.id, format: "pdf" })).status, 400);
  });
  it("reports a failure for a file that is not really an image, without leaving anything behind", async () => {
    const bad = await put("rusak.png", Buffer.from("bukan gambar"));
    const j = await finish((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: bad.id, format: "webp" })).data.id); assert.equal(j.status, "failed"); assert.ok(j.error);
    assert.ok(!((await t.call("ana", "GET", `/files?storageId=${sid}&folderId=root`)).data.items as any[]).some((x) => x.name === "rusak.webp"));
  });
  it("keeps jobs private to their owner's workspace", async () => {
    await t.register("eve"); const f = await put("c.png", await png()); const j = (await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: f.id, format: "webp" })).data;
    assert.equal((await t.call("eve", "GET", `/converter/jobs/${j.id}`)).status, 404);
    assert.equal(((await t.call("eve", "GET", "/converter/jobs")).data.jobs as any[]).length, 0);
    assert.equal((await t.call("eve", "POST", "/converter/jobs", { storageId: sid, fileId: f.id, format: "webp" })).status >= 400, true);
  });
  it("converts audio and video with ffmpeg", { skip: !hasFfmpeg }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sd-test-")); const clip = path.join(dir, "c.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-pix_fmt", "yuv420p", clip]);
    const v = await put("klip.mp4", fs.readFileSync(clip));
    for (const [fmt, ext] of [["mp3", "mp3"], ["gif", "gif"], ["webm", "webm"]] as const) {
      const j = await finish((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: v.id, format: fmt })).data.id); assert.equal(j.status, "done", `${fmt}: ${j.error}`); assert.equal(j.output.name, `klip.${ext}`); assert.ok(j.output.size > 0);
    }
    const a = await finish((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: (await t.call("ana", "GET", `/files?storageId=${sid}&folderId=root`)).data.items.find((x: any) => x.name === "klip.mp3").id, format: "wav" })).data.id);
    assert.equal(a.status, "done", a.error); assert.equal(a.output.name, "klip.wav");
  });
  it("sends documents to Collabora for PDF", async () => {
    let got = ""; const srv = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got = `${req.method} ${req.url} ${/filename="laporan.docx"/.test(b)}`; res.setHeader("content-type", "application/pdf"); res.end("%PDF-fake"); }); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      await t.call("ana", "PATCH", "/apps/collabora/enabled", { enabled: true }); await t.call("ana", "PUT", "/apps/collabora/config", { url });
      assert.deepEqual((await t.call("ana", "GET", "/converter/formats?name=laporan.docx")).data.formats, ["pdf"]);
      const d = await put("laporan.docx", Buffer.from("PK-fake"));
      const j = await finish((await t.call("ana", "POST", "/converter/jobs", { storageId: sid, fileId: d.id, format: "pdf" })).data.id); assert.equal(j.status, "done", j.error); assert.equal(j.output.name, "laporan.pdf");
      assert.equal(got, "POST /cool/convert-to/pdf true");
    } finally { srv.close(); }
  });
});
