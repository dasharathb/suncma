import { existsSync } from "node:fs";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import {
  AdjustBody, CheckInBody, ClosePeriodBody, CreditBody, DebitBody, type DetectedReceipt, LoginBody, OpenPeriodBody, PlayerBody, PlayerStatusBody,
  REPORT_TYPES, ReportEditBody, ReverseBody, SaveScanBody, type ScanDraft, type ScanPart, VoidBody, WinSlipBody,
} from "@suncma/shared";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate, checkPin, hashSecret, login, logout, requireManager, type Staff } from "./auth.ts";
import { type Db, one, type Queryable, rows, transaction } from "./db.ts";
import { AppError, badRequest, conflict, notFound } from "./errors.ts";
import * as ledger from "./ledger.ts";
import { joinPhotos, normalisePhoto, readLines, stopOcr } from "./ocr.ts";
import * as q from "./queries.ts";
import { addPart, isReceipt, parseReceipt, parseSlip } from "./receipt.ts";
import { editReport } from "./report-edits.ts";

declare module "fastify" {
  interface FastifyRequest { staff: Staff }
}

const Id = z.object({ id: z.coerce.number().int().positive().max(2 ** 31 - 1) });
const Search = z.object({ q: z.string().trim().max(100).default(""), status: z.string().max(20).optional() });

/** Hosts behind a CDN pass the visitor's address in a header the CDN sets itself. Without one, this is the connection's address. */
const visitorAddress = (req: FastifyRequest): string => {
  const header = process.env.CLIENT_IP_HEADER && req.headers[process.env.CLIENT_IP_HEADER.toLowerCase()];
  return typeof header === "string" && header ? header : req.ip;
};

export async function buildApp(db: Db, opts: { webDir?: string; corsOrigins?: string[]; logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000, trustProxy: process.env.TRUST_PROXY === "true" });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", "data:", "blob:"], styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"], mediaSrc: ["'self'", "blob:"],
        // Would break plain http:// use on a store's local network.
        upgradeInsecureRequests: null,
      },
    },
  });
  await app.register(cors, {
    // The installed Android and iOS apps call the API from these fixed origins.
    origin: ["https://localhost", "capacitor://localhost", ...(opts.corsOrigins ?? [])], methods: ["GET", "POST", "PUT", "PATCH"],
  });
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser(["image/jpeg", "image/png", "image/webp"], { parseAs: "buffer", bodyLimit: 15_000_000 }, (_r, body, done) => done(null, body));

  app.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
    if (e instanceof AppError) return reply.status(e.status).send({ error: { code: e.code, message: e.message } });
    if (e instanceof z.ZodError) {
      const issue = e.issues[0];
      return reply.status(400).send({ error: { code: "invalid", message: issue?.message ?? "Check the form", field: issue?.path.join(".") } });
    }
    if (e.statusCode === 429) return reply.status(429).send({ error: { code: "slow_down", message: "Too many attempts. Wait a minute and try again." } });
    if (e.statusCode === 413) return reply.status(413).send({ error: { code: "too_large", message: "That file is too large" } });
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: { code: "invalid", message: "That request was not understood" } });
    req.log.error(e);
    return reply.status(500).send({ error: { code: "server", message: "Something went wrong on the server. Nothing was saved." } });
  });

  app.get("/api/health", async () => { await one(db, "SELECT 1"); return { ok: true }; });

  app.post("/api/auth/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute", keyGenerator: visitorAddress } } }, async (req) => {
    const b = LoginBody.parse(req.body);
    return { token: await login(db, b.username, b.password) };
  });

  await app.register(async (r) => {
    r.addHook("onRequest", async (req, reply) => {
      req.staff = await authenticate(db, req.headers.authorization);
      reply.header("cache-control", "no-store");
    });
    const ctx = (staff: Staff): ledger.Ctx => ({ db, staff, now: new Date() });
    const ok = { ok: true };

    r.post("/auth/logout", async (req) => { await logout(db, req.headers.authorization!.slice(7)); return ok; });
    r.get("/me", (req) => q.me(db, req.staff));
    r.get("/home", (req) => q.home(db, req.staff.storeId));

    // Machines
    r.get("/machines", (req) => q.machineList(db, req.staff.storeId));
    r.get("/machines/:id", (req) => q.machineDetail(db, req.staff.storeId, Id.parse(req.params).id));
    r.post("/machines/:id/check-in", async (req) => {
      const { id } = Id.parse(req.params);
      const { playerId } = CheckInBody.parse(req.body);
      const { storeId } = req.staff;
      if (playerId && !(await one(db, "SELECT 1 FROM players WHERE id = $1 AND store_id = $2 AND status = 'active'", [playerId, storeId])))
        throw notFound("An active player with that card");
      const done = await rows(db,
        `UPDATE machines SET checked_in = true, checked_in_player_id = $3, checked_in_at = now()
         WHERE id = $1 AND store_id = $2 AND NOT checked_in RETURNING id`, [id, storeId, playerId]);
      if (!done.length) throw badRequest("That machine is already in use");
      return q.machineDetail(db, storeId, id);
    });
    r.post("/machines/:id/check-out", async (req) => {
      const { id } = Id.parse(req.params);
      await rows(db, `UPDATE machines SET checked_in = false, checked_in_player_id = NULL, checked_in_at = NULL
                      WHERE id = $1 AND store_id = $2`, [id, req.staff.storeId]);
      return q.machineDetail(db, req.staff.storeId, id);
    });

    // Drawer and periods
    r.get("/redemptions/in-store", (req) => q.inStoreRedemptions(db, req.staff.storeId));
    r.post("/drawer/adjustments", async (req) => { await ledger.adjustDrawer(ctx(req.staff), AdjustBody.parse(req.body)); return ok; });
    r.post("/periods/close", async (req) => {
      requireManager(req.staff);
      await ledger.closePeriod(ctx(req.staff), ClosePeriodBody.parse(req.body));
      return ok;
    });
    r.post("/periods/open", async (req) => {
      requireManager(req.staff);
      await ledger.openPeriod(ctx(req.staff), OpenPeriodBody.parse(req.body).openingFloatCents);
      return ok;
    });

    // Players
    r.get("/players", (req) => {
      const s = Search.parse(req.query);
      return q.playerList(db, req.staff.storeId, s.q, s.status || null);
    });
    r.post("/players", async (req) => {
      const { password, ...b } = PlayerBody.parse(req.body);
      const id = await ledger.createPlayer(ctx(req.staff), { ...b, passwordHash: password ? await hashSecret(password) : null });
      return q.playerDetail(db, req.staff.storeId, id);
    });
    r.get("/players/:id", (req) => q.playerDetail(db, req.staff.storeId, Id.parse(req.params).id));
    r.patch("/players/:id", async (req) => {
      requireManager(req.staff);
      const { id } = Id.parse(req.params);
      await rows(db, "UPDATE players SET status = $3 WHERE id = $1 AND store_id = $2",
        [id, req.staff.storeId, PlayerStatusBody.parse(req.body).status]);
      return q.playerDetail(db, req.staff.storeId, id);
    });

    // Win slips
    r.get("/win-slips", (req) => {
      const s = Search.parse(req.query);
      return q.slipList(db, req.staff.storeId, s.q, s.status || null);
    });
    r.post("/win-slips", async (req) => {
      const id = await ledger.addSlip(ctx(req.staff), WinSlipBody.parse(req.body));
      return q.slipDetail(db, req.staff.storeId, id);
    });
    r.get("/win-slips/:id", (req) => q.slipDetail(db, req.staff.storeId, Id.parse(req.params).id));
    r.post("/win-slips/:id/void", async (req) => {
      requireManager(req.staff);
      await ledger.voidSlip(ctx(req.staff), Id.parse(req.params).id, VoidBody.parse(req.body).reason);
      return ok;
    });
    const photo = (body: unknown): Buffer => {
      if (!Buffer.isBuffer(body)) throw badRequest("Send a JPEG or PNG photo", "bad_image");
      return body;
    };
    r.post("/win-slips/read", async (req) => parseSlip(await readLines(await normalisePhoto(photo(req.body)))));

    // Wallet
    r.post("/wallet/credits", async (req) => {
      const b = CreditBody.parse(req.body);
      if (b.source !== "win_slip") await checkPin(db, req.staff.id, b.pin);
      const id = b.source === "win_slip" ? await ledger.creditFromSlip(ctx(req.staff), b) : await ledger.creditManual(ctx(req.staff), b);
      return q.transactionDetail(db, req.staff.storeId, id);
    });
    r.post("/wallet/debits", async (req) => {
      const b = DebitBody.parse(req.body);
      await checkPin(db, req.staff.id, b.pin);
      return q.transactionDetail(db, req.staff.storeId, await ledger.debit(ctx(req.staff), b));
    });
    r.get("/activity", (req) => {
      const { date } = z.object({ date: z.iso.date().optional() }).parse(req.query);
      return q.activity(db, req.staff.storeId, date ?? null);
    });
    r.get("/transactions/:id", (req) => q.transactionDetail(db, req.staff.storeId, Id.parse(req.params).id));
    r.post("/transactions/:id/reverse", async (req) => {
      requireManager(req.staff);
      const id = await ledger.reverse(ctx(req.staff), Id.parse(req.params).id, ReverseBody.parse(req.body));
      return q.transactionDetail(db, req.staff.storeId, id);
    });

    // Reports and scans
    r.get("/reports/bookkeeping", (req) => {
      const f = z.object({ type: z.enum(REPORT_TYPES).default("bookkeeping"), from: z.coerce.date(), to: z.coerce.date() }).parse(req.query);
      if (f.from > f.to) throw badRequest("The start must be before the end");
      return q.bookkeeping(db, req.staff.storeId, f.type, f.from, f.to);
    });
    r.put("/reports/bookkeeping", async (req) => {
      requireManager(req.staff);
      await editReport(ctx(req.staff), ReportEditBody.parse(req.body));
      return ok;
    });
    r.get("/scans", (req) => q.scanList(db, req.staff.storeId, { limit: 10 }));
    r.post("/scans", async (req): Promise<ScanDraft> => {
      const image = await normalisePhoto(photo(req.body));
      const detected = parseReceipt(await readLines(image));
      // The top of a long receipt is fine without machines, because the rest can still be added.
      if (!isReceipt(detected))
        throw badRequest("No receipt was found in this photo. Retake it closer, with the receipt flat, well lit and in frame.", "nothing_found");
      const { storeId } = req.staff;
      const scan = await one<{ id: number }>(db,
        `INSERT INTO scans (store_id, kind, detected, image, image_type, created_by, created_at)
         VALUES ($1,$2,$3,$4,'image/jpeg',$5,now()) RETURNING id`, [storeId, detected.kind, JSON.stringify(detected), image, req.staff.id]);
      const known = await rows<{ number: number }>(db, "SELECT number FROM machines WHERE store_id = $1", [storeId]);
      return { id: scan!.id, detected, knownMachines: known.map((m) => m.number) };
    });
    // The next piece of a receipt that didn't fit in one photo.
    r.post("/scans/:id/parts", async (req): Promise<ScanPart> => {
      const { id } = Id.parse(req.params);
      const { storeId } = req.staff;
      const draft = async (from: Queryable, lock = "") => {
        const s = await one<{ status: string; detected: DetectedReceipt; image: Buffer }>(from,
          `SELECT status, detected, image FROM scans WHERE id = $1 AND store_id = $2 ${lock}`, [id, storeId]);
        if (!s) throw notFound("That scan");
        if (s.status === "saved") throw conflict("This receipt has already been saved", "scan_saved");
        return s;
      };
      await draft(db); // no point reading the photo if it can't be added
      const image = await normalisePhoto(photo(req.body));
      const lines = await readLines(image);
      return transaction(db, async (tx) => {
        const scan = await draft(tx, "FOR UPDATE");
        const added = addPart(scan.detected, lines);
        if (!added) throw badRequest("No machine totals were found in this photo. Retake the remaining part, flat and in frame.", "nothing_found");
        const joined = added.above ? await joinPhotos(image, scan.image) : await joinPhotos(scan.image, image);
        await rows(tx, "UPDATE scans SET kind = $2, detected = $3, image = $4 WHERE id = $1",
          [id, added.detected.kind, JSON.stringify(added.detected), joined]);
        return added;
      });
    });
    r.put("/scans/:id", async (req) => {
      const { id } = Id.parse(req.params);
      await ledger.saveScan(ctx(req.staff), id, SaveScanBody.parse(req.body));
      return ok;
    });
    r.get("/scans/:id/image", async (req, reply) => {
      const s = await one<{ image: Buffer | null; image_type: string }>(db,
        "SELECT image, image_type FROM scans WHERE id = $1 AND store_id = $2", [Id.parse(req.params).id, req.staff.storeId]);
      if (!s?.image) throw notFound("That photo");
      return reply.type(s.image_type).send(s.image);
    });
  }, { prefix: "/api" });

  const web = opts.webDir && existsSync(opts.webDir) ? opts.webDir : null;
  if (web) await app.register(fastifyStatic, { root: web });
  app.setNotFoundHandler((req, reply) => {
    if (web && req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
    return reply.status(404).send({ error: { code: "not_found", message: "Not found" } });
  });
  app.addHook("onClose", stopOcr);
  return app;
}
