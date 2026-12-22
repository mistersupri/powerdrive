import type { FileEntry } from "@superdrive/shared";
import { Bold, CheckSquare, Code, Heading2, Italic, Link2, List } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { MarkdownView } from "@/ui/MarkdownView";
import { useFileUrls } from "./urls";

const isMd = (f: FileEntry) => /\.(md|markdown)$/i.test(f.name);

/** Edits a Markdown or plain-text file in place. Markdown shows a live preview beside the text (a tab on a phone). Ctrl/⌘+S saves; the earlier text stays in the trash. */
export function DocumentEditor({ file, onClose, onSaved }: { file: FileEntry | null; onClose(): void; onSaved(f: FileEntry): void }) {
  const urls = useFileUrls(); const area = useRef<HTMLTextAreaElement>(null);
  const [cur, setCur] = useState<FileEntry | null>(null); const [text, setText] = useState(""); const [saved, setSaved] = useState("");
  const [loading, setLoading] = useState(false); const [saving, setSaving] = useState(false); const [err, setErr] = useState(""); const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<"write" | "preview">("write"); const [leave, setLeave] = useState(false);
  const dirty = text !== saved;

  useEffect(() => {
    if (!file) return; let live = true; setCur(file); setErr(""); setStale(false); setLeave(false); setTab("write"); setLoading(true);
    fetch(urls.preview(file), { credentials: "same-origin" })
      .then(async (r) => { if (!r.ok) throw new Error("Tidak dapat membuka dokumen ini."); const t = await r.text(); if (live) { setText(t); setSaved(t); } })
      .catch((e) => live && setErr((e as Error).message)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [file?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async (force = false) => {
    if (!cur || saving || loading) return; setSaving(true); setErr(""); setStale(false);
    try {
      const r = await api<FileEntry>(`/files/${cur.storageId}/${cur.id}/text`, { method: "PUT", body: { text, ...(force ? {} : { expectVersion: cur.version }) } });
      setCur(r); setSaved(text); onSaved(r); toast.success("Tersimpan");
    } catch (e) { if (e instanceof ApiError && e.code === "STALE_VERSION") setStale(true); setErr((e as Error).message); }
    finally { setSaving(false); }
  }, [cur, text, saving, loading, onSaved]);
  const reload = async () => {
    if (!cur) return; setLoading(true); setErr(""); setStale(false);
    try {
      const meta = await api<{ items: FileEntry[] }>(`/files?storageId=${cur.storageId}&folderId=${cur.parentId ?? "root"}&limit=1000`);
      const fresh = meta.items.find((x) => x.name === cur.name) ?? cur; setCur(fresh);
      const t = await (await fetch(urls.preview(fresh), { credentials: "same-origin" })).text(); setText(t); setSaved(t);
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  };
  const close = () => { if (dirty && !leave) { setLeave(true); return; } onClose(); };

  // Markdown helpers: wrap the selection, or put a mark at the start of each selected line.
  const edit = (fn: (sel: string) => { text: string; select?: [number, number] }) => {
    const el = area.current; if (!el) return; const a = el.selectionStart, b = el.selectionEnd; const out = fn(text.slice(a, b));
    setText(text.slice(0, a) + out.text + text.slice(b));
    requestAnimationFrame(() => { el.focus(); const [s, e] = out.select ?? [a + out.text.length, a + out.text.length]; el.setSelectionRange(a + s, a + e); });
  };
  const wrap = (l: string, r: string, ph: string) => edit((s) => { const t = s || ph; return { text: l + t + r, select: [l.length, l.length + t.length] }; });
  const lines = (prefix: string) => edit((s) => ({ text: (s || "item").split("\n").map((x) => prefix + x).join("\n") }));
  const tools = isMd(cur ?? ({ name: "" } as FileEntry)) ? [
    { l: "Tebal", i: Bold, f: () => wrap("**", "**", "teks tebal") }, { l: "Miring", i: Italic, f: () => wrap("*", "*", "teks miring") },
    { l: "Judul", i: Heading2, f: () => lines("## ") }, { l: "Daftar", i: List, f: () => lines("- ") }, { l: "Daftar centang", i: CheckSquare, f: () => lines("- [ ] ") },
    { l: "Kode", i: Code, f: () => wrap("`", "`", "kode") }, { l: "Tautan", i: Link2, f: () => edit((s) => ({ text: `[${s || "teks"}](https://)`, select: [s ? s.length + 3 : 1, s ? s.length + 11 : 5] })) },
  ] : [];

  return (
    <Dialog open={!!file} onClose={close} width="max-w-6xl" title={cur?.name ?? "Dokumen"} description={dirty ? "Perubahan belum disimpan" : saved || !loading ? "Semua perubahan tersimpan" : undefined}
      footer={leave
        ? <><span className="mr-auto self-center text-[13px] text-warn-ink">Ada perubahan yang belum disimpan.</span><Button onClick={() => setLeave(false)}>Kembali menyunting</Button><Button variant="danger" onClick={onClose}>Buang perubahan</Button><Button variant="primary" loading={saving} onClick={() => void save().then(() => onClose())}>Simpan &amp; tutup</Button></>
        : <><Button onClick={close}>Tutup</Button><Button variant="primary" loading={saving} disabled={!dirty || loading} onClick={() => void save()}>Simpan</Button></>}>
      {err && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">
        <span className="min-w-0 flex-1">{err}</span>
        {stale && <><Button size="sm" onClick={() => void reload()}>Muat ulang (buang perubahan saya)</Button><Button size="sm" variant="danger" onClick={() => void save(true)}>Timpa dengan versi saya</Button></>}
      </div>}
      {tools.length > 0 && <div className="mb-2 flex flex-wrap items-center gap-1" role="toolbar" aria-label="Pemformatan">
        {tools.map((t) => <button key={t.l} type="button" title={t.l} aria-label={t.l} onClick={t.f} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary"><t.i className="size-4" aria-hidden /></button>)}
        <span className="flex-1" />
        <div className="flex rounded-lg bg-surface-2 p-0.5 md:hidden" role="tablist">{(["write", "preview"] as const).map((k) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("rounded-md px-3 py-1 text-[13px] font-medium", tab === k ? "bg-surface shadow-card" : "text-muted")}>{k === "write" ? "Tulis" : "Pratinjau"}</button>)}</div>
      </div>}
      <div className={cn("grid h-[62vh] min-h-64 gap-3", tools.length ? "md:grid-cols-2" : "")}>
        <textarea ref={area} value={text} disabled={loading} onChange={(e) => setText(e.target.value)} spellCheck autoFocus aria-label="Isi dokumen" placeholder={loading ? "Memuat…" : "Mulai menulis…"}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(); } }}
          className={cn("min-h-0 w-full resize-none rounded-lg border border-line-strong bg-surface p-3 font-mono text-[14px] leading-6 text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25", tools.length && tab === "preview" && "hidden md:block")} />
        {tools.length > 0 && <div className={cn("scroll-thin min-h-0 overflow-auto rounded-lg border border-line bg-surface p-4", tab === "write" && "hidden md:block")} aria-label="Pratinjau"><MarkdownView src={text} /></div>}
      </div>
    </Dialog>
  );
}
