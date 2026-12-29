import { builtinTheme, themeCss, type ThemeBase, type ThemeColors } from "@superdrive/shared";
import { useEffect, useState } from "react";

/** What the page needs to paint a theme: the built-in ones and a person's own custom ones look the same from here. */
export interface AppliedTheme { id: string; base: ThemeBase; colors?: ThemeColors }
export type Theme = ThemeBase;
const read = (): Theme => (document.documentElement.classList.contains("dark") ? "dark" : "light");
const stock = (id: string) => id === "light" || id === "dark";

/** Paints a theme without remembering it (the editor's live preview). */
export function paintTheme(t: AppliedTheme) {
  const root = document.documentElement; root.classList.toggle("dark", t.base === "dark");
  let st = document.getElementById("sd-theme-vars") as HTMLStyleElement | null;
  if (stock(t.id) || !t.colors) { st?.remove(); delete root.dataset.theme; }
  else { if (!st) { st = document.createElement("style"); st.id = "sd-theme-vars"; document.head.appendChild(st); } st.textContent = themeCss(t.base, t.colors); root.dataset.theme = t.id; }
  window.dispatchEvent(new Event("sd-theme"));
  // The Android app tints its system bars to match.
  try { (window as unknown as { SuperDriveAndroid?: { themeChanged?(): void } }).SuperDriveAndroid?.themeChanged?.(); } catch { /* not in the app */ }
}
/** Paints and remembers a theme. The generated stylesheet is kept too, so the next page load can paint it before the app has started. */
export function applyTheme(t: AppliedTheme) {
  paintTheme(t);
  try {
    localStorage.setItem("sd-theme", t.id);
    if (stock(t.id) || !t.colors) localStorage.removeItem("sd-theme-css"); else localStorage.setItem("sd-theme-css", JSON.stringify({ id: t.id, base: t.base, css: themeCss(t.base, t.colors) }));
  } catch { /* ignore */ }
}
export const setTheme = (t: Theme) => applyTheme({ id: t, base: t });
export const savedThemeId = () => { try { return localStorage.getItem("sd-theme"); } catch { return null; } };
/** Forget the person's choice: follow the admin's default, or the device. */
export function followSystem() {
  try { localStorage.removeItem("sd-theme"); localStorage.removeItem("sd-theme-css"); } catch { /* ignore */ }
  const d = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; paintTheme({ id: d, base: d });
}
export const asApplied = (id: string, custom?: { base: ThemeBase; colors: ThemeColors }): AppliedTheme | null => {
  const b = builtinTheme(id); if (b) return { id: b.id, base: b.base, colors: b.colors };
  return custom ? { id, base: custom.base, colors: custom.colors } : null;
};

export function useTheme() {
  const [state, setState] = useState(() => ({ t: read(), id: document.documentElement.dataset.theme ?? read() }));
  useEffect(() => { const f = () => setState({ t: read(), id: document.documentElement.dataset.theme ?? read() }); window.addEventListener("sd-theme", f); return () => window.removeEventListener("sd-theme", f); }, []);
  return { theme: state.t, themeId: state.id, toggle: () => setTheme(state.t === "dark" ? "light" : "dark") };
}

/** Remembers how the page looks now and returns a function that puts exactly that back (for previews, and for public pages that wear their own theme). */
export function snapshotTheme() {
  const r = document.documentElement; const snap = { dark: r.classList.contains("dark"), tid: r.dataset.theme, css: document.getElementById("sd-theme-vars")?.textContent ?? null };
  return () => {
    r.classList.toggle("dark", snap.dark); document.getElementById("sd-theme-vars")?.remove();
    if (snap.tid) r.dataset.theme = snap.tid; else delete r.dataset.theme;
    if (snap.css) { const st = document.createElement("style"); st.id = "sd-theme-vars"; st.textContent = snap.css; document.head.appendChild(st); }
    window.dispatchEvent(new Event("sd-theme"));
  };
}
