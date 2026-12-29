import type { ThemeBase, ThemeColors } from "@superdrive/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Film, FolderOpen, Play, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { paintTheme, snapshotTheme } from "@/features/layout/theme";
import { Skeleton } from "@/ui/misc";

interface Site { slug: string; title: string; tagline: string; about: string; layout: "grid" | "masonry" | "rows"; allowDownload: boolean; folderName: string; theme: { id: string; name: string; base: ThemeBase; colors: ThemeColors } }
interface Item { id: string; name: string; kind: "folder" | "image" | "video"; size: number | null; thumb: boolean }
interface Listing { items: Item[]; folder: { id: string; name: string; root: boolean } }
const pretty = (n: string) => n.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();

/** A published microsite: no sign-in, no app chrome. The page wears the theme its owner picked, and gives it back when you leave. */
export default function PublicSitePage() {
  const { slug = "" } = useParams(); const base = `/public/sites/${encodeURIComponent(slug)}`; const raw = `/api/v1${base}`;
  const [path, setPath] = useState<{ id: string; name: string }[]>([]); const folderId = path.at(-1)?.id ?? "root";
  const [open, setOpen] = useState<number | null>(null);
  const site = useQuery({ queryKey: ["site", slug], queryFn: () => api<Site>(base), retry: false, staleTime: 60_000 });
  const list = useQuery({ queryKey: ["site-list", slug, folderId], queryFn: () => api<Listing>(`${base}/list?folderId=${encodeURIComponent(folderId)}`), enabled: !!site.data, retry: false });
  useEffect(() => { const t = site.data?.theme; if (!t) return; const undo = snapshotTheme(); paintTheme({ id: `site-${t.id}`, base: t.base, colors: t.colors }); return undo; }, [site.data?.theme]);
  useEffect(() => { if (site.data) document.title = site.data.title; }, [site.data]);
  const items = list.data?.items ?? []; const folders = items.filter((i) => i.kind === "folder"); const media = useMemo(() => items.filter((i) => i.kind !== "folder"), [items]);
  const s = site.data;

  if (site.isError) return <div className="grid min-h-dvh place-items-center bg-canvas p-6 text-center text-ink"><div><h1 className="text-xl font-semibold">Halaman tidak ditemukan</h1><p className="mt-1 text-[14px] text-muted">Tautan ini salah, belum diterbitkan, atau sudah dimatikan pemiliknya.</p></div></div>;
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <header className="mx-auto max-w-6xl px-4 pt-10 pb-6 sm:px-8 sm:pt-16">
        {!s ? <Skeleton className="h-16 max-w-md" /> : (<>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-5xl">{s.title}</h1>
          {s.tagline && <p className="mt-2 max-w-2xl text-[16px] text-muted sm:text-lg">{s.tagline}</p>}
          {s.about && !path.length && <p className="mt-5 max-w-2xl whitespace-pre-line text-[14px] leading-relaxed text-muted">{s.about}</p>}
        </>)}
        {path.length > 0 && s && (
          <nav aria-label="Album" className="mt-6 flex flex-wrap items-center gap-1 text-[14px]">
            <button className="rounded px-1.5 py-0.5 text-primary-ink hover:underline" onClick={() => setPath([])}>Semua</button>
            {path.map((c, i) => <span key={c.id} className="flex items-center gap-1"><ChevronRight className="size-3.5 text-faint" aria-hidden />{i === path.length - 1 ? <span className="font-medium">{c.name}</span> : <button className="rounded px-1.5 py-0.5 text-primary-ink hover:underline" onClick={() => setPath(path.slice(0, i + 1))}>{c.name}</button>}</span>)}
          </nav>)}
      </header>
      <main className="mx-auto max-w-6xl px-4 pb-16 sm:px-8">
        {list.isLoading || !s ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="aspect-square" />)}</div> : (
          <>
            {folders.length > 0 && (
              <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {folders.map((f) => (
                  <button key={f.id} onClick={() => setPath([...path, { id: f.id, name: f.name }])} className="group flex items-center gap-3 rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-line-strong hover:bg-surface-2">
                    <FolderOpen className="size-6 shrink-0 text-primary-ink" aria-hidden /><span className="min-w-0 truncate text-[14px] font-medium">{f.name}</span>
                  </button>))}
              </div>)}
            {!media.length && !folders.length && <p className="py-16 text-center text-[14px] text-muted">Belum ada foto atau video di sini.</p>}
            {s.layout === "masonry" ? <div className="columns-2 gap-3 sm:columns-3 lg:columns-4 [&>*]:mb-3">{media.map((m, i) => <Tile key={m.id} m={m} raw={raw} onOpen={() => setOpen(i)} cls="block w-full break-inside-avoid" img="w-full" />)}</div>
              : s.layout === "rows" ? <div className="flex flex-wrap gap-3 [&>*]:h-44 [&>*]:grow sm:[&>*]:h-56">{media.map((m, i) => <Tile key={m.id} m={m} raw={raw} onOpen={() => setOpen(i)} cls="relative" img="h-full w-full object-cover" />)}</div>
              : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{media.map((m, i) => <Tile key={m.id} m={m} raw={raw} onOpen={() => setOpen(i)} cls="aspect-square" img="h-full w-full object-cover" />)}</div>}
          </>)}
      </main>
      <footer className="border-t border-line py-6 text-center text-[12px] text-faint">Dibuat dengan SuperDrive</footer>
      {open !== null && s && media[open] && <Lightbox items={media} index={open} raw={raw} download={s.allowDownload} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Tile({ m, raw, onOpen, cls, img }: { m: Item; raw: string; onOpen: () => void; cls: string; img: string }) {
  const [bad, setBad] = useState(false);
  return (
    <button onClick={onOpen} aria-label={`${m.kind === "video" ? "Putar" : "Buka"} ${pretty(m.name)}`} className={cn("group relative overflow-hidden rounded-xl bg-surface-2", cls)}>
      {bad || !m.thumb ? <span className="grid aspect-[4/3] h-full w-full place-items-center text-faint"><Film className="size-8" aria-hidden /></span>
        : <img src={`${raw}/files/${encodeURIComponent(m.id)}/thumbnail?s=640`} alt={pretty(m.name)} loading="lazy" decoding="async" onError={() => setBad(true)} className={cn("transition-transform duration-300 group-hover:scale-[1.03]", img)} />}
      {m.kind === "video" && <span className="absolute inset-0 grid place-items-center"><span className="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm"><Play className="size-5 translate-x-px fill-current" aria-hidden /></span></span>}
    </button>
  );
}

function Lightbox({ items, index, raw, download, onIndex, onClose }: { items: Item[]; index: number; raw: string; download: boolean; onIndex: (i: number) => void; onClose: () => void }) {
  const m = items[index]!; const go = useCallback((d: number) => onIndex((index + d + items.length) % items.length), [index, items.length, onIndex]);
  const ref = useRef<HTMLDivElement>(null); const touch = useRef<number | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", k); const prev = document.body.style.overflow; document.body.style.overflow = "hidden"; ref.current?.focus();
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [go, onClose]);
  const file = `${raw}/files/${encodeURIComponent(m.id)}`;
  const btn = "grid size-10 place-items-center rounded-full bg-white/10 text-white backdrop-blur hover:bg-white/20";
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={pretty(m.name)} className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white outline-none"
      onTouchStart={(e) => { touch.current = e.touches[0]!.clientX; }} onTouchEnd={(e) => { if (touch.current == null) return; const dx = e.changedTouches[0]!.clientX - touch.current; touch.current = null; if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1); }}>
      <div className="flex items-center gap-2 p-3">
        <p className="min-w-0 flex-1 truncate px-2 text-[14px] font-medium">{pretty(m.name)} <span className="ml-2 text-[12px] text-white/60">{index + 1} / {items.length}</span></p>
        {download && <a href={`${file}/download`} aria-label="Unduh" className={btn}><Download className="size-5" aria-hidden /></a>}
        <button onClick={onClose} aria-label="Tutup" className={btn}><X className="size-5" aria-hidden /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4 sm:px-14">
        {items.length > 1 && <button onClick={() => go(-1)} aria-label="Sebelumnya" className={cn(btn, "absolute left-2 z-10 max-sm:hidden")}><ChevronLeft className="size-5" aria-hidden /></button>}
        {m.kind === "video" ? <video key={m.id} src={`${file}/preview`} controls autoPlay playsInline className="max-h-full max-w-full rounded-lg" />
          : <img key={m.id} src={`${file}/thumbnail?s=2048`} alt={pretty(m.name)} className="max-h-full max-w-full rounded-lg object-contain" />}
        {items.length > 1 && <button onClick={() => go(1)} aria-label="Berikutnya" className={cn(btn, "absolute right-2 z-10 max-sm:hidden")}><ChevronRight className="size-5" aria-hidden /></button>}
      </div>
    </div>
  );
}
