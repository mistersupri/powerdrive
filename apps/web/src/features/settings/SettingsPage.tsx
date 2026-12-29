import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Smartphone } from "lucide-react";
import { Link } from "react-router";
import { inAndroidApp } from "./AndroidSettings";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, getWorkspaceId } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/features/auth/useAuth";
import { PageHeader } from "@/features/layout/Shell";
import { ThemePicker } from "./ThemePicker";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";
import { Card } from "@/ui/misc";
import { MfaCard } from "./Mfa";

/** Inside the Android app only: the app has its own settings, on their own pages. */
function AppSettingsLink() {
  if (!inAndroidApp()) return null;
  return (
    <Link to="/app" className="flex min-h-16 items-center gap-3 rounded-xl border border-line bg-surface px-5 py-3 transition-colors hover:bg-surface-2">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-ink"><Smartphone className="size-5" aria-hidden /></span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">Pengaturan aplikasi Android</span><span className="block text-[13px] text-muted">Cadangan foto, kunci aplikasi, album privat, pembaruan</span></span>
      <ChevronRight className="size-4 text-faint" aria-hidden />
    </Link>
  );
}

export default function SettingsPage() {
  const { user, workspace, isAdmin } = useWorkspace(); const qc = useQueryClient();
  const [cur, setCur] = useState(""); const [next, setNext] = useState(""); const [busy, setBusy] = useState(false);
  const [wsName, setWsName] = useState(workspace?.name ?? "");
  const [name, setName] = useState(user?.name ?? ""); const [saving, setSaving] = useState(false);
  useEffect(() => setName(user?.name ?? ""), [user?.name]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Profil" subtitle="Nama, tampilan, kata sandi, dan keamanan akun Anda." />
      <div className="scroll-thin flex-1 overflow-y-auto p-4 sm:p-8">
        <div className="mx-auto max-w-2xl space-y-6">
          <Card className="p-6"><h2 className="mb-3 text-[15px] font-semibold">Edit profil</h2>
            <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setSaving(true); try { await api("/auth/profile", { method: "PATCH", body: { name: name.trim() } }); await qc.invalidateQueries({ queryKey: ["me"] }); toast.success("Profil disimpan"); } catch (err) { toast.error((err as Error).message); } setSaving(false); }}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nama">{(id) => <Input id={id} required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
                <Field label="Email" hint="Email dipakai untuk masuk, jadi tidak bisa diubah di sini.">{(id) => <Input id={id} readOnly value={user?.email ?? ""} />}</Field>
              </div>
              <Button type="submit" variant="primary" loading={saving} disabled={!name.trim() || name.trim() === (user?.name ?? "")}>Simpan profil</Button></form></Card>
          <Card className="p-6"><h2 className="mb-1 text-[15px] font-semibold">Tampilan</h2><p className="mb-4 text-[13px] text-muted">Pilih tema bawaan atau buat sendiri. Tema pribadi tersimpan di akun Anda dan ikut ke perangkat lain.</p><ThemePicker /></Card>
          <AppSettingsLink />
          <MfaCard />
          <Card className="p-6"><h2 className="mb-3 text-[15px] font-semibold">Ubah kata sandi</h2>
            <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await api("/auth/change-password", { body: { currentPassword: cur, newPassword: next } }); toast.success("Kata sandi diubah. Sesi di perangkat lain dikeluarkan."); setCur(""); setNext(""); } catch (er) { toast.error((er as Error).message); } finally { setBusy(false); } }}>
              <Field label="Kata sandi saat ini">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />}</Field>
              <Field label="Kata sandi baru" hint="Minimal 8 karakter.">{(id) => <Input id={id} type="password" autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
              <Button type="submit" variant="primary" loading={busy}>Simpan kata sandi</Button></form></Card>
          {isAdmin && <Card className="p-6"><h2 className="mb-3 text-[15px] font-semibold">Workspace</h2>
            <form className="flex items-end gap-3" onSubmit={async (e) => { e.preventDefault(); try { await api(`/workspaces/${getWorkspaceId()}`, { method: "PATCH", body: { name: wsName } }); toast.success("Nama workspace diperbarui"); await qc.invalidateQueries({ queryKey: ["me"] }); } catch (er) { toast.error((er as Error).message); } }}>
              <div className="flex-1"><Field label="Nama workspace">{(id) => <Input id={id} value={wsName} onChange={(e) => setWsName(e.target.value)} />}</Field></div><Button type="submit">Simpan</Button></form></Card>}
        </div>
      </div>
    </div>
  );
}
