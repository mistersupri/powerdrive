import { BUILTIN_THEMES } from "@superdrive/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, FolderOpen, Globe, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { FolderPicker } from "@/features/automations/FolderPicker";
import { PageHeader } from "@/features/layout/Shell";
import type { ThemeRow } from "@/features/settings/themeApi";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Select, SwitchRow } from "@/ui/Field";
import { Card, EmptyState, Skeleton } from "@/ui/misc";

export interface Site { id: string; slug: string; url: string; title: string; tagline: string; about: string; storageId: string; folderId: string; folderName: string; theme: string; layout: "grid" | "masonry" | "rows"; sort: "name" | "newest" | "oldest"; allowDownload: boolean; published: boolean; views: number; mine?: boolean }
const LAYOUTS = [["masonry", "Mosaik"], ["grid", "Kotak"], ["rows", "Baris"]] as const;
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** Publish a folder of photos and videos as a public portfolio page. */
export default function MicrositePage() {
  const qc = useQueryClient(); const [editing, setEditing] = useState<Site | "new" | null>(null);
  const q = useQuery({ queryKey: ["microsites"], queryFn: () => api<{ sites: Site[] }>("/microsites") });
  const del = useMutation({ mutationFn: (s: Site) => api(`/microsites/${s.id}`, { method: "DELETE" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["microsites"] }); toast.success("Microsite dihapus"); }, onError: (e) => toast.error((e as Error).message) });
  const copy = (s: Site) => navigator.clipboard.writeText(s.url).then(() => toast.success("Tautan disalin"), () => toast.error("Tidak dapat menyalin. Salin dari kolom alamat."));
  return (
    <>
      <PageHeader title="Microsite" subtitle="Halaman portofolio publik dari folder foto dan video" actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>Microsite baru</Button>} />
      <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto max-w-3xl space-y-3">
        {q.isLoading ? <Skeleton className="h-40" /> : !q.data?.sites.length ? <EmptyState icon={Globe} title="Belum ada microsite" action={<Button variant="primary" onClick={() => setEditing("new")}>Buat microsite</Button>}>Pilih folder berisi foto atau video, beri alamat, dan terbitkan sebagai halaman portofolio yang bisa dibuka siapa saja.</EmptyState> :
          q.data.sites.map((s) => (
            <Card key={s.id} className="flex flex-wrap items-center gap-3 p-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-ink"><Globe className="size-5" aria-hidden /></span>
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex items-center gap-2 text-[15px] font-semibold"><span className="truncate">{s.title}</span><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", s.published ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-muted")}>{s.published ? "Terbit" : "Draf"}</span></p>
                <p className="truncate text-[13px] text-muted">/p/{s.slug} · folder {s.folderName} · {s.views} kunjungan</p>
              </div>
              <div className="flex gap-1.5">
                {s.published && <a href={`/p/${s.slug}`} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] font-medium hover:bg-surface-2"><ExternalLink className="size-3.5" aria-hidden />Buka</a>}
                <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => copy(s)}>Salin tautan</Button>
                <Button size="sm" icon={<Pencil className="size-3.5" />} aria-label={`Ubah ${s.title}`} onClick={() => setEditing(s)} />
                <Button size="sm" icon={<Trash2 className="size-3.5" />} aria-label={`Hapus ${s.title}`} onClick={() => confirm(`Hapus microsite “${s.title}”? Foto dan videonya tidak ikut terhapus.`) && del.mutate(s)} />
              </div>
            </Card>))}
      </div></div>
      {editing && <SiteEditor site={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { qc.invalidateQueries({ queryKey: ["microsites"] }); setEditing(null); toast.success("Microsite disimpan"); }} />}
    </>
  );
}

function SiteEditor({ site, onClose, onSaved }: { site: Site | null; onClose: () => void; onSaved: () => void }) {
  const themes = useQuery({ queryKey: ["themes"], queryFn: () => api<{ themes: ThemeRow[] }>("/themes"), staleTime: 60_000 }).data?.themes.filter((t) => t.shared) ?? [];
  const [f, setF] = useState({ title: site?.title ?? "", slug: site?.slug ?? "", tagline: site?.tagline ?? "", about: site?.about ?? "", storageId: site?.storageId ?? "", folderId: site?.folderId ?? "", folderLabel: site?.folderName ?? "",
    theme: site?.theme ?? "dark", layout: site?.layout ?? "masonry", sort: site?.sort ?? "name", allowDownload: site?.allowDownload ?? false, published: site?.published ?? true });
  const [slugTouched, setSlugTouched] = useState(!!site); const [picking, setPicking] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => { const { folderLabel: _l, ...body } = f; return api<Site>(site ? `/microsites/${site.id}` : "/microsites", { method: site ? "PUT" : "POST", body }); },
    onSuccess: onSaved, onError: (e) => toast.error((e as Error).message),
  });
  const ok = f.title.trim() && f.slug.length >= 3 && f.folderId && f.storageId;
  return (
    <Dialog open onClose={onClose} width="max-w-xl" title={site ? "Ubah microsite" : "Microsite baru"} description="Semua foto dan video di folder terpilih (dan sub-foldernya sebagai album) akan terlihat oleh siapa saja yang memiliki tautan ini."
      footer={<><Button onClick={onClose}>Batal</Button><Button variant="primary" disabled={!ok} loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}>
      <div className="space-y-4">
        <Field label="Judul">{(id) => <Input id={id} maxLength={80} value={f.title} onChange={(e) => { set("title", e.target.value); if (!slugTouched) set("slug", slugify(e.target.value)); }} placeholder="Mis. Portofolio Ani" />}</Field>
        <Field label="Alamat" hint={`${location.origin}/p/${f.slug || "alamat-anda"}`}>{(id) => <Input id={id} value={f.slug} maxLength={40} className="font-mono" onChange={(e) => { setSlugTouched(true); set("slug", slugify(e.target.value)); }} />}</Field>
        <Field label="Folder foto dan video">{() => (
          <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px]">{f.folderLabel || "Belum dipilih"}</span><Button icon={<FolderOpen className="size-4" />} onClick={() => setPicking(true)}>Pilih folder</Button></div>)}</Field>
        <Field label="Kalimat singkat (opsional)">{(id) => <Input id={id} maxLength={160} value={f.tagline} onChange={(e) => set("tagline", e.target.value)} placeholder="Potret, perjalanan, dan cerita" />}</Field>
        <Field label="Tentang (opsional)">{(id) => <textarea id={id} rows={3} maxLength={2000} value={f.about} onChange={(e) => set("about", e.target.value)} className="w-full rounded-lg border border-line bg-surface p-2.5 text-[13px]" />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tema halaman">{(id) => (
            <Select id={id} value={f.theme} onChange={(e) => set("theme", e.target.value)}>
              <optgroup label="Bawaan">{BUILTIN_THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
              {!!themes.length && <optgroup label="Tema workspace">{themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
            </Select>)}</Field>
          <Field label="Urutan">{(id) => <Select id={id} value={f.sort} onChange={(e) => set("sort", e.target.value as Site["sort"])}><option value="name">Nama file</option><option value="newest">Terbaru dulu</option><option value="oldest">Terlama dulu</option></Select>}</Field>
        </div>
        <Field label="Tata letak">{() => (
          <div className="flex gap-2" role="radiogroup" aria-label="Tata letak">
            {LAYOUTS.map(([v, l]) => <button key={v} role="radio" aria-checked={f.layout === v} onClick={() => set("layout", v)} className={cn("flex-1 rounded-lg border px-3 py-2 text-[13px] font-medium", f.layout === v ? "border-primary bg-primary-soft text-primary-ink" : "border-line hover:bg-surface-2")}>{l}</button>)}
          </div>)}</Field>
        <SwitchRow checked={f.allowDownload} onChange={(v) => set("allowDownload", v)} label="Izinkan pengunjung mengunduh foto dan video asli" />
        <SwitchRow checked={f.published} onChange={(v) => set("published", v)} label="Terbitkan (dapat dibuka publik)" />
      </div>
      <FolderPicker open={picking} title="Pilih folder untuk microsite" initial={f.storageId ? { storageId: f.storageId } : undefined} onPick={(p) => { setPicking(false); if (p.folderId === "root") return toast.error("Pilih sebuah folder khusus, bukan seluruh penyimpanan."); setF((x) => ({ ...x, storageId: p.storageId, folderId: p.folderId, folderLabel: p.label })); }} onClose={() => setPicking(false)} />
    </Dialog>
  );
}
