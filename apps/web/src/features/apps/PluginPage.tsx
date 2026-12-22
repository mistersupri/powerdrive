import type { FileEntry } from "@superdrive/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useParams, useSearchParams } from "react-router";
import { api } from "@/lib/api";
import { useWorkspace } from "@/features/auth/useAuth";
import { useFileUrls } from "@/features/files/urls";
import { PageHeader } from "@/features/layout/Shell";
import { EmptyState, Skeleton } from "@/ui/misc";
import { useApps } from "./appsApi";

/** Which permission each bridge call needs. Anything not listed here does not exist for a plugin. */
const NEEDS: Record<string, string | null> = {
  context: null, "files.search": "files.read", "files.list": "files.read", "files.read": "files.read", "storages.list": "files.read", "files.create": "files.write", "files.save": "files.write",
};
const MAX_TEXT = 2 * 1024 * 1024;
const q = (o: Record<string, string | number | undefined>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");

/**
 * Runs a plugin's page in a sandboxed frame: no access to this site's cookies, storage or DOM. The page can only send messages here; each one is checked against the
 * permissions in its manifest and then carried out as the signed-in person, so what they may open or change is still decided by the server.
 */
export default function PluginPage() {
  const { key } = useParams(); const [sp] = useSearchParams(); const apps = useApps(); const { workspace, user } = useWorkspace(); const urls = useFileUrls(); const qc = useQueryClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const app = apps.data?.apps.find((a) => a.id === `plugin:${key}`);
  const granted = useMemo(() => new Set(app?.permissions ?? []), [app]);
  const file = sp.get("f") ? { id: sp.get("f")!, storageId: sp.get("s") ?? "", name: sp.get("n") ?? "" } : undefined;

  useEffect(() => {
    if (!app?.enabled) return;
    const on = async (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return; const m = e.data; if (!m || m.sd !== 1 || typeof m.id !== "number" || typeof m.method !== "string") return;
      const reply = (r: { result?: unknown; error?: string }) => frame.current?.contentWindow?.postMessage({ sd: 1, id: m.id, ...r }, "*");
      if (!(m.method in NEEDS)) return reply({ error: `Metode tidak dikenal: ${String(m.method).slice(0, 40)}` });
      const need = NEEDS[m.method]; if (need && !granted.has(need)) return reply({ error: `Plugin ini tidak punya izin ${need}.` });
      const p = (m.params ?? {}) as Record<string, any>;
      try {
        switch (m.method) {
          case "context": return reply({ result: { workspace: { id: workspace?.id, name: workspace?.name }, user: granted.has("user.read") ? { name: user?.name } : undefined, file, permissions: [...granted] } });
          case "storages.list": return reply({ result: await api("/storages") });
          case "files.search": return reply({ result: await api(`/search?${q({ q: String(p.q ?? "").slice(0, 200), ext: String(p.ext ?? "").slice(0, 100), storageId: p.storageId, sort: p.sort, limit: Math.min(Number(p.limit) || 50, 200) })}`) });
          case "files.list": return reply({ result: await api(`/files?${q({ storageId: String(p.storageId ?? ""), folderId: String(p.folderId ?? "root"), limit: Math.min(Number(p.limit) || 200, 1000) })}`) });
          case "files.read": {
            const res = await fetch(urls.preview({ id: String(p.fileId), storageId: String(p.storageId) } as FileEntry), { credentials: "same-origin" });
            if (!res.ok) throw new Error("File tidak dapat dibaca."); const b = await res.blob(); if (b.size > MAX_TEXT) throw new Error("File terlalu besar (maksimal 2 MB)."); return reply({ result: await b.text() });
          }
          case "files.create": { const r = await api("/files/new-document", { body: { storageId: String(p.storageId), parentId: String(p.parentId ?? "root"), kind: p.kind === "text" ? "text" : "markdown", name: p.name ? String(p.name) : undefined, text: typeof p.text === "string" ? p.text : undefined } }); void qc.invalidateQueries(); return reply({ result: r }); }
          case "files.save": { const r = await api(`/files/${encodeURIComponent(String(p.storageId))}/${encodeURIComponent(String(p.fileId))}/text`, { method: "PUT", body: { text: String(p.text ?? ""), expectVersion: p.expectVersion ?? null } }); void qc.invalidateQueries(); return reply({ result: r }); }
        }
      } catch (err) { reply({ error: (err as Error).message || "Gagal." }); }
    };
    addEventListener("message", on); return () => removeEventListener("message", on);
  }, [app?.enabled, granted, workspace, user, file?.id, urls, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  if (apps.isLoading) return <div className="p-8"><Skeleton className="h-40" /></div>;
  if (!app || !app.enabled) return <><PageHeader title="Plugin" /><EmptyState icon={ShieldCheck} title="Plugin tidak tersedia">Plugin ini belum dipasang atau sedang dimatikan oleh admin.</EmptyState></>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={app.name} subtitle={[app.version && `v${app.version}`, app.author].filter(Boolean).join(" · ")} />
      <iframe ref={frame} title={app.name} src={app.src} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-surface" />
    </div>
  );
}
