import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { audit } from "../lib/audit.ts";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.ts";
import { config } from "../config.ts";
import { db, now } from "../db.ts";
import { newId } from "../lib/crypto.ts";
import type { AuthCtx } from "./permissions.ts";

/**
 * Apps. Two kinds:
 *  - built-in apps (a short fixed catalogue) that an admin switches on per workspace;
 *  - plugins (a manifest) that an admin installs. A plugin's page runs in a sandboxed iframe with no access to SuperDrive's cookies or pages; it can only ask the
 *    host, over postMessage, for what its manifest declared and the admin approved, and the host performs those calls as the signed-in person (so folder permissions
 *    still decide what is allowed).
 */
export const PERMISSIONS = {
  "user.read": "Melihat nama Anda dan workspace",
  "files.read": "Melihat daftar dan isi file yang boleh Anda baca",
  "files.write": "Membuat dokumen dan menyimpan teks di file yang boleh Anda ubah",
} as const;
export type PluginPermission = keyof typeof PERMISSIONS;

export const BUILTIN_APPS = [
  { id: "notes", name: "Catatan", description: "Semua catatan Markdown dan teks di workspace dalam satu tempat: cari, buat, dan sunting.", icon: "notebook", route: "/apps/notes", nav: true },
  { id: "collabora", name: "Collabora Online", description: "Sunting dokumen Word, Excel, PowerPoint, dan OpenDocument bersama-sama langsung di browser. Perlu server Collabora Online (CODE) milik Anda.", icon: "file-text", route: "/apps/collabora", nav: false, settings: true,
    fileActions: [{ label: "Sunting di Collabora", ext: ["docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "csv", "pptx", "ppt", "odp"] }] },
  { id: "converter", name: "Konverter", description: "Ubah format gambar (PNG, JPG, WebP, AVIF), video (MP4, WebM, GIF), audio (MP3, M4A, WAV), dan dokumen ke PDF. File asli tidak berubah; hasilnya dibuat di sebelahnya.", icon: "repeat", route: "/apps/converter", nav: true,
    fileActions: [{ label: "Konversi…", ext: ["jpg", "jpeg", "png", "webp", "avif", "gif", "tif", "tiff", "svg", "heic", "heif", "mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "flv", "3gp", "mpg", "mpeg", "ts", "mts", "mp3", "m4a", "wav", "flac", "ogg", "opus", "aac", "wma", "docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "pptx", "ppt", "odp"] }] },
  { id: "microsite", name: "Microsite", description: "Terbitkan folder foto dan video sebagai halaman portofolio publik dengan alamat sendiri, tema pilihan, dan tampilan galeri.", icon: "globe", route: "/apps/microsite", nav: true },
] as const;

const key = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, "ID plugin: huruf kecil, angka, dan tanda hubung (3–40 karakter).");
const entry = z.string().max(300).refine((v) => /^https:\/\/[^\s]+$/i.test(v) || (/^[\w./-]+$/.test(v) && !v.split("/").includes("..") && !v.startsWith("/")), "Entry harus alamat https:// atau path relatif di folder plugin.");
export const manifestSchema = z.object({
  id: key, name: z.string().trim().min(1).max(60), version: z.string().trim().min(1).max(20), description: z.string().trim().max(300).optional(), author: z.string().trim().max(80).optional(),
  entry,
  permissions: z.array(z.enum(["user.read", "files.read", "files.write"])).max(3).default([]),
  /** Shows in the sidebar. */
  nav: z.object({ label: z.string().trim().min(1).max(30) }).optional(),
  /** Shows in a file's menu for matching files and opens the plugin with that file. */
  fileActions: z.array(z.object({ label: z.string().trim().min(1).max(40), ext: z.array(z.string().trim().toLowerCase().max(12)).max(30).default([]) })).max(5).default([]),
});
export type PluginManifest = z.infer<typeof manifestSchema>;

export interface AppDto {
  id: string; kind: "builtin" | "plugin"; name: string; description: string; enabled: boolean; icon?: string; route: string; version?: string; author?: string;
  permissions?: PluginPermission[]; nav?: boolean; /** Built-in apps with settings: the saved values (admins only). */ config?: Record<string, string>; settings?: boolean; fileActions?: { label: string; ext: string[] }[]; src?: string; hosted?: boolean;
}

const isAdmin = (ctx: AuthCtx) => ctx.role === "OWNER" || ctx.role === "ADMIN";
const requireAdmin = (ctx: AuthCtx) => { if (!isAdmin(ctx)) throw forbidden("Hanya admin yang dapat mengelola aplikasi."); };

/** Where a plugin page is loaded from: its own hosted files, or the https address it named. */
export const hostedDir = (k: string) => path.join(config.pluginsDir, k);
const srcOf = (m: PluginManifest) => (/^https:/i.test(m.entry) ? m.entry : `/api/v1/plugin-files/${m.id}/${m.entry}`);

export const appConfig = (ws: string, id: string): Record<string, string> => { try { return JSON.parse(db.get<{ config: string | null }>("SELECT config FROM workspace_apps WHERE workspace_id = ? AND app_id = ?", ws, id)?.config ?? "{}"); } catch { return {}; } };
export const appEnabled = (ws: string, id: string) => builtinEnabled(ws, id);
export function setAppConfig(ctx: AuthCtx, appId: string, config: Record<string, string>) {
  requireAdmin(ctx);
  if (!BUILTIN_APPS.some((a) => a.id === appId && "settings" in a)) throw notFound("Aplikasi ini tidak punya pengaturan.");
  db.run("INSERT INTO workspace_apps(workspace_id,app_id,enabled,updated_at,config) VALUES (?,?,0,?,?) ON CONFLICT(workspace_id,app_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at", ctx.workspaceId, appId, now(), JSON.stringify(config));
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "app.configure", resourceType: "app", resourceId: appId, ip: ctx.ip });
}
const builtinEnabled = (ws: string, id: string) => (db.get<{ enabled: number }>("SELECT enabled FROM workspace_apps WHERE workspace_id = ? AND app_id = ?", ws, id)?.enabled ?? 0) === 1;

export function listApps(ctx: AuthCtx): AppDto[] {
  const out: AppDto[] = BUILTIN_APPS.map((a) => ({ id: a.id, kind: "builtin", name: a.name, description: a.description, enabled: builtinEnabled(ctx.workspaceId, a.id), icon: a.icon, route: a.route, nav: a.nav,
    settings: "settings" in a, fileActions: "fileActions" in a ? a.fileActions.map((x) => ({ label: x.label, ext: [...x.ext] })) : undefined, config: isAdmin(ctx) ? appConfig(ctx.workspaceId, a.id) : undefined }));
  for (const r of db.all<any>("SELECT * FROM plugins WHERE workspace_id = ? ORDER BY created_at", ctx.workspaceId)) {
    const m = JSON.parse(r.manifest) as PluginManifest;
    out.push({ id: `plugin:${m.id}`, kind: "plugin", name: m.name, description: m.description ?? "", enabled: !!r.enabled, route: `/apps/plugin/${m.id}`, version: m.version, author: m.author, permissions: m.permissions, nav: !!m.nav,
      fileActions: m.fileActions, src: srcOf(m), hosted: !/^https:/i.test(m.entry) });
  }
  // Members only see what is switched on.
  return isAdmin(ctx) ? out : out.filter((a) => a.enabled);
}

export function setAppEnabled(ctx: AuthCtx, appId: string, enabled: boolean) {
  requireAdmin(ctx);
  if (appId.startsWith("plugin:")) {
    const r = db.run("UPDATE plugins SET enabled = ? WHERE workspace_id = ? AND plugin_key = ?", enabled ? 1 : 0, ctx.workspaceId, appId.slice(7));
    if (!r.changes) throw notFound("Plugin tidak ditemukan.");
  } else {
    if (!BUILTIN_APPS.some((a) => a.id === appId)) throw notFound("Aplikasi tidak ditemukan.");
    db.run("INSERT INTO workspace_apps(workspace_id,app_id,enabled,updated_at) VALUES (?,?,?,?) ON CONFLICT(workspace_id,app_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at", ctx.workspaceId, appId, enabled ? 1 : 0, now());
  }
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: enabled ? "app.enable" : "app.disable", resourceType: "app", resourceId: appId, ip: ctx.ip });
}

/** Plugins found in the plugins folder, so an admin can install one by choosing it. */
export function discoverPlugins(): { manifest: PluginManifest; error?: undefined }[] {
  let dirs: string[] = []; try { dirs = fs.readdirSync(config.pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
  const found: { manifest: PluginManifest }[] = [];
  for (const d of dirs) { const m = readHostedManifest(d); if (m) found.push({ manifest: m }); }
  return found;
}
function readHostedManifest(dir: string): PluginManifest | null {
  try { const m = manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(hostedDir(dir), "manifest.json"), "utf8"))); return m.id === dir ? m : null; } catch { return null; }
}

/** Installs from a manifest the admin pasted, or from a folder in the plugins directory. Nothing is fetched from the network by the server. */
export function installPlugin(ctx: AuthCtx, input: { manifest?: unknown; hostedId?: string }): AppDto {
  requireAdmin(ctx);
  let m: PluginManifest;
  if (input.hostedId) { const h = readHostedManifest(input.hostedId); if (!h) throw notFound("Folder plugin tidak ditemukan atau manifesnya tidak valid."); m = h; }
  else {
    const r = manifestSchema.safeParse(input.manifest); if (!r.success) throw badRequest(`Manifes tidak valid: ${r.error.issues[0]?.message ?? "periksa isinya"}`);
    m = r.data;
  }
  if (!/^https:/i.test(m.entry)) { // a hosted plugin's page has to exist in its folder
    const file = path.resolve(hostedDir(m.id), m.entry);
    if (!file.startsWith(path.resolve(hostedDir(m.id)) + path.sep) || !fs.existsSync(file)) throw badRequest(`File ${m.entry} tidak ada di folder plugin “${m.id}” (${config.pluginsDir}).`);
  }
  if (db.get("SELECT 1 FROM plugins WHERE workspace_id = ? AND plugin_key = ?", ctx.workspaceId, m.id)) throw conflict("Plugin ini sudah terpasang. Hapus dulu untuk memasang ulang.");
  db.run("INSERT INTO plugins(id,workspace_id,plugin_key,manifest,enabled,installed_by,created_at) VALUES (?,?,?,?,1,?,?)", newId(), ctx.workspaceId, m.id, JSON.stringify(m), ctx.userId, now());
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "plugin.install", resourceType: "plugin", resourceId: m.id, metadata: { version: m.version, permissions: m.permissions, entry: m.entry }, ip: ctx.ip });
  return listApps(ctx).find((a) => a.id === `plugin:${m.id}`)!;
}

export function uninstallPlugin(ctx: AuthCtx, pluginKey: string) {
  requireAdmin(ctx);
  const r = db.run("DELETE FROM plugins WHERE workspace_id = ? AND plugin_key = ?", ctx.workspaceId, pluginKey);
  if (!r.changes) throw notFound("Plugin tidak ditemukan.");
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "plugin.uninstall", resourceType: "plugin", resourceId: pluginKey, ip: ctx.ip });
}

/** Hosted files are served to anyone, but only for plugins that are installed somewhere (a page cannot send cookies from its sandbox). */
export const isInstalledAnywhere = (k: string) => !!db.get("SELECT 1 FROM plugins WHERE plugin_key = ?", k);
