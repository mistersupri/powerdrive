import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; let sid = ""; let file: any; let ws = "";
const OCT = { "content-type": "application/octet-stream" };
before(async () => {
  t = await bootstrap(); await t.register("ana");
  ws = (await t.call("ana", "GET", "/auth/me")).data.activeWorkspaceId;
  sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "D", root: "d" })).data.id;
  const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name: "Laporan.docx", size: 5 });
  file = (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, Buffer.from("ABCDE"), { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file;
  const inv = await t.call("ana", "POST", `/workspaces/${ws}/invitations`, { email: "viv@example.com", role: "VIEWER" });
  await t.register("viv", { invitationToken: new URL(inv.data.link).searchParams.get("invitation") });
});
after(async () => { await t.engine.stop(); await t.app.close(); });
const session = (u = "ana") => t.call(u, "POST", "/collabora/session", { storageId: sid, fileId: file.id });
const info = (key: string, tok: string) => t.call("", "GET", `/wopi/files/${key}?access_token=${tok}`);
const keyOf = (src: string) => decodeURIComponent(new URL(src).searchParams.get("WOPISrc")!).split("/wopi/files/")[1]!;

describe("Collabora Online (WOPI)", () => {
  it("needs the app switched on and a server address", async () => {
    assert.equal((await session()).status, 400);
    assert.equal((await t.call("ana", "PUT", "/apps/collabora/config", { url: "ftp://x" })).status, 400);
    assert.equal((await t.call("ana", "PUT", "/apps/collabora/config", { url: "https://u:p@x.example.com" })).status, 400, "no credentials in the address");
    assert.equal((await t.call("viv", "PUT", "/apps/collabora/config", { url: "https://office.example.com" })).status, 403);
    assert.equal((await t.call("ana", "PUT", "/apps/collabora/config", { url: "https://office.example.com/" })).status, 200);
    assert.equal((await session()).status, 400, "still off");
    await t.call("ana", "PATCH", "/apps/collabora/enabled", { enabled: true });
    const a = (await t.call("ana", "GET", "/apps")).data.apps.find((x: any) => x.id === "collabora");
    assert.equal(a.enabled, true); assert.equal(a.config.url, "https://office.example.com"); assert.ok(a.fileActions[0].ext.includes("docx"));
    assert.equal((await t.call("viv", "GET", "/apps")).data.apps.find((x: any) => x.id === "collabora").config, undefined, "members never see settings");
  });
  it("opens a file: token, editor address and what Collabora asks back", async () => {
    const s = await session(); assert.equal(s.status, 200); assert.equal(s.data.canWrite, true); assert.match(s.data.src, /^https:\/\/office\.example\.com\/browser\/dist\/cool\.html\?WOPISrc=/);
    const key = keyOf(s.data.src), tok = s.data.token;
    const ci = await info(key, tok); assert.equal(ci.status, 200);
    assert.equal(ci.body.BaseFileName, "Laporan.docx"); assert.equal(ci.body.Size, 5); assert.equal(ci.body.UserCanWrite, true); assert.equal(ci.body.SupportsLocks, true);
    const get = await t.call("", "GET", `/wopi/files/${key}/contents?access_token=${tok}`); assert.equal(get.status, 200); assert.equal(get.res.body, "ABCDE");
    // invalid, missing or foreign tokens
    assert.equal((await info(key, "nope")).status, 401); assert.equal((await t.call("", "GET", `/wopi/files/${key}`)).status, 401);
    assert.equal((await info(key.replace(/.$/, "x"), tok)).status, 401, "a token is bound to its file");
  });
  it("saves with locks, keeps the old file in the trash and refuses a wrong lock", async () => {
    const s = await session(); const key = keyOf(s.data.src), tok = s.data.token;
    const op = (o: string, lock: string, extra: Record<string, string> = {}) => t.call("", "POST", `/wopi/files/${key}?access_token=${tok}`, undefined, { "x-wopi-override": o, "x-wopi-lock": lock, ...extra });
    assert.equal((await op("LOCK", "L1")).status, 200); const clash = await op("LOCK", "L2"); assert.equal(clash.status, 409); assert.equal(clash.res.headers["x-wopi-lock"], "L1");
    assert.equal((await op("GET_LOCK", "")).res.headers["x-wopi-lock"], "L1");
    const bad = await t.call("", "POST", `/wopi/files/${key}/contents?access_token=${tok}`, Buffer.from("XX"), { ...OCT, "x-wopi-lock": "WRONG" }); assert.equal(bad.status, 409);
    const put = await t.call("", "POST", `/wopi/files/${key}/contents?access_token=${tok}`, Buffer.from("NEW CONTENT"), { ...OCT, "x-wopi-lock": "L1" });
    assert.equal(put.status, 200); assert.ok(put.res.headers["x-wopi-itemversion"]);
    const after = await t.call("", "GET", `/wopi/files/${key}/contents?access_token=${tok}`); assert.equal(after.res.body, "NEW CONTENT");
    assert.equal((await info(key, tok)).body.Size, 11);
    const names = ((await t.call("ana", "GET", `/files?storageId=${sid}&folderId=root`)).data.items as any[]).map((i) => i.name); assert.deepEqual(names.filter((n) => n.startsWith("Laporan")), ["Laporan.docx"], "no temp file left");
    assert.ok(((await t.call("ana", "GET", "/trash")).data.items ?? (await t.call("ana", "GET", "/trash")).data).some((i: any) => i.name === "Laporan.docx"), "old version recoverable");
    assert.equal((await op("REFRESH_LOCK", "L1")).status, 200); assert.equal((await op("UNLOCK", "L1")).status, 200); assert.equal((await op("UNLOCK", "L1")).status, 409);
  });
  it("accepts Collabora's server calls, which carry no CSRF header", async () => {
    const s = await session(); const key = keyOf(s.data.src), tok = s.data.token;
    const r = await t.app.inject({ method: "POST", url: `/api/v1/wopi/files/${key}/contents?access_token=${tok}`, payload: Buffer.from("PLAIN"), headers: OCT });
    assert.equal(r.statusCode, 200);
    // ...while an ordinary cookie-based write without the header is still refused
    assert.equal((await t.app.inject({ method: "POST", url: "/api/v1/collabora/session", payload: "{}", headers: { "content-type": "application/json" } })).statusCode, 403);
  });
  it("a viewer opens read-only and cannot save", async () => {
    const s = await session("viv"); assert.equal(s.status, 200); assert.equal(s.data.canWrite, false);
    const key = keyOf(s.data.src), tok = s.data.token; assert.equal((await info(key, tok)).body.UserCanWrite, false);
    assert.equal((await t.call("", "POST", `/wopi/files/${key}/contents?access_token=${tok}`, Buffer.from("HACK"), OCT)).status, 401);
    assert.equal((await t.call("", "GET", `/wopi/files/${key}/contents?access_token=${tok}`)).res.body, "PLAIN");
  });
  it("stops answering once the app is switched off, and only takes office files", async () => {
    const s = await session(); const key = keyOf(s.data.src), tok = s.data.token;
    const c = await t.call("ana", "POST", "/uploads", { storageId: sid, parentId: "root", name: "a.jpg", size: 1 });
    const img = (await t.call("ana", "PATCH", `/uploads/${c.data.id}`, Buffer.from("x"), { "upload-offset": "0", "content-type": "application/octet-stream" })).data.file;
    assert.equal((await t.call("ana", "POST", "/collabora/session", { storageId: sid, fileId: img.id })).status, 400);
    await t.call("ana", "PATCH", "/apps/collabora/enabled", { enabled: false });
    assert.equal((await info(key, tok)).status, 401);
  });
});
