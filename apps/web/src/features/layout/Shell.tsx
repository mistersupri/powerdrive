import type { NotificationDto, StorageConnectionDto } from "@superdrive/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Repeat, NotebookPen, Package, Plug, Plus, Activity, ArrowRightLeft, Bell, Check, ChevronRight, ChevronsUpDown, Clock, Columns2, FolderOpen, Images, SlidersHorizontal, HardDrive, LayoutDashboard, Link2, LogOut, Menu as MenuIcon, Moon, Search, Settings, Star, Sun, Trash2, Users, X, Globe, Zap } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { Toaster } from "sonner";
import { api, onUnauthorized, setWorkspaceId } from "@/lib/api";
import { NameDialog } from "@/features/files/dialogs";
import { useApps } from "@/features/apps/appsApi";
import { DownloadHost } from "@/features/files/DownloadDialog";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/format";
import { queryClient } from "@/lib/query";
import { useMe, useWorkspace } from "@/features/auth/useAuth";
import { connectTransfers, disconnectTransfers, transferStore } from "@/features/transfers/store";
import { FloatingProgress } from "@/features/transfers/FloatingProgress";
import { Avatar, Skeleton } from "@/ui/misc";
import { IconButton } from "@/ui/Button";
import { useMenu } from "@/ui/Menu";
import { Logo } from "./Logo";
import { GlobalSearch } from "./GlobalSearch";
import { MfaCard, useMfaStatus } from "@/features/settings/Mfa";
import { useIdleLogout } from "@/lib/useIdleLogout";
import { startNativeProgress } from "@/lib/nativeProgress";
import { startTransfer } from "@/features/files/transferApi";
import { DRAG_MIME } from "@/features/files/dnd";
import { toast } from "sonner";
import { useTheme } from "./theme";
import { usePersistentState } from "@/lib/usePersistentState";
import { Presence } from "@/ui/Presence";
import { isAndroidApp } from "@/lib/platform";
import { FolderTree } from "@/features/files/FolderTree";
import { useFolder } from "@/features/files/useFolder";

export function useStorages() {
  return useQuery({ queryKey: ["storages"], queryFn: () => api<StorageConnectionDto[]>("/storages"), staleTime: 15_000 });
}

const item = "press group relative flex h-9 items-center pointer-coarse:h-11 gap-3 rounded-lg px-3 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink";
const active = "bg-primary-soft text-primary-ink hover:bg-primary-soft";

function NavItem({ to, icon: Icon, children, badge, end, trailing }: { trailing?: ReactNode; to: string; icon: typeof Search; children: ReactNode; badge?: number; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cn(item, isActive && active)}>
      {({ isActive }) => (<>
        {isActive && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-primary" aria-hidden />}
        <Icon className="size-[18px] shrink-0" aria-hidden />
        <span className="flex-1 truncate">{children}</span>
        {trailing}
        {!!badge && <span className="tnum rounded-full bg-primary px-1.5 text-[11px] leading-[18px] font-semibold text-white">{badge}</span>}
      </>)}
    </NavLink>
  );
}
const Section = ({ children }: { children: ReactNode }) => <div className="mt-5 mb-1.5 px-3 text-[11px] font-semibold tracking-wider text-muted uppercase">{children}</div>;

const PROVIDER_DOT: Record<string, string> = { GOOGLE_DRIVE: "bg-[#4285F4]", TELEGRAM: "bg-[#229ED9]", ONEDRIVE: "bg-[#0078D4]", DROPBOX: "bg-[#0061FF]", LOCAL: "bg-ok-ink", S3: "bg-warn-ink", SMB: "bg-violet-ink", SFTP: "bg-primary-ink", WEBDAV: "bg-danger-ink" };

/** Folder tree of the built-in storage, nested under "Semua file" so any folder is one click away from anywhere. */
function SidebarTree({ storageId }: { storageId: string }) {
  const nav = useNavigate(); const loc = useLocation(); const onFiles = loc.pathname === "/files";
  const current = onFiles ? new URLSearchParams(loc.search).get("f") ?? "root" : "";
  const folder = useFolder(onFiles ? storageId : "", current || "root").folder;
  return <FolderTree hideRoot storageId={storageId} rootLabel="Semua file" current={current} pathIds={onFiles ? (folder?.path ?? []).map((c) => c.id) : []}
    onNavigate={(id) => nav(id === "root" ? "/files" : `/files?f=${encodeURIComponent(id)}`)}
    onDrop={(target, p, copy) => { void startTransfer(copy ? "COPY" : "MOVE", p.storageId, p.ids, { storageId, folderId: target, folderName: "folder tujuan" }).catch((er) => toast.error((er as Error).message)); }} />;
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const storages = useStorages().data ?? [];
  const { isAdmin } = useWorkspace(); const [treeOpen, setTreeOpen] = usePersistentState<boolean>("sd-sidebar-tree", true); const home = storages.find((s) => s.isDefault && s.status === "CONNECTED");
  const activeCount = transferStore.use((s) => s.jobs.filter((j) => ["QUEUED", "VALIDATING", "RUNNING", "RETRYING", "VERIFYING"].includes(j.status)).length);
  return (
    <nav aria-label="Navigasi utama" className="flex h-full flex-col" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) onNavigate?.(); }}>
      <div className="px-5 pt-5 pb-3"><Logo /></div>
      <WorkspaceSwitcher />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <NavItem to="/" end icon={LayoutDashboard}>Beranda</NavItem>
        <Section>Berkas</Section>
        <NavItem to="/files" icon={FolderOpen} trailing={home && <button type="button" aria-label={treeOpen ? "Ciutkan pohon folder" : "Buka pohon folder"} aria-expanded={treeOpen} className="grid size-6 place-items-center rounded-md text-muted hover:bg-line hover:text-ink" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setTreeOpen(!treeOpen); }}><ChevronRight className={cn("size-4 transition-transform", treeOpen && "rotate-90")} /></button>}>Semua file</NavItem>
        {home && treeOpen && <SidebarTree storageId={home.id} />}
        <NavItem to="/recent" icon={Clock}>Terbaru</NavItem>
        <NavItem to="/media" icon={Images}>Media</NavItem>
        <NavItem to="/starred" icon={Star}>Berbintang</NavItem>
        <NavItem to="/shared" icon={Users}>Dibagikan ke saya</NavItem>
        <NavItem to="/shares" icon={Link2}>Tautan berbagi</NavItem>
        <NavItem to="/trash" icon={Trash2}>Sampah</NavItem>
        <Section>Penyimpanan</Section>
        {storages.filter((s) => !s.isDefault).map((s) => (
          <NavLink key={s.id} to={`/s/${s.id}`} className={({ isActive }) => cn(item, "h-8 pointer-coarse:h-11", isActive && active)}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_MIME)) { e.preventDefault(); e.currentTarget.classList.add("ring-2", "ring-primary"); } }}
            onDragLeave={(e) => e.currentTarget.classList.remove("ring-2", "ring-primary")}
            onDrop={(e) => { e.currentTarget.classList.remove("ring-2", "ring-primary"); const raw = e.dataTransfer.getData(DRAG_MIME); if (!raw) return; e.preventDefault(); const p = JSON.parse(raw); void startTransfer(e.altKey ? "COPY" : "MOVE", p.storageId, p.ids, { storageId: s.id, folderId: "root", folderName: s.name }).catch((er) => toast.error((er as Error).message)); }}>
            <span className={cn("ml-1.5 size-2 shrink-0 rounded-full", PROVIDER_DOT[s.provider] ?? "bg-faint", s.status !== "CONNECTED" && "opacity-40")} aria-hidden />
            <span className="flex-1 truncate">{s.name}</span>
            {s.status !== "CONNECTED" && <span className="size-1.5 rounded-full bg-warn-ink" title="Perlu perhatian" role="img" aria-label="Perlu perhatian" />}
          </NavLink>
        ))}
        <NavItem to="/storage" icon={HardDrive}>Kelola penyimpanan</NavItem>
        <Section>Operasi</Section>
        <NavItem to="/transfers" icon={ArrowRightLeft} badge={activeCount}>Transfer</NavItem>
        <NavItem to="/dual" icon={Columns2}>Salin dua panel</NavItem>
        <NavItem to="/automations" icon={Zap}>Otomasi</NavItem>
        <AppNav />
        {isAdmin && <NavItem to="/activity" icon={Activity}>Log aktivitas</NavItem>}
        <Section>Workspace</Section>
        <NavItem to="/members" icon={Users}>Anggota</NavItem>
        <NavItem to="/settings" icon={Settings}>Profil</NavItem>
        {/* System and website settings exist on the website only: the Android app never shows them. */}
        {useWorkspace().user?.isSuperAdmin && !isAndroidApp() && <><NavItem to="/admin/system" icon={SlidersHorizontal}>Pengaturan sistem</NavItem><NavItem to="/admin/website" icon={Globe}>Pengaturan website</NavItem></>}
      </div>
    </nav>
  );
}

/** The handful of places people go to all day, one thumb away. Everything else is in the drawer opened from the header. */
function BottomNav() {
  // The Android app has its own native bottom bar.
  if (isAndroidApp()) return null;
  const loc = useLocation(); const active = transferStore.use((s) => s.jobs.filter((j) => ["QUEUED", "VALIDATING", "RUNNING", "RETRYING", "VERIFYING"].includes(j.status)).length);
  const items: { to: string; label: string; icon: typeof Search; on: boolean; badge?: number }[] = [
    { to: "/", label: "Beranda", icon: LayoutDashboard, on: loc.pathname === "/" },
    { to: "/files", label: "File", icon: FolderOpen, on: loc.pathname.startsWith("/files") || loc.pathname.startsWith("/s/") || loc.pathname.startsWith("/recent") || loc.pathname.startsWith("/starred") || loc.pathname.startsWith("/trash") },
    { to: "/media", label: "Media", icon: Images, on: loc.pathname.startsWith("/media") },
    { to: "/shared", label: "Berbagi", icon: Users, on: loc.pathname.startsWith("/shared") || loc.pathname.startsWith("/shares") },
    { to: "/transfers", label: "Transfer", icon: ArrowRightLeft, on: loc.pathname.startsWith("/transfers") || loc.pathname.startsWith("/dual"), badge: active },
  ];
  const cell = "press relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors focus-visible:bg-surface-2 focus-visible:outline-none";
  return (
    <nav aria-label="Navigasi bawah" className="relative grid shrink-0 grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
      {/* One indicator that slides to the active tab, instead of one that blinks on and off per tab. */}
      <span aria-hidden className="pointer-events-none absolute top-0 left-0 h-0.5 w-1/5 transition-[transform,opacity] duration-300 ease-[var(--ease-drawer)]" style={{ transform: `translateX(${Math.max(0, items.findIndex((i) => i.on)) * 100}%)`, opacity: items.some((i) => i.on) ? 1 : 0 }}><span className="mx-auto block h-full w-8 rounded-b bg-primary" /></span>
      {items.map((it) => (
        <NavLink key={it.to} to={it.to} aria-current={it.on ? "page" : undefined} className={cn(cell, it.on ? "text-primary-ink" : "text-muted active:bg-surface-2")}>
          <span className="relative"><it.icon className="size-[22px]" aria-hidden />{!!it.badge && <span className="tnum absolute -top-1.5 -right-2.5 grid min-w-[16px] place-items-center rounded-full bg-primary px-1 text-[10px] leading-4 font-semibold text-white" aria-label={`${it.badge} berjalan`}>{it.badge}</span>}</span>
          <span className="max-w-full truncate">{it.label}</span>
        </NavLink>))}
    </nav>
  );
}

/** Shown instead of the app while the administrator requires two-step verification and this account has none yet. */
function MfaGate() {
  return (
    <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto max-w-2xl space-y-4"><h1 className="text-[20px] font-bold">Satu langkah lagi</h1><MfaCard forced /></div></div>
  );
}

/** Switched-on apps in the sidebar (Catatan, and plugins that declare a menu entry), then the page that manages them. */
function AppNav() {
  const apps = useApps().data?.apps ?? []; const { isAdmin } = useWorkspace(); const shown = apps.filter((a) => a.enabled && a.nav);
  if (!shown.length && !isAdmin) return null;
  return (<>
    <Section>Aplikasi</Section>
    {shown.map((a) => <NavItem key={a.id} to={a.route} icon={a.kind === "builtin" ? ({ repeat: Repeat, globe: Globe } as Record<string, typeof NotebookPen>)[a.icon ?? ""] ?? NotebookPen : Plug}>{a.name}</NavItem>)}
    <NavItem to="/apps" icon={Package} end>{isAdmin ? "Kelola aplikasi" : "Semua aplikasi"}</NavItem>
  </>);
}

function WorkspaceSwitcher() {
  const me = useMe().data; const { workspace } = useWorkspace(); const menu = useMenu(); const nav = useNavigate(); const [creating, setCreating] = useState(false);
  const switchTo = (id: string) => { setWorkspaceId(id); queryClient.clear(); disconnectTransfers(); connectTransfers(); nav("/"); location.reload(); };
  if (!me || !workspace) return <div className="px-4 pb-2"><Skeleton className="h-10" /></div>;
  return (
    <div className="px-3 pb-2">
      <button className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-2"
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); menu.open(r.left, r.bottom + 4, [
          ...me.workspaces.map((w) => ({ label: w.name, icon: w.id === workspace.id ? <Check /> : undefined, onSelect: () => { if (w.id !== workspace.id) { setWorkspaceId(w.id); queryClient.clear(); disconnectTransfers(); connectTransfers(); nav("/"); location.reload(); } } })),
          { label: "Workspace baru…", icon: <Plus />, divider: true, onSelect: () => setCreating(true) },
        ]); }}>
        <span className="grid size-7 place-items-center rounded-md bg-navy text-[12px] font-bold text-white">{workspace.name[0]?.toUpperCase()}</span>
        <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold">{workspace.name}</span><span className="block text-[11px] text-muted">{({ OWNER: "Pemilik", ADMIN: "Admin", MEMBER: "Anggota", VIEWER: "Pembaca" } as const)[workspace.role]}</span></span>
        <ChevronsUpDown className="size-4 text-muted" aria-hidden />
      </button>
      {menu.element}
      <NameDialog open={creating} title="Workspace baru" label="Nama workspace" action="Buat" onClose={() => setCreating(false)}
        onSubmit={async (name) => { const w = await api<{ id: string }>("/workspaces", { body: { name } }); switchTo(w.id); }} />
    </div>
  );
}

/** Title bar used by every page: title, subtitle, page actions, then global search + notifications + account. */
export function PageHeader({ title, subtitle, actions, onMenu }: { title: string; subtitle?: string; actions?: ReactNode; onMenu?: () => void }) {
  const ctx = useShell();
  return (
    <header className="flex min-h-[68px] flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-3 sm:px-8">
      <IconButton label="Buka menu" className="lg:hidden" onClick={onMenu ?? ctx.openMenu}><MenuIcon className="size-5" /></IconButton>
      <div className="min-w-0 flex-1">
        <h1 className="text-[20px] leading-tight font-bold break-words sm:truncate">{title}</h1>
        {subtitle && <p className="text-[13px] leading-snug text-muted max-sm:hidden sm:truncate">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
      <div className="flex items-center gap-2"><GlobalSearch /><Notifications /><AccountMenu /></div>
    </header>
  );
}

function Notifications() {
  const qc = useQueryClient(); const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ["notifications"], queryFn: () => api<{ items: NotificationDto[]; unread: number }>("/notifications"), refetchInterval: 60_000, staleTime: 20_000 });
  useEffect(() => {
    if (!open) return;
    const d = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("mousedown", d); addEventListener("keydown", k); return () => { removeEventListener("mousedown", d); removeEventListener("keydown", k); };
  }, [open]);
  const unread = q.data?.unread ?? 0;
  return (
    <div ref={ref} className="relative">
      <IconButton label={unread ? `Notifikasi, ${unread} belum dibaca` : "Notifikasi"} onClick={() => { setOpen((o) => !o); if (!open && unread) void api("/notifications/read", { body: {} }).then(() => qc.invalidateQueries({ queryKey: ["notifications"] })); void qc.invalidateQueries({ queryKey: ["notifications"] }); }} className="bg-surface-2">
        <Bell className="size-[18px]" />
        {unread > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-danger ring-2 ring-surface-2" aria-hidden />}
      </IconButton>
      {open && (
        <div role="dialog" aria-label="Notifikasi" style={{ "--pop-origin": "top right" } as React.CSSProperties} className="anim-pop z-50 rounded-xl border border-line bg-surface shadow-float max-sm:fixed max-sm:inset-x-3 max-sm:top-[4.75rem] sm:absolute sm:right-0 sm:mt-2 sm:w-[360px]">
          <div className="border-b border-line px-4 py-3 text-[14px] font-semibold">Notifikasi</div>
          <ul className="scroll-thin max-h-[min(420px,calc(100dvh-10rem))] divide-y divide-line overflow-y-auto">
            {q.data?.items.length ? q.data.items.map((n) => (
              <li key={n.id} className="px-4 py-3"><p className="text-[13px] font-medium">{n.title}</p><p className="text-[12px] text-muted">{n.message}</p><p className="mt-0.5 text-[11px] text-faint">{timeAgo(n.createdAt)}</p></li>
            )) : <li className="px-4 py-10 text-center text-[13px] text-muted">Belum ada notifikasi.</li>}
          </ul>
        </div>)}
    </div>
  );
}

function AccountMenu() {
  const { user } = useWorkspace(); const menu = useMenu(); const nav = useNavigate(); const { theme, toggle } = useTheme();
  return (<>
    <button aria-label="Menu akun" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); menu.open(r.right - 200, r.bottom + 6, [
      { label: user?.email ?? "", onSelect: () => {}, disabled: true },
      { label: theme === "dark" ? "Tema terang" : "Tema gelap", icon: theme === "dark" ? <Sun /> : <Moon />, onSelect: toggle, divider: true },
      { label: "Profil", icon: <Settings />, onSelect: () => nav("/settings") },
      { label: "Keluar", icon: <LogOut />, danger: true, divider: true, onSelect: async () => { await api("/auth/logout", { body: {} }).catch(() => {}); disconnectTransfers(); queryClient.clear(); nav("/login", { replace: true }); } },
    ]); }} className="rounded-full transition-transform active:scale-95"><Avatar name={user?.name ?? "?"} /></button>
    {menu.element}
  </>);
}

import { createContext, useContext } from "react";
const ShellCtx = createContext<{ openMenu: () => void }>({ openMenu: () => {} });
const useShell = () => useContext(ShellCtx);

export function AppShell() {
  const me = useMe(); const nav = useNavigate(); const loc = useLocation(); const [drawer, setDrawer] = useState(false);
  const mfa = useMfaStatus(); const mfaGate = !!mfa.data?.required && !mfa.data.enabled;
  useIdleLogout(me.data?.policy?.idleTimeoutMinutes ?? 0);
  useEffect(() => startNativeProgress(), []);
  useEffect(() => onUnauthorized(() => { queryClient.clear(); nav(`/login?next=${encodeURIComponent(loc.pathname)}`, { replace: true }); }), [nav, loc.pathname]);
  useEffect(() => { if (me.data) { connectTransfers(); return disconnectTransfers; } }, [me.data]);
  useEffect(() => setDrawer(false), [loc.pathname]);

  if (me.isLoading) return <div className="grid h-dvh place-items-center"><div className="flex items-center gap-3 text-muted"><Logo /></div></div>;
  if (me.isError) {
    // An expired session simply goes back to sign-in. Anything else (an account in no workspace, a server problem) says so, instead of looking like nothing happened.
    const st = (me.error as { status?: number } | null)?.status;
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}${st && st !== 401 ? `&error=${st === 403 ? "no_workspace" : "load"}` : ""}`} replace />;
  }
  return (
    <ShellCtx.Provider value={{ openMenu: () => setDrawer(true) }}>
      <DownloadHost />
      <div className="flex h-dvh">
        <aside className="hidden w-60 shrink-0 border-r border-line bg-surface lg:block"><Sidebar /></aside>
        <Presence show={drawer} exitMs={230}>{(closing) => (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
            <div data-closing={closing || undefined} className="anim-fade absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
            <aside data-closing={closing || undefined} className="anim-drawer absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-surface shadow-float"><IconButton label="Tutup menu" className="absolute top-4 right-3 z-10" onClick={() => setDrawer(false)}><X className="size-5" /></IconButton><Sidebar onNavigate={() => setDrawer(false)} /></aside>
          </div>)}</Presence>
        <div className="flex min-w-0 flex-1 flex-col">
          <div key={loc.pathname} className="anim-page flex min-h-0 flex-1 flex-col">{mfaGate ? <MfaGate /> : <Outlet />}</div>
          {!mfaGate && <BottomNav />}
        </div>
        <FloatingProgress />
        <Toaster position="bottom-left" mobileOffset={{ bottom: isAndroidApp() ? 16 : 76 }} toastOptions={{ classNames: { toast: "!rounded-xl !border-line !bg-surface !text-ink !shadow-float" } }} />
      </div>
    </ShellCtx.Provider>
  );
}
