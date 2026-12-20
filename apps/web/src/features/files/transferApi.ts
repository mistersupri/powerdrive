import type { ConflictPolicy, TransferJobDto } from "@superdrive/shared";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { startDownload } from "@/lib/download";

export interface Destination { storageId: string; folderId: string; folderName: string }

export async function startTransfer(type: "COPY" | "MOVE", storageId: string, ids: string[], dest: Destination, policy: ConflictPolicy = "RENAME") {
  const job = await api<TransferJobDto>("/transfers", { body: { type, source: { storageId, fileIds: ids }, destination: { storageId: dest.storageId, folderId: dest.folderId }, conflictPolicy: policy, idempotencyKey: crypto.randomUUID() } });
  toast(`${type === "COPY" ? "Menyalin" : "Memindahkan"} ${ids.length} item ke ${dest.folderName}`, { description: "Kemajuan tampil di panel kanan bawah." });
  return job;
}

export interface DownloadRequest { storageId: string; ids: string[]; /** the name the ZIP gets: the folder being downloaded, or the folder the person is in */ label: string }
let host: ((r: DownloadRequest) => void) | null = null;
/** The download dialog registers itself here (it lives in the app shell), so any button can ask for it. */
export const registerDownloadHost = (fn: (r: DownloadRequest) => void) => { host = fn; return () => { if (host === fn) host = null; }; };
/** "20261220-143205" on the person's own clock, for the name of a download. */
export const stampNow = (d = new Date()) => { const z = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

/** One file goes straight to the browser. A folder or several items first ask how: one ZIP, a ZIP in parts, or file by file. */
export function downloadItems(storageId: string, entries: { id: string; name: string; isFolder: boolean }[], currentFolder: string) {
  if (!entries.length) return;
  const only = entries.length === 1 ? entries[0]! : null;
  if (only && !only.isFolder) return startDownload(`/api/v1/files/${storageId}/${only.id}/download`, only.name);
  const req: DownloadRequest = { storageId, ids: entries.map((e) => e.id), label: only ? only.name : currentFolder };
  if (host) return host(req);
  startDownload({ action: "/api/v1/files/zip", fields: [["storageId", storageId], ...req.ids.map((id) => ["id", id] as [string, string])] }, `${req.ids.length} item (ZIP)`);
}

/** Kept for callers that have no entries at hand: one id downloads directly, several go as one ZIP. */
export function triggerDownload(storageId: string, ids: string[], label?: string) {
  const name = label ?? (ids.length === 1 ? "file" : `${ids.length} item (ZIP)`);
  if (ids.length === 1) return startDownload(`/api/v1/files/${storageId}/${ids[0]}/download`, name);
  startDownload({ action: "/api/v1/files/zip", fields: [["storageId", storageId], ...ids.map((id) => ["id", id] as [string, string])] }, name);
}
