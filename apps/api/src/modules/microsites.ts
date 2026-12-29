import { z } from "zod";
import { audit } from "../lib/audit.ts";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.ts";
import { config } from "../config.ts";
import { db, now } from "../db.ts";
import { newId } from "../lib/crypto.ts";
import { decodeId, encodeId, ROOT, type RemoteFile } from "../providers/types.ts";
import { appEnabled } from "./plugins.ts";
import { requireStorage, type AuthCtx } from "./permissions.ts";
import { getSettings } from "./settings.ts";
import { mapProviderError, providerFor } from "./storages.ts";
import { assertWithin } from "./shares.ts";
import { themeById } from "./themes.ts";

/**
 * Microsites: a folder of photos and videos published as a public portfolio page at /p/<slug>. Visitors see only the pictures and videos in that folder and
 * its sub-folders (shown as albums), never other files, never anything above it. Publishing needs the "share" right on the storage, the app switched on, and
 * public links allowed by the administrator; any of those going away takes the site offline without deleting it.
 */
const RESERVED = new Set(["api", "assets", "admin", "www", "share", "login", "apps", "settings", "static"]);
export const slugSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, "Alamat: huruf kecil, angka, dan tanda hubung (3–40 karakter).").refine((s) => !RESERVED.has(s), "Alamat ini dicadangkan. Pilih yang lain.");
export const siteSchema = z.object({
  slug: slugSchema, title: z.string().trim().min(1, "Judul wajib diisi.").max(80), tagline: z.string().trim().max(160).default(""), about: z.string().max(2000).default(""),
  storageId: z.string(), folderId: z.string(), theme: z.string().max(40).default("dark"), layout: z.enum(["grid", "masonry", "rows"]).default("grid"), sort: z.enum(["name", "newest", "oldest"]).default("name"),
  allowDownload: z.boolean().default(false), published: z.boolean().default(false),
});
export type SiteInput = z.infer<typeof siteSchema>;

const IMG = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif", "tif", "tiff"]); const VID = new Set(["mp4", "mov", "webm", "m4v", "mkv"]);
export const mediaKind = (f: Pick<RemoteFile, "name" | "mimeType" | "isFolder">): "folder" | "image" | "video" | null => {
  if (f.isFolder) return "folder"; if (f.name.startsWith(".")) return null;
  const e = f.name.includes(".") ? f.name.split(".").pop()!.toLowerCase() : "";
  return (f.mimeType ?? "").startsWith("image/") || IMG.has(e) ? "image" : (f.mimeType ?? "").startsWith("video/") || VID.has(e) ? "video" : null;
};

const isAdmin = (ctx: AuthCtx) => ctx.role === "OWNER" || ctx.role === "ADMIN";
const url = (slug: string) => `${config.appUrl}/p/${slug}`;
const dto = (r: any) => ({ id: r.id, slug: r.slug, url: url(r.slug), title: r.title, tagline: r.tagline, about: r.about, storageId: r.storage_id, folderId: encodeId(r.folder_id), folderName: r.folder_name, theme: r.theme, layout: r.layout, sort: r.sort,
  allowDownload: !!r.allow_download, published: !!r.published, views: r.views, createdAt: r.created_at, updatedAt: r.updated_at, mine: undefined as boolean | undefined });
export type SiteDto = ReturnType<typeof dto>;

const requireApp = (ctx: AuthCtx) => { if (!appEnabled(ctx.workspaceId, "microsite")) throw forbidden("Aplikasi Microsite belum dinyalakan oleh admin."); };
export function listSites(ctx: AuthCtx): SiteDto[] {
  return db.all<any>("SELECT * FROM microsites WHERE workspace_id = ? ORDER BY created_at DESC", ctx.workspaceId).map((r) => ({ ...dto(r), mine: r.created_by === ctx.userId }));
}
const owned = (ctx: AuthCtx, id: string) => {
  const r = db.get<any>("SELECT * FROM microsites WHERE id = ? AND workspace_id = ?", id, ctx.workspaceId); if (!r) throw notFound("Microsite tidak ditemukan.");
  if (r.created_by !== ctx.userId && !isAdmin(ctx)) throw forbidden("Hanya pembuat microsite atau admin yang dapat mengubahnya."); return r;
};
async function checkTarget(ctx: AuthCtx, v: SiteInput) {
  const row = requireStorage(ctx, v.storageId, "SHARE"); const p = providerFor(row);
  if (decodeId(v.folderId) === ROOT) throw badRequest("Pilih sebuah folder khusus, bukan seluruh penyimpanan. Isi folder yang dipilih akan terlihat publik.");
  let f: RemoteFile; try { f = await p.stat(decodeId(v.folderId)); } catch (e) { return mapProviderError(e, v.storageId); }
  if (!f.isFolder) throw badRequest("Pilih sebuah folder.");
  if (!themeById(ctx.workspaceId, v.theme)) throw badRequest("Tema tidak ditemukan.");
  return f;
}
const slugTaken = (slug: string, except?: string) => !!db.get("SELECT 1 FROM microsites WHERE slug = ? AND id IS NOT ?", slug, except ?? null);

export async function createSite(ctx: AuthCtx, input: unknown): Promise<SiteDto> {
  requireApp(ctx); const v = siteSchema.parse(input); const f = await checkTarget(ctx, v);
  if (slugTaken(v.slug)) throw conflict("Alamat ini sudah dipakai microsite lain.", "SLUG_TAKEN");
  if (db.get<{ n: number }>("SELECT COUNT(*) n FROM microsites WHERE workspace_id = ?", ctx.workspaceId)!.n >= 30) throw badRequest("Satu workspace maksimal 30 microsite.");
  const id = newId(); const t = now();
  db.run("INSERT INTO microsites(id,workspace_id,slug,title,tagline,about,storage_id,folder_id,folder_name,theme,layout,sort,allow_download,published,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    id, ctx.workspaceId, v.slug, v.title, v.tagline, v.about, v.storageId, decodeId(v.folderId), f.name || "Folder", v.theme, v.layout, v.sort, v.allowDownload ? 1 : 0, v.published ? 1 : 0, ctx.userId, t, t);
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "microsite.create", resourceType: "microsite", resourceId: id, metadata: { slug: v.slug, published: v.published }, ip: ctx.ip });
  return { ...dto(db.get<any>("SELECT * FROM microsites WHERE id = ?", id)), mine: true };
}
export async function updateSite(ctx: AuthCtx, id: string, input: unknown): Promise<SiteDto> {
  requireApp(ctx); const cur = owned(ctx, id); const v = siteSchema.parse(input); const f = await checkTarget(ctx, v);
  if (slugTaken(v.slug, id)) throw conflict("Alamat ini sudah dipakai microsite lain.", "SLUG_TAKEN");
  db.run("UPDATE microsites SET slug=?,title=?,tagline=?,about=?,storage_id=?,folder_id=?,folder_name=?,theme=?,layout=?,sort=?,allow_download=?,published=?,updated_at=? WHERE id=?",
    v.slug, v.title, v.tagline, v.about, v.storageId, decodeId(v.folderId), f.name || "Folder", v.theme, v.layout, v.sort, v.allowDownload ? 1 : 0, v.published ? 1 : 0, now(), id);
  if (!!cur.published !== v.published) audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: v.published ? "microsite.publish" : "microsite.unpublish", resourceType: "microsite", resourceId: id, metadata: { slug: v.slug }, ip: ctx.ip });
  return { ...dto(db.get<any>("SELECT * FROM microsites WHERE id = ?", id)), mine: cur.created_by === ctx.userId };
}
export function deleteSite(ctx: AuthCtx, id: string) {
  const r = owned(ctx, id); db.run("DELETE FROM microsites WHERE id = ?", id);
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "microsite.delete", resourceType: "microsite", resourceId: id, metadata: { slug: r.slug }, ip: ctx.ip });
}

/* ---------------- the public side ---------------- */

/** A published site that may be shown right now, with what is needed to read its folder. Anything that stops it being public looks like "not found". */
export function liveSite(slug: string) {
  const r = typeof slug === "string" && /^[a-z0-9-]{3,40}$/i.test(slug) ? db.get<any>("SELECT * FROM microsites WHERE slug = ?", slug.toLowerCase()) : null;
  if (!r || !r.published || !appEnabled(r.workspace_id, "microsite") || !getSettings().guest.allowLinks) throw notFound("Halaman tidak ditemukan.");
  const storage = db.get<any>("SELECT * FROM storages WHERE id = ?", r.storage_id);
  if (!storage || storage.status !== "CONNECTED") throw notFound("Halaman tidak ditemukan.");
  const ctx: AuthCtx = { userId: r.created_by, userName: "Microsite", isSuperAdmin: false, workspaceId: r.workspace_id, role: "MEMBER", ip: "", viaShare: true };
  // assertWithin works on a share-like record: here, one folder of one storage.
  return { site: r, storage, p: providerFor(storage), ctx, scope: { id: `site:${r.id}`, file_id: r.folder_id, is_folder: 1, kind: "single" } };
}
export const assertInSite = (s: ReturnType<typeof liveSite>, raw: string) => assertWithin(s.scope, s.p, raw);
export function publicDto(s: ReturnType<typeof liveSite>) {
  const r = s.site; const theme = themeById(r.workspace_id, r.theme) ?? themeById(r.workspace_id, "dark")!;
  return { slug: r.slug, title: r.title, tagline: r.tagline, about: r.about, layout: r.layout, sort: r.sort, allowDownload: !!r.allow_download, folderName: r.folder_name, theme: { id: theme.id, name: theme.name, base: theme.base, colors: theme.colors } };
}
export const countView = (id: string) => db.run("UPDATE microsites SET views = views + 1 WHERE id = ?", id);

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The <head> additions for a published site's page, so a link pasted in a chat shows its title and first picture. Null if the site is not public. */
export function siteHead(slug: string, indexHtml: string): string | null {
  let r: any; try { r = liveSite(slug).site; } catch { return null; }
  const title = esc(r.title); const desc = esc(r.tagline || `Portofolio foto dan video: ${r.title}`); const page = esc(url(r.slug)); const img = esc(`${config.appUrl}/api/v1/public/sites/${r.slug}/cover`);
  const tags = `<meta name="description" content="${desc}"><meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${page}"><meta property="og:image" content="${img}"><meta name="twitter:card" content="summary_large_image">`;
  return indexHtml.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`).replace("</head>", `${tags}</head>`);
}
