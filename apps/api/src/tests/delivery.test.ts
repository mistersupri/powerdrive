import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; let sid = "";
before(async () => {
  t = await bootstrap(); await t.register("ana");
  sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "S", root: "s" })).data.id;
});
after(async () => { await t.engine.stop(); await t.app.close(); });

const put = (id: string, off: number, b: Buffer) => t.call("ana", "PATCH", `/uploads/${id}`, b, { "upload-offset": String(off), "content-type": "application/octet-stream" });

describe("resumable upload", () => {
  it("continues from the server's offset after an interruption, and the file is byte-identical", async () => {
    const data = crypto.randomBytes(1_000_000);
    const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name: "r.bin", size: data.length });
    await put(c.data.id, 0, data.subarray(0, 400_000));
    // "Connection lost": client forgets progress and asks where to continue.
    const st = await t.call("ana", "GET", `/uploads/${c.data.id}`);
    assert.equal(st.data.offset, 400_000); assert.equal(st.data.status, "RECEIVING");
    // Re-sending an already-accepted range is refused with the real offset instead of corrupting the file.
    assert.equal((await put(c.data.id, 0, data.subarray(0, 400_000))).body.error.code, "OFFSET_MISMATCH");
    const last = await put(c.data.id, 400_000, data.subarray(400_000));
    // The last chunk's response already carries the final state (no polling needed for local storage).
    assert.equal(last.data.status, "DONE");
    const dl = await t.call("ana", "GET", `/files/${sid}/${last.data.file.id}/download`);
    assert.deepEqual(dl.res.rawPayload, data);
  });
});

describe("zip downloads", () => {
  it("streams several selected files and folders as one ZIP, disambiguating equal names", async () => {
    const mk = async (name: string, body: string, parent = "root") => { const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: parent, name, size: body.length }); return (await put(c.data.id, 0, Buffer.from(body))).data.file; };
    const folder = (await t.call("ana", "POST", "/files/folders", { storageId: sid, name: "Dir" })).data;
    const a = await mk("a.txt", "AAA"); const inner = await mk("in.txt", "INNER", folder.id);
    const body = `storageId=${sid}&id=${encodeURIComponent(a.id)}&id=${encodeURIComponent(folder.id)}`;
    assert.ok(inner.id);
    const res = await t.app.inject({ method: "POST", url: "/api/v1/files/zip", payload: body, headers: { "content-type": "application/x-www-form-urlencoded", cookie: (await login()), origin: "http://localhost:5173" } });
    assert.equal(res.statusCode, 200); assert.equal(res.headers["content-type"], "application/zip");
    const z = res.rawPayload; assert.equal(z.subarray(0, 2).toString(), "PK");
    for (const n of ["a.txt", "Dir/in.txt"]) assert.ok(z.includes(Buffer.from(n)), n);
  });
});

describe("zip by ticket (what the Android download manager uses: a plain GET)", () => {
  it("hands out a ticket for several items and serves the same ZIP on GET, only to whoever asked", async () => {
    const mk = async (name: string, body: string, parent = "root") => { const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: parent, name, size: body.length }); return (await put(c.data.id, 0, Buffer.from(body))).data.file; };
    const folder = (await t.call("ana", "POST", "/files/folders", { storageId: sid, name: "Tiket" })).data;
    const f1 = await mk("t1.txt", "SATU"); await mk("t2.txt", "DUA", folder.id);
    const tk = await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [f1.id, folder.id] });
    assert.equal(tk.status, 200); assert.match(tk.data.path, /^\/api\/v1\/files\/zip\/[\w-]+$/);
    const got = await t.call("ana", "GET", tk.data.path.replace("/api/v1", ""));
    assert.equal(got.status, 200); assert.equal(got.res.headers["content-type"], "application/zip");
    for (const n of ["t1.txt", "Tiket/t2.txt"]) assert.ok(got.res.rawPayload.includes(Buffer.from(n)), n);
    assert.equal(got.res.rawPayload.subarray(0, 2).toString(), "PK");
    // A single folder is zipped behind its ordinary download address.
    const one = await t.call("ana", "GET", `/files/${sid}/${folder.id}/download`);
    assert.equal(one.res.headers["content-type"], "application/zip"); assert.ok(one.res.rawPayload.includes(Buffer.from("Tiket/t2.txt")) || one.res.rawPayload.includes(Buffer.from("t2.txt")));
    await t.register("bob");
    assert.equal((await t.call("bob", "GET", tk.data.path.replace("/api/v1", ""))).status, 404, "somebody else cannot use the ticket");
    assert.equal((await t.call("ana", "GET", "/files/zip/tidak-ada")).status, 404);
  });
});

describe("download plan, naming and parts", () => {
  const mk = async (name: string, body: Buffer, parent = "root") => { const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: parent, name, size: body.length }); return (await put(c.data.id, 0, body)).data.file; };
  it("tells what a download holds, announces the exact size, and names the ZIP after the folder and the person's own time", async () => {
    const dir = (await t.call("ana", "POST", "/files/folders", { storageId: sid, name: "Foto 2026" })).data;
    const a = await mk("a.bin", crypto.randomBytes(300_000), dir.id); const b = await mk("b.bin", crypto.randomBytes(120_000), dir.id);
    const plan = await t.call("ana", "POST", "/files/download-plan", { storageId: sid, id: [dir.id] });
    assert.equal(plan.status, 200); assert.deepEqual([plan.data.files, plan.data.folders, plan.data.bytes, plan.data.unknownSizes, plan.data.truncated], [2, 1, 420_000, 0, false]);
    assert.equal(plan.data.fileList.length, 2); assert.deepEqual(plan.data.fileList.map((f: any) => f.name).sort(), ["a.bin", "b.bin"]);
    assert.ok(plan.data.zipBytes > 420_000 && Object.keys(plan.data.parts).length === 4);
    const tk = await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [dir.id], planId: plan.data.planId, label: "Foto 2026", stamp: "20261220-143205" });
    assert.equal(tk.data.parts.length, 1); assert.equal(tk.data.name, "SuperDrive_Foto-2026_20261220-143205.zip"); assert.equal(tk.data.parts[0].bytes, plan.data.zipBytes);
    const got = await t.call("ana", "GET", tk.data.path.replace("/api/v1", ""));
    assert.equal(got.res.headers["content-type"], "application/zip");
    assert.equal(Number(got.res.headers["content-length"]), got.res.rawPayload.length, "the announced length is what arrives");
    assert.equal(got.res.rawPayload.length, plan.data.zipBytes);
    assert.match(String(got.res.headers["content-disposition"]), /SuperDrive_Foto-2026_20261220-143205\.zip/);
    for (const n of ["Foto 2026/a.bin", "Foto 2026/b.bin"]) assert.ok(got.res.rawPayload.includes(Buffer.from(n.split("/")[1]!)), n);
    assert.ok(a.id && b.id);
    // Names are cleaned up and a made-up clock value is ignored.
    const odd = await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [dir.id], label: "../../etc/pa ss:wd?*", stamp: "20261220-143205" });
    assert.match(odd.data.name, /^SuperDrive_etc-pa-ss-wd_20261220-143205\.zip$/);
    assert.equal((await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [dir.id], stamp: "besok" })).status, 400);
  });
  it("splits a download into parts of whole files, each its own ticket", async () => {
    const dir = (await t.call("ana", "POST", "/files/folders", { storageId: sid, name: "Besar" })).data;
    const ids: string[] = []; for (let i = 0; i < 3; i++) ids.push((await mk(`b${i}.bin`, crypto.randomBytes(6 * 1024 * 1024), dir.id)).id);
    const tk = await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [dir.id], label: "Besar", stamp: "20261220-143205", partBytes: 10 * 1024 * 1024 });
    assert.equal(tk.data.parts.length, 3); assert.deepEqual(tk.data.parts.map((x: any) => x.name), [1, 2, 3].map((i) => `SuperDrive_Besar_20261220-143205_bagian-${i}-dari-3.zip`));
    for (const part of tk.data.parts) { const r = await t.call("ana", "GET", part.path.replace("/api/v1", "")); assert.equal(r.res.rawPayload.length, part.bytes); assert.equal(Number(r.res.headers["content-length"]), part.bytes); }
    assert.equal((await t.call("ana", "POST", "/files/zip-ticket", { storageId: sid, id: [dir.id], partBytes: 1000 })).status, 400, "parts smaller than 10 MB are refused");
  });
  it("works over a real connection too (a POST's own close event must not cancel the planning)", async () => {
    const dir = (await t.call("ana", "POST", "/files/folders", { storageId: sid, name: "Lewat HTTP" })).data; await mk("x.bin", crypto.randomBytes(50_000), dir.id);
    await t.app.listen({ port: 0, host: "127.0.0.1" }); const base = `http://127.0.0.1:${(t.app.server.address() as any).port}`;
    const H = { cookie: await login(), "x-requested-with": "superdrive", "content-type": "application/json" };
    const plan = await (await fetch(`${base}/api/v1/files/download-plan`, { method: "POST", headers: H, body: JSON.stringify({ storageId: sid, id: [dir.id] }) })).json() as any;
    assert.equal(plan.data.files, 1); assert.equal(plan.data.bytes, 50_000);
    const tk = await (await fetch(`${base}/api/v1/files/zip-ticket`, { method: "POST", headers: H, body: JSON.stringify({ storageId: sid, id: [dir.id], planId: plan.data.planId }) })).json() as any;
    const res = await fetch(base + tk.data.path, { headers: H }); const body = Buffer.from(await res.arrayBuffer());
    assert.equal(body.length, Number(res.headers.get("content-length"))); assert.equal(body.length, tk.data.parts[0].bytes); assert.ok(body.includes(Buffer.from("x.bin")));
    // Planned again without a plan id (a client that has none) gives the same ZIP.
    const again = await (await fetch(`${base}/api/v1/files/zip-ticket`, { method: "POST", headers: H, body: JSON.stringify({ storageId: sid, id: [dir.id] }) })).json() as any;
    assert.equal(again.data.parts[0].bytes, tk.data.parts[0].bytes);
  });
  it("keeps plans and tickets to whoever asked for them", async () => {
    await t.register("bob"); const f = await mk("rahasia.txt", Buffer.from("x"));
    const plan = await t.call("ana", "POST", "/files/download-plan", { storageId: sid, id: [f.id] });
    assert.equal((await t.call("bob", "POST", "/files/download-plan", { storageId: sid, id: [f.id] })).status, 404, "another workspace cannot even plan it");
    assert.equal((await t.call("bob", "POST", "/files/zip-ticket", { storageId: sid, id: [f.id], planId: plan.data.planId })).status, 404);
  });
});

async function login() {
  const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/login", payload: JSON.stringify({ email: "ana@example.com", password: "password123" }), headers: { "content-type": "application/json", "x-requested-with": "superdrive" } });
  return String(r.headers["set-cookie"]).split(";")[0]!;
}
