import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useEffect } from "react";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import { ensureShop, parseTemplateSettings } from "../lib/settings.server";
import {
  defaultTemplateForDocument,
  listPrintableTemplates,
} from "../lib/printable-templates";
import { isDocumentType } from "../lib/types";
import { PrintForm } from "../components/print-form";
import {
  isAwaitingConfirmation,
  printConfirmationLabel,
} from "../lib/print-confirmation";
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
  const historyDb = db as unknown as {
    printJob: { findMany: (args: unknown) => Promise<Array<{
      id: string; createdAt: Date; documentTypes: string; orderCount: number;
      paperSize: string; sortBy: string; pickListMode: string;
      byFulfilment: boolean; isReprint: boolean; createdBy: string | null;
      status: string; confirmedAt: Date | null;
      orderIdsJson: string;
      items: Array<{
        id: string; orderId: string; orderName: string; documentType: string;
        fulfilmentId: string | null; templateId: string | null;
        templateName: string | null; snapshotId: string | null;
        snapshot: { version: number } | null;
      }>;
    }>> };
  };
  const jobs = await historyDb.printJob.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      items: {
        orderBy: { position: "asc" },
        include: { snapshot: { select: { version: true } } },
      },
    },
  });
  // Reprints use the same template each document printed with. When
  // that template was deleted/disabled since, history says so and
  // offers the shop's current default for the document instead.
  const settings = parseTemplateSettings(shop.templateSettingsJson);
  const enabledTemplateIds = new Set(
    listPrintableTemplates(settings)
      .filter((t) => t.enabled)
      .map((t) => t.id),
  );
  const defaultFor = (documentType: string) =>
    isDocumentType(documentType)
      ? defaultTemplateForDocument(settings, documentType)
      : null;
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
      status: job.status,
      confirmedAt: job.confirmedAt?.toISOString() ?? null,
      createdBy: job.createdBy,
      orderIds: parseOrderIds(job.orderIdsJson),
      items: job.items.map((item) => {
        const templateAvailable = item.templateId
          ? enabledTemplateIds.has(item.templateId)
          : null;
        const fallback =
          item.templateId && !templateAvailable
            ? defaultFor(item.documentType)
            : null;
        return {
          id: item.id,
          orderId: item.orderId,
          orderName: item.orderName,
          documentType: item.documentType,
          fulfilmentId: item.fulfilmentId,
          templateId: item.templateId,
          templateName: item.templateName,
          snapshotVersion: item.snapshot?.version ?? null,
          templateAvailable,
          defaultTemplateId: fallback?.id ?? null,
          defaultTemplateName: fallback?.name ?? null,
        };
      }),
    })),
  };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

/** "Did it print?" for a job left unconfirmed (browser closed, or
 *  answered Later). Posts to /app/print/confirm, then revalidates. */
function ConfirmPrintButtons({ jobId }: { jobId: string }) {
  const fetcher = useFetcher<{ ok: boolean; status?: string }>();
  const revalidator = useRevalidator();
  const answered = fetcher.data?.ok === true;
  useEffect(() => {
    if (answered) revalidator.revalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered]);
  const answer = (value: "yes" | "no" | "later") => {
    const formData = new FormData();
    formData.set("jobId", jobId);
    formData.set("answer", value);
    fetcher.submit(formData, {
      method: "post",
      action: "/app/print/confirm",
    });
  };
  const busy = fetcher.state !== "idle";
  return (
    <s-banner tone="warning" heading="Did it print?">
      <s-stack gap="small-100">
        <s-text>
          This batch was prepared but never confirmed. Check the
          printer output, then answer — until then it does not count
          as printed.
        </s-text>
        <s-stack direction="inline" gap="small-100">
          <s-button
            type="button"
            variant="primary"
            onClick={() => answer("yes")}
            {...(busy ? { disabled: true } : {})}
          >
            Yes, it printed
          </s-button>
          <s-button
            type="button"
            variant="secondary"
            onClick={() => answer("no")}
            {...(busy ? { disabled: true } : {})}
          >
            No, it did not print
          </s-button>
          <s-button
            type="button"
            variant="tertiary"
            onClick={() => answer("later")}
            {...(busy ? { disabled: true } : {})}
          >
            Not sure yet
          </s-button>
        </s-stack>
      </s-stack>
    </s-banner>
  );
}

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

      {data.jobs.length === 0 ? (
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
            subheading="Printer jammed? Reprint any single document below — no need to reprint the whole batch. Reprints are included on every plan and do not count against plan usage."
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
            // Whole-batch reprint fields: same templates as printed;
            // deleted/disabled ones fall back to the current default
            // (server validates), legacy items reprint by document.
            const batchTemplateIds = [
              ...new Set(
                job.items.flatMap((item) =>
                  item.templateId
                    ? [
                        item.templateAvailable
                          ? item.templateId
                          : // No enabled default: send the deleted id
                            // so the server rejects clearly instead of
                            // silently omitting the document.
                            (item.defaultTemplateId ?? item.templateId),
                      ].filter((id): id is string => Boolean(id))
                    : [],
                ),
              ),
            ];
            const batchFallbacks = [
              ...new Map(
                job.items
                  .filter(
                    (item) =>
                      item.templateId &&
                      !item.templateAvailable &&
                      item.defaultTemplateId,
                  )
                  .map((item) => [
                    item.templateId as string,
                    {
                      fromTemplateId: item.templateId as string,
                      toTemplateId: item.defaultTemplateId as string,
                      fromName: item.templateName ?? item.templateId,
                      toName: item.defaultTemplateName,
                    },
                  ]),
              ).values(),
            ];
            const batchLegacyDocuments = [
              ...new Set(
                job.items
                  .filter((item) => !item.templateId)
                  .map((item) => item.documentType),
              ),
            ];
            const batchDocuments =
              job.items.length === 0
                ? job.documentTypes.split(",").filter(Boolean)
                : batchLegacyDocuments;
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
                    <s-badge
                      tone={
                        isAwaitingConfirmation(job.status)
                          ? "warning"
                          : job.status === "not_printed"
                            ? "critical"
                            : "success"
                      }
                    >
                      {printConfirmationLabel(job.status)}
                    </s-badge>
                    {job.isReprint ? (
                      <s-badge tone="info">Reprint</s-badge>
                    ) : null}
                    {job.createdBy ? (
                      <s-text color="subdued">by {job.createdBy}</s-text>
                    ) : null}
                  </s-stack>

                  {isAwaitingConfirmation(job.status) ? (
                    <ConfirmPrintButtons jobId={job.id} />
                  ) : null}
                  {job.status === "not_printed" ? (
                    <s-text color="subdued">
                      Marked as did not print — the orders stayed in
                      the to-print queue. Print them again from Orders.
                    </s-text>
                  ) : null}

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
                    {batchDocuments.map((doc) => (
                      <input
                        key={doc}
                        type="hidden"
                        name="documents"
                        value={doc}
                      />
                    ))}
                    {batchTemplateIds.map((id) => (
                      <input
                        key={id}
                        type="hidden"
                        name="templateIds"
                        value={id}
                      />
                    ))}
                    {batchFallbacks.map((fallback) => (
                      <input
                        key={fallback.fromTemplateId}
                        type="hidden"
                        name="templateFallback"
                        value={JSON.stringify({
                          fromTemplateId: fallback.fromTemplateId,
                          toTemplateId: fallback.toTemplateId,
                        })}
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
                    <input type="hidden" name="historyJobId" value={job.id} />
                    <s-button type="submit" variant="secondary" icon="print">
                      Reprint whole batch ({job.orderCount} orders)
                    </s-button>
                  </PrintForm>
                  {batchFallbacks.map((fallback) => (
                    <s-text key={fallback.fromTemplateId} color="subdued">
                      Template “{fallback.fromName}” was deleted or
                      disabled — reprints will use the current default
                      {fallback.toName ? ` “${fallback.toName}”` : ""}{" "}
                      instead.
                    </s-text>
                  ))}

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
                            {item.templateId ? (
                              <input
                                type="hidden"
                                name="templateIds"
                                value={
                                  item.templateAvailable
                                    ? item.templateId
                                    : (item.defaultTemplateId ?? item.templateId)
                                }
                              />
                            ) : (
                              <input
                                type="hidden"
                                name="documents"
                                value={item.documentType}
                              />
                            )}
                            {item.templateId &&
                            !item.templateAvailable &&
                            item.defaultTemplateId ? (
                              <input
                                type="hidden"
                                name="templateFallback"
                                value={JSON.stringify({
                                  fromTemplateId: item.templateId,
                                  toTemplateId: item.defaultTemplateId,
                                })}
                              />
                            ) : null}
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
                            <input
                              type="hidden"
                              name="historyJobId"
                              value={job.id}
                            />
                            <s-button type="submit" variant="tertiary">
                              {item.orderName} ·{" "}
                              {documentLabel(item.documentType)}
                              {item.templateName
                                ? ` · ${item.templateName}`
                                : ""}
                              {item.snapshotVersion
                                ? ` · issued v${item.snapshotVersion}`
                                : ""}
                              {item.fulfilmentId ? " (partial)" : ""}
                            </s-button>
                            {item.templateId && !item.templateAvailable ? (
                              <s-text color="subdued">
                                “{item.templateName ?? item.templateId}” was
                                deleted or disabled — reprint uses the
                                current default
                                {item.defaultTemplateName
                                  ? ` “${item.defaultTemplateName}”`
                                  : ""}
                                .
                              </s-text>
                            ) : null}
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
