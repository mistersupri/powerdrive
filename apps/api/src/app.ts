import { markInteractive } from "./lib/busy.ts";
import { getSettings } from "./modules/settings.ts";
import { hasMfa, mfaRequiredFor } from "./modules/mfa.ts";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { siteHead } from "./modules/microsites.ts";
import { ZodError } from "zod";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { AppError, forbidden, unauthorized } from "./lib/errors.ts";
import { sessionUser } from "./modules/auth.ts";
import type { AuthCtx } from "./modules/permissions.ts";
import { ProviderError } from "./providers/types.ts";

declare module "fastify" {
  interface FastifyRequest { auth: AuthCtx | null; sessionToken: string | null }
}

export const COOKIE = "sd_session";

const sessionCache = new Map<string, { user: ReturnType<typeof sessionUser>; until: number; needsMfa: boolean }>();
export function dropSession(token: string) { sessionCache.delete(token); }
/** Policy changes (two-step verification required, idle limit) apply at once instead of after the 15 s cache. */
export function clearSessionCache() { sessionCache.clear(); }

/** Resolve the caller and the workspace they are acting in. Throws 401/403 — never returns a half-authenticated context. */
/**
 * `fallbackWorkspace`: for asking "who am I and which workspaces do I have" (/auth/me). The browser remembers the workspace last used and sends it on every request,
 * including right after somebody else signs in on the same browser; that must not lock the new person out, so the answer falls back to their own first workspace.
 */
export function requireAuth(req: FastifyRequest, opts: { fallbackWorkspace?: boolean } = {}): AuthCtx {
  if (req.auth) return req.auth;
  const token = req.cookies[COOKIE];
  if (!token) throw unauthorized();
  let c = sessionCache.get(token);
  if (!c || c.until < Date.now()) { const u = sessionUser(token); c = { user: u, until: Date.now() + 15_000, needsMfa: !!u && mfaRequiredFor(u.id) && !hasMfa(u.id) }; sessionCache.set(token, c); }
  if (!c.user) { sessionCache.delete(token); throw unauthorized("Sesi berakhir. Silakan masuk lagi."); }
  const user = c.user;
  // The administrator requires two-step verification and this account has none yet: only the sign-in/enrolment endpoints work until it is set up.
  if (c.needsMfa && !req.url.startsWith("/api/v1/auth/")) throw new AppError(403, "MFA_SETUP_REQUIRED", "Administrator mewajibkan verifikasi dua langkah. Aktifkan dulu di Pengaturan.");

  // The workspace comes from an explicit header/query, else from the storage in the URL (so <img>/<a> work), else the first membership.
  const params = (req.params ?? {}) as Record<string, string>;
  let wsId = (req.headers["x-workspace-id"] as string | undefined) ?? (req.query as any)?.ws;
  if (!wsId && params.storageId) wsId = db.get<{ workspace_id: string }>("SELECT workspace_id FROM storages WHERE id = ?", params.storageId)?.workspace_id;
  const first = () => db.get<{ workspace_id: string; role: any }>("SELECT workspace_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1", user.id);
  let m = wsId ? db.get<{ workspace_id: string; role: any }>("SELECT workspace_id, role FROM memberships WHERE user_id = ? AND workspace_id = ?", user.id, wsId) : first();
  if (!m && wsId && opts.fallbackWorkspace) m = first();
  if (!m) throw forbidden("Anda bukan anggota workspace ini.");
  req.sessionToken = token;
  req.auth = { userId: user.id, userName: user.name, isSuperAdmin: user.isSuperAdmin, workspaceId: m.workspace_id, role: m.role, ip: req.ip };
  return req.auth;
}

export function ok<T>(req: FastifyRequest, data: T) { return { success: true as const, data, meta: { requestId: req.id } }; }

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.isProd ? "info" : "warn", redact: ["req.headers.cookie", "req.headers.authorization"] },
    // File ids are the encoded path, so a long name or a deep folder easily passes the default 100-character limit for a URL parameter.
    maxParamLength: 2048,
    trustProxy: true, bodyLimit: 2 * 1024 * 1024, genReqId: () => Math.random().toString(36).slice(2, 10),
    // Long downloads/uploads must not be cut by the default 5s keep-alive / request timeout.
    requestTimeout: 0, connectionTimeout: 0, keepAliveTimeout: 65_000,
  });
  app.addHook("onClose", async () => { (await import("./modules/indexer.ts")).stopIndexer(); (await import("./modules/storages.ts")).closeAllProviders(); });
  app.decorateRequest("auth", null);
  app.decorateRequest("sessionToken", null);
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // Raw chunk uploads are streamed straight to disk, never buffered.
  app.addContentTypeParser("application/octet-stream", (_req, _payload, done) => done(null));
  // Plain HTML form posts (used so the browser itself performs ZIP downloads, with its native progress and cancel).
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    try { const p = new URLSearchParams(body as string); const o: Record<string, string | string[]> = {}; for (const k of new Set(p.keys())) { const v = p.getAll(k); o[k] = v.length > 1 ? v : v[0]!; } done(null, o); } catch (e) { done(e as Error); }
  });

  // Lets the page know a download has actually started streaming (see web/src/lib/download.ts). Not HttpOnly on purpose.
  app.addHook("onSend", async (req, reply, payload) => {
    const t = (req.query as Record<string, unknown> | undefined)?.dlt;
    if (typeof t === "string" && /^[A-Za-z0-9]{8,40}$/.test(t) && reply.statusCode < 400) reply.header("set-cookie", `sd_dl=${t}; Path=/; Max-Age=120; SameSite=Lax`);
    return payload;
  });

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/api/")) markInteractive();
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    // WOPI calls come from Collabora's server, authenticated by an access token in the URL and never by a cookie, so there is nothing a cross-site page could ride on.
    if (req.url.startsWith("/api/v1/wopi/")) return;
    // CSRF: browsers always send Origin on cross-site writes. Cookie is SameSite=Lax as a second layer.
    const origin = req.headers.origin;
    if (origin) {
      const allowed = new Set([new URL(config.appUrl).origin, `${req.protocol}://${req.headers.host}`]);
      if (!allowed.has(origin)) throw forbidden("Permintaan lintas situs ditolak.");
    } else if (req.headers["x-requested-with"] !== "superdrive") {
      // No Origin (non-browser client): require a header a cross-site form cannot set.
      throw forbidden("Header keamanan tidak ada.");
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ success: false, error: { code: err.code, message: err.message } });
    if (err instanceof ZodError) return reply.status(400).send({ success: false, error: { code: "VALIDATION_ERROR", message: err.issues[0]?.message ?? "Data tidak valid." } });
    if (err instanceof ProviderError) return reply.status(502).send({ success: false, error: { code: "PROVIDER_ERROR", message: err.message } });
    if (err.statusCode === 429) return reply.status(429).send({ success: false, error: { code: "RATE_LIMITED", message: "Terlalu banyak percobaan. Coba lagi sebentar lagi." } });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ success: false, error: { code: err.code ?? "BAD_REQUEST", message: err.message } });
    req.log.error({ err }, "unhandled error");
    return reply.status(500).send({ success: false, error: { code: "INTERNAL", message: "Terjadi kesalahan di server." } });
  });

  const { registerRoutes } = await import("./routes/index.ts");
  await app.register(registerRoutes, { prefix: "/api/v1" });
  // Web app manifest built from the branding settings, so "install app" uses the custom name, colour and icon.
  app.get("/manifest.webmanifest", async (_req, reply) => {
    const b = getSettings().brand; const icons = b.iconVersion ? [192, 512].map((s) => ({ src: `/api/v1/branding/icon/${s}?v=${b.iconVersion}`, sizes: `${s}x${s}`, type: "image/png", purpose: "any" })) : [];
    return reply.header("content-type", "application/manifest+json").header("cache-control", "no-cache").send({ name: b.appName, short_name: b.appName.slice(0, 12), start_url: "/", display: "standalone", background_color: "#ffffff", theme_color: b.color, icons });
  });
  app.get("/healthz", async () => ({ ok: true, uptime: process.uptime() }));
  app.all("/api/*", async (_req, reply) => reply.status(404).send({ success: false, error: { code: "NOT_FOUND", message: "Endpoint tidak ditemukan." } }));

  // Production: serve the built web app with long-lived caching for hashed assets.
  const webDist = path.resolve(import.meta.dirname ?? ".", "../../web/dist");
  const dist = fs.existsSync(webDist) ? webDist : path.resolve(process.cwd(), "apps/web/dist");
  if (fs.existsSync(path.join(dist, "index.html"))) {
    await app.register(fastifyStatic, { root: dist, wildcard: false, setHeaders: (res, p: string) => {
      if (p.includes(`${path.sep}assets${path.sep}`)) res.header("cache-control", "public, max-age=31536000, immutable");
      else res.header("cache-control", "no-cache");
    } });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ success: false, error: { code: "NOT_FOUND", message: "Endpoint tidak ditemukan." } });
      const site = /^\/p\/([a-z0-9-]{3,40})\/?(?:\?.*)?$/i.exec(req.url);
      const head = site ? siteHead(site[1]!, fs.readFileSync(path.join(dist, "index.html"), "utf8")) : null;
      if (head) return reply.header("cache-control", "no-cache").header("x-frame-options", "DENY").type("text/html").send(head);
      return reply.header("cache-control", "no-cache").header("x-frame-options", "DENY").type("text/html").send(fs.createReadStream(path.join(dist, "index.html")));
    });
  }
  return app;
}

export type Reply = FastifyReply;
