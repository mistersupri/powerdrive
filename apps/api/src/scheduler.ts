import { sweepRetention } from "./modules/retention.ts";
import { analyzeDb, db, now } from "./db.ts";
import { testConnection } from "./modules/storages.ts";
import { pruneThumbnailCache } from "./modules/thumbnails.ts";
import { pruneVideoCache } from "./modules/videoCompat.ts";
import { sweepStaleUploads } from "./modules/uploads.ts";
import { sweepTrash } from "./modules/trash.ts";
import { scheduleStale } from "./modules/indexer.ts";
import { pruneAutomationRuns, runDueAutomations } from "./modules/automations.ts";

/** Background upkeep. Everything here is safe to skip or repeat. */
export function startScheduler(log: { info: (o: any, m?: string) => void; warn: (o: any, m?: string) => void }) {
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, fn: () => Promise<unknown> | unknown) => {
    const run = async () => { try { await fn(); } catch (e) { log.warn({ err: e }, `scheduler: ${name} failed`); } };
    const t = setInterval(run, ms); t.unref(); timers.push(t);
    return run;
  };
  every(60 * 60_000, "sweep-uploads", sweepStaleUploads);
  every(60 * 60_000, "sweep-sessions", () => { db.run("DELETE FROM sessions WHERE expires_at < ?", now()); db.run("DELETE FROM oauth_states WHERE expires_at < ?", now()); db.run("DELETE FROM password_resets WHERE expires_at < ?", now()); });
  every(60 * 60_000, "sweep-trash", () => sweepTrash());
  every(24 * 3600_000, "retention", () => sweepRetention());
  every(60_000, "automations", () => runDueAutomations());
  every(24 * 3600_000, "prune-automation-runs", () => pruneAutomationRuns());
  setTimeout(() => sweepRetention(), 60_000).unref();
  every(6 * 3600_000, "reindex", () => scheduleStale(6));
  setTimeout(() => scheduleStale(12), 15_000).unref();
  every(12 * 3600_000, "analyze", () => analyzeDb());
  every(24 * 3600_000, "prune-thumbnails", () => pruneThumbnailCache(60));
  every(24 * 3600_000, "prune-video-cache", () => pruneVideoCache(14));
  // Refresh status + quota so the dashboard stays honest without anyone clicking "test".
  every(30 * 60_000, "refresh-storages", async () => {
    for (const s of db.all<{ id: string }>("SELECT id FROM storages WHERE status IN ('CONNECTED','ERROR')")) await testConnection(s.id).catch(() => {});
  });
  void sweepStaleUploads();
  return () => timers.forEach(clearInterval);
}
