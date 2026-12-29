import { builtinTheme, cleanThemeInput, type ThemeBase, type ThemeColors } from "@superdrive/shared";
import { audit } from "../lib/audit.ts";
import { badRequest, forbidden, notFound } from "../lib/errors.ts";
import { db, now } from "../db.ts";
import { newId } from "../lib/crypto.ts";
import type { AuthCtx } from "./permissions.ts";

/** Custom themes: personal ones are the creator's alone; a theme an admin shares is offered to everyone in the workspace. The stock and built-in themes live in the shared package. */
export interface ThemeRow { id: string; name: string; base: ThemeBase; colors: ThemeColors; shared: boolean; mine: boolean }
const MAX_PERSONAL = 20; const MAX_SHARED = 20;
const isAdmin = (ctx: AuthCtx) => ctx.role === "OWNER" || ctx.role === "ADMIN";
const dto = (r: any, ctx: AuthCtx): ThemeRow => ({ id: r.id, name: r.name, base: r.base, colors: JSON.parse(r.colors), shared: !!r.shared, mine: r.user_id === ctx.userId });

export const listThemes = (ctx: AuthCtx): ThemeRow[] =>
  db.all<any>("SELECT * FROM themes WHERE workspace_id = ? AND (shared = 1 OR user_id = ?) ORDER BY shared DESC, name COLLATE NOCASE", ctx.workspaceId, ctx.userId).map((r) => dto(r, ctx));

/** A theme anyone in the workspace may use (a shared one), for pages that are not signed in, such as a microsite. */
export function sharedTheme(workspaceId: string, id: string) {
  const r = db.get<any>("SELECT * FROM themes WHERE id = ? AND workspace_id = ? AND shared = 1", id, workspaceId);
  return r ? { id: r.id, name: r.name as string, base: r.base as ThemeBase, colors: JSON.parse(r.colors) as ThemeColors } : null;
}
export const themeById = (workspaceId: string, id: string) => builtinTheme(id) ?? sharedTheme(workspaceId, id);

export function saveTheme(ctx: AuthCtx, input: unknown, shared: boolean, id?: string): ThemeRow {
  const v = cleanThemeInput(input); if (!v.ok) throw badRequest(v.error);
  if (shared && !isAdmin(ctx)) throw forbidden("Hanya admin yang dapat membagikan tema ke seluruh workspace.");
  const cur = id ? db.get<any>("SELECT * FROM themes WHERE id = ? AND workspace_id = ?", id, ctx.workspaceId) : null;
  if (id) {
    if (!cur || (!cur.shared && cur.user_id !== ctx.userId)) throw notFound("Tema tidak ditemukan.");
    if (cur.shared && !isAdmin(ctx)) throw forbidden("Hanya admin yang dapat mengubah tema workspace.");
    db.run("UPDATE themes SET name = ?, base = ?, colors = ?, shared = ?, updated_at = ? WHERE id = ?", v.name, v.base, JSON.stringify(v.colors), shared ? 1 : 0, now(), id);
    return dto(db.get<any>("SELECT * FROM themes WHERE id = ?", id), ctx);
  }
  const count = db.get<{ n: number }>("SELECT COUNT(*) n FROM themes WHERE workspace_id = ? AND " + (shared ? "shared = 1" : "shared = 0 AND user_id = ?"), ...(shared ? [ctx.workspaceId] : [ctx.workspaceId, ctx.userId]))!.n;
  if (count >= (shared ? MAX_SHARED : MAX_PERSONAL)) throw badRequest(`Maksimal ${shared ? MAX_SHARED : MAX_PERSONAL} tema ${shared ? "workspace" : "pribadi"}. Hapus yang tidak dipakai dulu.`);
  const nid = newId(); const t = now();
  db.run("INSERT INTO themes(id,workspace_id,user_id,shared,name,base,colors,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)", nid, ctx.workspaceId, ctx.userId, shared ? 1 : 0, v.name, v.base, JSON.stringify(v.colors), t, t);
  if (shared) audit({ workspaceId: ctx.workspaceId, userId: ctx.userId, action: "theme.share", resourceType: "theme", resourceId: nid, metadata: { name: v.name }, ip: ctx.ip });
  return dto(db.get<any>("SELECT * FROM themes WHERE id = ?", nid), ctx);
}

export function deleteTheme(ctx: AuthCtx, id: string) {
  const r = db.get<any>("SELECT * FROM themes WHERE id = ? AND workspace_id = ?", id, ctx.workspaceId);
  if (!r || (!r.shared && r.user_id !== ctx.userId)) throw notFound("Tema tidak ditemukan.");
  if (r.shared && !isAdmin(ctx)) throw forbidden("Hanya admin yang dapat menghapus tema workspace.");
  db.run("DELETE FROM themes WHERE id = ?", id);
  // A microsite that used it falls back to the dark built-in theme.
  db.run("UPDATE microsites SET theme = 'dark' WHERE theme = ?", id);
}
