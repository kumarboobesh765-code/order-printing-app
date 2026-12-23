import db from "../db.server";
import { captureError } from "../lib/monitoring.server";

// Public health endpoint for uptime checks: DB ping only, no data,
// no secrets. 200 when the database answers, 503 otherwise.
export const loader = async () => {
  const started = Date.now();
  try {
    await db.$queryRaw`SELECT 1`;
    return Response.json({
      ok: true,
      db: "ok",
      dbMs: Date.now() - started,
      uptimeSeconds: Math.round(process.uptime()),
      at: new Date().toISOString(),
    });
  } catch (error) {
    captureError(error, { route: "health" });
    return Response.json(
      { ok: false, db: "error", at: new Date().toISOString() },
      { status: 503 },
    );
  }
};
