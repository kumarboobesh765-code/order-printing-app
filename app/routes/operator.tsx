import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import db from "../db.server";
import {
  clearOperatorCookieHeader,
  createOperatorSession,
  loginThrottled,
  operatorClientKey,
  operatorConfigured,
  operatorCookieHeader,
  operatorSessionFromCookie,
  recordLoginAttempt,
  recordLoginSuccess,
  verifyOperatorPassword,
} from "../lib/operator.server";
import { launchWarnings } from "../lib/billing";
import { getPdfAvailability } from "../lib/pdf-availability.server";

// Private operator area (Phase 7): separate password login, shops /
// plans / usage / failed jobs / health. NO customer details are
// queried or shown — shop domain, plan and counts only.
const opDb = db as unknown as {
  shop: { findMany: (a: unknown) => Promise<Array<{
    id: string; shopDomain: string; planHandle: string;
    installedAt: Date; uninstalledAt: Date | null;
  }>> };
  orderUsage: { groupBy: (a: unknown) => Promise<Array<{
    shopId: string; _count: { _all: number };
  }>> };
  document: { count: (a: unknown) => Promise<number> };
  autoPrintJob: { count: (a: unknown) => Promise<number> };
  emailMessage: { count: (a: unknown) => Promise<number> };
  automationRun: { count: (a: unknown) => Promise<number> };
};

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (!operatorConfigured()) return { configured: false, authed: false };
  if (!operatorSessionFromCookie(request.headers.get("cookie"))) {
    return { configured: true, authed: false };
  }
  const now = new Date();
  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const [shops, usage, failedDocuments, failedPrint, failedEmails, failedRuns] =
    await Promise.all([
      opDb.shop.findMany({
        orderBy: { installedAt: "desc" }, take: 500,
        select: { id: true, shopDomain: true, planHandle: true,
          installedAt: true, uninstalledAt: true },
      }),
      opDb.orderUsage.groupBy({
        by: ["shopId"],
        where: { monthKey },
        _count: { _all: true },
      }),
      opDb.document.count({ where: { status: "failed" } }),
      opDb.autoPrintJob.count({ where: { status: "failed" } }),
      opDb.emailMessage.count({ where: { status: "failed" } }).catch(() => 0),
      opDb.automationRun.count({ where: { status: "failed" } }).catch(() => 0),
    ]);
  const usageByShop = new Map(usage.map((u) => [u.shopId, u._count._all]));
  const planCounts: Record<string, number> = {};
  for (const shop of shops) {
    planCounts[shop.planHandle] = (planCounts[shop.planHandle] ?? 0) + 1;
  }
  const pdf = await getPdfAvailability();
  return {
    configured: true,
    authed: true,
    launchWarnings: launchWarnings(process.env),
    pdf: {
      available: pdf.available,
      reasons: pdf.reasons,
      lastSeenAt: pdf.lastSeenAt?.toISOString() ?? null,
      heartbeatAgeMinutes: pdf.heartbeatAgeMs === null
        ? null : Math.round(pdf.heartbeatAgeMs / 60000),
      workerId: pdf.workerId,
    },
    planCounts,
    failed: { documents: failedDocuments, print: failedPrint,
      emails: failedEmails, automationRuns: failedRuns },
    shops: shops.map((shop) => ({
      domain: shop.shopDomain,
      plan: shop.planHandle,
      installedAt: shop.installedAt.toISOString().slice(0, 10),
      uninstalled: Boolean(shop.uninstalledAt),
      usageThisMonth: usageByShop.get(shop.id) ?? 0,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "logout") {
    return Response.json({ ok: true }, {
      headers: { "Set-Cookie": clearOperatorCookieHeader(isSecure(request)) },
    });
  }
  if (!operatorConfigured()) {
    return Response.json({ error: "Operator area is not configured." }, { status: 503 });
  }
  const key = operatorClientKey(request.headers);
  if (loginThrottled(key)) {
    console.warn(`[operator] login throttled ip=${key} at=${new Date().toISOString()}`);
    return Response.json(
      { error: "Too many attempts — wait 15 minutes." }, { status: 429 });
  }
  recordLoginAttempt(key);
  const password = String(form.get("password") ?? "");
  if (!verifyOperatorPassword(password, process.env.OPERATOR_PASSWORD_HASH)) {
    console.warn(`[operator] login failed ip=${key} at=${new Date().toISOString()}`);
    return Response.json({ error: "Wrong password." }, { status: 401 });
  }
  recordLoginSuccess(key);
  console.info(`[operator] login succeeded ip=${key} at=${new Date().toISOString()}`);
  const token = createOperatorSession(process.env.OPERATOR_SESSION_SECRET ?? "");
  return Response.json({ ok: true }, {
    headers: { "Set-Cookie": operatorCookieHeader(token, isSecure(request)) },
  });
};

const pageStyle: React.CSSProperties = {
  maxWidth: "60rem", margin: "0 auto", padding: "2rem 1rem",
  fontFamily: "Inter, -apple-system, 'Segoe UI', sans-serif",
  color: "#1a1d21", lineHeight: 1.5,
};

export default function OperatorPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as
    { error?: string } | undefined;
  if (!data.configured) {
    return (
      <main style={pageStyle}>
        <h1>Operator</h1>
        <p>Not configured. Set OPERATOR_PASSWORD_HASH and
          OPERATOR_SESSION_SECRET (see DEPLOY.md), then reload.</p>
      </main>
    );
  }
  if (!data.authed) {
    return (
      <main style={pageStyle}>
        <h1>Operator login</h1>
        {actionData?.error ? <p role="alert">{actionData.error}</p> : null}
        <Form method="post">
          <label>
            Password{" "}
            <input type="password" name="password" autoComplete="current-password" required />
          </label>{" "}
          <button type="submit">Log in</button>
        </Form>
      </main>
    );
  }
  return (
    <main style={pageStyle}>
      <h1>Operator</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="logout" />
        <button type="submit">Log out</button>
      </Form>
      {(data.launchWarnings ?? []).length ? (
        <section aria-label="Launch warnings" style={{
          border: "2px solid #b42318", background: "#fef3f2",
          borderRadius: 8, padding: "0.75rem 1rem", margin: "1rem 0",
        }}>
          <h2 style={{ marginTop: 0 }}>Launch warnings</h2>
          <ul>
            {(data.launchWarnings ?? []).map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : (
        <p>Launch warnings: none (real billing, no dev override).</p>
      )}
      <h2>PDF worker</h2>
      {data.pdf?.available ? (
        <p>
          Available — worker heartbeat {data.pdf.heartbeatAgeMinutes} min ago
          {data.pdf.workerId ? ` (${data.pdf.workerId})` : ""}, shared S3 and
          Chromium confirmed. PDF buttons and plan claims are shown.
        </p>
      ) : (
        <div>
          <p>
            <strong>Unavailable — PDF buttons and PDF plan claims are hidden
            from merchants</strong> and new PDF jobs are refused with a clear
            message instead of queueing forever. Invoice emails send without
            a PDF attachment. To enable PDF:
          </p>
          <ul>
            {(data.pdf?.reasons ?? []).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <p>
            Last heartbeat: {data.pdf?.lastSeenAt ?? "never"}
            {data.pdf?.workerId ? ` from ${data.pdf.workerId}` : ""}. The worker
            must run as its own service (npm run worker) with the same
            DATABASE_URL and identical S3_* env as web, plus Chromium.
          </p>
        </div>
      )}
      <h2>Plans</h2>
      <p>{Object.entries(data.planCounts ?? {})
        .map(([plan, count]) => `${plan}: ${count}`).join(" · ") || "No shops yet"}</p>
      <h2>Failed jobs</h2>
      <p>Documents: {data.failed?.documents} · Print: {data.failed?.print} ·
        Emails: {data.failed?.emails} · Automation runs: {data.failed?.automationRuns}</p>
      <h2>Health</h2>
      <p><a href="/health">/health</a> (database ping for uptime checks)</p>
      <h2>Shops</h2>
      <table>
        <thead>
          <tr><th>Shop</th><th>Plan</th><th>Installed</th><th>Usage this month</th><th>Status</th></tr>
        </thead>
        <tbody>
          {(data.shops ?? []).map((shop) => (
            <tr key={shop.domain}>
              <td>{shop.domain}</td><td>{shop.plan}</td>
              <td>{shop.installedAt}</td><td>{shop.usageThisMonth}</td>
              <td>{shop.uninstalled ? "Uninstalled" : "Installed"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
