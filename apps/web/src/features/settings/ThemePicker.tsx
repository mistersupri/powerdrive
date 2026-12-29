import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUILTIN_THEMES, cleanThemeInput, contrast, themeVars, type ThemeBase, type ThemeColors } from "@superdrive/shared";
import { Check, Monitor, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/features/auth/useAuth";
import { applyTheme, followSystem, paintTheme, savedThemeId, useTheme } from "@/features/layout/theme";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Switch } from "@/ui/Field";
import type { ThemeRow } from "./themeApi";

const FIELDS: { key: keyof ThemeColors; label: string; hint: string }[] = [
  { key: "canvas", label: "Latar halaman", hint: "Warna di belakang kartu" },
  { key: "surface", label: "Kartu dan panel", hint: "Permukaan menu, dialog, dan daftar" },
  { key: "ink", label: "Teks", hint: "Otomatis dibuat cukup terbaca" },
  { key: "primary", label: "Aksen", hint: "Tombol utama dan item terpilih" },
];

/** A small picture of a theme: page, card, text lines and the accent. */
function Swatch({ base, colors }: { base: ThemeBase; colors: ThemeColors }) {
  const v = themeVars(base, colors);
  return (
    <span className="block h-14 w-full overflow-hidden rounded-lg border" style={{ background: v["--canvas"], borderColor: v["--border-strong"] }} aria-hidden>
      <span className="m-2 block rounded-md p-1.5" style={{ background: v["--surface"], boxShadow: v["--shadow-card"] }}>
        <span className="block h-1.5 w-8 rounded-full" style={{ background: v["--ink"] }} />
        <span className="mt-1 block h-1 w-12 rounded-full" style={{ background: v["--muted"] }} />
        <span className="mt-1.5 block h-2 w-6 rounded" style={{ background: v["--primary"] }} />
      </span>
    </span>
  );
}

function ThemeCard({ name, base, colors, active, onPick, extra }: { name: string; base: ThemeBase; colors: ThemeColors; active: boolean; onPick: () => void; extra?: React.ReactNode }) {
  return (
    <div className="relative">
      <button role="radio" aria-checked={active} onClick={onPick} className={cn("flex w-full flex-col gap-2 rounded-xl border p-2 text-left text-[13px] font-medium transition-colors", active ? "border-primary bg-primary-soft text-primary-ink" : "border-line hover:bg-surface-2")}>
        <Swatch base={base} colors={colors} />
        <span className="flex items-center gap-1 px-1 pb-0.5">{active && <Check className="size-3.5 shrink-0" aria-hidden />}<span className="truncate">{name}</span></span>
      </button>
      {extra}
    </div>
  );
}

/** The "Tampilan" card: built-in themes, the person's own and the workspace's, and the editor for a custom one. */
export function ThemePicker() {
  const { isAdmin } = useWorkspace(); const qc = useQueryClient(); const { themeId } = useTheme();
  const q = useQuery({ queryKey: ["themes"], queryFn: () => api<{ themes: ThemeRow[] }>("/themes"), staleTime: 60_000 });
  const [editing, setEditing] = useState<ThemeRow | "new" | null>(null);
  const themes = q.data?.themes ?? []; const mine = themes.filter((t) => !t.shared); const shared = themes.filter((t) => t.shared);
  const del = useMutation({
    mutationFn: (t: ThemeRow) => api(`/themes/${t.id}`, { method: "DELETE" }),
    onSuccess: (_d, t) => { qc.invalidateQueries({ queryKey: ["themes"] }); if (savedThemeId() === t.id) followSystem(); toast.success("Tema dihapus"); },
    onError: (e) => toast.error((e as Error).message),
  });
  const grid = "grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4";
  const custom = (t: ThemeRow) => (
    <ThemeCard key={t.id} name={t.name} base={t.base} colors={t.colors} active={themeId === t.id} onPick={() => applyTheme({ id: t.id, base: t.base, colors: t.colors })}
      extra={(t.mine || isAdmin) && (
        <span className="absolute right-1.5 top-1.5 flex gap-1 rounded-md bg-surface/90 p-0.5 shadow-sm">
          <button aria-label={`Ubah ${t.name}`} onClick={() => setEditing(t)} className="grid size-6 place-items-center rounded text-muted hover:bg-surface-2 hover:text-ink"><Pencil className="size-3.5" aria-hidden /></button>
          <button aria-label={`Hapus ${t.name}`} onClick={() => confirm(`Hapus tema “${t.name}”?`) && del.mutate(t)} className="grid size-6 place-items-center rounded text-muted hover:bg-danger-soft hover:text-danger-ink"><Trash2 className="size-3.5" aria-hidden /></button>
        </span>
      )} />
  );
  return (
    <>
      <div className="space-y-4">
        <div role="radiogroup" aria-label="Tema" className="space-y-4">
          <div><h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-faint">Bawaan</h3>
            <div className={grid}>
              {BUILTIN_THEMES.map((t) => <ThemeCard key={t.id} name={t.name} base={t.base} colors={t.colors} active={themeId === t.id} onPick={() => applyTheme({ id: t.id, base: t.base, colors: t.colors })} />)}
              <button role="radio" aria-checked="false" onClick={followSystem} className="flex flex-col items-center justify-center gap-2 rounded-xl border border-line p-2 text-[13px] font-medium hover:bg-surface-2"><Monitor className="size-5" aria-hidden />Ikuti sistem</button>
            </div></div>
          {shared.length > 0 && <div><h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-faint">Tema workspace</h3><div className={grid}>{shared.map(custom)}</div></div>}
          <div><h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-faint">Tema saya</h3>
            <div className={grid}>
              {mine.map(custom)}
              <button onClick={() => setEditing("new")} className="flex min-h-[5.5rem] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line-strong text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-ink"><Plus className="size-5" aria-hidden />Buat tema</button>
            </div></div>
        </div>
      </div>
      {editing && <ThemeEditor theme={editing === "new" ? null : editing} isAdmin={isAdmin} onClose={() => setEditing(null)} onSaved={(t) => { qc.invalidateQueries({ queryKey: ["themes"] }); applyTheme({ id: t.id, base: t.base, colors: t.colors }); setEditing(null); toast.success("Tema disimpan"); }} />}
    </>
  );
}

/** Create or change a custom theme. Every edit is shown on the real page straight away; closing without saving puts the previous theme back. */
function ThemeEditor({ theme, isAdmin, onClose, onSaved }: { theme: ThemeRow | null; isAdmin: boolean; onClose: () => void; onSaved: (t: ThemeRow) => void }) {
  const start = BUILTIN_THEMES.find((t) => t.id === "light")!;
  const [name, setName] = useState(theme?.name ?? ""); const [base, setBase] = useState<ThemeBase>(theme?.base ?? start.base);
  const [colors, setColors] = useState<ThemeColors>(theme?.colors ?? start.colors); const [shared, setShared] = useState(theme?.shared ?? false);
  const [json, setJson] = useState<string | null>(null);
  // What the page looks like now, to put back if the editor is closed without saving.
  const snap = useMemo(() => { const r = document.documentElement; return { dark: r.classList.contains("dark"), tid: r.dataset.theme, css: document.getElementById("sd-theme-vars")?.textContent ?? null }; }, []);
  useEffect(() => { paintTheme({ id: "preview", base, colors }); }, [base, colors]);
  const restore = () => {
    const r = document.documentElement; r.classList.toggle("dark", snap.dark); document.getElementById("sd-theme-vars")?.remove();
    if (snap.tid) r.dataset.theme = snap.tid; else delete r.dataset.theme;
    if (snap.css) { const st = document.createElement("style"); st.id = "sd-theme-vars"; st.textContent = snap.css; document.head.appendChild(st); }
    window.dispatchEvent(new Event("sd-theme"));
  };
  const v = themeVars(base, colors);
  const result = cleanThemeInput({ name, base, colors });
  const save = useMutation({
    mutationFn: () => api<ThemeRow>(theme ? `/themes/${theme.id}` : "/themes", { method: theme ? "PUT" : "POST", body: { name, base, colors, shared } }),
    onSuccess: onSaved, onError: (e) => toast.error((e as Error).message),
  });
  const close = () => { restore(); onClose(); };
  const adjusted = (k: keyof ThemeColors) => (k === "ink" && v["--ink"]!.toLowerCase() !== colors.ink.toLowerCase()) || (k === "primary" && v["--primary"]!.toLowerCase() !== colors.primary.toLowerCase());
  return (
    <Dialog open onClose={close} title={theme ? "Ubah tema" : "Tema baru"} description="Pilih empat warna. Sisanya (garis, teks redup, tombol) diturunkan otomatis dan dijaga tetap terbaca." width="max-w-lg"
      footer={<><Button onClick={close}>Batal</Button><Button variant="primary" loading={save.isPending} disabled={!result.ok} onClick={() => save.mutate()}>Simpan tema</Button></>}>
      <div className="space-y-4">
        <Field label="Nama tema" error={name && !result.ok && result.error.startsWith("Nama") ? result.error : undefined}>{(id) => <Input id={id} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Mis. Pantai sore" />}</Field>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Mode">
          {([["light", "Terang"], ["dark", "Gelap"]] as const).map(([m, l]) => (
            <button key={m} role="radio" aria-checked={base === m} onClick={() => { setBase(m); const s = BUILTIN_THEMES.find((x) => x.base === m && STOCK.includes(x.id))!; setColors(s.colors); }} className={cn("rounded-lg border px-3 py-2 text-[13px] font-medium", base === m ? "border-primary bg-primary-soft text-primary-ink" : "border-line hover:bg-surface-2")}>{l}</button>
          ))}
        </div>
        <Field label="Mulai dari tema bawaan">{(id) => (
          <select id={id} className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]" value="" onChange={(e) => { const b = BUILTIN_THEMES.find((x) => x.id === e.target.value); if (b) { setBase(b.base); setColors(b.colors); } }}>
            <option value="">Pilih untuk menyalin warnanya…</option>{BUILTIN_THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>)}</Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={adjusted(f.key) ? "Disesuaikan agar terbaca" : f.hint}>{(id) => (
              <div className="flex items-center gap-2">
                <input aria-label={`${f.label} (pemilih warna)`} type="color" value={colors[f.key]} onChange={(e) => setColors({ ...colors, [f.key]: e.target.value })} className="size-9 shrink-0 cursor-pointer rounded-lg border border-line bg-transparent p-0.5" />
                <Input id={id} value={colors[f.key]} maxLength={7} spellCheck={false} onChange={(e) => setColors({ ...colors, [f.key]: e.target.value.startsWith("#") ? e.target.value : "#" + e.target.value })} className="font-mono" />
              </div>)}</Field>
          ))}
        </div>
        <p className="text-[12px] text-muted">Kontras teks pada latar: <b className="text-ink">{contrast(v["--ink"]!, v["--surface"]!).toFixed(1)}:1</b> · teks putih pada tombol: <b className="text-ink">{contrast("#ffffff", v["--primary"]!).toFixed(1)}:1</b></p>
        {isAdmin && <Switch checked={shared} onChange={setShared} label="Bagikan ke seluruh workspace (semua anggota dapat memakainya)" />}
        <div>
          <button className="text-[12px] font-medium text-primary-ink hover:underline" onClick={() => setJson(json === null ? JSON.stringify({ name, base, colors }, null, 2) : null)}>{json === null ? "Salin atau tempel JSON…" : "Sembunyikan JSON"}</button>
          {json !== null && (
            <div className="mt-2 space-y-2">
              <textarea aria-label="JSON tema" value={json} onChange={(e) => setJson(e.target.value)} rows={7} spellCheck={false} className="w-full rounded-lg border border-line bg-surface-2 p-2 font-mono text-[12px]" />
              <Button size="sm" onClick={() => { try { const r = cleanThemeInput(JSON.parse(json)); if (!r.ok) return toast.error(r.error); setName(r.name); setBase(r.base); setColors(r.colors); toast.success("JSON diterapkan"); } catch { toast.error("JSON tidak valid."); } }}>Terapkan JSON</Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
const STOCK = ["light", "dark"];
