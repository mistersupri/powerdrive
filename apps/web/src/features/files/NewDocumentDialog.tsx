import type { FileEntry } from "@superdrive/shared";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input } from "@/ui/Field";

type Kind = "markdown" | "text";
const KINDS: { k: Kind; title: string; hint: string; ext: string }[] = [
  { k: "markdown", title: "Markdown", hint: "Judul, daftar, tebal/miring, tabel, dengan pratinjau langsung.", ext: ".md" },
  { k: "text", title: "Teks biasa", hint: "Catatan polos tanpa format.", ext: ".txt" },
];

/** Asks for a name and a type, creates the document in the folder being viewed and hands it back so it can be opened for writing. */
export function NewDocumentDialog({ open, storageId, parentId, onClose, onCreated }: { open: boolean; storageId: string; parentId: string; onClose(): void; onCreated(f: FileEntry): void }) {
  const [name, setName] = useState(""); const [kind, setKind] = useState<Kind>("markdown"); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  useEffect(() => { if (open) { setName(""); setErr(""); } }, [open]);
  const ext = KINDS.find((x) => x.k === kind)!.ext;
  const submit = async () => {
    setBusy(true); setErr("");
    try { const f = await api<FileEntry>("/files/new-document", { body: { storageId, parentId, kind, ...(name.trim() ? { name: name.trim() } : {}) } }); onCreated(f); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Dokumen baru" width="max-w-md" footer={<><Button onClick={onClose}>Batal</Button><Button variant="primary" loading={busy} onClick={submit}>Buat dan sunting</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-4">
        <Field label="Nama" hint={`Kosongkan untuk “${kind === "markdown" ? "Dokumen baru" : "Catatan baru"}${ext}”.`} error={err}>{(id) => <Input id={id} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "markdown" ? "Notulen rapat" : "Catatan"} />}</Field>
        <div role="radiogroup" aria-label="Jenis dokumen" className="grid gap-2 sm:grid-cols-2">
          {KINDS.map((x) => (
            <button key={x.k} type="button" role="radio" aria-checked={kind === x.k} onClick={() => setKind(x.k)}
              className={cn("rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary", kind === x.k ? "border-primary bg-primary-soft" : "border-line hover:bg-surface-2")}>
              <div className="text-[14px] font-medium">{x.title} <span className="font-mono text-[12px] text-muted">{x.ext}</span></div><p className="mt-0.5 text-[12.5px] text-muted">{x.hint}</p>
            </button>))}
        </div>
      </form>
    </Dialog>
  );
}
