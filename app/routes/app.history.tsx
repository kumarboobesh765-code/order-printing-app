import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const jobs = await db.printJob.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { items: { orderBy: { position: "asc" } } },
  });
  return {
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
      orderIds: JSON.parse(job.orderIdsJson) as string[],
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
      <s-section heading="Print jobs">
        <s-paragraph>
          Printer jammed? Reprint any single document below — no need to
          reprint the whole batch. Reprints do not count against plan usage.
        </s-paragraph>
        {data.jobs.length === 0 ? (
          <s-paragraph>
            No print jobs yet. <Link to="/app/orders">Print your first batch</Link>
          </s-paragraph>
        ) : (
          data.jobs.map((job) => (
            <div
              key={job.id}
              style={{ borderTop: "1px solid #e3e3e3", padding: "12px 0" }}
            >
              <div>
                <strong>{job.createdAt.slice(0, 16).replace("T", " ")}</strong>{" "}
                · {job.orderCount} orders · {job.documentTypes} ·{" "}
                {job.paperSize === "thermal_4x6" ? "4×6 thermal" : job.paperSize.toUpperCase()}{" "}
                · sorted by {job.sortBy}
                {job.byFulfilment ? " · by fulfilment" : ""}
                {job.isReprint ? " · reprint" : ""}
                {job.createdBy ? ` · by ${job.createdBy}` : ""}
              </div>
              {/* Reprint whole batch */}
              <form method="post" action="/app/print" target="_blank" style={{ display: "inline-block", margin: "6px 8px 6px 0" }}>
                {job.orderIds.map((id) => (
                  <input key={id} type="hidden" name="orderIds" value={id} />
                ))}
                {job.documentTypes.split(",").map((doc) => (
                  <input key={doc} type="hidden" name="documents" value={doc} />
                ))}
                <input type="hidden" name="paperSize" value={job.paperSize} />
                <input type="hidden" name="sortBy" value={job.sortBy} />
                <input type="hidden" name="pickListMode" value={job.pickListMode} />
                {job.byFulfilment ? <input type="hidden" name="byFulfilment" value="on" /> : null}
                <input type="hidden" name="isReprint" value="true" />
                <button type="submit" style={{ cursor: "pointer" }}>
                  Reprint whole batch
                </button>
              </form>
              {/* Reprint single documents */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {job.items
                  .filter((item) => item.orderId)
                  .map((item) => (
                    <form key={item.id} method="post" action="/app/print" target="_blank">
                      <input type="hidden" name="orderIds" value={item.orderId} />
                      <input type="hidden" name="documents" value={item.documentType} />
                      <input type="hidden" name="paperSize" value={job.paperSize} />
                      <input type="hidden" name="sortBy" value={job.sortBy} />
                      <input type="hidden" name="pickListMode" value="per_order" />
                      {item.fulfilmentId ? (
                        <input type="hidden" name="fulfilmentId" value={item.fulfilmentId} />
                      ) : null}
                      <input type="hidden" name="isReprint" value="true" />
                      <button type="submit" style={{ cursor: "pointer" }}>
                        {item.orderName} · {item.documentType.replace("_", " ")}
                        {item.fulfilmentId ? " (partial)" : ""}
                      </button>
                    </form>
                  ))}
              </div>
            </div>
          ))
        )}
      </s-section>
    </s-page>
  );
}
