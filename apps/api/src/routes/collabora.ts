import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ok, requireAuth } from "../app.ts";
import { checkFileInfo, getContents, lockOp, normalizeUrl, putContents, startSession } from "../modules/collabora.ts";
import { setAppConfig } from "../modules/plugins.ts";
import { decodeId } from "../providers/types.ts";

export async function collaboraRoutes(app: FastifyInstance) {
  app.put("/apps/collabora/config", async (req) => { const b = z.object({ url: z.string().max(300) }).parse(req.body); setAppConfig(requireAuth(req), "collabora", { url: b.url.trim() ? normalizeUrl(b.url) : "" }); return ok(req, {}); });
  app.post("/collabora/session", async (req) => { const b = z.object({ storageId: z.string(), fileId: z.string() }).parse(req.body); return ok(req, await startSession(requireAuth(req), b.storageId, decodeId(b.fileId))); });
}

/** The WOPI host endpoints Collabora's server calls. Authenticated by the access token alone; answers follow the WOPI status codes (401, 404, 409). */
export async function wopiRoutes(app: FastifyInstance) {
  // Collabora saves with application/octet-stream, which the app leaves unread so the body can be streamed straight to the provider (req.raw).
  const tok = (req: any) => (req.query as any)?.access_token as string | undefined;
  const h = (req: any, n: string) => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v as string | undefined; };
  app.get("/files/:key", async (req, reply) => reply.send(await checkFileInfo((req.params as any).key, tok(req))));
  app.get("/files/:key/contents", async (req, reply) => {
    const r = await getContents((req.params as any).key, tok(req));
    reply.header("content-type", r.mime ?? "application/octet-stream"); if (r.size != null) reply.header("content-length", String(r.size)); return reply.send(r.stream);
  });
  app.post("/files/:key/contents", async (req, reply) => {
    const len = Number(req.headers["content-length"]); const r = await putContents((req.params as any).key, tok(req), h(req, "x-wopi-lock"), req.raw, Number.isFinite(len) ? len : null);
    if ("conflict" in r) return reply.status(409).header("x-wopi-lock", r.conflict).send({});
    return reply.header("x-wopi-itemversion", r.version).send({});
  });
  app.post("/files/:key", async (req, reply) => {
    const op = h(req, "x-wopi-override") ?? ""; const r = lockOp((req.params as any).key, tok(req), op, h(req, "x-wopi-lock"), h(req, "x-wopi-oldlock"));
    if (r.lock !== undefined) reply.header("x-wopi-lock", r.lock);
    return reply.status(r.status).send({});
  });
}
