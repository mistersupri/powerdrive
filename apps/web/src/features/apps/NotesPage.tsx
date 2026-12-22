import type { FileEntry } from "@superdrive/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus, FileText, Search } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { DocumentEditor } from "@/features/files/DocumentEditor";
import { NewDocumentDialog } from "@/features/files/NewDocumentDialog";
import { PageHeader, useStorages } from "@/features/layout/Shell";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Field";
import { Card, EmptyState, Skeleton } from "@/ui/misc";

interface Note extends FileEntry { path?: string }

/** Every Markdown and text document the person can read, newest first. */
export default function NotesPage() {
  const [text, setText] = useState(""); const [term, setTerm] = useState(""); const [editing, setEditing] = useState<FileEntry | null>(null); const [creating, setCreating] = useState(false);
  const storages = useStorages().data ?? []; const home = storages.find((s) => s.isDefault && s.status === "CONNECTED") ?? storages.find((s) => s.status === "CONNECTED"); const qc = useQueryClient();
  const notes = useQuery({ queryKey: ["notes", term], queryFn: () => api<{ items: Note[]; total: number }>(`/search?ext=md,markdown,txt&sort=modified&limit=100${term ? `&q=${encodeURIComponent(term)}` : ""}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["notes"] });
  return (
    <>
      <PageHeader title="Catatan" subtitle={notes.data ? `${notes.data.total} catatan` : undefined} actions={<Button variant="primary" icon={<FilePlus className="size-4" />} disabled={!home} onClick={() => setCreating(true)}>Catatan baru</Button>} />
      <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto max-w-3xl space-y-4">
        <form onSubmit={(e) => { e.preventDefault(); setTerm(text.trim()); }} className="relative"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input aria-label="Cari catatan" className="pl-9" value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setTerm(""); }} placeholder="Cari berdasarkan nama catatan" /></form>
        {notes.isLoading ? <Skeleton className="h-48" /> : !notes.data?.items.length ? <EmptyState icon={FileText} title={term ? "Tidak ada catatan yang cocok" : "Belum ada catatan"} action={home && !term ? <Button variant="primary" onClick={() => setCreating(true)}>Tulis catatan pertama</Button> : undefined}>Catatan adalah file Markdown (.md) dan teks (.txt) di penyimpanan Anda.</EmptyState> : (
          <Card className="divide-y divide-line overflow-hidden">
            {notes.data.items.filter((n) => !n.isFolder).map((n) => (
              <button key={`${n.storageId}:${n.id}`} onClick={() => setEditing(n)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
                <FileText className="size-5 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium">{n.name}</span><span className="block truncate text-[12px] text-muted">{n.path || "/"}</span></span>
                <span className="shrink-0 text-[12px] text-faint">{timeAgo(n.modifiedAt)}</span>
              </button>))}
          </Card>)}
      </div></div>
      {home && <NewDocumentDialog open={creating} storageId={home.id} parentId="root" onClose={() => setCreating(false)} onCreated={(f) => { void refresh(); setEditing(f); }} />}
      <DocumentEditor file={editing} onClose={() => { setEditing(null); void refresh(); }} onSaved={() => void refresh()} />
    </>
  );
}
