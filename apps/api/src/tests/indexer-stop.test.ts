import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { bootstrap } from "./helpers.ts";

describe("the background indexer and shutdown", () => {
  it("stops when the app closes instead of carrying on against closed connections", async () => {
    const t = await bootstrap(); await t.register("ana");
    const sid = (await t.call("ana", "POST", "/storages", { provider: "LOCAL", name: "B", root: "b" })).data.id;
    // A tree that takes a while to crawl while somebody is using the app (every request slows the crawl a little).
    for (let i = 0; i < 150; i++) fs.mkdirSync(path.join(t.root, "b", `map-${i}`), { recursive: true });
    await t.call("ana", "POST", `/storages/${sid}/reindex`);
    await t.wait(async () => (await t.call("ana", "GET", `/storages/${sid}`)).data.index.foldersScanned > 0);
    const { indexInfo } = await import("../modules/indexer.ts");
    assert.equal(indexInfo(sid).status, "RUNNING", "the crawl is still going");
    await t.engine.stop(); await t.app.close();
    const scanned = indexInfo(sid).foldersScanned;
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(indexInfo(sid).foldersScanned, scanned, "no folder is scanned after the app closed");
  });
});
