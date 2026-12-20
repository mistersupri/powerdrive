import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout.includes("libx265");
let t: Awaited<ReturnType<typeof bootstrap>>; let sid = "";
const probe = (f: string) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", f], { encoding: "utf8" }).stdout);

before(async () => { t = await bootstrap(); await t.register("ana"); await t.register("ben"); sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "V", root: "v" })).data.id; });
after(async () => { await t.engine.stop(); await t.app.close(); });
const upload = async (name: string, body: Buffer) => { const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name, size: body.length }); return (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, body, { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file; };

describe("compatible copy of a video the browser cannot play", { skip: !hasFfmpeg && "ffmpeg with libx265 is needed to make an HEVC test video" }, () => {
  it("converts an iPhone-style HEVC .mov to H.264/AAC MP4, reports progress, and serves it with ranges", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-")); const src = path.join(dir, "IMG_0001.MOV");
    const mk = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx265", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", src]);
    assert.equal(mk.status, 0, String(mk.stderr)); assert.equal(probe(src).streams.find((s: any) => s.codec_type === "video").codec_name, "hevc", "the test video really is HEVC");
    const f = await upload("IMG_0001.MOV", fs.readFileSync(src));
    assert.equal((await t.call("ana", "GET", `/files/${sid}/${f.id}/compat-video`)).data.status, "none");
    assert.equal((await t.call("ana", "GET", `/files/${sid}/${f.id}/compat.mp4`)).status, 404, "not served before it exists");
    const start = await t.call("ana", "POST", `/files/${sid}/${f.id}/compat-video`); assert.equal(start.status, 200); assert.ok(["working", "ready"].includes(start.data.status));
    await t.wait(async () => (await t.call("ana", "GET", `/files/${sid}/${f.id}/compat-video`)).data.status === "ready", 60_000);
    const full = await t.call("ana", "GET", `/files/${sid}/${f.id}/compat.mp4`);
    assert.equal(full.status, 200); assert.equal(full.res.headers["content-type"], "video/mp4"); assert.equal(full.res.headers["accept-ranges"], "bytes");
    const out = path.join(dir, "out.mp4"); fs.writeFileSync(out, full.res.rawPayload); const info = probe(out);
    const v = info.streams.find((s: any) => s.codec_type === "video"); const a = info.streams.find((s: any) => s.codec_type === "audio");
    assert.equal(v.codec_name, "h264"); assert.equal(v.pix_fmt, "yuv420p"); assert.equal(a.codec_name, "aac"); assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.3, `duration ${info.format.duration}`);
    // "faststart": the index (moov) comes before the media data, so playback starts before the whole file arrived.
    const head = full.res.rawPayload.subarray(0, 4096).toString("latin1"); assert.ok(head.includes("moov") && head.indexOf("moov") < (full.res.rawPayload.indexOf("mdat")), "moov before mdat");
    const part = await t.call("ana", "GET", `/files/${sid}/${f.id}/compat.mp4`, undefined, { range: "bytes=0-99" });
    assert.equal(part.status, 206); assert.equal(part.res.rawPayload.length, 100); assert.match(String(part.res.headers["content-range"]), /^bytes 0-99\/\d+$/);
    assert.equal((await t.call("ana", "GET", `/files/${sid}/${f.id}/compat.mp4`, undefined, { range: "bytes=99999999-" })).status, 416);
    // Asking again does not convert twice.
    assert.equal((await t.call("ana", "POST", `/files/${sid}/${f.id}/compat-video`)).data.status, "ready");
  });
  it("reports a clear failure for a file that is no video, and refuses other people and non-videos", async () => {
    const bad = await upload("rusak.mov", Buffer.from("ini bukan video sama sekali"));
    await t.call("ana", "POST", `/files/${sid}/${bad.id}/compat-video`);
    await t.wait(async () => (await t.call("ana", "GET", `/files/${sid}/${bad.id}/compat-video`)).data.status === "failed", 30_000);
    const st = (await t.call("ana", "GET", `/files/${sid}/${bad.id}/compat-video`)).data; assert.match(st.error, /Konversi gagal/);
    const doc = await upload("catatan.txt", Buffer.from("halo")); assert.equal((await t.call("ana", "POST", `/files/${sid}/${doc.id}/compat-video`)).status, 400);
    assert.equal((await t.call("ben", "POST", `/files/${sid}/${bad.id}/compat-video`)).status, 403, "another workspace cannot use it");
  });
});
