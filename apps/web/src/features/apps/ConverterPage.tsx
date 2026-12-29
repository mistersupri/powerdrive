import type { FileEntry } from "@superdrive/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, FileAudio, FileImage, FileText, FileVideo, Loader2, Repeat, Search, X } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatBytes } from "@/lib/format";
import { PageHeader } from "@/features/layout/Shell";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { Card, EmptyState, Skeleton } from "@/ui/misc";

type Kind = "image" | "video" | "audio" | "document";
interface Job { id: string; input: string; format: string; kind: Kind; status: "queued" | "running" | "done" | "failed"; progress: number; error: string | null; output: FileEntry | null }
interface Picked { storageId: string; id: string; name: string }
const KIND_ICON = { image: FileImage, video: FileVideo, audio: FileAudio, document: FileText } as const;
const QUALITY = [["Tinggi", 90], ["Sedang", 70], ["Hemat", 45]] as const;
const HEIGHTS = [["Asli", 0], ["1080p", 1080], ["720p", 720], ["480p", 480]] as const;
const SIZES = [["Asli", 0], ["2048 px", 2048], ["1280 px", 1280], ["640 px", 640]] as const;
const CONVERTIBLE = "jpg,jpeg,png,webp,avif,gif,tif,tiff,svg,heic,mp4,mov,mkv,avi,webm,m4v,wmv,flv,3gp,mp3,m4a,wav,flac,ogg,opus,aac,docx,doc,odt,rtf,xlsx,xls,ods,pptx,ppt,odp";

/** Change a file's format. The original stays; the result is a new file next to it. Opens from a file's menu ("Konversi…") or by searching here. */
export default function ConverterPage() {
  const [sp] = useSearchParams(); const qc = useQueryClient();
  const [picked, setPicked] = useState<Picked | null>(() => { const s = sp.get("s"), f = sp.get("f"), n = sp.get("n"); return s && f && n ? { storageId: s, id: f, name: n } : null; });
  const [format, setFormat] = useState(""); const [quality, setQuality] = useState(70); const [maxHeight, setMaxHeight] = useState(0); const [width, setWidth] = useState(0); const [bitrate, setBitrate] = useState(192);
  const [term, setTerm] = useState(""); const [text, setText] = useState("");
  const fm = useQuery({ queryKey: ["conv-formats", picked?.name], queryFn: () => api<{ kind: Kind | null; formats: string[]; ffmpeg: boolean }>(`/converter/formats?name=${encodeURIComponent(picked!.name)}`), enabled: !!picked });
  const found = useQuery({ queryKey: ["conv-find", term], queryFn: () => api<{ items: FileEntry[] }>(`/search?ext=${CONVERTIBLE}&sort=modified&limit=30${term ? `&q=${encodeURIComponent(term)}` : ""}`), enabled: !picked });
  const jobs = useQuery({ queryKey: ["conv-jobs"], queryFn: () => api<{ jobs: Job[] }>("/converter/jobs"), refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === "queued" || j.status === "running") ? 1200 : false) });
  const kind = fm.data?.kind ?? null; const formats = fm.data?.formats ?? [];
  const start = useMutation({
    mutationFn: () => api<Job>("/converter/jobs", { body: { storageId: picked!.storageId, fileId: picked!.id, format, options: kind === "image" ? { quality, width: width || undefined } : kind === "video" ? { quality, maxHeight: maxHeight || undefined } : kind === "audio" ? { bitrate } : undefined } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["conv-jobs"] }); toast.success("Konversi dimulai"); }, onError: (e) => toast.error((e as Error).message),
  });
  const ready = !!picked && !!format && formats.includes(format);
  const needsAudioRate = kind === "audio" || (kind === "video" && ["mp3", "m4a"].includes(format)); const videoOut = kind === "video" && ["mp4", "webm"].includes(format);
  return (
    <>
      <PageHeader title="Konverter" subtitle="Ubah format gambar, video, audio, dan dokumen. File asli tidak berubah." />
      <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto max-w-3xl space-y-4">
        {!picked ? (
          <Card className="space-y-3 p-5">
            <h2 className="text-[15px] font-semibold">1. Pilih file</h2>
            <form onSubmit={(e) => { e.preventDefault(); setTerm(text.trim()); }} className="relative"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input aria-label="Cari file untuk dikonversi" className="pl-9" value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setTerm(""); }} placeholder="Cari berdasarkan nama" /></form>
            {found.isLoading ? <Skeleton className="h-40" /> : !found.data?.items.length ? <EmptyState icon={Repeat} title="Tidak ada file yang cocok" /> : (
              <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
                {found.data.items.filter((f) => !f.isFolder).map((f) => (
                  <li key={`${f.storageId}:${f.id}`}><button className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-[13px] hover:bg-surface-2" onClick={() => { setPicked({ storageId: f.storageId, id: f.id, name: f.name }); setFormat(""); }}>
                    <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span><span className="shrink-0 text-faint">{f.size != null ? formatBytes(f.size) : ""}</span></button></li>
                ))}
              </ul>)}
          </Card>
        ) : (
          <Card className="space-y-5 p-5">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1"><h2 className="text-[15px] font-semibold">Konversi file</h2><p className="truncate text-[13px] text-muted">{picked.name}</p></div>
              <Button size="sm" icon={<X className="size-4" />} onClick={() => { setPicked(null); setFormat(""); }}>Ganti file</Button>
            </div>
            {fm.isLoading ? <Skeleton className="h-24" /> : !formats.length ? (
              <p className="rounded-lg bg-warn-soft p-3 text-[13px] text-warn-ink">{kind === "document" || /\.(docx?|odt|rtf|xlsx?|ods|pptx?|odp)$/i.test(picked.name) ? "Konversi dokumen butuh Collabora Online. Minta admin menyalakan dan mengisi alamatnya di menu Aplikasi." : "Jenis file ini belum bisa dikonversi."}</p>
            ) : (
              <>
                {(kind === "video" || kind === "audio") && fm.data && !fm.data.ffmpeg && <p className="rounded-lg bg-warn-soft p-3 text-[13px] text-warn-ink">ffmpeg belum terpasang di server, jadi video dan audio belum bisa dikonversi.</p>}
                <div><h3 className="mb-2 text-[13px] font-semibold">Ubah menjadi</h3>
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Format tujuan">
                    {formats.map((f) => <button key={f} role="radio" aria-checked={format === f} onClick={() => setFormat(f)} className={cn("min-w-16 rounded-lg border px-3 py-2 text-[13px] font-semibold uppercase", format === f ? "border-primary bg-primary-soft text-primary-ink" : "border-line hover:bg-surface-2")}>{f}</button>)}
                  </div></div>
                {format && kind !== "document" && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    {(kind === "image" || videoOut) && !["png", "gif", "tiff"].includes(format) && <Chips label="Kualitas" value={quality} onChange={setQuality} options={QUALITY} />}
                    {kind === "image" && <Chips label="Ukuran terpanjang" value={width} onChange={setWidth} options={SIZES} />}
                    {(videoOut || (kind === "video" && format === "gif")) && <Chips label="Tinggi video" value={maxHeight} onChange={setMaxHeight} options={HEIGHTS} />}
                    {needsAudioRate && ["mp3", "m4a", "ogg"].includes(format) && <Chips label="Bitrate audio" value={bitrate} onChange={setBitrate} options={[["128 kbps", 128], ["192 kbps", 192], ["320 kbps", 320]]} />}
                  </div>)}
                <Button variant="primary" disabled={!ready} loading={start.isPending} icon={<Repeat className="size-4" />} onClick={() => start.mutate()}>Konversi{format ? ` ke ${format.toUpperCase()}` : ""}</Button>
              </>)}
          </Card>
        )}
        {!!jobs.data?.jobs.length && (
          <Card className="overflow-hidden"><h2 className="border-b border-line px-5 py-3 text-[14px] font-semibold">Riwayat konversi</h2>
            <ul className="divide-y divide-line">
              {jobs.data.jobs.map((j) => { const I = KIND_ICON[j.kind]; return (
                <li key={j.id} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted"><I className="size-4" aria-hidden /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{j.input} → <span className="uppercase">{j.format}</span></p>
                    {j.status === "failed" ? <p className="text-danger-ink">{j.error}</p> : j.status === "done" ? <p className="text-ok-ink">Selesai: {j.output?.name}{j.output?.size != null ? ` (${formatBytes(j.output.size)})` : ""}</p>
                      : <div className="mt-1 flex items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.max(4, Math.round(j.progress * 100))}%` }} /></div><span className="w-9 text-right text-faint">{Math.round(j.progress * 100)}%</span></div>}
                  </div>
                  {j.status === "done" && j.output ? <a href={`/api/v1/files/${j.output.storageId}/${j.output.id}/download`} className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 font-medium hover:bg-surface-2"><Download className="size-3.5" aria-hidden />Unduh</a>
                    : j.status === "done" ? <Check className="size-4 text-ok-ink" aria-hidden /> : j.status === "failed" ? <X className="size-4 text-danger-ink" aria-hidden /> : <Loader2 className="size-4 animate-spin text-faint" aria-label="Berjalan" />}
                </li>); })}
            </ul></Card>)}
      </div></div>
    </>
  );
}

function Chips({ label, value, onChange, options }: { label: string; value: number; onChange: (n: number) => void; options: readonly (readonly [string, number])[] }) {
  return (
    <Field label={label}>{() => (
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
        {options.map(([l, v]) => <button key={l} role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={cn("rounded-lg border px-3 py-1.5 text-[13px] font-medium", value === v ? "border-primary bg-primary-soft text-primary-ink" : "border-line hover:bg-surface-2")}>{l}</button>)}
      </div>)}</Field>
  );
}
