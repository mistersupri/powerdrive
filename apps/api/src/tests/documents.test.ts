import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; let sid = "";
before(async () => { t = await bootstrap(); await t.register("ana"); await t.register("ben"); sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "D", root: "d" })).data.id; });
after(async () => { await t.engine.stop(); await t.app.close(); });
const names = async () => ((await t.call("ana", "GET", `/files?storageId=${sid}&folderId=root`)).data.items as any[]).map((i) => i.name).sort();
const text = async (id: string) => (await t.call("ana", "GET", `/files/${sid}/${id}/preview`)).res.body as string;

describe("new documents and the text editor", () => {
  it("creates Markdown and plain-text documents with sensible names", async () => {
    const md = await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "markdown" });
    assert.equal(md.status, 200); assert.equal(md.data.name, "Dokumen baru.md"); assert.equal(md.data.mimeType, "text/markdown");
    assert.equal(await text(md.data.id), "# Dokumen baru\n\n");
    assert.equal((await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "markdown" })).data.name, "Dokumen baru (2).md", "a taken name gets a number");
    assert.equal((await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "text" })).data.name, "Catatan baru.txt");
    assert.equal((await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "markdown", name: "Rapat Senin" })).data.name, "Rapat Senin.md", "an extension is added when missing");
    assert.equal((await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "text", name: "log.txt", text: "isi awal" })).data.size, 8);
    assert.equal((await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "text", name: "a/b" })).status, 400);
    assert.equal((await t.call("ben", "POST", "/files/new-document", { storageId: sid, kind: "text" })).status, 404, "only people with access");
  });
  it("saves edits, keeps the old text in the trash, and refuses to overwrite a newer version", async () => {
    const f = (await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "markdown", name: "Catatan Rapat", text: "# Versi 1\n" })).data;
    const saved = await t.call("ana", "PUT", `/files/${sid}/${f.id}/text`, { text: "# Versi 2\n\nIsi baru dengan é 😀\n", expectVersion: f.version });
    assert.equal(saved.status, 200); assert.equal(saved.data.name, "Catatan Rapat.md");
    assert.equal(await text(saved.data.id), "# Versi 2\n\nIsi baru dengan é 😀\n");
    assert.equal((await names()).filter((n) => n.startsWith("Catatan Rapat")).length, 1, "no temporary file is left behind");
    const trash = (await t.call("ana", "GET", "/trash")).data; const items = (trash.items ?? trash) as any[];
    assert.ok(items.some((i) => i.name === "Catatan Rapat.md"), "the previous text is recoverable from the trash");
    // The editor still holds the first version: saving it must not overwrite what was saved since.
    const stale = await t.call("ana", "PUT", `/files/${sid}/${f.id}/text`, { text: "timpa", expectVersion: f.version });
    assert.ok([404, 409].includes(stale.status), `stale save refused (${stale.status})`);
    assert.equal(await text(saved.data.id), "# Versi 2\n\nIsi baru dengan é 😀\n");
    const second = await t.call("ana", "PUT", `/files/${sid}/${saved.data.id}/text`, { text: "ketiga", expectVersion: "versi-lama-yang-salah" });
    assert.equal(second.status, 409); assert.equal(second.body.error.code, "STALE_VERSION");
    assert.equal((await t.call("ana", "PUT", `/files/${sid}/${saved.data.id}/text`, { text: "ketiga" })).status, 200, "without a version the last save wins");
  });
  it("only edits text files, within the size limit", async () => {
    const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name: "foto.jpg", size: 3 });
    const img = (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, Buffer.from("abc"), { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file;
    assert.equal((await t.call("ana", "PUT", `/files/${sid}/${img.id}/text`, { text: "x" })).status, 400);
    const f = (await t.call("ana", "POST", "/files/new-document", { storageId: sid, kind: "text" })).data;
    assert.equal((await t.call("ana", "PUT", `/files/${sid}/${f.id}/text`, { text: "a".repeat(2 * 1024 * 1024 + 1) })).status, 400);
  });
});
