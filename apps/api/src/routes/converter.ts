import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ok, requireAuth } from "../app.ts";
import { ffmpegAvailable, formatsFor, getJob, listJobs, OUT, startConversion, type Job } from "../modules/converter.ts";
import { decodeId } from "../providers/types.ts";

const dto = (j: Job) => ({ id: j.id, input: j.input, format: j.format, kind: j.kind, status: j.status, progress: j.progress, error: j.error ?? null, output: j.output ?? null, createdAt: j.createdAt });

export async function converterRoutes(app: FastifyInstance) {
  app.get("/converter/formats", async (req) => { const ctx = requireAuth(req); const name = z.object({ name: z.string().max(255).default("") }).parse(req.query).name; return ok(req, { ...formatsFor(name, ctx.workspaceId), ffmpeg: await ffmpegAvailable(), all: OUT }); });
  app.get("/converter/jobs", async (req) => ok(req, { jobs: listJobs(requireAuth(req)).map(dto) }));
  app.get("/converter/jobs/:id", async (req) => ok(req, dto(getJob(requireAuth(req), (req.params as any).id))));
  app.post("/converter/jobs", async (req, reply) => {
    const b = z.object({ storageId: z.string(), fileId: z.string(), format: z.string().max(10), parentId: z.string().optional(),
      options: z.object({ quality: z.number().optional(), width: z.number().optional(), height: z.number().optional(), maxHeight: z.number().optional(), bitrate: z.number().optional() }).optional() }).parse(req.body);
    const job = await startConversion(requireAuth(req), { storageId: b.storageId, fileId: decodeId(b.fileId), format: b.format, parentId: b.parentId ? decodeId(b.parentId) : undefined, options: b.options });
    return reply.status(202).send(ok(req, dto(job)));
  });
}
