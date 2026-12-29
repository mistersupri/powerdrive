import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ok, requireAuth } from "../app.ts";
import { forbidden, notFound } from "../lib/errors.ts";
import { sendFile, sendThumbnail } from "../modules/delivery.ts";
import { listFolderShared, toEntry } from "../modules/files.ts";
import { assertInSite, countView, createSite, deleteSite, listSites, liveSite, mediaKind, publicDto, updateSite } from "../modules/microsites.ts";
import { mapProviderError } from "../modules/storages.ts";
import { decodeId } from "../providers/types.ts";

const lim = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

/** For the people who make microsites. */
export async function micrositeRoutes(app: FastifyInstance) {
  app.get("/microsites", async (req) => ok(req, { sites: listSites(requireAuth(req)) }));
  app.post("/microsites", async (req, reply) => reply.status(201).send(ok(req, await createSite(requireAuth(req), req.body))));
  app.put("/microsites/:id", async (req) => ok(req, await updateSite(requireAuth(req), (req.params as any).id, req.body)));
  app.delete("/microsites/:id", async (req) => { deleteSite(requireAuth(req), (req.params as any).id); return ok(req, {}); });
}

/** For visitors: no sign-in. Everything is limited to the published folder and to pictures and videos. */
export async function sitePublicRoutes(app: FastifyInstance) {
  const site = (req: FastifyRequest) => liveSite((req.params as any).slug);
  const media = async (req: FastifyRequest) => {
    const s = site(req); const raw = decodeId((req.params as any).fileId); await assertInSite(s, raw);
    try { const f = await s.p.stat(raw); if (!mediaKind(f) || f.isFolder) throw notFound("Tidak ditemukan."); return { s, f }; } catch (e) { return mapProviderError(e, s.storage.id); }
  };
  app.get("/:slug", lim(300), async (req, reply) => { const s = site(req); countView(s.site.id); reply.header("cache-control", "no-cache"); return ok(req, publicDto(s)); });
  app.get("/:slug/list", lim(1200), async (req, reply) => {
    const s = site(req); const q = z.object({ folderId: z.string().optional(), pageToken: z.string().optional() }).parse(req.query);
    const folder = q.folderId && q.folderId !== "root" ? decodeId(q.folderId) : s.site.folder_id; await assertInSite(s, folder);
    const l = await listFolderShared(s.ctx, s.storage.id, s.p, folder, q.pageToken ?? null, 500);
    const kind = (f: any) => mediaKind({ name: f.name, mimeType: f.mimeType, isFolder: f.isFolder });
    let items = l.items.filter((f) => kind(f)).map((f) => ({ id: f.id, name: f.name, kind: kind(f)!, size: f.size, modifiedAt: f.modifiedAt, thumb: !!f.hasThumbnail || kind(f) === "image" }));
    items = items.sort((a, b) => (a.kind === "folder" ? 0 : 1) - (b.kind === "folder" ? 0 : 1) || (s.site.sort === "newest" ? (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") : s.site.sort === "oldest" ? (a.modifiedAt ?? "").localeCompare(b.modifiedAt ?? "") : a.name.localeCompare(b.name, undefined, { numeric: true })));
    const isRoot = folder === s.site.folder_id; reply.header("cache-control", "public, max-age=30");
    return ok(req, { items, nextPageToken: l.nextPageToken, folder: { id: isRoot ? "root" : l.folder.id, name: isRoot ? s.site.folder_name : l.folder.name, root: isRoot } });
  });
  app.get("/:slug/files/:fileId/thumbnail", lim(6000), async (req, reply) => {
    const { s, f } = await media(req); const q = z.object({ s: z.coerce.number().int().min(64).max(2048).default(480), v: z.string().optional() }).parse(req.query);
    return sendThumbnail(req, reply, s.storage.id, s.p, f.id, q.s, q.v);
  });
  app.get("/:slug/files/:fileId/preview", lim(2400), async (req, reply) => { const { s, f } = await media(req); return sendFile(req, reply, s.p, s.storage.id, f, true); });
  app.get("/:slug/files/:fileId/download", lim(300), async (req, reply) => { const { s, f } = await media(req); if (!s.site.allow_download) throw forbidden("Unduhan dimatikan untuk halaman ini."); return sendFile(req, reply, s.p, s.storage.id, f, false); });
  /** The first picture, for link previews (WhatsApp, Telegram, ...). */
  app.get("/:slug/cover", lim(300), async (req, reply) => {
    const s = site(req); const l = await listFolderShared(s.ctx, s.storage.id, s.p, s.site.folder_id, null, 200);
    const first = [...l.items].filter((f) => mediaKind({ name: f.name, mimeType: f.mimeType, isFolder: f.isFolder }) === "image").sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))[0];
    if (!first) throw notFound("Belum ada gambar."); void toEntry;
    reply.header("cache-control", "public, max-age=300"); return sendThumbnail(req, reply, s.storage.id, s.p, decodeId(first.id), 1200, first.version ?? undefined);
  });
}
