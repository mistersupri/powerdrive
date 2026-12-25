import crypto from "node:crypto";
import { Readable } from "node:stream";
import { audit } from "../lib/audit.ts";
import { badRequest, conflict } from "../lib/errors.ts";
import { ROOT, type RemoteFile, type StorageProvider } from "../providers/types.ts";
import { logActivity, touchFolder, actorOf } from "./activity.ts";
import { bustListCache, indexItems, toEntry, uniqueName, unindex, validName } from "./files.ts";
import type { AuthCtx } from "./permissions.ts";
import { mapProviderError } from "./storages.ts";
import { trashRaw } from "./trash.ts";

/**
 * Writing documents inside SuperDrive: new Markdown or plain-text files, and saving edits to them. A saved edit never destroys the previous text: the old file
 * goes to the trash (recoverable) exactly as when an upload replaces a file, and the new text takes its name.
 */
export const DOC_KINDS = {
  markdown: { ext: ".md", mime: "text/markdown", base: "Dokumen baru", initial: (title: string) => `# ${title}\n\n` },
  text: { ext: ".txt", mime: "text/plain", base: "Catatan baru", initial: () => "" },
} as const;
export type DocKind = keyof typeof DOC_KINDS;
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

const EDITABLE_EXT = new Set(["md", "markdown", "txt", "text", "log", "csv", "tsv", "json", "yml", "yaml", "xml", "ini", "conf", "cfg", "toml", "env", "html", "htm", "css", "js", "mjs", "ts", "tsx", "jsx", "py", "sh", "sql", "tex", "rst"]);
/** Files that can be opened in the text editor: by extension, or by a text/* type for names without one. */
export const isEditableText = (f: Pick<RemoteFile, "name" | "mimeType" | "isFolder">) => {
  if (f.isFolder) return false;
  const ext = f.name.includes(".") ? f.name.split(".").pop()!.toLowerCase() : "";
  return EDITABLE_EXT.has(ext) || (!ext && (f.mimeType ?? "").startsWith("text/"));
};

const touched = (ctx: AuthCtx, storageId: string, f: RemoteFile, action: "create" | "edit", extra: Record<string, unknown> = {}) => {
  touchFolder(storageId, f.parentId, actorOf(ctx)); logActivity(ctx, storageId, f.id, action, { name: f.name, ...extra });
  audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: action === "create" ? "file.create_document" : "file.edit", resourceType: "file", resourceId: f.id, metadata: { storageId, name: f.name }, ip: ctx.ip });
};

/** A new document in a folder. Without a name it is called "Dokumen baru.md" / "Catatan baru.txt", and a taken name gets "(2)". */
export async function createDocument(ctx: AuthCtx, storageId: string, p: StorageProvider, parentId: string, kind: DocKind, name?: string, text?: string) {
  const spec = DOC_KINDS[kind]; if (!spec) throw badRequest("Jenis dokumen tidak dikenal.");
  let file = name?.trim() ? validName(name) : `${spec.base}${spec.ext}`;
  if (!/\.[A-Za-z0-9]{1,8}$/.test(file)) file += spec.ext;
  try {
    file = await uniqueName(p, parentId, file);
    const body = Buffer.from(text ?? spec.initial(file.replace(/\.[^.]+$/, "")), "utf8");
    if (body.length > MAX_TEXT_BYTES) throw badRequest("Isi dokumen terlalu besar (maksimal 2 MB).");
    const f = await p.write({ parentId, name: file, size: body.length, mimeType: spec.mime, stream: Readable.from([body]) });
    indexItems(storageId, parentId, [f], { source: "upload" }); bustListCache(storageId); touched(ctx, storageId, f, "create");
    return toEntry(storageId, f);
  } catch (e) { mapProviderError(e, storageId); }
}

/**
 * Puts new content in place of an existing file without ever destroying the old one: the new bytes are written beside it under a temporary name, the old file goes to
 * the trash (recoverable, exactly as when an upload replaces a file), and the new file takes its name. Used by the text editor and by Collabora's save.
 */
export async function replaceContent(ctx: AuthCtx, storageId: string, p: StorageProvider, old: RemoteFile, body: Readable, size: number | null, action: "edit" = "edit") {
  const parent = old.parentId ?? ROOT;
  const written = await p.write({ parentId: parent, name: `${old.name}.sdtmp-${crypto.randomBytes(3).toString("hex")}`, size, mimeType: old.mimeType, stream: body });
  let f: RemoteFile;
  try { await trashRaw(ctx.workspaceId, ctx.userId, storageId, p, old.id, "replace"); f = await p.rename(written.id, old.name); }
  catch (e) { await p.delete(written.id).catch(() => {}); throw e; }
  if (f.id !== old.id) unindex(storageId, old.id);
  indexItems(storageId, parent, [f], { source: "edit" }); bustListCache(storageId); touched(ctx, storageId, f, action, { bytes: size ?? undefined });
  return f;
}

/**
 * Replaces the text of a document. `expectVersion` is the version the editor opened: if the file changed since (somebody else saved, or it was synced), nothing is
 * overwritten and the editor is told, so two people never silently overwrite each other.
 */
export async function saveText(ctx: AuthCtx, storageId: string, p: StorageProvider, fileId: string, text: string, expectVersion?: string | null) {
  try {
    const old = await p.stat(fileId);
    if (!isEditableText(old)) throw badRequest("Jenis file ini tidak bisa disunting sebagai teks.");
    if (expectVersion && old.version && expectVersion !== old.version) throw conflict("File ini diubah di tempat lain sejak dibuka. Muat ulang untuk melihat versi terbaru, atau salin teks Anda dulu.", "STALE_VERSION");
    const body = Buffer.from(text, "utf8"); if (body.length > MAX_TEXT_BYTES) throw badRequest("Isi dokumen terlalu besar (maksimal 2 MB).");
    return toEntry(storageId, await replaceContent(ctx, storageId, p, old, Readable.from([body]), body.length));
  } catch (e) { mapProviderError(e, storageId); }
}
