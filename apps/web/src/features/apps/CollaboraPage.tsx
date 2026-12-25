import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "@/lib/api";
import { PageHeader } from "@/features/layout/Shell";
import { EmptyState, Skeleton } from "@/ui/misc";

interface Session { src: string; token: string; expires: number; name: string; canWrite: boolean }

/** Opens one office document in Collabora Online. The editor is Collabora's own page in a frame; the token reaches it by form POST, as WOPI expects. */
export default function CollaboraPage() {
  const [sp] = useSearchParams(); const storageId = sp.get("s"); const fileId = sp.get("f");
  const [s, setS] = useState<Session | null>(null); const [error, setError] = useState(""); const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!storageId || !fileId) { setError("File tidak dipilih."); return; }
    let live = true; setS(null); setError("");
    api<Session>("/collabora/session", { body: { storageId, fileId } }).then((r) => live && setS(r)).catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [storageId, fileId]);
  useEffect(() => { if (s) form.current?.submit(); }, [s]);
  if (error) return <><PageHeader title="Collabora Online" /><EmptyState icon={FileText} title="Dokumen tidak dapat dibuka">{error}</EmptyState></>;
  if (!s) return <div className="p-8"><Skeleton className="h-40" /></div>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={s.name} subtitle={s.canWrite ? "Collabora Online · perubahan tersimpan otomatis" : "Collabora Online · hanya baca"} />
      <form ref={form} method="post" action={s.src} target="collabora-frame" className="hidden">
        <input type="hidden" name="access_token" value={s.token} /><input type="hidden" name="access_token_ttl" value={String(s.expires)} />
      </form>
      {/* Collabora is another origin, so same-origin here only lets its own page use its own storage. */}
      <iframe name="collabora-frame" title={s.name} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals" allow="clipboard-read; clipboard-write; fullscreen" className="min-h-0 w-full flex-1 border-0 bg-surface" />
    </div>
  );
}
