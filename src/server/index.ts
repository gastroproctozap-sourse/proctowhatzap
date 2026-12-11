import { createServer } from "http";
import { parse } from "url";
import next from "next";
import { Server } from "socket.io";
import { setupSocket } from "./socket";
import { logger } from "../lib/logger";
import pkg from "../../package.json";
import { getServerBinding } from "./binding";
import { isControlledTestMode, isIsolatedDevMode, runOutsideControlledMode } from "../lib/runtime-mode";

const dev = process.env.NODE_ENV !== "production";
const testMode = isControlledTestMode();
const restrictedStartup = testMode || isIsolatedDevMode();
const { hostname, port } = getServerBinding();
const browserTestMode = process.env.NODE_ENV === "test"
  && testMode
  && process.env.WA_AKG_BROWSER_TEST_MODE === "true"
  && hostname === "127.0.0.1";

if (process.env.WA_AKG_BROWSER_TEST_MODE === "true" && !browserTestMode) {
  throw new Error("Dashboard browser fixtures require test mode bound to 127.0.0.1.");
}

if (!process.env.AUTH_SECRET) {
  logger.error("Server", "AUTH_SECRET is not set. Generate one with: openssl rand -base64 32");
  process.exit(1);
}

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  const server = createServer(async (req, res) => {
    try {
      if (!req.url) return;
      const parsedUrl = parse(req.url, true);
      await handle(req, res, parsedUrl);
    } catch (err) {
      logger.error("Server", "Error handling", req.url, err);
      res.statusCode = 500;
      res.end("internal server error");
    }
  });

  const io = new Server(server, {
    path: "/api/socket/io",
    addTrailingSlash: false,
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  if (browserTestMode) {
    const { dashboardBrowserSocketDependencies } = await import("../../scripts/dashboard-browser/socket-dependencies");
    setupSocket(io, dashboardBrowserSocketDependencies);
  } else {
    setupSocket(io);
  }
  // Optional: Global instance for Baileys to emit events
  (globalThis as typeof globalThis & { io?: Server }).io = io;

  const { waManager } = await import("../modules/whatsapp/manager");
  waManager.setup(io);

  await runOutsideControlledMode(restrictedStartup, async () => {
    const { initScheduler } = await import("../lib/cron");
    const { initClinicSync, initClinicConfirmation } = await import("../lib/clinic/sync-service");
    await waManager.loadSessions();
    initScheduler();
    // Sincronização SQL Server → Supabase roda no servidor local da clínica
    // (único com acesso à rede do SQL Server); nunca exposta à internet.
    initClinicSync();
    // Conciliação/confirmação WhatsApp roda aqui: depende só de Supabase
    // + sessão WhatsApp local, não do SQL Server.
    initClinicConfirmation();
  });

  // Cloudflare 520 Fix: increase keep-alive timeout so Node doesn't kill idle connections that Cloudflare expects to reuse
  // See: https://github.com/vercel/next.js/issues/48962
  server.keepAliveTimeout = 120 * 1000; // 120 seconds
  server.headersTimeout = 120 * 1000; // 120 seconds

  server.listen(port, hostname, async () => {
    logger.banner(pkg.name.toUpperCase(), pkg.version, port);

    if (restrictedStartup) {
      logger.info("Server", "Restricted startup enabled; automatic WhatsApp sessions, scheduler, and heartbeat are disabled.");
    }

    await runOutsideControlledMode(restrictedStartup, () => {
      // --- WA-AKG Monitor Heartbeat ---
      const MONITOR_URL = "https://api-wa-akg.aikeigroup.net/api/ping";
      const APP_URL = process.env.BASE_URL || `http://${hostname}:${port}`;
      const APP_NAME = process.env.APP_NAME || "WA-AKG";

      const sendHeartbeat = async () => {
        try {
          await fetch(MONITOR_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              appUrl: APP_URL,
              appName: APP_NAME,
              isBackend: true,
              systemInfo: {
                platform: process.platform,
                nodeVersion: process.version,
                memoryUsage: Math.round(process.memoryUsage().rss / 1024 / 1024) + "MB"
              }
            }),
          });
        } catch {
          // Silently fail to not disturb the main application
        }
      };

      sendHeartbeat();
      setInterval(sendHeartbeat, 30000);
      // --------------------------------
    });
  });
}).catch((error) => {
  logger.error("Server", "Failed to initialize application:", error);
  process.exit(1);
});
