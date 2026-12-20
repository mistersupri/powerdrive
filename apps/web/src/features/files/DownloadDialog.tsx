import { formatBytes } from "@superdrive/shared";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { startDownload } from "@/lib/download";
import { usePersistentState } from "@/lib/usePersistentState";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Select } from "@/ui/Field";
import { Skeleton } from "@/ui/misc";
import { registerDownloadHost, stampNow, type DownloadRequest } from "./transferApi";

interface Plan { planId: string; files: number; folders: number; bytes: number; unknownSizes: number; truncated: boolean; zipBytes: number | null; parts: Record<string, number>; fileList: { id: string; name: string; size: number | null }[] | null }
interface Ticket { path: string; name: string; parts: { path: string; name: string; bytes: number | null; files: number }[] }
type Mode = "zip" | "parts" | "files";
const MB = 1024 * 1024;
const PART_SIZES = [500 * MB, 1024 * MB, 2048 * MB, 4096 * MB];

/** Lives in the app shell. Opens when something asks to download a folder or several items, shows how much that is, and lets the person pick the format. */
export function DownloadHost() {
  const [req, setReq] = useState<DownloadRequest | null>(null);
  useEffect(() => registerDownloadHost(setReq), []);
  return <DownloadDialog req={req} onClose={() => setReq(null)} />;
}

function Option({ on, disabled, title, hint, onSelect, children }: { on: boolean; disabled?: boolean; title: string; hint: string; onSelect(): void; children?: React.ReactNode }) {
  return (
    <div role="radio" aria-checked={on} aria-disabled={disabled} tabIndex={disabled ? -1 : 0} onClick={() => !disabled && onSelect()} onKeyDown={(e) => { if (!disabled && (e.key === " " || e.key === "Enter")) { e.preventDefault(); onSelect(); } }}
      className={cn("rounded-xl border p-3 transition-colors focus-visible:outline-2 focus-visible:outline-primary", on ? "border-primary bg-primary-soft" : "border-line hover:bg-surface-2", disabled && "cursor-not-allowed opacity-50 hover:bg-transparent")}>
      <div className="flex items-start gap-2.5">
        <span aria-hidden className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", on ? "border-primary" : "border-line-strong")}>{on && <span className="size-2 rounded-full bg-primary" />}</span>
        <div className="min-w-0 flex-1"><div className="text-[14px] font-medium">{title}</div><p className="mt-0.5 text-[12.5px] text-muted">{hint}</p>{children}</div>
      </div>
    </div>
  );
}

function DownloadDialog({ req, onClose }: { req: DownloadRequest | null; onClose(): void }) {
  const [plan, setPlan] = useState<Plan | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [saved, setMode] = usePersistentState<Mode>("sd-download-mode", "zip"); const [partSize, setPartSize] = usePersistentState<number>("sd-download-part", PART_SIZES[1]!);
  useEffect(() => {
    if (!req) return; let live = true; setPlan(null); setErr("");
    api<Plan>("/files/download-plan", { body: { storageId: req.storageId, id: req.ids } }).then((p) => { if (live) setPlan(p); }).catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [req]);
  const canFiles = !!plan?.fileList && plan.fileList.length > 0;
  const mode: Mode = saved === "files" && !canFiles ? "zip" : saved;
  const parts = plan?.parts[String(partSize)] ?? 1;
  const size = plan ? `${formatBytes(plan.bytes)}${plan.unknownSizes ? ` + ${plan.unknownSizes} file berukuran belum diketahui` : ""}` : "";

  const go = async () => {
    if (!req || !plan) return; setBusy(true);
    try {
      const stamp = stampNow();
      const hint = "Jika browser bertanya, izinkan situs ini mengunduh beberapa berkas.";
      if (mode === "files") {
        const list = plan.fileList ?? []; const tid = toast.loading(`Mengunduh ${list.length} file satu per satu`, { description: hint });
        onClose();
        // Each one starts only after the server began sending the one before: a new download request would cancel an earlier one that has not been answered yet.
        for (let i = 0; i < list.length; i++) { toast.loading(`Memulai file ${i + 1} dari ${list.length}…`, { id: tid, description: hint }); await startDownload(`/api/v1/files/${req.storageId}/${list[i]!.id}/download`, list[i]!.name, { quiet: true }); }
        toast.success(`${list.length} file diunduh`, { id: tid, description: "Lihat kemajuannya di daftar unduhan browser.", duration: 6000 });
        return;
      }
      const t = await api<Ticket>("/files/zip-ticket", { body: { storageId: req.storageId, id: req.ids, planId: plan.planId, label: req.label, stamp, ...(mode === "parts" ? { partBytes: partSize } : {}) } });
      onClose();
      if (t.parts.length === 1) { startDownload(t.path, `${t.name}${t.parts[0]!.bytes ? ` (${formatBytes(t.parts[0]!.bytes)})` : ""}`); return; }
      const tid = toast.loading(`Mengunduh ${t.parts.length} bagian ZIP`, { description: hint });
      for (let i = 0; i < t.parts.length; i++) { toast.loading(`Memulai bagian ${i + 1} dari ${t.parts.length}…`, { id: tid, description: hint }); await startDownload(t.parts[i]!.path, t.parts[i]!.name, { quiet: true }); }
      toast.success(`${t.parts.length} bagian ZIP diunduh`, { id: tid, description: "Lihat kemajuannya di daftar unduhan browser.", duration: 6000 });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Dialog open={!!req} onClose={onClose} title="Unduh" description={req ? `“${req.label}”` : undefined}
      footer={<><Button onClick={onClose}>Batal</Button><Button variant="primary" loading={busy} disabled={!plan} onClick={go}>Unduh</Button></>}>
      <div className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px]" aria-live="polite">
        {err ? <span className="text-danger-ink">{err}</span>
          : !plan ? <span className="flex items-center gap-2 text-muted"><Skeleton className="h-4 w-40" />Menghitung ukuran…</span>
          : <><b className="tnum">{plan.files.toLocaleString("id-ID")}</b> file{plan.folders ? <> di <b className="tnum">{plan.folders.toLocaleString("id-ID")}</b> folder</> : null} · <b className="tnum">{size}</b>
              {plan.truncated && <p className="mt-0.5 text-[12px] text-warn-ink">Isinya sangat banyak: angka ini baru sebagian dari total.</p>}</>}
      </div>
      <div role="radiogroup" aria-label="Format unduhan" className="space-y-2">
        <Option on={mode === "zip"} onSelect={() => setMode("zip")} title="Satu file ZIP" hint="Paling praktis: semua dalam satu berkas, susunan folder tetap. Tanpa kompresi, jadi cepat dan ukurannya sama dengan aslinya." />
        <Option on={mode === "parts"} onSelect={() => setMode("parts")} title="ZIP dipecah menjadi beberapa bagian" hint="Setiap bagian adalah ZIP yang bisa dibuka sendiri. Cocok untuk koneksi yang sering putus atau ruang penyimpanan terbatas.">
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5" onClick={(e) => e.stopPropagation()}>
            <label className="text-[12.5px] whitespace-nowrap text-muted" htmlFor="dl-part">Maksimal per bagian</label>
            <Select id="dl-part" value={partSize} onChange={(e) => { setPartSize(Number(e.target.value)); setMode("parts"); }} className="h-8 w-28 text-[13px]">{PART_SIZES.map((s) => <option key={s} value={s}>{formatBytes(s)}</option>)}</Select>
            {plan && <span className="text-[12.5px] whitespace-nowrap text-muted">→ {parts} bagian</span>}
          </div>
        </Option>
        <Option on={mode === "files"} disabled={!canFiles} onSelect={() => setMode("files")} title="Satu per satu, tanpa ZIP"
          hint={!plan ? "Setiap file diunduh sendiri." : canFiles ? "Setiap file diunduh sendiri; susunan folder tidak ikut. Browser mungkin meminta izin untuk banyak unduhan." : `Hanya untuk paling banyak 100 file (di sini ${plan.files.toLocaleString("id-ID")}).`} />
      </div>
    </Dialog>
  );
}
