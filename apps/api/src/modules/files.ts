import { actorOf, changedFolders, logActivity, markSeen, touchFolder } from "./activity.ts";
import path from "node:path";
import { applyRenameRule, FOLDER_COLORS, parseFolderList, type FolderNode, type FileEntry, type FileListing, type PlaceDto, type RenamePreviewItem, type RenameRule } from "@superdrive/shared";
import { db, now } from "../db.ts";
import { emitAuto } from "../lib/autoBus.ts";
import { audit } from "../lib/audit.ts";
import { badRequest, conflict } from "../lib/errors.ts";
import { entryOfRow, mediaFolders, mediaHighlights, notPrivateSql, privateIds } from "./albums.ts";
import { decodeId, encodeId, ROOT, type RemoteFile, type StorageProvider } from "../providers/types.ts";
import { TRASH } from "../providers/pathutil.ts";
import { type AuthCtx, permissionsFor } from "./permissions.ts";
import { mapProviderError } from "./storages.ts";

export function toEntry(storageId: string, f: RemoteFile, starred = false): FileEntry {
  return {
    id: encodeId(f.id), storageId, parentId: f.parentId ? encodeId(f.parentId) : null, name: f.name, isFolder: f.isFolder,
    mimeType: f.mimeType, size: f.size, modifiedAt: f.modifiedAt, createdAt: f.createdAt, checksum: f.checksum,
    hasThumbnail: f.hasThumbnail, version: f.version, starred,
  };
}

/** Write-through update of the metadata index. `complete` removes children that vanished from the provider. */
/** Drops what an earlier scan of this folder knew and the scan starting at `since` did not see again. Pinned to the folder index: a scan of the whole storage per folder is what it costs otherwise. */
export function pruneMissing(storageId: string, parentId: string, since: string) {
  db.run("DELETE FROM files INDEXED BY idx_files_parent WHERE storage_id = ? AND parent_id = ? AND indexed_at < ?", storageId, parentId, since);
}

export function indexItems(storageId: string, parentId: string, items: RemoteFile[], opts: { complete?: boolean; replaceChildren?: boolean; source?: "upload" | "transfer" | "scan" | "edit"; byAutomation?: boolean } = {}) {
  const t = now(); const created: string[] = [];
  db.tx(() => {
    for (const f of items) {
      if (f.virtual) continue; // a folder the provider makes up for browsing, not a real item
      if (!f.isFolder && !db.get("SELECT 1 FROM files WHERE storage_id = ? AND file_id = ?", storageId, f.id)) created.push(f.id);
      const dot = f.name.lastIndexOf(".");
      db.run(
        `INSERT INTO files(storage_id,file_id,parent_id,name,name_lower,ext,mime_type,size,checksum,is_folder,has_thumbnail,version,modified_at,created_at_remote,indexed_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(storage_id,file_id) DO UPDATE SET parent_id=excluded.parent_id,name=excluded.name,name_lower=excluded.name_lower,ext=excluded.ext,
          mime_type=excluded.mime_type,size=excluded.size,checksum=excluded.checksum,is_folder=excluded.is_folder,has_thumbnail=excluded.has_thumbnail,
          version=excluded.version,modified_at=excluded.modified_at,created_at_remote=excluded.created_at_remote,indexed_at=excluded.indexed_at`,
        storageId, f.id, f.parentId ?? parentId, f.name, f.name.toLowerCase(), dot > 0 ? f.name.slice(dot + 1).toLowerCase() : null, f.mimeType, f.size,
        f.checksum, f.isFolder ? 1 : 0, f.hasThumbnail ? 1 : 0, f.version, f.modifiedAt, f.createdAt, t);
    }
    if (opts.complete) {
      // Anything indexed under this folder before this scan and not seen again no longer exists.
      pruneMissing(storageId, parentId, t);
    }
  });
  // New files are what automations react to. Renames, trash and restores are not new files.
  if ((opts.source ?? "scan") !== "edit") for (const id of created) emitAuto({ type: "file.created", storageId, fileId: id, source: opts.source ?? "scan", byAutomation: opts.byAutomation });
}

export function unindex(storageId: string, fileId: string) {
  bustListCache(storageId);
  db.run(
    `WITH RECURSIVE sub(file_id) AS (SELECT ? UNION ALL SELECT f.file_id FROM files f JOIN sub s ON f.parent_id = s.file_id WHERE f.storage_id = ?)
     DELETE FROM files WHERE storage_id = ? AND file_id IN (SELECT file_id FROM sub)`, fileId, storageId, storageId);
}

function starredSet(userId: string, storageId: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = db.all<{ file_id: string }>(
    `SELECT file_id FROM stars WHERE user_id = ? AND storage_id = ? AND file_id IN (${ids.map(() => "?").join(",")})`, userId, storageId, ...ids);
  return new Set(rows.map((r) => r.file_id));
}

/**
 * Many visitors opening the same shared folder must cost one directory read, not one each. Identical in-flight requests
 * are always merged; public pages additionally reuse a result for a few seconds. Any change to a storage busts its entries.
 */
const listCache = new Map<string, { at: number; value: Promise<FileListing> }>();
export const bustListCache = (storageId: string) => { for (const k of listCache.keys()) if (k.startsWith(storageId + "|")) listCache.delete(k); };
export function listFolderShared(ctx: AuthCtx, storageId: string, p: StorageProvider, folderId: string, pageToken: string | null, limit: number, ttlMs = 3000): Promise<FileListing> {
  const key = `${storageId}|${folderId}|${pageToken ?? ""}|${limit}`; const hit = listCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = listFolder(ctx, storageId, p, folderId, pageToken, limit);
  listCache.set(key, { at: Date.now(), value });
  value.catch(() => listCache.delete(key));
  if (listCache.size > 500) for (const [k, v] of listCache) if (Date.now() - v.at > ttlMs) listCache.delete(k);
  return value;
}

export async function listFolder(ctx: AuthCtx, storageId: string, p: StorageProvider, folderId: string, pageToken: string | null, limit = 200, foldersOnly = false, peek = false): Promise<FileListing> {
  try {
    const [res, folder, crumbs] = await Promise.all([
      p.list(folderId, { pageToken, limit }),
      folderId === ROOT ? Promise.resolve(null) : p.stat(folderId),
      // Breadcrumbs only on the first page; later pages don't need them.
      pageToken ? Promise.resolve([]) : p.path(folderId),
    ]);
    // Only a full single-page listing can prune the index; paged ones just upsert.
    if (folderId === ROOT) res.items = res.items.filter((i) => i.name !== TRASH);
    indexItems(storageId, folderId, res.items, { complete: !pageToken && !res.nextPageToken });
    const hidden = privateIds(ctx, storageId);
    if (hidden.size) res.items = res.items.filter((i) => !hidden.has(i.id));
    const stars = starredSet(ctx.userId, storageId, res.items.map((i) => i.id));
    // Badges for folders that someone else changed since this user last opened them. Visitors of a share link never see them,
    // and a hover prefetch (peek) must not count as opening the folder.
    const dirs = res.items.filter((i) => i.isFolder).map((i) => i.id);
    const changed = ctx.viaShare ? new Set<string>() : changedFolders(ctx.userId, storageId, dirs);
    const colors = ctx.viaShare ? new Map<string, string>() : folderColors(ctx.userId, storageId, dirs);
    if (!ctx.viaShare && !peek && !pageToken) markSeen(ctx.userId, storageId, folderId);
    return {
      items: (foldersOnly ? res.items.filter((i) => i.isFolder) : res.items).map((i) => { const e = toEntry(storageId, i, stars.has(i.id)); if (changed.has(i.id)) e.changed = true; const col = colors.get(i.id); if (col) e.color = col; return e; }), nextPageToken: res.nextPageToken,
      folder: { id: encodeId(folderId), name: folder?.name ?? "", parentId: folder?.parentId ? encodeId(folder.parentId) : folderId === ROOT ? null : ROOT, path: crumbs.map((c) => ({ id: encodeId(c.id), name: c.name })) },
    };
  } catch (e) { mapProviderError(e, storageId); }
}

/** Generate "name (2).ext" until the name is free in `parentId`. */
export async function uniqueName(p: StorageProvider, parentId: string, name: string): Promise<string> {
  const exists = async (n: string) => (p.findChild ? !!(await p.findChild(parentId, n)) : await scanForName(p, parentId, n));
  if (!(await exists(name))) return name;
  const ext = path.extname(name); const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; i < 1000; i++) { const n = `${base} (${i})${ext}`; if (!(await exists(n))) return n; }
  throw conflict("Tidak dapat membuat nama unik.", "NAME_CONFLICT");
}
async function scanForName(p: StorageProvider, parentId: string, name: string) {
  let token: string | null = null;
  do { const r = await p.list(parentId, { pageToken: token, limit: 1000 }); if (r.items.some((i) => i.name === name)) return true; token = r.nextPageToken; } while (token);
  return false;
}

export function validName(name: unknown): string {
  if (typeof name !== "string") throw badRequest("Nama wajib diisi.");
  const n = name.trim();
  if (!n || n.length > 255 || /[\\/\0]/.test(n) || n === "." || n === "..") throw badRequest("Nama tidak valid. Hindari karakter / dan \\.");
  return n;
}

export async function createFolder(ctx: AuthCtx, storageId: string, p: StorageProvider, parentId: string, name: string) {
  try {
    const f = await p.createFolder(parentId, validName(name));
    indexItems(storageId, parentId, [f]); bustListCache(storageId);
    touchFolder(storageId, parentId, actorOf(ctx)); logActivity(ctx, storageId, f.id, "create", { name: f.name });
    audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "file.create_folder", resourceType: "file", resourceId: f.id, metadata: { storageId, name: f.name }, ip: ctx.ip });
    return toEntry(storageId, f);
  } catch (e) { mapProviderError(e, storageId); }
}

/**
 * Creates the folders of a list (see parseFolderList) under a folder. A folder that already exists is reused and its subfolders are added inside it;
 * a file with the same name is reported and skipped. Nothing is created when the list itself is invalid.
 */
export async function createFolderTree(ctx: AuthCtx, storageId: string, p: StorageProvider, parentId: string, text: string) {
  const { nodes, count, errors } = parseFolderList(text);
  if (errors.length) throw badRequest(errors.slice(0, 3).join(" "));
  if (!count) throw badRequest("Daftar kosong. Tulis satu nama folder per baris.");
  let created = 0, existing = 0; const skipped: string[] = [];
  const find = async (parent: string, name: string) => {
    if (p.findChild) return p.findChild(parent, name);
    let token: string | null = null;
    do { const r = await p.list(parent, { pageToken: token, limit: 1000 }); const hit = r.items.find((i) => i.name === name); if (hit) return hit; token = r.nextPageToken; } while (token);
    return null;
  };
  const build = async (parent: string, list: FolderNode[], trail: string) => {
    for (const n of list) {
      let id: string; const hit = await find(parent, n.name).catch((e) => mapProviderError(e, storageId));
      if (hit && !hit.isFolder) { skipped.push(`${trail}${n.name} (sudah ada sebagai file)`); continue; }
      if (hit) { id = hit.id; existing++; }
      else { id = decodeId((await createFolder(ctx, storageId, p, parent, n.name)).id); created++; }
      if (n.children.length) await build(id, n.children, `${trail}${n.name}/`);
    }
  };
  await build(parentId, nodes, "");
  return { created, existing, skipped };
}

export async function renameFile(ctx: AuthCtx, storageId: string, p: StorageProvider, fileId: string, name: string) {
  try {
    const old = await p.stat(fileId);
    const f = await p.rename(fileId, validName(name));
    if (f.id !== fileId) unindex(storageId, fileId);
    indexItems(storageId, f.parentId ?? ROOT, [f], { source: "edit" }); bustListCache(storageId);
    touchFolder(storageId, f.parentId, actorOf(ctx)); logActivity(ctx, storageId, f.id, "rename", { from: old.name, to: f.name });
    audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "file.rename", resourceType: "file", resourceId: f.id, metadata: { storageId, from: old.name, to: f.name }, ip: ctx.ip });
    return toEntry(storageId, f);
  } catch (e) { mapProviderError(e, storageId); }
}

/**
 * Works out what a bulk rename would do and which items cannot be renamed (invalid or taken names), without changing anything.
 * Items are numbered in the order given.
 */
export async function previewRenames(storageId: string, p: StorageProvider, fileIds: string[], rule: RenameRule): Promise<RenamePreviewItem[]> {
  if (!fileIds.length) throw badRequest("Pilih minimal satu item.");
  if (fileIds.length > 500) throw badRequest("Maksimal 500 item sekali ganti nama.");
  const files: RemoteFile[] = [];
  for (const id of fileIds) { try { files.push(await p.stat(id)); } catch (e) { mapProviderError(e, storageId); } }
  let names: string[];
  try { names = applyRenameRule(files, rule); } catch (e) { throw badRequest((e as Error).message); }
  const oldByParent = new Map<string, Set<string>>(); const newByParent = new Map<string, Map<string, number>>();
  files.forEach((f, i) => {
    const par = f.parentId ?? ROOT;
    (oldByParent.get(par) ?? oldByParent.set(par, new Set()).get(par)!).add(f.name);
    const m = newByParent.get(par) ?? newByParent.set(par, new Map()).get(par)!; m.set(names[i]!, (m.get(names[i]!) ?? 0) + 1);
  });
  const out: RenamePreviewItem[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!; const par = f.parentId ?? ROOT; const to = names[i]!;
    const item = (status: RenamePreviewItem["status"], error?: string): RenamePreviewItem => ({ fileId: encodeId(f.id), from: f.name, to, status, ...(error ? { error } : {}) });
    if (to === f.name) { out.push(item("same")); continue; }
    try { validName(to); } catch { out.push(item("error", "Nama tidak valid.")); continue; }
    if (newByParent.get(par)!.get(to)! > 1) { out.push(item("error", "Nama sama dengan item lain yang ikut diganti.")); continue; }
    if (oldByParent.get(par)!.has(to)) { out.push(item("error", "Bentrok dengan nama lama item lain yang ikut diganti. Ganti terpisah.")); continue; }
    let taken = false;
    try { taken = p.findChild ? !!(await p.findChild(par, to)) : await scanForName(p, par, to); } catch (e) { mapProviderError(e, storageId); }
    out.push(taken ? item("error", "Nama sudah dipakai di folder ini.") : item("ok"));
  }
  return out;
}

/** Applies a bulk rename. Items that cannot be renamed are skipped and reported; the rest are renamed. */
export async function renameMany(ctx: AuthCtx, storageId: string, p: StorageProvider, fileIds: string[], rule: RenameRule) {
  const plan = await previewRenames(storageId, p, fileIds, rule);
  let renamed = 0;
  for (const it of plan) {
    if (it.status !== "ok") continue;
    try { await renameFile(ctx, storageId, p, decodeId(it.fileId), it.to); renamed++; }
    catch (e) { it.status = "error"; it.error = (e as Error).message; }
  }
  return { renamed, items: plan };
}

/** Deleting moves to the trash (recoverable for TRASH_RETENTION_DAYS). */
export async function deleteFile(ctx: AuthCtx, storageId: string, p: StorageProvider, fileId: string) {
  const { trashFiles } = await import("./trash.ts");
  await trashFiles(ctx, storageId, p, [fileId]);
}

export function setStar(userId: string, storageId: string, fileId: string, on: boolean) {
  if (on) db.run("INSERT OR IGNORE INTO stars(user_id,storage_id,file_id) VALUES (?,?,?)", userId, storageId, fileId);
  else db.run("DELETE FROM stars WHERE user_id = ? AND storage_id = ? AND file_id = ?", userId, storageId, fileId);
}

export const TYPE_FILTERS: Record<string, string> = {
  folder: "f.is_folder = 1",
  sheet: "f.ext IN ('xls','xlsx','ods','csv')", slides: "f.ext IN ('ppt','pptx','odp')", text: "(f.mime_type LIKE 'text/%' AND f.ext NOT IN ('csv'))", code: "f.ext IN ('js','ts','json','html','css','py','sh','xml','yml','yaml')", doc: "f.ext IN ('doc','docx','odt','rtf')",
  image: "f.mime_type LIKE 'image/%'",
  video: "f.mime_type LIKE 'video/%'",
  audio: "f.mime_type LIKE 'audio/%'",
  pdf: "f.mime_type = 'application/pdf'",
  document: "(f.mime_type LIKE 'text/%' OR f.ext IN ('doc','docx','odt','rtf','txt','md','xls','xlsx','ods','csv','ppt','pptx','odp'))",
  archive: "f.ext IN ('zip','rar','7z','tar','gz','tgz','bz2','xz')",
};

/** The colours this person gave to some folders (blue, the default, is not stored). */
export function folderColors(userId: string, storageId: string, ids: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200); if (!part.length) continue;
    for (const r of db.all<{ file_id: string; color: string }>(`SELECT file_id, color FROM folder_colors WHERE user_id = ? AND storage_id = ? AND file_id IN (${part.map(() => "?").join(",")})`, userId, storageId, ...part)) out.set(r.file_id, r.color);
  }
  return out;
}
export function setFolderColor(userId: string, storageId: string, fileId: string, color: string | null) {
  if (color && !(FOLDER_COLORS as readonly string[]).includes(color)) throw badRequest("Warna tidak dikenal.");
  if (!color || color === "blue") db.run("DELETE FROM folder_colors WHERE user_id = ? AND storage_id = ? AND file_id = ?", userId, storageId, fileId);
  else db.run("INSERT OR REPLACE INTO folder_colors(user_id, storage_id, file_id, color) VALUES (?,?,?,?)", userId, storageId, fileId, color);
}

export interface FolderPreview { count: number; files: FileEntry[] }

/**
 * A peek inside folders for the grid view: how many items each holds and up to three files (pictures first), read from the metadata index.
 * A local folder nobody has opened yet is listed once on the spot, so its first look is not empty; remote storages only use what the index already knows.
 */
export async function folderPreviews(ctx: AuthCtx, storageId: string, p: StorageProvider, local: boolean, ids: string[]): Promise<Record<string, FolderPreview>> {
  const hide = notPrivateSql(ctx); const out: Record<string, FolderPreview> = {}; let budget = 20;
  const read = (raw: string): FolderPreview => ({
    count: db.get<{ n: number }>(`SELECT COUNT(*) n FROM files f WHERE f.storage_id = ? AND f.parent_id = ? AND ${hide.sql}`, storageId, raw, ...hide.args)!.n,
    files: db.all<any>(`SELECT f.* FROM files f INDEXED BY idx_files_parent WHERE f.storage_id = ? AND f.parent_id = ? AND f.is_folder = 0 AND ${hide.sql} ORDER BY f.has_thumbnail DESC, f.modified_at DESC LIMIT 3`, storageId, raw, ...hide.args).map(entryOfRow),
  });
  for (const raw of ids.slice(0, 200)) {
    let r = read(raw);
    if (r.count === 0 && local && budget > 0) {
      budget--;
      try { const res = await p.list(raw, { limit: 24 }); indexItems(storageId, raw, res.items, { complete: !res.nextPageToken }); r = read(raw); } catch { /* an unreadable folder just stays empty */ }
    }
    out[encodeId(raw)] = r;
  }
  return out;
}

/** Readable path of a folder from the metadata index ("/" at the top of a storage). */
export function indexPath(storageId: string, folder: string | null): string {
  const names: string[] = []; let cur = folder;
  for (let i = 0; cur && cur !== ROOT && i < 40; i++) { const r = db.get<{ name: string; parent_id: string | null }>("SELECT name, parent_id FROM files WHERE storage_id = ? AND file_id = ?", storageId, cur); if (!r) break; names.unshift(r.name); cur = r.parent_id; }
  return "/" + names.join("/");
}
/** The folder an item lives in, if the index has seen the item. */
export function placeOfItem(storageId: string, fileRaw: string): PlaceDto | undefined {
  const r = db.get<{ parent_id: string | null }>("SELECT parent_id FROM files WHERE storage_id = ? AND file_id = ?", storageId, fileRaw);
  if (!r) return undefined;
  return { storageId, folderId: r.parent_id && r.parent_id !== ROOT ? encodeId(r.parent_id) : null, path: indexPath(storageId, r.parent_id) };
}
export const placeOfFolder = (storageId: string, folderRaw: string): PlaceDto => ({ storageId, folderId: folderRaw && folderRaw !== ROOT ? encodeId(folderRaw) : null, path: indexPath(storageId, folderRaw) });

export interface SearchParams {
  q?: string; storageId?: string; type?: string; ext?: string; minSize?: number; maxSize?: number;
  modifiedAfter?: string; modifiedBefore?: string; folderId?: string; sort?: string; page?: number; limit?: number;
  starred?: boolean; recent?: boolean; tag?: string;
  /** Only inside this folder and every folder below it (raw id; needs storageId). */
  within?: string;
}

/** Search the local metadata index. Never touches provider APIs or file contents. */
export function searchIndex(ctx: AuthCtx, s: SearchParams) {
  const storages = db.all<{ id: string }>("SELECT id FROM storages WHERE workspace_id = ? AND status <> 'DISABLED'", ctx.workspaceId)
    .map((r) => r.id).filter((id) => permissionsFor(ctx, id).includes("READ") && (!s.storageId || s.storageId === id));
  if (!storages.length) return { items: [] as FileEntry[], total: 0 };
  const where: string[] = [`f.storage_id IN (${storages.map(() => "?").join(",")})`]; const args: (string | number)[] = [...storages];
  if (s.q?.trim()) {
    for (const term of s.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) { where.push("f.name_lower LIKE ? ESCAPE '\\'"); args.push(`%${term.replace(/[\\%_]/g, "\\$&")}%`); }
  }
  // `type` and `ext` accept comma-separated lists (OR within each list).
  const types = (s.type ?? "").split(",").map((x) => TYPE_FILTERS[x.trim()]).filter(Boolean) as string[];
  if (types.length) where.push(`(${types.join(" OR ")})`);
  const exts = (s.ext ?? "").split(",").map((x) => x.trim().toLowerCase().replace(/^\./, "")).filter(Boolean).slice(0, 20);
  if (exts.length) { where.push(`f.ext IN (${exts.map(() => "?").join(",")})`); args.push(...exts); }
  if (s.folderId) { where.push("f.parent_id = ?"); args.push(s.folderId); }
  // Everything under a folder, however deep: the folders below it are collected from the index first.
  if (s.within && s.storageId && s.within !== ROOT) {
    where.push("f.parent_id IN (WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT c.file_id FROM files c JOIN sub ON c.parent_id = sub.id WHERE c.is_folder = 1 AND c.storage_id = ?) SELECT id FROM sub)");
    args.push(s.within, s.storageId);
  }
  if (s.tag) { where.push("EXISTS (SELECT 1 FROM file_tags t WHERE t.storage_id = f.storage_id AND t.file_id = f.file_id AND t.tag = ?)"); args.push(s.tag.toLowerCase()); }
  if (s.minSize !== undefined) { where.push("f.size >= ?"); args.push(s.minSize); }
  if (s.maxSize !== undefined) { where.push("f.size <= ?"); args.push(s.maxSize); }
  if (s.modifiedAfter) { where.push("f.modified_at >= ?"); args.push(s.modifiedAfter); }
  if (s.modifiedBefore) { where.push("f.modified_at <= ?"); args.push(s.modifiedBefore); }
  if (s.recent) where.push("f.is_folder = 0");
  { const hide = notPrivateSql(ctx); where.push(hide.sql); args.push(...hide.args); }
  let from = "files f";
  if (s.starred) { from = "files f JOIN stars st ON st.storage_id = f.storage_id AND st.file_id = f.file_id AND st.user_id = ?"; args.unshift(ctx.userId); }
  const order = { name: "f.name_lower ASC", size: "f.size DESC", modified: "f.modified_at DESC", oldest: "f.modified_at ASC", type: "f.ext ASC, f.name_lower ASC" }[s.sort ?? (s.recent ? "modified" : "name")] ?? "f.name_lower ASC";
  const limit = Math.min(Math.max(s.limit ?? 50, 1), 200); const offset = (Math.max(s.page ?? 1, 1) - 1) * limit;
  const W = where.join(" AND ");
  const total = db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${from} WHERE ${W}`, ...(s.starred ? args : args))!.n;
  const rows = db.all<any>(`SELECT f.* FROM ${from} WHERE ${W} ORDER BY f.is_folder DESC, ${order} LIMIT ? OFFSET ?`, ...args, limit, offset);
  const pathCache = new Map<string, string>();
  const pathOf = (sid: string, parent: string | null): string => {
    const key = `${sid}|${parent}`; const hit = pathCache.get(key); if (hit !== undefined) return hit;
    const names: string[] = []; let cur = parent;
    // The root folder itself is never a row in the index, so a missing row means we reached it.
    for (let i = 0; cur && cur !== ROOT && i < 40; i++) { const r = db.get<{ name: string; parent_id: string | null }>("SELECT name, parent_id FROM files WHERE storage_id = ? AND file_id = ?", sid, cur); if (!r) break; names.unshift(r.name); cur = r.parent_id; }
    const p = "/" + names.join("/"); pathCache.set(key, p); return p;
  };
  const items: FileEntry[] = rows.map((r) => ({
    id: encodeId(r.file_id), storageId: r.storage_id, parentId: r.parent_id ? encodeId(r.parent_id) : null, name: r.name, isFolder: !!r.is_folder,
    mimeType: r.mime_type, size: r.size, modifiedAt: r.modified_at, createdAt: r.created_at_remote, checksum: r.checksum,
    hasThumbnail: !!r.has_thumbnail, version: r.version, starred: false, path: pathOf(r.storage_id, r.parent_id),
  }));
  if (!s.starred) {
    const byStorage = new Map<string, string[]>();
    for (const r of rows) (byStorage.get(r.storage_id) ?? byStorage.set(r.storage_id, []).get(r.storage_id)!).push(r.file_id);
    for (const [sid, ids] of byStorage) { const set = starredSet(ctx.userId, sid, ids); items.forEach((e, i) => { if (e.storageId === sid && set.has(rows[i].file_id)) e.starred = true; }); }
  } else items.forEach((e) => (e.starred = true));
  return { items, total };
}


/**
 * Photos and videos from every readable storage, newest first, for the media gallery. Works from the metadata index, so
 * third-party storages show up as soon as their crawl has reached the files. Keyset paging: the cursor is the last row.
 */
/** Gallery order: what the rows are sorted on, expressed so a cursor can resume exactly after the last row. */
const MEDIA_SORT = { date: "COALESCE(f.modified_at, '')", name: "LOWER(f.name)", size: "COALESCE(f.size, 0)" } as const;
export function listMedia(ctx: AuthCtx, q: { kind?: "all" | "image" | "video"; storageId?: string; cursor?: string; limit?: number; sort?: keyof typeof MEDIA_SORT; dir?: "asc" | "desc"; /** raw provider id of a folder (needs storageId) */ folderId?: string; /** only the items of this album (the caller has already checked it) */ albumId?: string; /** taken on or after / before this instant (ISO) */ after?: string; before?: string }) {
  const storages = db.all<{ id: string }>("SELECT id FROM storages WHERE workspace_id = ? AND status = 'CONNECTED'", ctx.workspaceId).map((r) => r.id).filter((id) => permissionsFor(ctx, id).includes("READ") && (!q.storageId || q.storageId === id));
  if (!storages.length) return { items: [] as FileEntry[], nextCursor: null as string | null, counts: { image: 0, video: 0 } };
  const base: string[] = [`f.storage_id IN (${storages.map(() => "?").join(",")})`, "f.is_folder = 0"]; const bargs: (string | number)[] = [...storages];
  // Photos kept in a private album stay out of every general view; inside the album itself they are listed.
  if (q.albumId) { base.push("EXISTS (SELECT 1 FROM album_items ai WHERE ai.album_id = ? AND ai.storage_id = f.storage_id AND ai.file_id = f.file_id)"); bargs.push(q.albumId); }
  else { const hide = notPrivateSql(ctx); base.push(hide.sql); bargs.push(...hide.args); }
  if (q.folderId && q.storageId) { base.push("f.parent_id = ?"); bargs.push(q.folderId); }
  if (q.after) { base.push("f.modified_at >= ?"); bargs.push(q.after); }
  if (q.before) { base.push("f.modified_at < ?"); bargs.push(q.before); }
  const kinds = q.kind === "image" ? [TYPE_FILTERS.image!] : q.kind === "video" ? [TYPE_FILTERS.video!] : [TYPE_FILTERS.image!, TYPE_FILTERS.video!];
  const where = [...base, `(${kinds.join(" OR ")})`]; const args = [...bargs];
  const sortKey = q.sort ?? "date"; const expr = MEDIA_SORT[sortKey]; const dir = q.dir === "asc" ? "ASC" : "DESC";
  if (q.cursor) {
    const [at, sid, fid] = q.cursor.split("\u0001");
    if (at !== undefined && sid && fid) {
      const v: string | number = sortKey === "size" ? Number(at) || 0 : at;
      where.push(`(${expr} ${dir === "ASC" ? ">" : "<"} ? OR (${expr} = ? AND (f.storage_id > ? OR (f.storage_id = ? AND f.file_id > ?))))`); args.push(v, v, sid, sid, fid);
    }
  }
  const limit = Math.min(Math.max(q.limit ?? 120, 1), 300);
  const rows = db.all<any>(`SELECT f.* FROM files f WHERE ${where.join(" AND ")} ORDER BY ${expr} ${dir}, f.storage_id, f.file_id LIMIT ?`, ...args, limit + 1);
  const more = rows.length > limit; const page = more ? rows.slice(0, limit) : rows;
  const items: FileEntry[] = page.map(entryOfRow);
  const last = page.at(-1);
  const c = (kind: string) => db.get<{ n: number }>(`SELECT COUNT(*) n FROM files f WHERE ${base.join(" AND ")} AND (${TYPE_FILTERS[kind]})`, ...bargs)!.n;
  return { items, nextCursor: more && last ? `${sortKey === "date" ? last.modified_at ?? "" : sortKey === "name" ? String(last.name).toLowerCase() : last.size ?? 0}\u0001${last.storage_id}\u0001${last.file_id}` : null, counts: { image: c("image"), video: c("video") } };
}

/** How many photos and videos fall in each month (newest first), for the gallery's date scrubber. Same filters as listMedia. */
export function mediaTimeline(ctx: AuthCtx, q: { kind?: "all" | "image" | "video"; storageId?: string; folderId?: string; albumId?: string; after?: string; before?: string }) {
  const storages = db.all<{ id: string }>("SELECT id FROM storages WHERE workspace_id = ? AND status = 'CONNECTED'", ctx.workspaceId).map((r) => r.id).filter((id) => permissionsFor(ctx, id).includes("READ") && (!q.storageId || q.storageId === id));
  if (!storages.length) return { months: [] as { month: string; count: number }[] };
  const where: string[] = [`f.storage_id IN (${storages.map(() => "?").join(",")})`, "f.is_folder = 0"]; const args: (string | number)[] = [...storages];
  if (q.albumId) { where.push("EXISTS (SELECT 1 FROM album_items ai WHERE ai.album_id = ? AND ai.storage_id = f.storage_id AND ai.file_id = f.file_id)"); args.push(q.albumId); }
  else { const hide = notPrivateSql(ctx); where.push(hide.sql); args.push(...hide.args); }
  if (q.folderId && q.storageId) { where.push("f.parent_id = ?"); args.push(q.folderId); }
  if (q.after) { where.push("f.modified_at >= ?"); args.push(q.after); }
  if (q.before) { where.push("f.modified_at < ?"); args.push(q.before); }
  const kinds = q.kind === "image" ? [TYPE_FILTERS.image!] : q.kind === "video" ? [TYPE_FILTERS.video!] : [TYPE_FILTERS.image!, TYPE_FILTERS.video!];
  where.push(`(${kinds.join(" OR ")})`);
  const rows = db.all<{ m: string | null; n: number }>(`SELECT substr(f.modified_at, 1, 7) AS m, COUNT(*) AS n FROM files f WHERE ${where.join(" AND ")} GROUP BY m ORDER BY m DESC`, ...args);
  return { months: rows.map((r) => ({ month: r.m ?? "", count: r.n })) };
}

/** "On this day" for the gallery: see mediaHighlights. */
export function listMediaHighlights(ctx: AuthCtx, today: string, tz: number, storageId?: string) {
  const storages = db.all<{ id: string }>("SELECT id FROM storages WHERE workspace_id = ? AND status = 'CONNECTED'", ctx.workspaceId).map((r) => r.id).filter((id) => permissionsFor(ctx, id).includes("READ") && (!storageId || storageId === id));
  return mediaHighlights(ctx, `${TYPE_FILTERS.image} OR ${TYPE_FILTERS.video}`, storages, today, tz);
}

/** Folders that hold photos or videos (the gallery's "Folder" view). */
export function listMediaFolders(ctx: AuthCtx, storageId?: string) {
  const storages = db.all<{ id: string }>("SELECT id FROM storages WHERE workspace_id = ? AND status = 'CONNECTED'", ctx.workspaceId).map((r) => r.id).filter((id) => permissionsFor(ctx, id).includes("READ") && (!storageId || storageId === id));
  return mediaFolders(ctx, `${TYPE_FILTERS.image} OR ${TYPE_FILTERS.video}`, storages);
}
