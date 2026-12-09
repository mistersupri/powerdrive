import { db, now } from "../db.ts";
import { TRASH } from "../providers/pathutil.ts";
import { ROOT, type ListResult, type RemoteFile } from "../providers/types.ts";
import { analyzeDb } from "../db.ts";
import { userIsBusy } from "../lib/busy.ts";
import { indexItems, pruneMissing } from "./files.ts";
import { providerFor } from "./storages.ts";

/**
 * Background crawler that fills the metadata index for a whole storage, so global search finds files in folders nobody
 * has opened yet (Google Drive, NAS, S3…). One storage at a time, gentle on provider rate limits, restart-safe.
 */
const queue: string[] = [];
const running = new Set<string>();
let busy = false;
let log: { warn: (o: unknown, m?: string) => void } = { warn: () => {} };
export const setIndexerLog = (l: typeof log) => { log = l; };
// Unref'd so a crawl that is still waiting never keeps the process alive on its own.
const sleep = (ms: number) => new Promise((r) => { setTimeout(r, ms).unref(); });
/** Bumped by stopIndexer(): a crawl started under an older number stops at its next step. */
let generation = 0;
/** Called when the app closes: crawls stop at their next folder instead of carrying on against connections that are being shut. */
export function stopIndexer() { generation++; queue.length = 0; }
const withTimeout = <T>(p: Promise<T>, ms: number, what: string) => new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error(`${what}: tidak ada jawaban dalam ${ms / 1000} detik`)), ms); t.unref(); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
const tick = () => new Promise<void>((r) => setImmediate(r));
const CHUNK = 250;

/** Writes a folder's listing to the index in small transactions, yielding in between, so a big folder never holds up the app for long. */
async function indexFolder(storageId: string, folder: string, items: RemoteFile[]) {
  const since = now();
  for (let i = 0; i < items.length; i += CHUNK) { indexItems(storageId, folder, items.slice(i, i + CHUNK), { complete: false }); if (items.length > CHUNK) await tick(); }
  pruneMissing(storageId, folder, since);
}

export function scheduleIndex(storageId: string) {
  if (running.has(storageId) || queue.includes(storageId)) return;
  db.run("INSERT INTO index_state(storage_id,status) VALUES (?, 'RUNNING') ON CONFLICT(storage_id) DO UPDATE SET status='RUNNING', error=NULL", storageId);
  queue.push(storageId); void pump();
}

async function pump() {
  if (busy) return; busy = true;
  try { while (queue.length) { const id = queue.shift()!; running.add(id); try { await crawl(id); } catch (e) { db.run("UPDATE index_state SET status='FAILED', finished_at=?, error=? WHERE storage_id=?", now(), (e as Error).message.slice(0, 300), id); } finally { running.delete(id); } } }
  finally { busy = false; }
}

async function crawl(storageId: string) {
  const row = db.get<any>("SELECT * FROM storages WHERE id = ?", storageId);
  if (!row || row.status !== "CONNECTED") { db.run("UPDATE index_state SET status='IDLE' WHERE storage_id = ?", storageId); return; }
  const p = providerFor(row); const started = now(); const remote = row.provider !== "LOCAL";
  db.run("UPDATE index_state SET status='RUNNING', started_at=?, finished_at=NULL, folders_scanned=0, files_indexed=0, error=NULL WHERE storage_id=?", started, storageId);
  const stack: string[] = [ROOT]; let folders = 0, files = 0, errors = 0; let lastErr = "";
  const mine = generation;
  while (stack.length) {
    if (generation !== mine) return; // the app is closing; the unfinished crawl is picked up again at the next start
    const folder = stack.pop()!;
    try {
      const all: RemoteFile[] = []; let token: string | null = null;
      do { const page: ListResult = await withTimeout(p.list(folder, { pageToken: token, limit: remote ? 500 : 1000, background: true }), 120_000, "daftar folder"); all.push(...page.items); token = page.nextPageToken; } while (token);
      const items = folder === ROOT ? all.filter((i) => i.name !== TRASH) : all;
      await indexFolder(storageId, folder, items);
      // A provider's made-up folders (Google's "Drive bersama" and "Dibagikan kepada saya") are not crawled: they can hold every shared drive and everything
      // anyone ever shared with the account. What is in them gets indexed when somebody opens it.
      for (const f of items) if (f.isFolder && !f.virtual) stack.push(f.id);
      folders++; files += items.filter((i) => !i.isFolder).length;
      if (folders % 5 === 0) db.run("UPDATE index_state SET folders_scanned=?, files_indexed=? WHERE storage_id=?", folders, files, storageId);
    } catch (e) { errors++; lastErr = (e as Error).message; log.warn({ storageId, folder, err: lastErr }, "index: folder skipped"); }
    // Stay polite to cloud APIs and keep the app free for people: much slower while someone is using it.
    await (remote ? sleep(userIsBusy() ? 600 : 150) : userIsBusy() ? sleep(50) : tick());
  }
  // Anything not seen in a complete crawl no longer exists (e.g. children of a deleted folder).
  if (!errors) db.run("DELETE FROM files WHERE storage_id = ? AND indexed_at < ?", storageId, started);
  analyzeDb(); // a freshly filled index needs fresh statistics, or lookups by folder scan all of it
  db.run("UPDATE index_state SET status=?, finished_at=?, folders_scanned=?, files_indexed=?, error=? WHERE storage_id=?", errors ? "PARTIAL" : "DONE", now(), folders, files, errors ? `${errors} folder dilewati: ${lastErr}`.slice(0, 300) : null, storageId);
}

export function indexInfo(storageId: string) {
  const s = db.get<any>("SELECT * FROM index_state WHERE storage_id = ?", storageId);
  // Counters come from the crawl itself: COUNT(*) over a large index on every storage listing would be wasteful.
  const count = (s?.files_indexed ?? 0) + (s?.folders_scanned ?? 0);
  return { status: (running.has(storageId) || queue.includes(storageId) ? "RUNNING" : s?.status ?? "IDLE") as any, filesIndexed: s?.files_indexed ?? 0, foldersScanned: s?.folders_scanned ?? 0, startedAt: s?.started_at ?? null, finishedAt: s?.finished_at ?? null, count, error: s?.error ?? null };
}

/** Index storages that were never crawled or whose crawl is older than `maxAgeH`. Called at boot and periodically. */
export function scheduleStale(maxAgeH = 12) {
  const cutoff = new Date(Date.now() - maxAgeH * 3600_000).toISOString();
  // A cloud drive costs API quota and time to crawl, and a full crawl of a big one can last an hour: look again once a day, not every few hours.
  const remoteCutoff = new Date(Date.now() - Math.max(maxAgeH, 24) * 3600_000).toISOString();
  for (const s of db.all<{ id: string; provider: string; finished_at: string | null; status: string | null }>(
    `SELECT s.id, s.provider, i.finished_at, i.status FROM storages s LEFT JOIN index_state i ON i.storage_id = s.id WHERE s.status = 'CONNECTED'`)) {
    const limit = s.provider === "LOCAL" ? cutoff : remoteCutoff;
    if (!s.finished_at || s.finished_at < limit || s.status === "RUNNING") scheduleIndex(s.id);
  }
}
