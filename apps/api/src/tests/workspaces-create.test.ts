import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

let t: Awaited<ReturnType<typeof bootstrap>>;
before(async () => { t = await bootstrap(); await t.register("ana"); await t.register("ben"); });
after(async () => { await t.engine.stop(); await t.app.close(); });

describe("creating another workspace", () => {
  it("makes the caller its owner, lists it, and keeps it apart from other workspaces", async () => {
    const before = (await t.call("ana", "GET", "/workspaces")).data as any[];
    const w = (await t.call("ana", "POST", "/workspaces", { name: "Keluarga" })).data;
    assert.equal(w.name, "Keluarga"); assert.equal(w.role, "OWNER");
    const after = (await t.call("ana", "GET", "/workspaces")).data as any[];
    assert.equal(after.length, before.length + 1); assert.ok(after.some((x) => x.id === w.id));
    // usable straight away through the workspace header, with its own default storage
    await t.wait(async () => ((await t.call("ana", "GET", "/storages", undefined, { "x-workspace-id": w.id })).data as any[]).length > 0);
    const s = await t.call("ana", "GET", "/storages", undefined, { "x-workspace-id": w.id }); assert.equal(s.status, 200);
    const mine = ((await t.call("ana", "GET", "/storages")).data as any[]).map((x) => x.id);
    assert.ok((s.data as any[]).every((x) => !mine.includes(x.id)), "storages are not shared between workspaces");
    // someone who is not a member cannot reach it
    assert.ok([403, 404].includes((await t.call("ben", "GET", "/storages", undefined, { "x-workspace-id": w.id })).status));
    assert.ok(!((await t.call("ben", "GET", "/workspaces")).data as any[]).some((x) => x.id === w.id));
    assert.equal((await t.call("ana", "POST", "/workspaces", { name: "  " })).status, 400);
  });
});
