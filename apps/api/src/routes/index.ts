import type { FastifyInstance } from "fastify";
import { authRoutes } from "./auth.ts";
import { workspaceRoutes } from "./workspaces.ts";
import { storageRoutes } from "./storages.ts";
import { fileRoutes } from "./files.ts";
import { transferRoutes } from "./transfers.ts";
import { miscRoutes } from "./misc.ts";
import { directShareRoutes, publicRoutes } from "./public.ts";
import { adminRoutes } from "./admin.ts";
import { shareRoutes } from "./shares.ts";
import { trashRoutes } from "./trash.ts";
import { albumRoutes } from "./albums.ts";
import { automationRoutes } from "./automations.ts";
import { pluginFileRoutes, pluginRoutes } from "./plugins.ts";
import { collaboraRoutes, wopiRoutes } from "./collabora.ts";

export async function registerRoutes(app: FastifyInstance) {
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(workspaceRoutes, { prefix: "/workspaces" });
  await app.register(storageRoutes);
  await app.register(fileRoutes);
  await app.register(transferRoutes);
  await app.register(miscRoutes);
  await app.register(shareRoutes);
  await app.register(trashRoutes);
  await app.register(albumRoutes);
  await app.register(automationRoutes);
  await app.register(pluginRoutes);
  await app.register(pluginFileRoutes);
  await app.register(collaboraRoutes);
  await app.register(wopiRoutes, { prefix: "/wopi" });
  await app.register(publicRoutes, { prefix: "/public" });
  await app.register(directShareRoutes, { prefix: "/shared" });
  await app.register(adminRoutes);
}
