import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ok, requireAuth } from "../app.ts";
import { notFound } from "../lib/errors.ts";
import { discoverPlugins, hostedDir, installPlugin, isInstalledAnywhere, listApps, PERMISSIONS, setAppEnabled, uninstallPlugin } from "../modules/plugins.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

export async function pluginRoutes(app: FastifyInstance) {
  app.get("/apps", async (req) => { const ctx = requireAuth(req); return ok(req, { apps: listApps(ctx), permissions: PERMISSIONS }); });
  app.get("/apps/available", async (req) => { const ctx = requireAuth(req); const have = new Set(listApps(ctx).map((a) => a.id)); return ok(req, discoverPlugins().filter((d) => !have.has(`plugin:${d.manifest.id}`))); });
  app.patch("/apps/:id/enabled", async (req) => { setAppEnabled(requireAuth(req), (req.params as any).id, z.object({ enabled: z.boolean() }).parse(req.body).enabled); return ok(req, {}); });
  app.post("/plugins", async (req, reply) => {
    const b = z.object({ manifest: z.unknown().optional(), hostedId: z.string().max(60).optional() }).parse(req.body);
    return reply.status(201).send(ok(req, installPlugin(requireAuth(req), b)));
  });
  app.delete("/plugins/:key", async (req) => { uninstallPlugin(requireAuth(req), (req.params as any).key); return ok(req, {}); });
}

/** Plugin pages. Served with a sandbox and a policy that blocks network access, so a plugin can only talk to the host page. */
export async function pluginFileRoutes(app: FastifyInstance) {
  app.get("/plugin-files/:key/*", async (req, reply) => {
    const { key, "*": rest } = req.params as { key: string; "*": string };
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(key) || !isInstalledAnywhere(key)) throw notFound();
    const root = path.resolve(hostedDir(key)); const file = path.resolve(root, decodeURIComponent(rest || "index.html"));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw notFound();
    return reply.header("content-type", TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream")
      .header("content-security-policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'")
      .header("x-content-type-options", "nosniff").header("cache-control", "no-cache").send(fs.createReadStream(file));
  });
}
