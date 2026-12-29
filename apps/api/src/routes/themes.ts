import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ok, requireAuth } from "../app.ts";
import { deleteTheme, listThemes, saveTheme } from "../modules/themes.ts";

export async function themeRoutes(app: FastifyInstance) {
  app.get("/themes", async (req) => ok(req, { themes: listThemes(requireAuth(req)) }));
  app.post("/themes", async (req, reply) => { const b = z.object({ shared: z.boolean().default(false) }).passthrough().parse(req.body); return reply.status(201).send(ok(req, saveTheme(requireAuth(req), b, b.shared))); });
  app.put("/themes/:id", async (req) => { const b = z.object({ shared: z.boolean().default(false) }).passthrough().parse(req.body); return ok(req, saveTheme(requireAuth(req), b, b.shared, (req.params as any).id)); });
  app.delete("/themes/:id", async (req) => { deleteTheme(requireAuth(req), (req.params as any).id); return ok(req, {}); });
}
