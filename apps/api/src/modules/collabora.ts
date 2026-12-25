import { Readable } from "node:stream";
import { config } from "../config.ts";
import { badRequest, notFound, unauthorized } from "../lib/errors.ts";
import { randomToken } from "../lib/crypto.ts";
import { decodeId, encodeId, type RemoteFile } from "../providers/types.ts";
import { appConfig, appEnabled } from "./plugins.ts";
import { type AuthCtx, can, requireStorage } from "./permissions.ts";
import { replaceContent } from "./documents.ts";
import { providerFor } from "./storages.ts";
import { logActivity } from "./activity.ts";

/**
 * Collabora Online through WOPI. SuperDrive is the WOPI host: it hands the person's browser a short-lived token and the address of Collabora's editor; Collabora's
 * server then calls back here (CheckFileInfo, GetFile, PutFile, locks) with that token. Each call re-checks what the person may do, and a save never destroys the
 * previous version (it goes to the trash).
 */
export const OFFICE_EXT = new Set(["docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "csv", "pptx", "ppt", "odp"]);
const TOKEN_TTL = 10 * 3600_000;

interface Session { ctx: AuthCtx; storageId: string; fileId: string; canWrite: boolean; expires: number }
const sessions = new Map<string, Session>();
const locks = new Map<string, { lock: string; expires: number }>();

export const fileKey = (storageId: string, fileId: string) => `${storageId}.${encodeId(fileId)}`;
function parseKey(k: string) { const i = k.indexOf("."); if (i < 1) throw notFound(); try { return { storageId: k.slice(0, i), fileId: decodeId(k.slice(i + 1)) }; } catch { throw notFound(); } }

export function collaboraUrl(ws: string): string | null { const u = appConfig(ws, "collabora").url; return u && appEnabled(ws, "collabora") ? u : null; }
export const normalizeUrl = (v: string) => {
  let u: URL; try { u = new URL(v.trim()); } catch { throw badRequest("Alamat server Collabora tidak valid."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw badRequest("Alamat harus diawali https:// (atau http:// untuk uji lokal).");
  if (u.username || u.password || u.search || u.hash) throw badRequest("Alamat tidak boleh memuat kata sandi, query, atau fragmen.");
  return u.origin + u.pathname.replace(/\/$/, "");
};

/** What the browser needs to open the editor for one file. */
export async function startSession(ctx: AuthCtx, storageId: string, rawFileId: string) {
  const base = collaboraUrl(ctx.workspaceId); if (!base) throw badRequest("Collabora Online belum diaktifkan atau alamat servernya belum diisi (Aplikasi → Collabora Online).");
  const row = requireStorage(ctx, storageId, "READ"); const p = providerFor(row);
  const f: RemoteFile = await p.stat(rawFileId); if (f.isFolder) throw badRequest("Pilih sebuah file.");
  const ext = f.name.split(".").pop()?.toLowerCase() ?? ""; if (!OFFICE_EXT.has(ext)) throw badRequest("Jenis file ini tidak didukung Collabora.");
  const canWrite = can(ctx, storageId, "UPLOAD");
  const now = Date.now(); for (const [k, v] of sessions) if (v.expires < now) sessions.delete(k); for (const [k, v] of locks) if (v.expires < now) locks.delete(k);
  if (sessions.size > 5000) sessions.clear();
  const token = randomToken(32); const expires = now + TOKEN_TTL;
  sessions.set(token, { ctx: { ...ctx }, storageId, fileId: rawFileId, canWrite, expires });
  logActivity(ctx, storageId, rawFileId, "view", { via: "collabora" });
  const wopiSrc = `${config.appUrl}/api/v1/wopi/files/${fileKey(storageId, rawFileId)}`;
  return { src: `${base}/browser/dist/cool.html?WOPISrc=${encodeURIComponent(wopiSrc)}&lang=id`, token, expires, name: f.name, canWrite };
}

/** Resolves a WOPI call: the token must be live and bound to exactly this file, and the workspace must still have the app on. */
export function authorize(key: string, token: string | undefined) {
  const s = token ? sessions.get(token) : undefined; const { storageId, fileId } = parseKey(key);
  if (!s || s.expires < Date.now() || s.storageId !== storageId || s.fileId !== fileId) throw unauthorized("Token tidak valid.");
  if (!collaboraUrl(s.ctx.workspaceId)) throw unauthorized("Collabora dimatikan.");
  const canWrite = s.canWrite && can(s.ctx, storageId, "UPLOAD"); // re-checked: access may have been revoked since
  if (!can(s.ctx, storageId, "READ")) throw unauthorized("Akses dicabut.");
  return { s, storageId, fileId, canWrite, p: providerFor(requireStorage(s.ctx, storageId, "READ")) };
}

export async function checkFileInfo(key: string, token?: string) {
  const a = authorize(key, token); const f = await a.p.stat(a.fileId);
  return {
    BaseFileName: f.name, OwnerId: a.s.ctx.workspaceId, Size: f.size ?? 0, UserId: a.s.ctx.userId, UserFriendlyName: a.s.ctx.userName, Version: f.version ?? f.modifiedAt ?? "1",
    LastModifiedTime: f.modifiedAt ?? undefined, UserCanWrite: a.canWrite, ReadOnly: !a.canWrite, UserCanNotWriteRelative: true, SupportsUpdate: true, SupportsLocks: true, SupportsGetLock: true,
    PostMessageOrigin: config.appUrl, DisablePrint: false, EnableOwnerTermination: false,
  };
}
export async function getContents(key: string, token?: string) {
  const a = authorize(key, token); const r = await a.p.read(a.fileId); return { stream: r.stream, size: r.size, mime: r.mimeType };
}
/** Collabora's save. When a lock is held, the caller must present it; the previous file is kept in the trash. */
export async function putContents(key: string, token: string | undefined, lock: string | undefined, body: Readable, size: number | null) {
  const a = authorize(key, token); if (!a.canWrite) throw unauthorized("Hanya baca.");
  const held = currentLock(key); if (held && lock !== held) return { conflict: held } as const;
  const old = await a.p.stat(a.fileId); const f = await replaceContent(a.s.ctx, a.storageId, a.p, old, body, size);
  // The file keeps its name but may have a new id (some providers); follow it so later calls in this editing session still resolve.
  if (f.id !== a.fileId) a.s.fileId = f.id;
  return { version: f.version ?? f.modifiedAt ?? String(Date.now()) } as const;
}

const currentLock = (key: string) => { const l = locks.get(key); if (!l) return null; if (l.expires < Date.now()) { locks.delete(key); return null; } return l.lock; };
/** LOCK, UNLOCK, REFRESH_LOCK, GET_LOCK, UNLOCK_AND_RELOCK. Returns the status to send and the lock to report. */
export function lockOp(key: string, token: string | undefined, op: string, lock: string | undefined, oldLock: string | undefined): { status: number; lock?: string } {
  const a = authorize(key, token); if (!a.canWrite && op !== "GET_LOCK") return { status: 401 };
  const held = currentLock(key); const set = (l: string) => locks.set(key, { lock: l, expires: Date.now() + 30 * 60_000 });
  switch (op) {
    case "GET_LOCK": return { status: 200, lock: held ?? "" };
    case "LOCK": if (held && held !== lock) return { status: 409, lock: held }; set(lock ?? ""); return { status: 200 };
    case "REFRESH_LOCK": if (held !== lock) return { status: 409, lock: held ?? "" }; set(lock ?? ""); return { status: 200 };
    case "UNLOCK": if (held !== lock) return { status: 409, lock: held ?? "" }; locks.delete(key); return { status: 200 };
    case "UNLOCK_AND_RELOCK": if (held !== oldLock) return { status: 409, lock: held ?? "" }; set(lock ?? ""); return { status: 200 };
    default: return { status: 501 };
  }
}
