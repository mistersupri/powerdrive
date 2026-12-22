import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>; const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sd-plugins-"));
const EXAMPLE = path.resolve(import.meta.dirname, "../../../../examples/plugins/word-count");
before(async () => {
  process.env.PLUGINS_DIR = dir; fs.cpSync(EXAMPLE, path.join(dir, "word-count"), { recursive: true });
  t = await bootstrap(); await t.register("ana");
  const ws = (await t.call("ana", "GET", "/auth/me")).data.activeWorkspaceId;
  const inv = await t.call("ana", "POST", `/workspaces/${ws}/invitations`, { email: "mem@example.com", role: "MEMBER" });
  await t.register("mem", { invitationToken: new URL(inv.data.link).searchParams.get("invitation") });
});
after(async () => { await t.engine.stop(); await t.app.close(); });
const apps = async (u: string) => (await t.call(u, "GET", "/apps")).data.apps as any[];

describe("built-in apps", () => {
  it("are off until an admin switches them on, and members only see what is on", async () => {
    assert.equal((await apps("ana")).find((a) => a.id === "notes").enabled, false);
    assert.equal((await apps("mem")).length, 0);
    assert.equal((await t.call("mem", "PATCH", "/apps/notes/enabled", { enabled: true })).status, 403);
    assert.equal((await t.call("ana", "PATCH", "/apps/notes/enabled", { enabled: true })).status, 200);
    assert.deepEqual((await apps("mem")).map((a) => a.id), ["notes"]);
    assert.equal((await t.call("ana", "PATCH", "/apps/nope/enabled", { enabled: true })).status, 404);
  });
});

describe("plugins", () => {
  it("finds a plugin in the plugins folder and installs it; only admins may", async () => {
    const found = (await t.call("ana", "GET", "/apps/available")).data as any[]; assert.deepEqual(found.map((f) => f.manifest.id), ["word-count"]);
    assert.equal((await t.call("mem", "POST", "/plugins", { hostedId: "word-count" })).status, 403);
    const r = await t.call("ana", "POST", "/plugins", { hostedId: "word-count" });
    assert.equal(r.status, 201); assert.equal(r.data.id, "plugin:word-count"); assert.deepEqual(r.data.permissions, ["files.read", "user.read"]); assert.equal(r.data.src, "/api/v1/plugin-files/word-count/index.html");
    assert.equal((await t.call("ana", "POST", "/plugins", { hostedId: "word-count" })).status, 409, "no double install");
    assert.equal(((await t.call("ana", "GET", "/apps/available")).data as any[]).length, 0);
    assert.ok((await apps("mem")).some((a) => a.id === "plugin:word-count"), "members see it once it is on");
  });
  it("serves plugin pages sandboxed with no network, and nothing outside the plugin folder", async () => {
    const page = await t.call("ana", "GET", "/plugin-files/word-count/index.html");
    assert.equal(page.status, 200); const csp = String(page.res.headers["content-security-policy"]);
    assert.match(csp, /sandbox allow-scripts/); assert.match(csp, /connect-src 'none'/); assert.equal(page.res.headers["x-content-type-options"], "nosniff");
    assert.equal((await t.call("ana", "GET", "/plugin-files/word-count/..%2fword-count%2fmanifest.json")).status, 200, "inside the folder is fine");
    assert.equal((await t.call("ana", "GET", "/plugin-files/word-count/..%2f..%2fetc%2fpasswd")).status, 404);
    assert.equal((await t.call("ana", "GET", "/plugin-files/other/index.html")).status, 404, "not installed");
  });
  it("installs a pasted manifest only when it is valid", async () => {
    const base = { id: "remote-tool", name: "Alat", version: "1.0", entry: "https://plugins.example.com/app/", permissions: ["user.read"] };
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, entry: "../x.html" } })).status, 400);
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, entry: "http://plain.example.com/" } })).status, 400, "https only");
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, entry: "javascript:alert(1)" } })).status, 400);
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, id: "Bad ID" } })).status, 400);
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, permissions: ["root"] } })).status, 400, "unknown permission");
    assert.equal((await t.call("ana", "POST", "/plugins", { manifest: { ...base, id: "missing-page", entry: "nope.html" } })).status, 400, "hosted page must exist");
    const ok = await t.call("ana", "POST", "/plugins", { manifest: { ...base, nav: { label: "Alat" } } });
    assert.equal(ok.status, 201); assert.equal(ok.data.hosted, false); assert.equal(ok.data.src, base.entry);
  });
  it("can be switched off and removed", async () => {
    assert.equal((await t.call("ana", "PATCH", "/apps/plugin:word-count/enabled", { enabled: false })).status, 200);
    assert.ok(!(await apps("mem")).some((a) => a.id === "plugin:word-count"));
    assert.equal((await t.call("mem", "DELETE", "/plugins/word-count")).status, 403);
    assert.equal((await t.call("ana", "DELETE", "/plugins/word-count")).status, 200);
    assert.equal((await t.call("ana", "DELETE", "/plugins/word-count")).status, 404);
    assert.equal((await t.call("ana", "GET", "/plugin-files/word-count/index.html")).status, 404, "no longer served once removed everywhere");
  });
});
