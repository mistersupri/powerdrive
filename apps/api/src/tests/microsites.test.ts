import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; let sid = ""; let ws = ""; let folder = ""; let sub = ""; let secretFolder = "";
before(async () => { t = await bootstrap(); await t.register("ana"); ws = (await t.call("ana", "GET", "/auth/me")).data.activeWorkspaceId; sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "D", root: "d" })).data.id; });
after(async () => { await t.engine.stop(); await t.app.close(); });
const mkdir = async (name: string, parentId = "root") => (await t.call("ana", "POST", "/files/folders", { storageId: sid, parentId, name })).data.id as string;
const put = async (name: string, body: Buffer, parentId = "root") => {
  const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId, name, size: body.length });
  return (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, body, { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file as any;
};
const png = () => sharp({ create: { width: 64, height: 48, channels: 3, background: "#cc3366" } }).png().toBuffer();
const pub = (url: string) => t.app.inject({ method: "GET", url: `/api/v1/public/sites${url}` });
const site = (o: object = {}) => ({ slug: "ani-foto", title: "Ani Foto", tagline: "Potret dan perjalanan", storageId: sid, folderId: folder, theme: "dark", layout: "masonry", sort: "name", published: true, ...o });
let imgA: any, imgB: any, inSub: any, secret: any, doc: any;

describe("microsites", () => {
  it("need the app switched on, a folder, and a valid unique address", async () => {
    folder = await mkdir("Portofolio"); sub = await mkdir("Pernikahan", folder); secretFolder = await mkdir("Rahasia");
    imgA = await put("b-pantai.png", await png(), folder); imgB = await put("a-gunung.png", await png(), folder); inSub = await put("dalam.png", await png(), sub);
    doc = await put("catatan.txt", Buffer.from("pribadi"), folder); secret = await put("gaji.png", await png(), secretFolder);
    assert.equal((await t.call("ana", "POST", "/microsites", site())).status, 403, "off by default");
    await t.call("ana", "PATCH", "/apps/microsite/enabled", { enabled: true });
    for (const bad of [{ slug: "A" }, { slug: "api" }, { slug: "-ab-" }, { title: " " }, { theme: "tidak-ada" }, { folderId: "bukan-folder" }]) assert.equal((await t.call("ana", "POST", "/microsites", site(bad))).status >= 400, true, JSON.stringify(bad));
    const fileAsFolder = (await t.call("ana", "POST", "/microsites", site({ folderId: imgA.id }))); assert.equal(fileAsFolder.status, 400);
    const c = await t.call("ana", "POST", "/microsites", site()); assert.equal(c.status, 201, JSON.stringify(c.body)); assert.match(c.data.url, /\/p\/ani-foto$/);
    assert.equal((await t.call("ana", "POST", "/microsites", site({ title: "Lain" }))).status, 409, "address already taken");
  });
  it("show only pictures and videos of the published folder, and its sub-folders as albums", async () => {
    const d = await pub("/ani-foto"); assert.equal(d.statusCode, 200); const j = d.json().data; assert.equal(j.title, "Ani Foto"); assert.equal(j.theme.id, "dark"); assert.equal(j.layout, "masonry");
    const l = (await pub("/ani-foto/list")).json().data; assert.deepEqual(l.items.map((i: any) => `${i.kind}:${i.name}`), ["folder:Pernikahan", "image:a-gunung.png", "image:b-pantai.png"], "no text file, albums first, sorted by name");
    assert.equal(l.folder.root, true);
    const album = l.items[0]; const al = (await pub(`/ani-foto/list?folderId=${encodeURIComponent(album.id)}`)).json().data; assert.deepEqual(al.items.map((i: any) => i.name), ["dalam.png"]); assert.equal(al.folder.root, false);
  });
  it("never reveal files outside the folder or that are not media", async () => {
    assert.equal((await pub(`/ani-foto/list?folderId=${encodeURIComponent(secretFolder)}`)).statusCode, 403);
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(secret.id)}/preview`)).statusCode, 403);
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(doc.id)}/preview`)).statusCode, 404, "a text file in the folder is not part of the portfolio");
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(imgA.id)}/preview`)).statusCode, 200);
    const th = await pub(`/ani-foto/files/${encodeURIComponent(imgA.id)}/thumbnail?s=128`); assert.equal(th.statusCode, 200); assert.match(String(th.headers["content-type"]), /image/);
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(inSub.id)}/preview`)).statusCode, 200, "files of sub-folders are reachable");
  });
  it("allow downloads only when the owner chose so", async () => {
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(imgA.id)}/download`)).statusCode, 403);
    const id = (await t.call("ana", "GET", "/microsites")).data.sites[0].id;
    assert.equal((await t.call("ana", "PUT", `/microsites/${id}`, site({ allowDownload: true, sort: "newest" }))).status, 200);
    assert.equal((await pub(`/ani-foto/files/${encodeURIComponent(imgA.id)}/download`)).statusCode, 200);
  });
  it("provide a cover picture for link previews and page meta tags", async () => {
    const c = await pub("/ani-foto/cover"); assert.equal(c.statusCode, 200); assert.match(String(c.headers["content-type"]), /image/);
    const { siteHead } = await import("../modules/microsites.ts");
    const html = siteHead("ani-foto", "<html><head><title>X</title></head><body></body></html>")!; assert.match(html, /<title>Ani Foto<\/title>/); assert.match(html, /og:image/); assert.equal(siteHead("tidak-ada", "<head></head>"), null);
  });
  it("go offline when unpublished, switched off, or when public links are disabled", async () => {
    const id = (await t.call("ana", "GET", "/microsites")).data.sites[0].id;
    await t.call("ana", "PUT", `/microsites/${id}`, site({ published: false })); assert.equal((await pub("/ani-foto")).statusCode, 404); assert.equal((await pub("/ani-foto/list")).statusCode, 404);
    await t.call("ana", "PUT", `/microsites/${id}`, site({ published: true })); assert.equal((await pub("/ani-foto")).statusCode, 200);
    await t.call("ana", "PATCH", "/apps/microsite/enabled", { enabled: false }); assert.equal((await pub("/ani-foto")).statusCode, 404);
    await t.call("ana", "PATCH", "/apps/microsite/enabled", { enabled: true }); assert.equal((await pub("/ani-foto")).statusCode, 200);
    await t.call("ana", "PATCH", "/admin/settings", { guest: { allowLinks: false } }); assert.equal((await pub("/ani-foto")).statusCode, 404); await t.call("ana", "PATCH", "/admin/settings", { guest: { allowLinks: true } });
  });
  it("can be changed or deleted only by their maker or an admin, and use shared themes", async () => {
    const id = (await t.call("ana", "GET", "/microsites")).data.sites[0].id;
    await t.register("eve"); assert.equal((await t.call("eve", "DELETE", `/microsites/${id}`)).status, 404, "another workspace cannot see it"); assert.equal(((await t.call("eve", "GET", "/microsites")).data.sites as any[]).length, 0);
    const th = (await t.call("ana", "POST", "/themes", { name: "Merek", base: "light", colors: { canvas: "#ffffff", surface: "#ffffff", ink: "#111111", primary: "#aa2200" }, shared: true })).data;
    assert.equal((await t.call("ana", "PUT", `/microsites/${id}`, site({ theme: th.id }))).status, 200); assert.equal((await pub("/ani-foto")).json().data.theme.colors.primary, "#aa2200");
    await t.call("ana", "DELETE", `/themes/${th.id}`); assert.equal((await pub("/ani-foto")).json().data.theme.id, "dark", "falls back when the theme is deleted");
    assert.equal((await t.call("ana", "DELETE", `/microsites/${id}`)).status, 200); assert.equal((await pub("/ani-foto")).statusCode, 404);
  });
});
