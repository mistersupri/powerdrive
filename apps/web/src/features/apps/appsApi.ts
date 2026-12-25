import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export interface AppInfo {
  id: string; kind: "builtin" | "plugin"; name: string; description: string; enabled: boolean; icon?: string; route: string; version?: string; author?: string;
  permissions?: string[]; nav?: boolean; settings?: boolean; config?: Record<string, string>; fileActions?: { label: string; ext: string[] }[]; src?: string; hosted?: boolean;
}
export interface AppsResponse { apps: AppInfo[]; permissions: Record<string, string> }

export const useApps = () => useQuery({ queryKey: ["apps"], queryFn: () => api<AppsResponse>("/apps"), staleTime: 30_000 });

/** Menu entries that plugins add to a file: one per matching action, opening the plugin with that file. */
export function pluginFileActions(apps: AppInfo[] | undefined, name: string) {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return (apps ?? []).filter((a) => a.enabled).flatMap((a) => (a.fileActions ?? []).filter((x) => !x.ext.length || x.ext.includes(ext)).map((x) => ({ app: a, label: x.label })));
}
export const pluginUrl = (a: AppInfo, f: { storageId: string; id: string; name: string }) => `${a.route}?s=${encodeURIComponent(f.storageId)}&f=${encodeURIComponent(f.id)}&n=${encodeURIComponent(f.name)}`;
