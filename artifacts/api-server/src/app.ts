import "./bootstrap-clerk-env.js";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import path from "path";
import fs from "node:fs";
import { clerkMiddlewareSafe } from "./middlewares/clerk-auth-error";
import { nativeAuthMiddleware } from "./middlewares/native-auth-middleware.js";
import router from "./routes";
import { isStaleApiProcess, loadedBuildId, readDiskBuildMeta } from "./lib/api-build-meta";
import { logger } from "./lib/logger";
import { IMAGES_DIR } from "./lib/image-storage";
import { HERO_IMAGES_DIR } from "./lib/hero-image-storage";
import { handleHeroVideoUpload } from "./lib/hero-video-upload";
import { PORTFOLIO_IMAGES_DIR } from "./lib/portfolio-image-storage";
import { GRAPHICS_EXAMPLE_IMAGES_DIR } from "./lib/graphics-example-image-storage.js";
import { WORKFLOW_IMAGES_DIR } from "./lib/workflow-image-storage";
import { BLOG_IMAGES_DIR } from "./lib/blog-image-storage";
import { sendAuditImage, sendGraphicsImage } from "./lib/protected-images";
import {
  sendMarketplacePublishAuditImage,
  sendMarketplacePublishGraphicsImage,
} from "./lib/marketplace-publish-images";
import { isAllowedOrigin } from "./lib/allowed-origins";
import { clerkMiddlewareOptionsForRequest } from "./lib/clerk-middleware-options.js";
import { WebhookHandlers } from "./webhookHandlers";
import { handleJsonParseError } from "./middlewares/json-parse-error";
import { CLERK_PROXY_PATH, clerkProxyMiddleware } from "./middlewares/clerkProxyMiddleware.js";
import { handleUrlGeneratorExport } from "./lib/url-generator-handler.js";

const app: Express = express();

const nativeAuthEnabled = process.env.NATIVE_AUTH_ENABLED === "true";

const useClerkFrontendApiProxy =
  !nativeAuthEnabled
  && (
    process.env.ENABLE_CLERK_PROXY === "true"
    || process.env.ENABLE_CLOUD_AGENT_QUICK_TUNNEL === "true"
    || (process.env.NODE_ENV !== "production" && process.env.ENABLE_CLERK_PROXY !== "false")
  );

app.use(helmet({
  contentSecurityPolicy: false,
}));

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  }),
);

// Production sellerlens.io uses clerk.sellerlens.io — no /api/__clerk proxy there.
// Cloud Agent / dev preview mounts the proxy below (before express.json()).

// ─── Stripe webhook MUST be registered BEFORE express.json() ─────────────────
// Stripe requires the raw Buffer body to verify the signature.
app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const signature = req.headers["stripe-signature"];
    if (!signature) {
      res.status(400).json({ error: "Missing stripe-signature header" });
      return;
    }
    const sig = Array.isArray(signature) ? signature[0] : signature;
    try {
      await WebhookHandlers.processWebhook(req.body as Buffer, sig);
      res.status(200).json({ received: true });
    } catch (err) {
      logger.error({ err }, "Stripe webhook error");
      res.status(400).json({ error: "Webhook processing error" });
    }
  },
);

if (useClerkFrontendApiProxy) {
  app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
}

// ─── General middleware (after webhook) ──────────────────────────────────────
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    callback(null, isAllowedOrigin(origin));
  },
  exposedHeaders: ["Upgrade"],
}));

// Hero video upload uses raw body (before JSON parser) — up to 50MB
app.post(
  "/api/admin/hero-video",
  express.raw({ type: ["video/*", "application/octet-stream"], limit: "50mb" }),
  clerkMiddlewareSafe((req) => clerkMiddlewareOptionsForRequest(req)),
  (req, res) => { void handleHeroVideoUpload(req, res); },
);

app.use(cookieParser());

// URL Generator ZIP upload (raw body before JSON parser) — up to 100MB
app.post(
  "/api/url-generator/export",
  express.raw({
    // Accept any content-type — browsers/proxies vary (application/zip, octet-stream, empty).
    type: () => true,
    limit: "100mb",
  }),
  (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const payloadErr = err as { type?: string; status?: number; message?: string };
    if (payloadErr?.type === "entity.too.large" || payloadErr?.status === 413) {
      res.status(413).json({
        error: "ZIP is too large (max 100MB). Upload fewer images or a smaller archive.",
      });
      return;
    }
    if (err) {
      res.status(400).json({
        error: payloadErr?.message?.trim() || "Could not read upload body.",
      });
      return;
    }
    next();
  },
  clerkMiddlewareSafe((req) => clerkMiddlewareOptionsForRequest(req)),
  nativeAuthMiddleware,
  (req: Request, res: Response) => {
    void handleUrlGeneratorExport(req, res);
  },
);

// Studio example / brand data-URL uploads can exceed 10MB once base64-encoded.
app.use(express.json({ limit: "30mb" }));
app.use(express.urlencoded({ extended: true, limit: "30mb" }));
app.use(handleJsonParseError);

app.use(clerkMiddlewareSafe((req) => clerkMiddlewareOptionsForRequest(req)));
app.use(nativeAuthMiddleware);

// Public CMS/branding assets — register before /api/images/:auditId/:filename so
// segment names like "heroes" are not captured as audit ids (see protected-images.ts).
app.use("/api/images/avatars", express.static(path.join(IMAGES_DIR, "avatars")));
app.use("/api/images/branding", express.static(path.join(IMAGES_DIR, "branding")));
app.use("/api/images/heroes", express.static(HERO_IMAGES_DIR));
app.use("/api/images/portfolio", express.static(PORTFOLIO_IMAGES_DIR));
app.use("/api/images/graphics-examples", express.static(GRAPHICS_EXAMPLE_IMAGES_DIR));
app.use("/api/images/workflow", express.static(WORKFLOW_IMAGES_DIR));
app.use("/api/images/blog", express.static(BLOG_IMAGES_DIR));

app.get(
  /^\/api\/marketplace-publish\/images\/graphics\/(?<projectId>\d+)\/(?<filename>[^/]+)$/,
  sendMarketplacePublishGraphicsImage,
);

app.get(
  /^\/api\/marketplace-publish\/images\/(?<auditId>\d+)\/(?<filename>[^/]+)$/,
  sendMarketplacePublishAuditImage,
);

// Customer-generated audit & graphics PNGs — public read (no session required for <img> / cross-origin UI).
app.get(/^\/api\/images\/(?<auditId>\d+)\/(?<filename>[^/]+)$/, sendAuditImage);

app.get(
  /^\/api\/images\/graphics\/(?<projectId>\d+)\/(?<filename>[^/]+)$/,
  sendGraphicsImage,
);

app.use("/api", router);

// Express 5 HTML 404 pages break admin JSON clients — always return JSON for unknown /api routes.
app.use("/api", (req, res) => {
  if (isStaleApiProcess()) {
    const disk = readDiskBuildMeta();
    res.status(503).json({
      error:
        "API process is running an older build than dist/build-meta.json. Restart the API server (pnpm dev auto-restarts on code changes).",
      staleProcess: true,
      runningBuildId: loadedBuildId,
      currentBuildId: disk?.buildId ?? null,
    });
    return;
  }
  res.status(404).json({
    error: `API route not found (${req.method} ${req.originalUrl}).`,
  });
});

app.use("/api", (err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const payloadErr = err as { type?: string; status?: number };
  if (payloadErr?.type === "entity.too.large" || payloadErr?.status === 413) {
    res.status(413).json({
      error: "Request body is too large. Studio example images max 20MB each (use JPG/WebP if PNG is oversized).",
    });
    return;
  }
  logger.error({ err, method: req.method, url: req.originalUrl }, "Unhandled API error");
  const message = process.env.NODE_ENV === "production"
    ? "Internal server error"
    : (err instanceof Error ? err.message : "Internal server error");
  res.status(500).json({ error: message });
});

const frontendDist = process.env.FRONTEND_DIST
  ?? path.resolve(process.cwd(), "artifacts/listing-auditor/dist/public");
const shouldServeFrontend =
  process.env.SERVE_FRONTEND === "1"
  || process.env.SERVE_FRONTEND === "true"
  || (process.env.NODE_ENV === "production" && fs.existsSync(path.join(frontendDist, "index.html")));

if (shouldServeFrontend) {
  app.use(express.static(frontendDist, { index: false }));
  app.get(/^(?!\/api\/).*/, (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    res.sendFile(path.join(frontendDist, "index.html"));
  });
}

export default app;
export const serverRef: { current: import("node:http").Server | null } = { current: null };
