import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import db from "../db.server";
import {
  clearOperatorCookieHeader,
  createOperatorSession,
  loginThrottled,
  operatorConfigured,
  operatorCookieHeader,
  operatorSessionFromCookie,
  recordLoginAttempt,
  verifyOperatorPassword,
} from "../lib/operator.server";

// Private operator area (Phase 7): separate password login, shops /
// plans / usage / failed jobs / health. NO customer details are
// queried or shown — shop domain, plan and counts only.
const opDb = db as unknown as {
  shop: { findMany: (a: unknown) => Promise<Array<{
    id: string; shopDomain: string; planHandle: string;
    installedAt: Date; uninstalledAt: Date | null;
  }>> };
  printJob: { groupBy: (a: unknown) => Promise<Array<{
    shopId: string; _sum: { orderCount: number | null };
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
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [shops, usage, failedDocuments, failedPrint, failedEmails, failedRuns] =
    await Promise.all([
      opDb.shop.findMany({
        orderBy: { installedAt: "desc" }, take: 500,
        select: { id: true, shopDomain: true, planHandle: true,
          installedAt: true, uninstalledAt: true },
      }),
      opDb.printJob.groupBy({
        by: ["shopId"],
        where: { createdAt: { gte: monthStart }, isReprint: false },
        _sum: { orderCount: true },
      }),
      opDb.document.count({ where: { status: "failed" } }),
      opDb.autoPrintJob.count({ where: { status: "failed" } }),
      opDb.emailMessage.count({ where: { status: "failed" } }).catch(() => 0),
      opDb.automationRun.count({ where: { status: "failed" } }).catch(() => 0),
    ]);
  const usageByShop = new Map(usage.map((u) => [u.shopId, u._sum.orderCount ?? 0]));
  const planCounts: Record<string, number> = {};
  for (const shop of shops) {
    planCounts[shop.planHandle] = (planCounts[shop.planHandle] ?? 0) + 1;
  }
  return {
    configured: true,
    authed: true,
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
  const key = request.headers.get("x-forwarded-for") ?? "operator";
  if (loginThrottled(key)) {
    return Response.json(
      { error: "Too many attempts — wait 15 minutes." }, { status: 429 });
  }
  recordLoginAttempt(key);
  const password = String(form.get("password") ?? "");
  if (!verifyOperatorPassword(password, process.env.OPERATOR_PASSWORD_HASH)) {
    return Response.json({ error: "Wrong password." }, { status: 401 });
  }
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
