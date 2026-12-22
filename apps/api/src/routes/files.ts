import { issueTicket, readTicket } from "../modules/tickets.ts";
import { planZip, splitEntries, zipFileName, zipLength, type ZipEntry, type ZipPlan } from "../modules/zipstream.ts";
import { randomToken } from "../lib/crypto.ts";
import { listMedia, listMediaFolders, listMediaHighlights, mediaTimeline } from "../modules/files.ts";
import { albumFor } from "../modules/albums.ts";
import { markSeen } from "../modules/activity.ts";
import { addComment, addTag, deleteComment, listActivity, listComments, listTags, removeTag, workspaceTags } from "../modules/activity.ts";
import { fileMetadata } from "../modules/metadata.ts";
import { logActivity } from "../modules/activity.ts";
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db.ts";
import { ok, requireAuth } from "../app.ts";
import { audit } from "../lib/audit.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { metaOf, sendFile, sendFolderZip, sendLocalFile, sendThumbnail, sendZip } from "../modules/delivery.ts";
import { compatKey, compatPath, compatState, startCompat } from "../modules/videoCompat.ts";
import { createDocument, saveText } from "../modules/documents.ts";
import { createFolder, createFolderTree, deleteFile, folderPreviews, listFolder, previewRenames, renameMany, setFolderColor, renameFile, searchIndex, setStar, toEntry } from "../modules/files.ts";
import { requireStorage } from "../modules/permissions.ts";
import { getThumbnail, pickSize } from "../modules/thumbnails.ts";
import { cancelUpload, createUpload, getUpload, receiveChunk, retryUpload, uploadHistory } from "../modules/uploads.ts";
import { mapProviderError, providerFor } from "../modules/storages.ts";
import { createTransfer } from "../modules/transfers.ts";
import { decodeId, encodeId, ROOT, type RemoteFile } from "../providers/types.ts";
import type { GoogleDriveProvider } from "../providers/google.ts";

/** Which Google editor opens a file: by extension for Office files, by mime type for files made in Google's own apps. */
export function googleEditor(name: string, mime: string): "document" | "spreadsheets" | "presentation" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (mime === "application/vnd.google-apps.document" || ["doc", "docx", "odt", "rtf"].includes(ext)) return "document";
  if (mime === "application/vnd.google-apps.spreadsheet" || ["xls", "xlsx", "ods", "csv"].includes(ext)) return "spreadsheets";
  if (mime === "application/vnd.google-apps.presentation" || ["ppt", "pptx", "odp"].includes(ext)) return "presentation";
  return null;
}

const conflictPolicy = z.enum(["SKIP", "OVERWRITE", "RENAME", "FAIL"]);

export async function fileRoutes(app: FastifyInstance) {
  const open = (req: any, perm: Parameters<typeof requireStorage>[2], storageId: string) => {
    const ctx = requireAuth(req);
    const row = requireStorage(ctx, storageId, perm);
    return { ctx, row, p: providerFor(row) };
  };

  /** Metadata for a file: index first (no provider round-trip), provider as fallback. */
  const metaOf = async (storageId: string, p: ReturnType<typeof providerFor>, rawId: string): Promise<RemoteFile> => {
    const r = db.get<any>("SELECT * FROM files WHERE storage_id = ? AND file_id = ?", storageId, rawId);
    if (r) return { id: r.file_id, parentId: r.parent_id, name: r.name, isFolder: !!r.is_folder, mimeType: r.mime_type, size: r.size, modifiedAt: r.modified_at, createdAt: r.created_at_remote, checksum: r.checksum, version: r.version, hasThumbnail: !!r.has_thumbnail };
    try { return await p.stat(rawId); } catch (e) { mapProviderError(e, storageId); }
  };

  app.get("/files", async (req) => {
    const q = z.object({ storageId: z.string(), folderId: z.string().default(ROOT), pageToken: z.string().optional(), limit: z.coerce.number().int().min(1).max(1000).default(200), foldersOnly: z.enum(["true", "false"]).optional(), peek: z.enum(["1"]).optional() }).parse(req.query);
    const { ctx, p } = open(req, "READ", q.storageId);
    return ok(req, await listFolder(ctx, q.storageId, p, decodeId(q.folderId), q.pageToken ?? null, q.limit, q.foldersOnly === "true", q.peek === "1"));
  });

  /* ---- activity, tags, comments, metadata (shown in the details panel) ---- */
  // "I opened this folder": clears its change badge even when the listing itself came from the browser's cache.
  app.post("/files/seen", async (req) => {
    const b = z.object({ storageId: z.string(), folderId: z.string() }).parse(req.body); const { ctx } = open(req, "READ", b.storageId);
    markSeen(ctx.userId, b.storageId, decodeId(b.folderId)); return ok(req, {});
  });
  app.get("/files/:storageId/:fileId/activity", async (req) => { const { storageId, fileId } = req.params as any; open(req, "READ", storageId); return ok(req, listActivity(storageId, decodeId(fileId), Number((req.query as any).limit) || 60)); });
  app.get("/files/:storageId/:fileId/metadata", async (req) => { const { storageId, fileId } = req.params as any; const { p } = open(req, "READ", storageId); return ok(req, await fileMetadata(storageId, p, await metaOf(storageId, p, decodeId(fileId)))); });
  app.get("/files/:storageId/:fileId/tags", async (req) => { const { storageId, fileId } = req.params as any; open(req, "READ", storageId); return ok(req, listTags(storageId, decodeId(fileId))); });
  app.post("/files/:storageId/:fileId/tags", async (req) => { const { storageId, fileId } = req.params as any; const { ctx } = open(req, "RENAME", storageId); return ok(req, addTag(ctx, storageId, decodeId(fileId), z.object({ tag: z.string() }).parse(req.body).tag)); });
  app.delete("/files/:storageId/:fileId/tags/:tag", async (req) => { const { storageId, fileId, tag } = req.params as any; const { ctx } = open(req, "RENAME", storageId); return ok(req, removeTag(ctx, storageId, decodeId(fileId), decodeURIComponent(tag))); });
  app.get("/tags", async (req) => ok(req, workspaceTags(requireAuth(req).workspaceId)));
  app.get("/files/:storageId/:fileId/comments", async (req) => { const { storageId, fileId } = req.params as any; const { ctx } = open(req, "READ", storageId); return ok(req, listComments(ctx, storageId, decodeId(fileId))); });
  app.post("/files/:storageId/:fileId/comments", async (req) => { const { storageId, fileId } = req.params as any; const { ctx } = open(req, "READ", storageId); return ok(req, addComment(ctx, storageId, decodeId(fileId), z.object({ body: z.string() }).parse(req.body).body)); });
  app.delete("/files/:storageId/comments/:commentId", async (req) => { const { storageId, commentId } = req.params as any; const { ctx } = open(req, "READ", storageId); deleteComment(ctx, storageId, commentId); return ok(req, {}); });

  app.get("/files/:storageId/:fileId", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { ctx, p } = open(req, "READ", storageId);
    try {
      const f = await p.stat(decodeId(fileId));
      const starred = !!db.get("SELECT 1 FROM stars WHERE user_id = ? AND storage_id = ? AND file_id = ?", ctx.userId, storageId, f.id);
      return ok(req, toEntry(storageId, f, starred));
    } catch (e) { mapProviderError(e, storageId); }
  });

  // Recursive size/count of a folder for the details panel. Bounded so a huge drive cannot tie up the server.
  app.get("/files/:storageId/:fileId/stats", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { p } = open(req, "READ", storageId);
    const out = { files: 0, folders: 0, bytes: 0, truncated: false };
    const deadline = Date.now() + 8000; const stack = [decodeId(fileId)];
    try {
      while (stack.length) {
        if (Date.now() > deadline || out.files + out.folders > 50_000) { out.truncated = true; break; }
        const id = stack.pop()!; let token: string | null = null;
        do { const page = await p.list(id, { pageToken: token, limit: 1000 }); token = page.nextPageToken; for (const i of page.items) { if (i.isFolder) { out.folders++; stack.push(i.id); } else { out.files++; out.bytes += i.size ?? 0; } } } while (token && Date.now() < deadline);
      }
    } catch (e) { mapProviderError(e, storageId); }
    return ok(req, out);
  });

  // The colour a person gives a folder (personal, like in Google Drive). null puts it back to blue.
  app.put("/files/:storageId/:fileId/color", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { ctx } = open(req, "READ", storageId);
    const b = z.object({ color: z.string().nullable() }).parse(req.body);
    setFolderColor(ctx.userId, storageId, decodeId(fileId), b.color);
    return ok(req, { color: b.color && b.color !== "blue" ? b.color : null });
  });

  // A peek inside several folders at once (their size in items and a few files), for the grid view.
  app.post("/files/folder-previews", async (req) => {
    const b = z.object({ storageId: z.string(), ids: z.array(z.string()).min(1).max(200) }).parse(req.body);
    const { ctx, row, p } = open(req, "READ", b.storageId);
    return ok(req, { items: await folderPreviews(ctx, b.storageId, p, row.provider === "LOCAL", b.ids.map(decodeId)) });
  });

  // Google Drive extras: who owns the file, and links into Google's editors.
  app.get("/files/:storageId/:fileId/drive", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { row, p } = open(req, "READ", storageId);
    if (row.provider !== "GOOGLE_DRIVE") return ok(req, { drive: false });
    try {
      const raw = decodeId(fileId); const info = await (p as unknown as GoogleDriveProvider).driveInfo(raw);
      const f = await metaOf(storageId, p, raw);
      const editor = f.isFolder ? null : googleEditor(f.name, info.mimeType || f.mimeType || "");
      return ok(req, { drive: true, ...info, editUrl: editor ? `https://docs.google.com/${editor}/d/${encodeURIComponent(raw)}/edit` : null });
    } catch (e) { mapProviderError(e, storageId); }
  });

  // "Make it mine": copies a file or folder that someone else owns into the signed-in account's own Drive. Drive does the copy itself, and the copy belongs to this account.
  app.post("/files/:storageId/:fileId/claim", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { ctx, row, p } = open(req, "UPLOAD", storageId);
    if (row.provider !== "GOOGLE_DRIVE") throw badRequest("Hanya untuk penyimpanan Google Drive.");
    const body = z.object({ folderId: z.string().optional() }).parse(req.body ?? {});
    let dest = body.folderId ? decodeId(body.folderId) : "";
    if (!dest) {
      const name = "Dimiliki saya";
      dest = (await p.findChild?.(ROOT, name))?.id ?? decodeId((await createFolder(ctx, storageId, p, ROOT, name)).id);
    }
    return ok(req, await createTransfer(ctx, { type: "COPY", source: { storageId, fileIds: [fileId] }, destination: { storageId, folderId: encodeId(dest) }, conflictPolicy: "RENAME" }));
  });

  app.post("/files/folders", async (req) => {
    const b = z.object({ storageId: z.string(), parentId: z.string().default(ROOT), name: z.string() }).parse(req.body);
    const { ctx, p } = open(req, "UPLOAD", b.storageId);
    return ok(req, await createFolder(ctx, b.storageId, p, decodeId(b.parentId), b.name));
  });

  // Many folders at once: one name per line, indented lines become subfolders.
  app.post("/files/folders/batch", async (req) => {
    const b = z.object({ storageId: z.string(), parentId: z.string().default(ROOT), text: z.string().max(40_000) }).parse(req.body);
    const { ctx, p } = open(req, "UPLOAD", b.storageId);
    return ok(req, await createFolderTree(ctx, b.storageId, p, decodeId(b.parentId), b.text));
  });

  // New Markdown / plain-text document, and saving the text of one in the built-in editor.
  app.post("/files/new-document", async (req) => {
    const b = z.object({ storageId: z.string(), parentId: z.string().default(ROOT), kind: z.enum(["markdown", "text"]).default("markdown"), name: z.string().max(255).optional(), text: z.string().max(2 * 1024 * 1024).optional() }).parse(req.body);
    const { ctx, p } = open(req, "UPLOAD", b.storageId);
    return ok(req, await createDocument(ctx, b.storageId, p, decodeId(b.parentId), b.kind, b.name, b.text));
  });
  app.put("/files/:storageId/:fileId/text", { bodyLimit: 3 * 1024 * 1024 }, async (req) => {
    const { storageId, fileId } = req.params as any; const b = z.object({ text: z.string().max(2 * 1024 * 1024), expectVersion: z.string().max(300).nullish() }).parse(req.body);
    const { ctx, p } = open(req, "UPLOAD", storageId);
    return ok(req, await saveText(ctx, storageId, p, decodeId(fileId), b.text, b.expectVersion));
  });

  app.post("/files/rename", async (req) => {
    const b = z.object({ storageId: z.string(), fileId: z.string(), name: z.string() }).parse(req.body);
    const { ctx, p } = open(req, "RENAME", b.storageId);
    return ok(req, await renameFile(ctx, b.storageId, p, decodeId(b.fileId), b.name));
  });

  // Bulk rename: the rule is worked out on the server (the same way for preview and apply), so every client gets the same result.
  const renameRule = z.object({
    find: z.string().max(200).optional(), replace: z.string().max(200).optional(), regex: z.boolean().optional(), matchCase: z.boolean().optional(),
    casing: z.enum(["keep", "lower", "upper", "title"]).optional(), prefix: z.string().max(100).optional(), suffix: z.string().max(100).optional(),
    numbering: z.object({ start: z.number().int().min(0).max(1e9), step: z.number().int().min(1).max(1e6), pad: z.number().int().min(0).max(10), where: z.enum(["prefix", "suffix", "replace"]), sep: z.string().max(5).optional() }).optional(),
    extension: z.enum(["keep", "lower"]).optional(),
  });
  app.post("/files/rename-batch", async (req) => {
    const b = z.object({ storageId: z.string(), fileIds: z.array(z.string()).min(1).max(500), rule: renameRule, dryRun: z.boolean().optional() }).parse(req.body);
    const { ctx, p } = open(req, "RENAME", b.storageId);
    const ids = b.fileIds.map(decodeId);
    if (b.dryRun) return ok(req, { renamed: 0, items: await previewRenames(b.storageId, p, ids, b.rule) });
    return ok(req, await renameMany(ctx, b.storageId, p, ids, b.rule));
  });

  // Duplicate = copy next to the original, as ordinary transfer jobs (progress, retry, permissions). The copy gets a free name: "name (2).ext".
  app.post("/files/duplicate", async (req, reply) => {
    const ctx = requireAuth(req);
    const b = z.object({ storageId: z.string(), fileIds: z.array(z.string()).min(1).max(500) }).parse(req.body);
    const { p } = open(req, "COPY", b.storageId);
    const groups = new Map<string, string[]>();
    for (const id of b.fileIds) {
      const f = await p.stat(decodeId(id)).catch((e) => mapProviderError(e, b.storageId));
      const par = f.parentId ?? ROOT;
      (groups.get(par) ?? groups.set(par, []).get(par)!).push(id);
    }
    const jobs = [];
    for (const [par, ids] of groups) jobs.push(await createTransfer(ctx, { type: "COPY", source: { storageId: b.storageId, fileIds: ids }, destination: { storageId: b.storageId, folderId: encodeId(par) }, conflictPolicy: "RENAME" }));
    return reply.status(202).send(ok(req, jobs));
  });

  // Copy/move always run as transfer jobs so they are tracked, retryable and permission-checked in one place.
  for (const type of ["copy", "move"] as const) {
    app.post(`/files/${type}`, async (req, reply) => {
      const ctx = requireAuth(req);
      const b = z.object({ storageId: z.string(), fileIds: z.array(z.string()).min(1), destination: z.object({ storageId: z.string(), folderId: z.string().default(ROOT) }), conflictPolicy: conflictPolicy.optional(), idempotencyKey: z.string().optional() }).parse(req.body);
      const job = await createTransfer(ctx, { type: type.toUpperCase() as "COPY" | "MOVE", source: { storageId: b.storageId, fileIds: b.fileIds }, destination: b.destination, conflictPolicy: b.conflictPolicy, idempotencyKey: b.idempotencyKey });
      return reply.status(202).send(ok(req, job));
    });
  }

  app.delete("/files/:storageId/:fileId", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { ctx, p } = open(req, "DELETE", storageId);
    await deleteFile(ctx, storageId, p, decodeId(fileId));
    return ok(req, {});
  });

  app.post("/files/:storageId/:fileId/star", async (req) => {
    const { storageId, fileId } = req.params as any;
    const { ctx } = open(req, "READ", storageId);
    const { starred } = z.object({ starred: z.boolean() }).parse(req.body);
    setStar(ctx.userId, storageId, decodeId(fileId), starred);
    return ok(req, { starred });
  });

  /* ---- delivery ---- */
  const deliver = (inline: boolean) => async (req: any, reply: any) => {
    const { storageId, fileId } = req.params as any;
    const { ctx, p } = open(req, "DOWNLOAD", storageId);
    let f: RemoteFile;
    try { f = await p.stat(decodeId(fileId)); } catch (e) { mapProviderError(e, storageId); }
    // Count a download once, not for every range request a video player makes.
    if (!inline && (!req.headers.range || req.headers.range.startsWith("bytes=0-")))
      audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "file.download", resourceType: "file", resourceId: f.id, metadata: { storageId, name: f.name, size: f.size }, ip: ctx.ip });
    if (!f.isFolder && (!req.headers.range || req.headers.range.startsWith("bytes=0-"))) logActivity(ctx, storageId, f.id, inline ? "view" : "download", {});
    if (f.isFolder) return sendFolderZip(req, reply, p, storageId, f, zipFileName(f.name, (req.query as any)?.stamp));
    return sendFile(req, reply, p, storageId, f, inline);
  };
  const zipRoots = async (storageId: string, p: any, ids: string[]) => {
    const roots: RemoteFile[] = [];
    for (const id of ids) { try { roots.push(await p.stat(decodeId(id))); } catch (e) { mapProviderError(e, storageId); } }
    return roots;
  };
  // Several files/folders in one ZIP. Submitted as a form so the browser downloads it natively. `planned` is a ZIP that was worked out beforehand (a part of a split download).
  const zipOf = async (req: any, reply: any, storageId: string, ids: string[], planned?: { entries: ZipEntry[]; name: string }) => {
    const { ctx, p } = open(req, "DOWNLOAD", storageId);
    const roots = planned ? [] : await zipRoots(storageId, p, ids);
    audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "file.download", resourceType: "file", metadata: { storageId, items: ids.length, zip: true }, ip: ctx.ip });
    return sendZip(req, reply, p, roots, planned?.name ?? zipFileName(undefined, undefined), planned ? { entries: planned.entries } : {});
  };
  const zipBody = z.object({ storageId: z.string(), id: z.union([z.string(), z.array(z.string())]) });
  const idsOf = (b: { id: string | string[] }) => (Array.isArray(b.id) ? b.id : [b.id]).slice(0, 2000);
  app.post("/files/zip", async (req, reply) => {
    const b = zipBody.parse(req.body);
    return zipOf(req, reply, b.storageId, idsOf(b));
  });

  // What a download would be (how many files, how big), asked before choosing how to download. The walk is remembered for a few minutes so the download itself need not repeat it.
  const plans = new Map<string, { owner: string; storageId: string; key: string; plan: ZipPlan; at: number }>();
  const PART_SIZES = [500, 1024, 2048, 4096].map((m) => m * 1024 * 1024);
  const keyOf = (ids: string[]) => ids.join("\u0001");
  // "The client went away" is the response connection closing before it finished. (A request's own "close" also fires once its body has been read, which would cancel a POST at once.)
  const goneWith = (reply: any) => { const ac = new AbortController(); reply.raw.once("close", () => { if (!reply.raw.writableFinished) ac.abort(); }); return ac; };
  app.post("/files/download-plan", async (req, reply) => {
    const b = zipBody.parse(req.body); const { ctx, p } = open(req, "DOWNLOAD", b.storageId); const ids = idsOf(b);
    const ac = goneWith(reply);
    const plan = await planZip(p, await zipRoots(b.storageId, p, ids), { maxEntries: 200_000, deadlineMs: 30_000, signal: ac.signal });
    const now = Date.now(); for (const [k, v] of plans) if (now - v.at > 10 * 60_000) plans.delete(k);
    if (plans.size > 40) plans.clear();
    const planId = randomToken(12); plans.set(planId, { owner: ctx.userId, storageId: b.storageId, key: keyOf(ids), plan, at: now });
    const files = plan.entries.filter((e) => !e.isDir);
    return ok(req, {
      planId, files: plan.files, folders: plan.folders, bytes: plan.bytes, unknownSizes: plan.unknownSizes, truncated: plan.truncated, zipBytes: zipLength(plan.entries),
      parts: Object.fromEntries(PART_SIZES.map((s) => [String(s), splitEntries(plan.entries, s).length])),
      // For "download each file on its own": only offered for a modest number of files.
      fileList: plan.files <= 100 ? files.map((e) => ({ id: encodeId(e.id!), name: e.name.split("/").pop(), size: e.size })) : null,
    });
  });

  // The same ZIP as a plain GET, for clients that cannot submit a form (Android app). The POST hands out one ticket per part (one part unless the download is split).
  const ticketBody = zipBody.extend({
    label: z.string().max(200).optional(), stamp: z.string().regex(/^\d{8}-\d{6}$/).optional(), planId: z.string().max(60).optional(),
    partBytes: z.number().int().min(10 * 1024 * 1024).max(2 ** 40).optional(),
  });
  app.post("/files/zip-ticket", async (req, reply) => {
    const b = ticketBody.parse(req.body); const { ctx, p } = open(req, "DOWNLOAD", b.storageId); const ids = idsOf(b);
    const known = b.planId ? plans.get(b.planId) : undefined;
    let plan = known && known.owner === ctx.userId && known.storageId === b.storageId && known.key === keyOf(ids) && !known.plan.truncated ? known.plan : undefined;
    if (!plan) plan = await planZip(p, await zipRoots(b.storageId, p, ids), { signal: goneWith(reply).signal });
    const parts = b.partBytes ? splitEntries(plan.entries, b.partBytes) : [plan.entries];
    const out = parts.map((entries, i) => {
      const name = zipFileName(b.label, b.stamp, { i: i + 1, n: parts.length });
      const ticket = issueTicket(ctx.userId, ids, b.storageId, { entries, name }, 15 * 60_000);
      return { path: `/api/v1/files/zip/${ticket}`, name, bytes: zipLength(entries), files: entries.filter((e) => !e.isDir).length };
    });
    return ok(req, { path: out[0]!.path, name: out[0]!.name, parts: out });
  });
  app.get("/files/zip/:ticket", async (req, reply) => {
    const ctx = requireAuth(req); const t = readTicket((req.params as any).ticket, ctx.userId); if (!t?.storageId) throw notFound("Tautan unduhan sudah kedaluwarsa. Coba unduh lagi.");
    return zipOf(req, reply, t.storageId, t.ids, t.data as { entries: ZipEntry[]; name: string } | undefined);
  });
  // A video the browser cannot play (an iPhone's HEVC .MOV in Chrome on Linux: sound but a black picture): make a compatible copy once, then serve that.
  const videoOf = async (req: any, storageId: string, fileId: string) => {
    const { p } = open(req, "DOWNLOAD", storageId); const f = await metaOf(storageId, p, decodeId(fileId));
    if (f.isFolder || !(/^video\//.test(f.mimeType ?? "") || /\.(mov|mp4|m4v|mkv|avi|wmv|flv|webm|3gp|mts|m2ts)$/i.test(f.name))) throw badRequest("Ini bukan file video.");
    return { p, f };
  };
  app.get("/files/:storageId/:fileId/compat-video", async (req) => {
    const { storageId, fileId } = req.params as any; const { f } = await videoOf(req, storageId, fileId);
    return ok(req, (await compatState(storageId, f)) ?? { status: "none", progress: 0 });
  });
  app.post("/files/:storageId/:fileId/compat-video", async (req) => {
    const { storageId, fileId } = req.params as any; const { p, f } = await videoOf(req, storageId, fileId);
    return ok(req, await startCompat(storageId, p, f));
  });
  app.get("/files/:storageId/:fileId/compat.mp4", async (req, reply) => {
    const { storageId, fileId } = req.params as any; const { f } = await videoOf(req, storageId, fileId);
    if ((await compatState(storageId, f))?.status !== "ready") throw notFound("Versi video yang kompatibel belum siap.");
    return sendLocalFile(req, reply, compatPath(compatKey(storageId, f)), "video/mp4", `${f.name.replace(/\.[^.]+$/, "")}.mp4`);
  });
  app.get("/files/:storageId/:fileId/download", deliver(false));
  app.get("/files/:storageId/:fileId/preview", deliver(true));

  app.get("/files/:storageId/:fileId/thumbnail", async (req, reply) => {
    const { storageId, fileId } = req.params as any;
    const q = z.object({ s: z.coerce.number().int().min(32).max(2048).default(256), v: z.string().optional() }).parse(req.query);
    const { p } = open(req, "READ", storageId);
    return sendThumbnail(req, reply, storageId, p, decodeId(fileId), q.s, q.v);
  });

  /* ---- resumable uploads ---- */
  app.post("/uploads", async (req, reply) => {
    const b = z.object({ storageId: z.string(), parentId: z.string().default(ROOT), name: z.string(), size: z.number().int().min(0), mimeType: z.string().nullish(), conflictPolicy: conflictPolicy.optional(), lastModified: z.number().optional() }).parse(req.body);
    const { ctx, p } = open(req, "UPLOAD", b.storageId);
    if (!p.capabilities.uploadFile) throw badRequest("Penyimpanan ini tidak mendukung unggah.");
    return reply.status(201).send(ok(req, await createUpload(ctx, b)));
  });
  app.get("/uploads/:id", async (req) => ok(req, getUpload(requireAuth(req), (req.params as any).id)));
  app.patch("/uploads/:id", async (req, reply) => {
    const ctx = requireAuth(req);
    const offset = Number(req.headers["upload-offset"]);
    if (!Number.isSafeInteger(offset) || offset < 0) throw badRequest("Header Upload-Offset wajib diisi.");
    const dto = await receiveChunk(ctx, (req.params as any).id, offset, req.raw);
    return reply.send(ok(req, dto));
  });
  app.post("/uploads/:id/retry", async (req) => ok(req, retryUpload(requireAuth(req), (req.params as any).id)));
  app.delete("/uploads/:id", async (req) => { cancelUpload(requireAuth(req), (req.params as any).id); return ok(req, {}); });

  /* ---- search / recent / starred ---- */
  // Photos and videos across storages (the "Media" gallery).
  app.get("/media/folders", async (req) => { const ctx = requireAuth(req); return ok(req, { items: listMediaFolders(ctx, z.object({ storageId: z.string().optional() }).parse(req.query).storageId) }); });
  app.get("/media/highlights", async (req) => {
    const ctx = requireAuth(req); const q = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), tz: z.coerce.number().int().min(-840).max(840).default(0), storageId: z.string().optional() }).parse(req.query);
    return ok(req, listMediaHighlights(ctx, q.date, q.tz, q.storageId));
  });
  app.get("/media", async (req) => {
    const ctx = requireAuth(req);
    const q = z.object({ kind: z.enum(["all", "image", "video"]).optional(), storageId: z.string().optional(), cursor: z.string().max(600).optional(), limit: z.coerce.number().int().optional(), sort: z.enum(["date", "name", "size"]).optional(), dir: z.enum(["asc", "desc"]).optional(), folderId: z.string().max(2000).optional(), albumId: z.string().max(60).optional(), after: z.string().max(40).optional(), before: z.string().max(40).optional() }).parse(req.query);
    if (q.albumId) albumFor(ctx, req.sessionToken, q.albumId); // owner only; a private album only while unlocked
    return ok(req, listMedia(ctx, { ...q, folderId: q.folderId ? decodeId(q.folderId) : undefined }));
  });
  app.get("/media/timeline", async (req) => {
    const ctx = requireAuth(req);
    const q = z.object({ kind: z.enum(["all", "image", "video"]).optional(), storageId: z.string().optional(), folderId: z.string().max(2000).optional(), albumId: z.string().max(60).optional(), after: z.string().max(40).optional(), before: z.string().max(40).optional() }).parse(req.query);
    if (q.albumId) albumFor(ctx, req.sessionToken, q.albumId);
    return ok(req, mediaTimeline(ctx, { ...q, folderId: q.folderId ? decodeId(q.folderId) : undefined }));
  });
  app.get("/uploads/history", async (req) => ok(req, uploadHistory(requireAuth(req), z.object({ page: z.coerce.number().int().optional(), limit: z.coerce.number().int().optional() }).parse(req.query))));
  app.get("/search", async (req) => {
    const ctx = requireAuth(req);
    const q = z.object({
      q: z.string().optional(), storageId: z.string().optional(), type: z.string().optional(), ext: z.string().optional(),
      minSize: z.coerce.number().optional(), maxSize: z.coerce.number().optional(), modifiedAfter: z.string().optional(), modifiedBefore: z.string().optional(),
      page: z.coerce.number().int().optional(), limit: z.coerce.number().int().optional(), sort: z.string().optional(),
      starred: z.enum(["true", "false"]).optional(), recent: z.enum(["true", "false"]).optional(), tag: z.string().max(40).optional(), within: z.string().max(2000).optional(),
    }).parse(req.query);
    return ok(req, searchIndex(ctx, { ...q, within: q.within ? decodeId(q.within) : undefined, starred: q.starred === "true", recent: q.recent === "true" }));
  });
}
