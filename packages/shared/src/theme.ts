/**
 * Themes. A theme is a mode (light or dark, which decides the status colours, shadows and the browser's own widgets) plus four colours: page background,
 * card surface, text and accent. Everything else (borders, muted text, hover and soft tints) is derived, and text is nudged until it is readable, so a
 * custom theme can look odd but never ends up unreadable. The two stock themes ("light", "dark") add nothing: they are the stylesheet's own values.
 */
export type ThemeBase = "light" | "dark";
export interface ThemeColors { canvas: string; surface: string; ink: string; primary: string }
export interface ThemeDef { id: string; name: string; base: ThemeBase; colors: ThemeColors }

export const HEX = /^#[0-9a-fA-F]{6}$/;
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
const hex = (c: number[]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
export const mix = (a: string, b: string, t: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i]! - v) * t)); };
const lum = (h: string) => { const [r, g, b] = rgb(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Move `c` toward `toward` until it reaches `min`:1 against every colour in `bgs` (or give up after a few steps). */
export const ensure = (c: string, bgs: string | string[], toward: string, min = 4.5) => {
  const list = Array.isArray(bgs) ? bgs : [bgs]; let out = c;
  for (let i = 0; i < 16 && list.some((bg) => contrast(out, bg) < min); i++) out = mix(out, toward, 0.12);
  return out;
};

const STATUS = {
  light: { "--ok-ink": "#047857", "--ok-soft": "#e7f8f0", "--warn-ink": "#a65a05", "--warn-soft": "#fff5e0", "--danger-ink": "#b42318", "--danger-soft": "#feeceb", "--danger": "#dc2f2f", "--violet-ink": "#6d4bd1", "--violet-soft": "#f1edff",
    "--shadow-card": "0 1px 2px rgb(16 44 84 / 0.06), 0 1px 1px rgb(16 44 84 / 0.04)", "--shadow-float": "0 1px 2px rgb(16 44 84 / 0.08), 0 12px 32px rgb(16 44 84 / 0.16)" },
  dark: { "--ok-ink": "#4fd1a1", "--ok-soft": "#10302a", "--warn-ink": "#f3b04f", "--warn-soft": "#34270f", "--danger-ink": "#ff8a80", "--danger-soft": "#3a1b1d", "--danger": "#ef4444", "--violet-ink": "#b7a2ff", "--violet-soft": "#26204a",
    "--shadow-card": "0 1px 2px rgb(0 0 0 / 0.4)", "--shadow-float": "0 1px 2px rgb(0 0 0 / 0.5), 0 16px 40px rgb(0 0 0 / 0.55)" },
} as const;

/** The CSS variables for a theme. White text sits on the accent in buttons, so the accent is darkened until it can carry it. */
export function themeVars(base: ThemeBase, c: ThemeColors): Record<string, string> {
  const dark = base === "dark"; const toward = dark ? "#ffffff" : "#000000"; const away = dark ? "#000000" : "#ffffff";
  const surfaces = [c.canvas, c.surface];
  const ink = ensure(c.ink, surfaces, toward, 7);
  const surface2 = mix(c.surface, ink, dark ? 0.07 : 0.045);
  const all = [...surfaces, surface2];
  const primary = ensure(c.primary, "#ffffff", "#000000", 4.5);
  const soft = mix(primary, c.surface, dark ? 0.78 : 0.9);
  return {
    "--canvas": c.canvas, "--surface": c.surface, "--surface-2": surface2,
    "--border": mix(c.surface, ink, dark ? 0.16 : 0.1), "--border-strong": mix(c.surface, ink, dark ? 0.28 : 0.2),
    "--ink": ink, "--muted": ensure(mix(ink, c.surface, 0.22), all, toward, 4.5), "--faint": ensure(mix(ink, c.surface, 0.38), all, toward, 4.5),
    "--primary": primary, "--primary-hover": mix(primary, dark ? "#ffffff" : "#000000", 0.14), "--primary-soft": soft,
    "--primary-ink": ensure(dark ? mix(primary, "#ffffff", 0.35) : primary, [soft, c.surface], toward, 4.5),
    "--navy": mix(primary, dark ? c.canvas : "#000000", dark ? 0.7 : 0.55),
    ...STATUS[base],
  };
}
/** The stylesheet that applies a theme. `html[data-theme]` outranks both `:root` and `.dark`, so it also wins over the admin's accent colour. */
export const themeCss = (base: ThemeBase, c: ThemeColors) => `html[data-theme]{${Object.entries(themeVars(base, c)).map(([k, v]) => `${k}:${v}`).join(";")};color-scheme:${base}}`;

export const BUILTIN_THEMES: ThemeDef[] = [
  { id: "light", name: "Terang", base: "light", colors: { canvas: "#f7f8fa", surface: "#ffffff", ink: "#172b4d", primary: "#1769e8" } },
  { id: "dark", name: "Gelap", base: "dark", colors: { canvas: "#0a1220", surface: "#111b2e", ink: "#e8eef8", primary: "#1769e8" } },
  { id: "samudra", name: "Samudra", base: "light", colors: { canvas: "#f1f7f8", surface: "#ffffff", ink: "#0f2e33", primary: "#0e7490" } },
  { id: "hutan", name: "Hutan", base: "light", colors: { canvas: "#f3f7f2", surface: "#ffffff", ink: "#1b3022", primary: "#15803d" } },
  { id: "senja", name: "Senja", base: "light", colors: { canvas: "#fbf5ee", surface: "#fffdfa", ink: "#3b2a1e", primary: "#c2570c" } },
  { id: "mawar", name: "Mawar", base: "light", colors: { canvas: "#fdf3f6", surface: "#ffffff", ink: "#3d1d28", primary: "#be185d" } },
  { id: "kontras", name: "Kontras tinggi", base: "light", colors: { canvas: "#ffffff", surface: "#ffffff", ink: "#000000", primary: "#0033cc" } },
  { id: "grafit", name: "Grafit", base: "dark", colors: { canvas: "#121214", surface: "#1b1b1f", ink: "#ececf1", primary: "#6d8cff" } },
  { id: "malam-ungu", name: "Malam ungu", base: "dark", colors: { canvas: "#120d1f", surface: "#1b1430", ink: "#ece6ff", primary: "#8b5cf6" } },
  { id: "zamrud", name: "Zamrud", base: "dark", colors: { canvas: "#07130f", surface: "#0e1f19", ink: "#e3f4ec", primary: "#10b981" } },
];
export const STOCK_THEME_IDS = ["light", "dark"];
export const builtinTheme = (id: string | null | undefined) => BUILTIN_THEMES.find((t) => t.id === id);

/** Checks the fields of a theme a person typed in; returns a clean copy or the first problem (in Indonesian, for the form). */
export function cleanThemeInput(v: unknown): { ok: true; name: string; base: ThemeBase; colors: ThemeColors } | { ok: false; error: string } {
  const o = (v ?? {}) as Record<string, unknown>; const name = typeof o.name === "string" ? o.name.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > 40) return { ok: false, error: "Nama tema 1–40 karakter." };
  if (o.base !== "light" && o.base !== "dark") return { ok: false, error: "Mode tema harus terang atau gelap." };
  const c = (o.colors ?? {}) as Record<string, unknown>; const out = {} as ThemeColors;
  for (const k of ["canvas", "surface", "ink", "primary"] as const) { const x = c[k]; if (typeof x !== "string" || !HEX.test(x)) return { ok: false, error: `Warna ${k} harus berformat #RRGGBB.` }; out[k] = x.toLowerCase(); }
  return { ok: true, name, base: o.base, colors: out };
}
