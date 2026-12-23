import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";
import { effectivePlan } from "../lib/billing.server";
import { PrintForm } from "../components/print-form";
import {
  PageIntro,
  documentLabel,
  documentListLabel,
  formatDateTime,
  paperLabel,
  statusLabel,
} from "../components/ui";

function parseOrderIds(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = effectivePlan(shop);
  const jobs = await db.printJob.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { items: { orderBy: { position: "asc" } } },
  });
  return {
    planName: plan.name,
    reprintHistory: plan.reprintHistory,
    jobs: jobs.map((job) => ({
      id: job.id,
      createdAt: job.createdAt.toISOString(),
      documentTypes: job.documentTypes,
      orderCount: job.orderCount,
      paperSize: job.paperSize,
      sortBy: job.sortBy,
      pickListMode: job.pickListMode,
      byFulfilment: job.byFulfilment,
      isReprint: job.isReprint,
      createdBy: job.createdBy,
      orderIds: parseOrderIds(job.orderIdsJson),
      items: job.items.map((item) => ({
        id: item.id,
        orderId: item.orderId,
        orderName: item.orderName,
        documentType: item.documentType,
        fulfilmentId: item.fulfilmentId,
      })),
    })),
  };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function HistoryPage() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Print history">
      <s-button
        slot="primary-action"
        variant="primary"
        href="/app/orders"
        icon="print"
      >
        Print orders
      </s-button>

      <s-section>
        <PageIntro title="Every batch, one click to reprint" text="Printer jammed or a slip got damaged? Reprint just that one document instead of the whole batch." />
      </s-section>

      {!data.reprintHistory ? (
        <s-section heading="Reprint history is a Pro feature">
          <s-stack gap="base">
            <s-text>
              Your {data.planName} plan prints and auto-prints new orders.
              Upgrade to Pro ($14.99/mo) for print history with
              single-document reprints, unlimited printers, and print
              rules.
            </s-text>
            <s-button variant="primary" href="/app/plans">
              View plans
            </s-button>
          </s-stack>
        </s-section>
      ) : data.jobs.length === 0 ? (
        <s-section heading="Print jobs">
          <s-empty-state heading="No print jobs yet">
            <s-text slot="subheading">
              Printer jammed later? Every batch you print will show up here so
              you can reprint a single document without redoing the whole batch.
            </s-text>
            <s-button
              slot="primary-action"
              variant="primary"
              href="/app/orders"
              icon="print"
            >
              Print your first batch
            </s-button>
          </s-empty-state>
        </s-section>
      ) : (
        <>
          <s-section
            heading="Print jobs"
            subheading="Printer jammed? Reprint any single document below — no need to reprint the whole batch. Reprints do not count against plan usage (Pro)."
          >
            <s-stack direction="inline" gap="small-100" alignItems="center">
              <s-badge tone="info">
                {data.jobs.length} job{data.jobs.length === 1 ? "" : "s"}
              </s-badge>
              <s-text color="subdued">Most recent first</s-text>
            </s-stack>
          </s-section>

          {data.jobs.map((job) => {
            const singleDocs = job.items.filter((item) => item.orderId);
            return (
              <s-section
                key={job.id}
                heading={formatDateTime(job.createdAt)}
                subheading={`${job.orderCount} order${job.orderCount === 1 ? "" : "s"} · ${documentListLabel(job.documentTypes)}`}
              >
                <s-stack gap="base">
                  <s-stack
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                  >
                    <s-badge tone="neutral">
                      {paperLabel(job.paperSize)}
                    </s-badge>
                    <s-badge tone="neutral">
                      Sorted by {statusLabel(job.sortBy)}
                    </s-badge>
                    {job.byFulfilment ? (
                      <s-badge tone="neutral">By fulfilment</s-badge>
                    ) : null}
                    {job.isReprint ? (
                      <s-badge tone="info">Reprint</s-badge>
                    ) : null}
                    {job.createdBy ? (
                      <s-text color="subdued">by {job.createdBy}</s-text>
                    ) : null}
                  </s-stack>

                  {/* Reprint whole batch */}
                  <PrintForm>
                    {job.orderIds.map((id) => (
                      <input
                        key={id}
                        type="hidden"
                        name="orderIds"
                        value={id}
                      />
                    ))}
                    {job.documentTypes.split(",").map((doc) => (
                      <input
                        key={doc}
                        type="hidden"
                        name="documents"
                        value={doc}
                      />
                    ))}
                    <input
                      type="hidden"
                      name="paperSize"
                      value={job.paperSize}
                    />
                    <input type="hidden" name="sortBy" value={job.sortBy} />
                    <input
                      type="hidden"
                      name="pickListMode"
                      value={job.pickListMode}
                    />
                    {job.byFulfilment ? (
                      <input type="hidden" name="byFulfilment" value="on" />
                    ) : null}
                    <input type="hidden" name="isReprint" value="true" />
                    <s-button type="submit" variant="secondary" icon="print">
                      Reprint whole batch ({job.orderCount} orders)
                    </s-button>
                  </PrintForm>

                  {/* Reprint single documents */}
                  {singleDocs.length > 0 ? (
                    <s-stack gap="small-100">
                      <s-text type="strong">Reprint a single document</s-text>
                      <s-stack direction="inline" gap="small-100">
                        {singleDocs.map((item) => (
                          <PrintForm key={item.id}>
                            <input
                              type="hidden"
                              name="orderIds"
                              value={item.orderId}
                            />
                            <input
                              type="hidden"
                              name="documents"
                              value={item.documentType}
                            />
                            <input
                              type="hidden"
                              name="paperSize"
                              value={job.paperSize}
                            />
                            <input
                              type="hidden"
                              name="sortBy"
                              value={job.sortBy}
                            />
                            <input
                              type="hidden"
                              name="pickListMode"
                              value="per_order"
                            />
                            {item.fulfilmentId ? (
                              <input
                                type="hidden"
                                name="fulfilmentId"
                                value={item.fulfilmentId}
                              />
                            ) : null}
                            <input
                              type="hidden"
                              name="isReprint"
                              value="true"
                            />
                            <s-button type="submit" variant="tertiary">
                              {item.orderName} ·{" "}
                              {documentLabel(item.documentType)}
                              {item.fulfilmentId ? " (partial)" : ""}
                            </s-button>
                          </PrintForm>
                        ))}
                      </s-stack>
                    </s-stack>
                  ) : null}
                </s-stack>
              </s-section>
            );
          })}
        </>
      )}
    </s-page>
  );
}
