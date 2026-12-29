import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BUILTIN_THEMES, cleanThemeInput, contrast, themeCss, themeVars } from "@superdrive/shared";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>;
before(async () => { t = await bootstrap(); await t.register("ana"); });
after(async () => { await t.engine.stop(); await t.app.close(); });
const good = { name: "Pantai", base: "light", colors: { canvas: "#fff8ee", surface: "#ffffff", ink: "#222222", primary: "#0b7285" } };

describe("theme colours", () => {
  it("keeps text readable on every built-in theme, however the colours were chosen", () => {
    for (const th of BUILTIN_THEMES) {
      const v = themeVars(th.base, th.colors);
      for (const bg of [v["--canvas"]!, v["--surface"]!, v["--surface-2"]!]) { assert.ok(contrast(v["--ink"]!, bg) >= 7, `${th.id}: ink on ${bg}`); assert.ok(contrast(v["--muted"]!, bg) >= 4.5, `${th.id}: muted on ${bg}`); }
      assert.ok(contrast("#ffffff", v["--primary"]!) >= 4.5, `${th.id}: white text on the accent`);
      assert.ok(contrast(v["--primary-ink"]!, v["--primary-soft"]!) >= 4.5, `${th.id}: accent text on its tint`);
    }
  });
  it("repairs a hostile custom theme instead of rendering unreadable text", () => {
    const v = themeVars("light", { canvas: "#ffffff", surface: "#ffffff", ink: "#fefefe", primary: "#ffff00" });
    assert.ok(contrast(v["--ink"]!, "#ffffff") >= 7); assert.ok(contrast("#ffffff", v["--primary"]!) >= 4.5);
    const d = themeVars("dark", { canvas: "#000000", surface: "#000000", ink: "#010101", primary: "#000001" });
    assert.ok(contrast(d["--ink"]!, "#000000") >= 7);
  });
  it("scopes the stylesheet to the data-theme attribute so it outranks :root and .dark", () => { const css = themeCss("dark", good.colors); assert.match(css, /^html\[data-theme\]\{/); assert.match(css, /color-scheme:dark\}$/); });
  it("validates what a person typed", () => {
    assert.equal(cleanThemeInput(good).ok, true);
    for (const bad of [{ ...good, name: " " }, { ...good, base: "sepia" }, { ...good, colors: { ...good.colors, ink: "red" } }, { ...good, colors: { ...good.colors, primary: "#12345" } }, { ...good, colors: { canvas: "#ffffff" } }]) assert.equal(cleanThemeInput(bad).ok, false);
  });
});

describe("custom themes", () => {
  it("are personal by default, editable and deletable by their owner only", async () => {
    await t.register("ben");
    const c = await t.call("ana", "POST", "/themes", good); assert.equal(c.status, 201); assert.equal(c.data.shared, false); assert.equal(c.data.mine, true);
    assert.ok(((await t.call("ana", "GET", "/themes")).data.themes as any[]).some((x) => x.id === c.data.id));
    assert.equal(((await t.call("ben", "GET", "/themes")).data.themes as any[]).length, 0, "another person's workspace and themes stay private");
    const u = await t.call("ana", "PUT", `/themes/${c.data.id}`, { ...good, name: "Pantai 2" }); assert.equal(u.data.name, "Pantai 2");
    assert.equal((await t.call("ben", "DELETE", `/themes/${c.data.id}`)).status, 404);
    assert.equal((await t.call("ana", "POST", "/themes", { ...good, colors: { ...good.colors, ink: "x" } })).status, 400);
    assert.equal((await t.call("ana", "DELETE", `/themes/${c.data.id}`)).status, 200);
    assert.equal(((await t.call("ana", "GET", "/themes")).data.themes as any[]).length, 0);
  });
  it("can be shared with the workspace by an admin, and members may use but not change them", async () => {
    const wsId = (await t.call("ana", "GET", "/workspaces")).data[0].id; const H = { "x-workspace-id": wsId };
    const inv = await t.call("ana", "POST", `/workspaces/${wsId}/invitations`, { email: "cici@example.com", role: "MEMBER" });
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    await t.register("cici", { invitationToken: new URL(inv.data.link).searchParams.get("invitation") });
    const s = await t.call("ana", "POST", "/themes", { ...good, shared: true, name: "Kantor" }); assert.equal(s.data.shared, true);
    const sr = await t.call("cici", "GET", "/themes", undefined, H); assert.equal(sr.status, 200, JSON.stringify(sr.body)); const seen = sr.data.themes as any[]; assert.equal(seen.length, 1); assert.equal(seen[0].mine, false);
    assert.equal((await t.call("cici", "PUT", `/themes/${s.data.id}`, { ...good, shared: true }, H)).status, 403);
    assert.equal((await t.call("cici", "DELETE", `/themes/${s.data.id}`, undefined, H)).status, 403);
    assert.equal((await t.call("cici", "POST", "/themes", { ...good, shared: true }, H)).status, 403, "members cannot publish a theme to the workspace");
    assert.equal((await t.call("cici", "POST", "/themes", good, H)).status, 201);
  });
  it("are limited in number", async () => {
    for (let i = 0; i < 20; i++) assert.equal((await t.call("ana", "POST", "/themes", { ...good, name: `T${i}` })).status, 201);
    assert.equal((await t.call("ana", "POST", "/themes", good)).status, 400);
  });
});

describe("the admin's default theme", () => {
  it("accepts a built-in theme id only, and reaches the public branding", async () => {
    assert.equal((await t.call("ana", "PATCH", "/admin/settings", { brand: { themeId: "nope" } })).status, 400);
    const r = await t.call("ana", "PATCH", "/admin/settings", { brand: { themeId: "samudra" } }); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await t.app.inject({ method: "GET", url: "/api/v1/branding" })).json().data.themeId, "samudra");
  });
});
