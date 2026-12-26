import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { branding } from "../config/branding";
import { effectivePlan, planAccessForShop } from "../lib/billing.server";
import db from "../db.server";
import {
  ensureShop,
  getMonthlyUsage,
  parseTemplateSettings,
} from "../lib/settings.server";
import {
  ActionCard,
  Hero,
  StatCard,
  UsageMeter,
  documentListLabel,
  formatDateTime,
} from "../components/ui";
import { timed, withTimeout, withTimeoutFallback } from "../lib/timeout";
import { retryDueInvoiceEmails } from "../lib/email.server";
import {
  cleanupExpiredCustomerDataExports,
  listReadyCustomerDataExports,
} from "../lib/privacy.server";

// Home must always render. Every DB/external call below is bounded
// with a timeout + fallback (live bug: Home blank >60s while
// Templates/Station/History loaded — Home is the only page firing
// 4 parallel DB queries after the shop upsert, so a slow/exhausted
// Neon pool or a hung query blanked just this page; Render cold
// start would delay every page equally). Billing is NOT synced here
// (effectivePlan is synchronous, DEV_PLAN_OVERRIDE checked first)
// and webhook-ensure is fire-and-forget in the parent loader, so
// neither can block Home. Timings are logged per step.
const AUTH_TIMEOUT_MS = 15_000;
const DB_TIMEOUT_MS = 5_000;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const loaderStart = Date.now();
  // Auth has no safe fallback (redirects/401s must propagate), but
  // bound it so a hung session-store DB query errors visibly
  // instead of hanging blank forever.
  const { session } = await timed("home:authenticate", () =>
    withTimeout(
      authenticate.admin(request),
      AUTH_TIMEOUT_MS,
      "home authenticate",
    ),
  );
  const shop = await timed("home:ensureShop", () =>
    withTimeoutFallback(
      ensureShop(session.shop),
      DB_TIMEOUT_MS,
      "home ensureShop",
      null,
    ),
  );
  if (!shop) {
    // DB unreachable/slow: render Home with defaults rather than hang.
    const plan = effectivePlan({ planHandle: "free" });
    console.warn(
      `[timing] home:loader degraded (no shop row) total=${Date.now() - loaderStart}ms`,
    );
    return {
      shopDomain: session.shop,
      usage: 0,
      planName: plan.name,
      planLimit: plan.monthlyOrderLimit,
      billingMessage: null as string | null,
      jobCount: 0,
      presetCount: 0,
      templateReady: false,
      recentJobs: [],
      privacyExports: [],
      isAccountOwner: false,
    };
  }
  void retryDueInvoiceEmails(shop.id).catch(() => {});
  // Exports are deleted 30 days after creation; cron does this too,
  // Home load is the opportunistic path so it happens even without
  // a scheduler. Fire-and-forget: never blocks or breaks Home.
  void cleanupExpiredCustomerDataExports().catch(() => {});
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const [usage, jobCount, presetCount, recentJobs, privacyExports, sessionRow] = await timed(
    "home:queries",
    () =>
      Promise.all([
        withTimeoutFallback(
          getMonthlyUsage(shop.id),
          DB_TIMEOUT_MS,
          "home getMonthlyUsage",
          0,
        ),
        withTimeoutFallback(
          db.printJob.count({ where: { shopId: shop.id } }),
          DB_TIMEOUT_MS,
          "home printJob.count",
          0,
        ),
        withTimeoutFallback(
          db.savedPreset.count({ where: { shopId: shop.id } }),
          DB_TIMEOUT_MS,
          "home savedPreset.count",
          0,
        ),
        withTimeoutFallback(
          db.printJob.findMany({
            where: { shopId: shop.id },
            orderBy: { createdAt: "desc" },
            take: 5,
          }),
          DB_TIMEOUT_MS,
          "home printJob.findMany",
          [],
        ),
        withTimeoutFallback(
          listReadyCustomerDataExports(shop.id),
          DB_TIMEOUT_MS,
          "home privacyExports",
          [],
        ),
        withTimeoutFallback(
          db.session.findUnique({
            where: { id: session.id },
            select: { accountOwner: true },
          }),
          DB_TIMEOUT_MS,
          "home session owner",
          null,
        ),
      ]),
  );
  const access = planAccessForShop(shop);
  const plan = access.plan;
  console.log(`[timing] home:loader total=${Date.now() - loaderStart}ms`);
  return {
    shopDomain: session.shop,
    usage,
    planName: plan.name,
    planLimit: plan.monthlyOrderLimit,
    billingMessage: access.message ?? access.warningMessage,
    jobCount,
    presetCount,
    templateReady: Boolean(settings.storeName),
    recentJobs: recentJobs.map((j) => ({
      id: j.id,
      orderCount: j.orderCount,
      documentTypes: j.documentTypes,
      isReprint: j.isReprint,
      createdAt: j.createdAt.toISOString(),
    })),
    privacyExports: privacyExports.map((e) => ({
      id: e.id,
      expiresAt: e.expiresAt.toISOString(),
      downloaded: e.downloadedAt !== null,
    })),
    isAccountOwner:
      sessionRow?.accountOwner === true ||
      session.onlineAccessInfo?.associated_user?.account_owner === true,
  };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function Index() {
  const data = useLoaderData<typeof loader>();
  const steps = [
    {
      done: data.templateReady,
      label: "Set up your template — store name, logo, tax/GST number, toggles",
      href: "/app/templates",
      cta: "Templates",
    },
    {
      done: data.jobCount > 0,
      label:
        "Print your first batch from Orders (up to 500 orders, in parcel order)",
      href: "/app/orders",
      cta: "Orders",
    },
    {
      done: data.presetCount > 0,
      label:
        "Save a print preset, e.g. “Morning COD batch”, for one-click setup",
      href: "/app/orders",
      cta: "Create preset",
    },
    {
      done: data.jobCount > 1,
      label: "Reprint a single document from print history after a printer jam",
      href: "/app/history",
      cta: "Print history",
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <s-page heading={branding.appName}>
      <s-button
        slot="primary-action"
        variant="primary"
        href="/app/orders"
        icon="print"
      >
        Print orders
      </s-button>

      {data.privacyExports.length > 0 ? (
        <s-section heading="Customer data request">
          <s-stack direction="block" gap="base">
            {data.privacyExports.map((privacyExport) => (
              <s-banner
                key={privacyExport.id}
                tone="warning"
                heading="Customer data request export ready"
              >
                <s-stack direction="block" gap="small-100">
                  <s-text>
                    Shopify sent a customer data request for this store.
                    Everything {branding.appName} stores about that
                    customer has been compiled into an export
                    {privacyExport.downloaded ? " (already downloaded)" : ""}.
                    Download it and pass it to the customer through your
                    privacy-request process. The export is deleted on{" "}
                    {formatDateTime(privacyExport.expiresAt)}.
                  </s-text>
                  {data.isAccountOwner ? (
                    <s-button
                      variant="primary"
                      href={`/app/privacy-export/${privacyExport.id}`}
                    >
                      Download customer data export
                    </s-button>
                  ) : (
                    <s-text color="subdued">
                      Only the store account owner can download it — ask
                      the account owner to open this page.
                    </s-text>
                  )}
                </s-stack>
              </s-banner>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      {data.billingMessage ? (
        <s-section>
          <s-banner tone="warning" heading="Subscription check">
            {data.billingMessage}
          </s-banner>
        </s-section>
      ) : null}

      <s-section>
        <Hero
          eyebrow="Print station"
          title="New order in, packing slip out."
          sub={branding.tagline}
        >
          <div className="ui-stats">
            <StatCard
              value={`${doneCount}/${steps.length}`}
              label="Setup steps done"
            />
            <StatCard
              value={String(data.usage)}
              label="Orders printed this month"
            />
            <StatCard value={data.planName} label="Current plan" />
            <StatCard
              value={String(data.jobCount)}
              label="Print jobs so far"
            />
          </div>
        </Hero>
      </s-section>

      <s-section heading="Get set up" subheading="Four quick steps to a calmer packing bench.">
        <s-stack gap="base">
          <s-stack gap="small-100">
            <s-stack
              direction="inline"
              gap="small-100"
              alignItems="center"
              justifyContent="space-between"
            >
              <s-text type="strong">Setup progress</s-text>
              <s-text color="subdued">
                {doneCount} of {steps.length} done
              </s-text>
            </s-stack>
            <s-progress
              value={doneCount}
              max={steps.length}
              tone={doneCount === steps.length ? "success" : "info"}
              accessibilityLabel={`Setup progress: ${doneCount} of ${steps.length} steps done`}
            />
          </s-stack>

          <s-stack gap="small-100">
            {steps.map((step) => (
              <div key={step.label} className="ui-row-card">
                <s-stack
                  direction="inline"
                  gap="base"
                  alignItems="center"
                  justifyContent="space-between"
                >
                  <s-stack
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                  >
                    {step.done ? (
                      <s-badge tone="success" icon="check">
                        Done
                      </s-badge>
                    ) : (
                      <s-badge tone="neutral">To do</s-badge>
                    )}
                    <s-text color={step.done ? "subdued" : "base"}>
                      {step.label}
                    </s-text>
                  </s-stack>
                  <s-button
                    variant={step.done ? "secondary" : "primary"}
                    href={step.href}
                  >
                    {step.cta}
                  </s-button>
                </s-stack>
              </div>
            ))}
          </s-stack>
        </s-stack>
      </s-section>

      <s-section
        heading="Quick actions"
        subheading="Jump straight to the job you need."
      >
        <div className="ui-actions">
          <ActionCard href="/app/orders" icon="🖨️" title="Print orders"
            text="Bulk-print up to 500 orders, collated in parcel order." />
          <ActionCard href="/app/station" icon="⚡" title="Print station"
            text="Leave it open — new orders arrive here for printing. Confirm each batch, or set up silent printing." />
          <ActionCard href="/app/templates" icon="🎨" title="Templates"
            text="5 free designs, every paper size, custom Liquid code." />
          <ActionCard href="/app/history" icon="↩️" title="Print history"
            text="Reprint any single document after a printer jam." />
        </div>
      </s-section>

      <s-section slot="aside" heading="Plan & usage">
        <div className="ui-row-card"><s-stack gap="base">
          <UsageMeter
            usage={data.usage}
            limit={data.planLimit}
            planName={data.planName}
          />
          <ul className="ui-checklist">
            <li><span className="ui-check-mark" aria-hidden="true">✓</span>Auto-print included on every plan</li>
            <li><span className="ui-check-mark" aria-hidden="true">✓</span>Reprints never count against usage</li>
            <li><span className="ui-check-mark" aria-hidden="true">✓</span>{data.planLimit === null
              ? "Unlimited orders — no branding"
              : "Free: 50 orders/mo with small app branding"}</li>
            <li><span className="ui-check-mark" aria-hidden="true">✓</span>No surprise charges — never auto-charged</li>
          </ul>
          <s-button variant="primary" href="/app/plans">
            View plans
          </s-button>
        </s-stack></div>
      </s-section>

      <s-section slot="aside" heading="Recent print jobs">
        {data.recentJobs.length === 0 ? (
          <s-empty-state heading="No print jobs yet">
            <s-text slot="subheading">
              Nothing printed yet for {data.shopDomain}. Print your first batch
              from the Orders.
            </s-text>
            <s-button
              slot="primary-action"
              variant="primary"
              href="/app/orders"
              icon="print"
            >
              Print orders
            </s-button>
          </s-empty-state>
        ) : (
          <s-stack gap="base">
            <s-stack gap="small-100">
              {data.recentJobs.map((job) => (
                <div key={job.id} className="ui-row-card">
                  <s-stack gap="small-500">
                    <s-stack direction="inline" gap="small-100" alignItems="center" justifyContent="space-between">
                      <s-text type="strong">
                        {job.orderCount} order{job.orderCount === 1 ? "" : "s"}
                      </s-text>
                      {job.isReprint ? <s-badge tone="info">Reprint</s-badge> : null}
                    </s-stack>
                    <s-text color="subdued">
                      {documentListLabel(job.documentTypes)} · {formatDateTime(job.createdAt)}
                    </s-text>
                  </s-stack>
                </div>
              ))}
            </s-stack>
            <s-button variant="secondary" href="/app/history">
              View print history
            </s-button>
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}
