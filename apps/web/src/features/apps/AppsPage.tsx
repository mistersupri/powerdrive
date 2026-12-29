import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, NotebookPen, Package, Plug, Repeat, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useWorkspace } from "@/features/auth/useAuth";
import { PageHeader } from "@/features/layout/Shell";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Input, Switch } from "@/ui/Field";
import { Badge, Card, EmptyState, Skeleton } from "@/ui/misc";
import { useApps, type AppInfo } from "./appsApi";

interface Found { manifest: { id: string; name: string; version: string; description?: string; author?: string; entry: string; permissions: string[] } }
const EXAMPLE = `{
  "id": "alat-saya",
  "name": "Alat Saya",
  "version": "1.0.0",
  "entry": "https://plugin.contoh.id/",
  "permissions": ["user.read"],
  "nav": { "label": "Alat Saya" }
}`;

/** The settings of a built-in app that has any (today: the address of the Collabora Online server). */
function CollaboraSettings({ app, onSaved }: { app: AppInfo; onSaved: () => void }) {
  const [url, setUrl] = useState(app.config?.url ?? "");
  const save = useMutation({ mutationFn: () => api("/apps/collabora/config", { method: "PUT", body: { url } }), onSuccess: () => { toast.success("Alamat server disimpan"); onSaved(); }, onError: (e) => toast.error((e as Error).message) });
  return (
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="min-w-0 flex-1 basis-64"><label className="mb-1 block text-[12px] font-medium text-muted" htmlFor="collabora-url">Alamat server Collabora Online</label>
        <Input id="collabora-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://office.contoh.id" inputMode="url" /></div>
      <Button type="submit" loading={save.isPending}>Simpan</Button>
      <p className="basis-full text-[12px] text-faint">Server Collabora harus bisa memanggil alamat SuperDrive ({location.origin}) dan mengizinkannya menanam editor (<code className="font-mono">frame_ancestors</code> dan WOPI host). Lihat docs/COLLABORA.md.</p>
    </form>
  );
}

/** Admins switch built-in apps on and off, and install or remove plugins. Everyone else only sees what is on. */
export default function AppsPage() {
  const { isAdmin } = useWorkspace(); const qc = useQueryClient(); const apps = useApps(); const perms = apps.data?.permissions ?? {};
  const available = useQuery({ queryKey: ["apps-available"], enabled: isAdmin, queryFn: () => api<Found[]>("/apps/available") });
  const [paste, setPaste] = useState(false); const [text, setText] = useState(""); const [confirm, setConfirm] = useState<null | { title: string; perms: string[]; body: { manifest?: unknown; hostedId?: string } }>(null); const [removing, setRemoving] = useState<AppInfo | null>(null);
  const done = () => { void qc.invalidateQueries({ queryKey: ["apps"] }); void qc.invalidateQueries({ queryKey: ["apps-available"] }); };
  const toggle = useMutation({ mutationFn: (a: AppInfo) => api(`/apps/${encodeURIComponent(a.id)}/enabled`, { method: "PATCH", body: { enabled: !a.enabled } }), onSuccess: done, onError: (e) => toast.error((e as Error).message) });
  const install = useMutation({ mutationFn: (body: object) => api("/plugins", { body }), onSuccess: () => { toast.success("Plugin dipasang"); setConfirm(null); setPaste(false); setText(""); done(); }, onError: (e) => toast.error((e as Error).message) });
  const remove = useMutation({ mutationFn: (a: AppInfo) => api(`/plugins/${a.id.replace("plugin:", "")}`, { method: "DELETE" }), onSuccess: () => { toast.success("Plugin dihapus"); setRemoving(null); done(); }, onError: (e) => toast.error((e as Error).message) });
  const review = () => {
    try { const m = JSON.parse(text); if (!m || typeof m !== "object") throw 0; setConfirm({ title: String(m.name ?? m.id ?? "Plugin"), perms: Array.isArray(m.permissions) ? m.permissions.map(String) : [], body: { manifest: m } }); }
    catch { toast.error("Manifes bukan JSON yang valid."); }
  };
  return (
    <>
      <PageHeader title="Aplikasi" subtitle="Tambahan fitur untuk workspace ini" actions={isAdmin ? <Button icon={<Plug className="size-4" />} onClick={() => setPaste(true)}>Pasang plugin</Button> : undefined} />
      <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto max-w-3xl space-y-6">
        {apps.isLoading ? <Skeleton className="h-40" /> : !apps.data?.apps.length ? <EmptyState icon={Package} title="Belum ada aplikasi aktif">Admin dapat menyalakan aplikasi di halaman ini.</EmptyState> : (
          <Card className="divide-y divide-line">
            {apps.data.apps.map((a) => (
              <div key={a.id} className="flex items-start gap-3 p-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-ink">{a.kind === "builtin" ? ((a.icon === "repeat" ? <Repeat className="size-5" aria-hidden /> : a.icon === "globe" ? <Globe className="size-5" aria-hidden /> : null) ?? <NotebookPen className="size-5" aria-hidden />) : <Plug className="size-5" aria-hidden />}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><h2 className="text-[14px] font-semibold">{a.name}</h2>{a.kind === "plugin" ? <Badge tone="neutral">Plugin{a.version ? ` v${a.version}` : ""}</Badge> : <Badge tone="ok">Bawaan</Badge>}</div>
                  <p className="mt-0.5 text-[13px] text-muted">{a.description || "Tanpa deskripsi."}</p>
                  {isAdmin && a.settings && a.id === "collabora" && <CollaboraSettings app={a} onSaved={done} />}
                  {a.kind === "plugin" && <p className="mt-1 text-[12px] text-faint">{a.permissions?.length ? `Izin: ${a.permissions.map((p) => perms[p] ?? p).join("; ")}` : "Tanpa izin khusus."}{a.author ? ` · ${a.author}` : ""}</p>}
                </div>
                {isAdmin ? <div className="flex items-center gap-2">
                  {a.kind === "plugin" && <button aria-label={`Hapus ${a.name}`} onClick={() => setRemoving(a)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-danger-soft hover:text-danger-ink"><Trash2 className="size-4" /></button>}
                  <Switch checked={a.enabled} onChange={() => toggle.mutate(a)} label={a.enabled ? `Matikan ${a.name}` : `Nyalakan ${a.name}`} /></div> : null}
              </div>))}
          </Card>)}
        {isAdmin && !!available.data?.length && <section><h2 className="mb-2 text-[13px] font-semibold text-muted">Plugin di folder server</h2>
          <Card className="divide-y divide-line">{available.data.map(({ manifest: m }) => (
            <div key={m.id} className="flex flex-wrap items-center gap-3 p-4"><div className="min-w-0 flex-1"><div className="text-[14px] font-semibold">{m.name} <span className="font-normal text-faint">v{m.version}</span></div><p className="text-[13px] text-muted">{m.description}</p></div>
              <Button onClick={() => setConfirm({ title: m.name, perms: m.permissions, body: { hostedId: m.id } })}>Pasang…</Button></div>))}</Card></section>}
        {isAdmin && <p className="text-[12.5px] text-faint">Plugin berjalan di dalam bingkai terisolasi dan hanya dapat meminta hal yang tercantum pada izinnya. Semua tindakannya dilakukan atas nama orang yang membukanya, jadi hak akses folder tetap berlaku.</p>}
      </div></div>

      <Dialog open={paste} onClose={() => setPaste(false)} title="Pasang plugin dari manifes" width="max-w-xl" footer={<><Button onClick={() => setPaste(false)}>Batal</Button><Button variant="primary" disabled={!text.trim()} onClick={review}>Lanjut</Button></>}>
        <p className="mb-2 text-[13px] text-muted">Tempel manifes JSON. <code className="font-mono">entry</code> berupa alamat https:// milik pengembang plugin, atau path relatif bila file plugin ada di folder plugin server.</p>
        <textarea aria-label="Manifes plugin" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} placeholder={EXAMPLE} className="h-56 w-full rounded-lg border border-line-strong bg-surface p-3 font-mono text-[12.5px] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25" />
      </Dialog>
      <Dialog open={!!confirm} onClose={() => setConfirm(null)} title={`Pasang “${confirm?.title ?? ""}”?`} footer={<><Button onClick={() => setConfirm(null)}>Batal</Button><Button variant="primary" loading={install.isPending} onClick={() => confirm && install.mutate(confirm.body)}>Pasang</Button></>}>
        <div className="space-y-3 text-[14px]">
          <p>{confirm?.perms.length ? "Plugin ini meminta izin berikut:" : "Plugin ini tidak meminta izin khusus."}</p>
          {!!confirm?.perms.length && <ul className="space-y-1.5">{confirm.perms.map((p) => <li key={p} className="flex gap-2"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />{perms[p] ?? p}</li>)}</ul>}
          <p className="text-[13px] text-muted">Pasang hanya plugin yang Anda percaya. Anda bisa mematikan atau menghapusnya kapan saja.</p>
        </div>
      </Dialog>
      <Dialog open={!!removing} onClose={() => setRemoving(null)} title={`Hapus “${removing?.name ?? ""}”?`} footer={<><Button onClick={() => setRemoving(null)}>Batal</Button><Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>Hapus</Button></>}>
        <p className="text-[14px]">Plugin dicopot dari workspace ini. File yang pernah dibuat atau diubah olehnya tidak ikut terhapus.</p>
      </Dialog>
    </>
  );
}
