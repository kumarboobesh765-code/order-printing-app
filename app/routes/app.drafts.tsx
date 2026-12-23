import { useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { fetchQueueDraftOrders } from "../lib/orders.server";
import { ensureShop } from "../lib/settings.server";
import { PrintForm } from "../components/print-form";
import {
  checkedProp,
  disabledProp,
  eventChecked,
  formatDate,
  formatMoney,
  loadingProp,
  statusLabel,
} from "../components/ui";
import { isPaperSize } from "../lib/types";
import type { DocumentType } from "../lib/types";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  let drafts: Awaited<ReturnType<typeof fetchQueueDraftOrders>> = [];
  let draftError: string | null = null;
  try {
    drafts = await fetchQueueDraftOrders(admin, 100);
  } catch (e) {
    draftError = e instanceof Error ? e.message : "Could not load draft orders";
  }
  return {
    drafts,
    draftError,
    paperSize: isPaperSize(shop.defaultPaperSize) ? shop.defaultPaperSize : "a4",
  };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function DraftsPage() {
  const data = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [documents, setDocuments] = useState<DocumentType[]>([
    "invoice",
    "packing_slip",
  ]);

  return (
    <s-page heading="Draft orders">
      <s-section>
        <s-stack gap="base">
          <Link to={`/app/orders?${searchParams.toString()}`}>Back to Orders</Link>
          <s-text color="subdued">
            Print a proforma invoice, invoice or packing slip for a draft
            order before it is completed. Drafts and proformas never get
            an invoice number.
          </s-text>
          {data.draftError ? (
            <s-banner tone="warning" heading="Draft orders unavailable">
              {data.draftError}
            </s-banner>
          ) : data.drafts.length === 0 ? (
            <s-text color="subdued">
              No open or invoice-sent draft orders right now.
            </s-text>
          ) : (
            <PrintForm>
              {(printing) => (
                <s-stack gap="base">
                  <s-stack direction="inline" gap="base" alignItems="center">
                    {(
                      [
                        ["proforma", "Proforma invoice"],
                        ["invoice", "Invoice"],
                        ["packing_slip", "Packing slip"],
                      ] as Array<[DocumentType, string]>
                    ).map(([doc, label]) => (
                      <s-checkbox
                        key={doc}
                        label={label}
                        name="documents"
                        value={doc}
                        {...checkedProp(documents.includes(doc))}
                        onChange={(e) =>
                          setDocuments((prev) =>
                            eventChecked(e)
                              ? [...prev.filter((d) => d !== doc), doc]
                              : prev.filter((d) => d !== doc),
                          )
                        }
                      />
                    ))}
                    <input type="hidden" name="paperSize" value={data.paperSize} />
                    <input type="hidden" name="sortBy" value="age" />
                    <input type="hidden" name="pickListMode" value="per_order" />
                    <s-button
                      type="submit"
                      variant="primary"
                      icon="print"
                      {...loadingProp(printing)}
                      {...disabledProp(
                        printing || selected.size === 0 || documents.length === 0,
                      )}
                    >
                      {printing
                        ? "Preparing print…"
                        : `Print ${selected.size} draft${selected.size === 1 ? "" : "s"}`}
                    </s-button>
                  </s-stack>
                  <s-table>
                    <s-table-header-row>
                      <s-table-header listSlot="inline">
                        <s-text color="subdued">Select</s-text>
                      </s-table-header>
                      <s-table-header listSlot="primary">Draft</s-table-header>
                      <s-table-header>Date</s-table-header>
                      <s-table-header>Customer</s-table-header>
                      <s-table-header format="numeric">Items</s-table-header>
                      <s-table-header format="currency">Total</s-table-header>
                      <s-table-header>Status</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {data.drafts.map((draft) => (
                        <s-table-row key={draft.id}>
                          <s-table-cell>
                            <s-checkbox
                              label={`Select draft order ${draft.name}`}
                              labelAccessibilityVisibility="exclusive"
                              name="orderIds"
                              value={draft.id}
                              {...checkedProp(selected.has(draft.id))}
                              onChange={(e) =>
                                setSelected((prev) => {
                                  const next = new Set(prev);
                                  if (eventChecked(e)) next.add(draft.id);
                                  else next.delete(draft.id);
                                  return next;
                                })
                              }
                            />
                          </s-table-cell>
                          <s-table-cell>
                            <s-text type="strong">{draft.name}</s-text>
                          </s-table-cell>
                          <s-table-cell>{formatDate(draft.createdAt)}</s-table-cell>
                          <s-table-cell>{draft.customerName ?? "—"}</s-table-cell>
                          <s-table-cell>{draft.itemCount}</s-table-cell>
                          <s-table-cell>
                            {formatMoney(draft.total, draft.currency)}
                          </s-table-cell>
                          <s-table-cell>
                            <s-badge tone="info">
                              {statusLabel(draft.draftStatus ?? "OPEN")}
                            </s-badge>
                          </s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                </s-stack>
              )}
            </PrintForm>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
