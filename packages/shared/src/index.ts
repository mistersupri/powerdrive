// Types shared by the API and the web app. No runtime dependencies.

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
export type ProviderType =
  | "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "LOCAL" | "S3"
  | "SFTP" | "WEBDAV" | "SMB" | "TELEGRAM";
export type ConnectionStatus =
  | "CONNECTED" | "DISCONNECTED" | "TOKEN_EXPIRED" | "REAUTH_REQUIRED" | "ERROR" | "DISABLED";
export type TransferType = "COPY" | "MOVE";
export type TransferStatus =
  | "QUEUED" | "VALIDATING" | "RUNNING" | "PAUSED" | "RETRYING" | "VERIFYING"
  | "COMPLETED" | "COPY_COMPLETED_SOURCE_RETAINED" | "FAILED" | "CANCELLED";
export type ConflictPolicy = "SKIP" | "OVERWRITE" | "RENAME" | "FAIL";
export type Permission =
  | "READ" | "UPLOAD" | "DOWNLOAD" | "COPY" | "MOVE" | "DELETE" | "RENAME" | "SHARE" | "MOUNT" | "MANAGE_STORAGE";

export const ALL_PERMISSIONS: Permission[] = [
  "READ", "UPLOAD", "DOWNLOAD", "COPY", "MOVE", "DELETE", "RENAME", "SHARE", "MOUNT", "MANAGE_STORAGE",
];

export const ACTIVE_TRANSFER_STATUSES: TransferStatus[] = [
  "QUEUED", "VALIDATING", "RUNNING", "RETRYING", "VERIFYING", "PAUSED",
];

export interface StorageCapabilities {
  listFiles: boolean;
  readFile: boolean;
  rangeRead: boolean;
  uploadFile: boolean;
  resumableUpload: boolean;
  multipartUpload: boolean;
  nativeCopy: boolean;
  nativeMove: boolean;
  deleteFile: boolean;
  createFolder: boolean;
  nativeThumbnails: boolean;
  checksums: boolean;
  webhooks: boolean;
  versioning: boolean;
  sharedLinks: boolean;
}

export interface User { id: string; email: string; name: string; isSuperAdmin: boolean }
export interface WorkspaceSummary { id: string; name: string; slug: string; role: WorkspaceRole }

export interface FileEntry {
  id: string;
  storageId: string;
  parentId: string | null;
  name: string;
  isFolder: boolean;
  mimeType: string | null;
  size: number | null;
  modifiedAt: string | null;
  createdAt: string | null;
  checksum: string | null;
  hasThumbnail: boolean;
  /** Someone else changed something inside this folder since you last opened it. */
  changed?: boolean;
  starred?: boolean;
  /** The colour this person gave a folder (see FOLDER_COLORS); absent means the default blue. */
  color?: string;
  /** Where the item lives (search results): "/Laporan/2026". */
  path?: string;
  /** Changes whenever the file content changes. Used as a cache key for thumbnails. */
  version: string | null;
}

/** Folder colours a person can pick. Blue is the default and is never stored. */
export const FOLDER_COLORS = ["blue", "red", "orange", "yellow", "green", "teal", "purple", "pink", "gray"] as const;
export type FolderColor = (typeof FOLDER_COLORS)[number];

export interface FileListing {
  items: FileEntry[];
  nextPageToken: string | null;
  folder: { id: string; name: string; parentId: string | null; path: { id: string; name: string }[] };
}

export interface StorageConnectionDto {
  id: string;
  workspaceId: string;
  provider: ProviderType;
  name: string;
  accountEmail: string | null;
  status: ConnectionStatus;
  lastError: string | null;
  lastConnectedAt: string | null;
  capabilities: StorageCapabilities;
  quota: { used: number | null; total: number | null } | null;
  mount: { id: string; virtualPath: string; enabled: boolean } | null;
  rootFolderId: string;
  permissions: Permission[];
  /** Extra detail worth showing, e.g. the pinned SSH host key fingerprint. */
  info?: string | null;
  /** The built-in "Semua file" storage (the uploads volume). */
  isDefault?: boolean;
  /** State of the background index that powers global search. */
  index?: { status: "IDLE" | "RUNNING" | "DONE" | "PARTIAL" | "FAILED"; filesIndexed: number; foldersScanned: number; startedAt: string | null; finishedAt: string | null; count: number; error: string | null };
}

/** Where something lives: the folder it is in (null at the top of the storage) and that folder's readable path. */
export interface PlaceDto { storageId: string; folderId: string | null; path: string }

export interface TransferJobDto {
  id: string;
  type: TransferType;
  status: TransferStatus;
  conflictPolicy: ConflictPolicy;
  sourceStorageId: string;
  destinationStorageId: string;
  sourceStorageName: string;
  destinationStorageName: string;
  title: string;
  totalFiles: number;
  completedFiles: number;
  failedFiles: number;
  skippedFiles: number;
  totalBytes: number | null;
  transferredBytes: number;
  errorMessage: string | null;
  retryCount: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  userId: string;
  /** The folder the first item came from, and the folder it was sent to (when the index knows them). */
  sourcePlace?: PlaceDto;
  destinationPlace?: PlaceDto;
}

export interface TransferItemDto {
  id: string;
  fileName: string;
  relativePath: string | null;
  fileSize: number | null;
  transferredBytes: number;
  status: TransferStatus | "SKIPPED";
  errorMessage: string | null;
  retryCount: number;
}

export interface TrashItemDto {
  id: string; storageId: string; storageName: string; name: string; isFolder: boolean; size: number | null;
  originalPath: string; trashedAt: string; trashedBy: string | null; expiresAt: string;
}

/** What a visitor of a share may do: look, look and add files (no rename, delete or move), or change things inside the folder. */
export type ShareRole = "VIEWER" | "UPLOADER" | "EDITOR";

export interface ShareLinkDto {
  /** The folder the shared item lives in (the first item of a bundle). */ place?: PlaceDto;
  id: string; /** Free text for the owner: who this link was made for. Never shown to visitors. */ title: string | null;
  /** "bundle" = several items under one link. */ kind: "single" | "bundle"; itemCount: number; items: { name: string; isFolder: boolean }[];
  /** Set when shared directly with a workspace member instead of by link. */ recipient: { id: string; name: string; email: string } | null; storageId: string; storageName: string; fileId: string; name: string; isFolder: boolean; role: ShareRole;
  url: string; hasPassword: boolean; expiresAt: string | null; maxUploadBytes: number | null; uploadedBytes: number;
  accessCount: number; lastAccessAt: string | null; createdAt: string; createdByName: string | null; revokedAt: string | null; expired: boolean;
}

export interface PublicShareDto {
  name: string; isFolder: boolean; isBundle?: boolean; itemCount?: number; role: ShareRole; requiresPassword: boolean; unlocked: boolean; expiresAt: string | null;
  maxUploadBytes: number | null; uploadedBytes: number;
}

export interface UploadHistoryDto {
  id: string; storageId: string; storageName: string; fileId: string | null; name: string; size: number; status: "DONE" | "FAILED" | "SKIPPED"; errorMessage: string | null; createdAt: string;
  place?: PlaceDto;
}

export interface FolderStats { files: number; folders: number; bytes: number; truncated: boolean }

export interface Paged<T> { items: T[]; total: number }

export interface UploadDto {
  id: string;
  name: string;
  size: number;
  offset: number;
  status: "RECEIVING" | "FINALIZING" | "DONE" | "FAILED";
  errorMessage: string | null;
  chunkSize: number;
  /** Bytes already pushed from the server to the destination provider (finalizing stage). */
  pushed?: number;
  skipped?: boolean;
  file?: FileEntry;
}

export interface NotificationDto {
  id: string; type: string; title: string; message: string; readAt: string | null; createdAt: string;
}

export interface AuditLogDto {
  id: string; action: string; resourceType: string; resourceId: string | null;
  userName: string | null; metadata: Record<string, unknown> | null; ipAddress: string | null; createdAt: string;
}

export interface MemberDto { userId: string; name: string; email: string; role: WorkspaceRole; createdAt: string }

export interface DashboardDto {
  storages: number;
  providers: number;
  knownCapacity: number;
  knownUsage: number;
  transfers: { active: number; completed: number; failed: number };
  recentActivity: AuditLogDto[];
  storageList: StorageConnectionDto[];
}

export interface ApiOk<T> { success: true; data: T; meta?: { requestId: string } }
export interface ApiErr { success: false; error: { code: string; message: string } }

export const PROVIDER_LABEL: Record<ProviderType, string> = {
  GOOGLE_DRIVE: "Google Drive", ONEDRIVE: "OneDrive", DROPBOX: "Dropbox", LOCAL: "Folder server",
  S3: "Penyimpanan S3", SFTP: "SFTP", WEBDAV: "WebDAV", SMB: "SMB / NAS", TELEGRAM: "Telegram",
};

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB", "PB"];
  let i = -1; let v = n;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

/* ---------- automations ---------- */
export type AutomationFileKind = "image" | "video" | "audio" | "pdf" | "document" | "archive";
export type AutomationTrigger =
  | { type: "file.created" }
  | { type: "schedule"; every: "minutes" | "hourly" | "daily" | "weekly"; /** for "minutes" */ n?: number; /** HH:MM in UTC (daily, weekly) */ at?: string; /** 0 = Sunday (weekly) */ weekday?: number }
  | { type: "event"; event: "transfer.failed" | "transfer.completed" | "share.opened" | "upload.failed" };
export interface AutomationConditions { name?: string; ext?: string[]; kinds?: AutomationFileKind[]; minSize?: number; maxSize?: number; olderThanDays?: number }
export type AutomationAction =
  | { type: "move"; storageId: string; folderId: string; /** how the folder is shown in lists, e.g. "Semua file · /Dokumen" */ label?: string }
  | { type: "copy"; storageId: string; folderId: string; label?: string; /** keep the destination equal to this folder: copy what is missing, skip what is there (scheduled only) */ mirror?: boolean }
  | { type: "tag"; tag: string } | { type: "star" } | { type: "trash" }
  | { type: "notify"; message?: string } | { type: "webhook"; url: string; secret?: string };
export interface AutomationDto {
  id: string; name: string; enabled: boolean; createdBy: string; createdByName: string; storageId: string | null; storageName: string | null; folderId: string | null; folderPath: string | null; recursive: boolean;
  trigger: AutomationTrigger; conditions: AutomationConditions; actions: AutomationAction[];
  nextRunAt: string | null; lastRunAt: string | null; lastStatus: string | null; lastMessage: string | null; failures: number; canEdit: boolean;
}
export interface AutomationRunDto { id: string; startedAt: string; finishedAt: string | null; status: "RUNNING" | "OK" | "PARTIAL" | "FAILED" | "DENIED" | "SKIPPED"; trigger: "event" | "schedule" | "manual"; matched: number; acted: number; message: string | null; dryRun: boolean }

/* ---------- bulk rename ---------- */
export interface RenameRule {
  /** Text (or a regular expression, when `regex`) to look for in the name without its extension. */
  find?: string; replace?: string; regex?: boolean; matchCase?: boolean;
  casing?: "keep" | "lower" | "upper" | "title";
  prefix?: string; suffix?: string;
  /** Numbers items in the order given. "replace" uses the number as the whole name. */
  numbering?: { start: number; step: number; pad: number; where: "prefix" | "suffix" | "replace"; sep?: string };
  /** Extensions are kept; "lower" writes them in lower case. */
  extension?: "keep" | "lower";
}
export interface RenamePreviewItem { fileId: string; from: string; to: string; status: "ok" | "same" | "error"; error?: string }

export function splitExt(name: string, isFolder: boolean): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (isFolder || dot <= 0 || dot === name.length - 1) return { base: name, ext: "" };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

function titleCase(s: string) { return s.toLowerCase().replace(/(^|[\s_\-.([])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()); }

/** Applies a rename rule to names, in order. Pure, so the browser can preview it and the server can apply it. Throws an Error with a readable message for an invalid pattern. */
export function applyRenameRule(items: { name: string; isFolder: boolean }[], rule: RenameRule): string[] {
  let re: RegExp | null = null;
  if (rule.find) {
    try { re = new RegExp(rule.regex ? rule.find : rule.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), rule.matchCase ? "g" : "gi"); }
    catch { throw new Error("Pola pencarian tidak valid."); }
  }
  const num = rule.numbering;
  return items.map((it, i) => {
    const { base, ext } = splitExt(it.name, it.isFolder);
    let b = base;
    if (re) { re.lastIndex = 0; b = b.replace(re, rule.replace ?? ""); }
    if (rule.casing === "lower") b = b.toLowerCase(); else if (rule.casing === "upper") b = b.toUpperCase(); else if (rule.casing === "title") b = titleCase(b);
    if (num) {
      const n = String(Math.max(0, Math.floor(num.start + i * num.step))).padStart(Math.max(0, Math.min(num.pad, 10)), "0");
      const sep = num.sep ?? " ";
      b = num.where === "replace" ? n : num.where === "prefix" ? `${n}${sep}${b}` : `${b}${sep}${n}`;
    }
    b = `${rule.prefix ?? ""}${b}${rule.suffix ?? ""}`;
    return b + (rule.extension === "lower" ? ext.toLowerCase() : ext);
  });
}

/* ---------- folders from a list ---------- */
export interface FolderNode { name: string; children: FolderNode[] }
export const FOLDER_LIST_MAX = 200;
export const FOLDER_LIST_DEPTH = 8;

/**
 * Reads a list of folder names, one per line. A line indented deeper than the one above it becomes a subfolder of it (tabs or spaces).
 * A leading "-", "*" or "•" is ignored, so a pasted bullet list works. Pure, so the browser can preview the tree and the server can build it.
 */
export function parseFolderList(text: string): { nodes: FolderNode[]; count: number; errors: string[] } {
  const roots: FolderNode[] = []; const errors: string[] = []; let count = 0;
  const stack: { indent: number; node: FolderNode }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const lead = /^[ \t]*/.exec(raw)![0].replace(/\t/g, "    ").length;
    const name = raw.trim().replace(/^[-*•]\s+/, "").trim();
    const line = `Baris ${i + 1}`;
    if (!name || name.length > 255 || /[\\/\0]/.test(name) || name === "." || name === "..") { errors.push(`${line}: nama tidak valid (hindari / dan \\).`); return; }
    while (stack.length && stack[stack.length - 1]!.indent >= lead) stack.pop();
    if (stack.length >= FOLDER_LIST_DEPTH) { errors.push(`${line}: terlalu dalam (maksimal ${FOLDER_LIST_DEPTH} tingkat).`); return; }
    const node: FolderNode = { name, children: [] };
    (stack.length ? stack[stack.length - 1]!.node.children : roots).push(node);
    stack.push({ indent: lead, node }); count++;
  });
  if (count > FOLDER_LIST_MAX) errors.push(`Terlalu banyak folder (maksimal ${FOLDER_LIST_MAX} sekali buat).`);
  return { nodes: roots, count, errors };
}
export * from "./markdown.ts";
export * from "./theme.ts";
