import { useMemo, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { MAX_BATCH_SIZE } from "../config/plans";
import db from "../db.server";
import { estimatePages } from "../lib/documents";
import { fetchDraftOrders, fetchOrders } from "../lib/orders.server";
import { ensureShop } from "../lib/settings.server";
import { PrintForm } from "../components/print-form";
import { ExportButton } from "../components/export-button";
import {
  PageIntro,
  checkedProp,
  disabledProp,
  eventChecked,
  eventValue,
  formatDate,
  formatMoney,
  fulfilmentTone,
  indeterminateProp,
  loadingProp,
  PaperOptions,
  paperLabel,
  statusLabel,
} from "../components/ui";
import { isPaperSize } from "../lib/types";
import type {
  DocumentType,
  PaperSize,
  PickListMode,
  SortBy,
} from "../lib/types";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const url = new URL(request.url);
  const filters = {
    fulfilmentStatus: url.searchParams.get("fulfilment") ?? "unfulfilled",
    payment: url.searchParams.get("payment") ?? "any",
    search: url.searchParams.get("q") ?? "",
    tag: url.searchParams.get("tag") ?? "",
  };
  let orders: Awaited<ReturnType<typeof fetchOrders>> = [];
  let error: string | null = null;
  try {
    orders = await fetchOrders(admin, filters, MAX_BATCH_SIZE);
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not load orders";
  }
  // Draft orders need read_draft_orders; missing scope degrades to a
  // banner in the draft section, never blocks the orders queue.
  let drafts: Awaited<ReturnType<typeof fetchDraftOrders>> = [];
  let draftError: string | null = null;
  try {
    drafts = await fetchDraftOrders(admin, 100);
  } catch (e) {
    draftError = e instanceof Error ? e.message : "Could not load draft orders";
  }
  const presets = await db.savedPreset.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
  });
  return {
    filters,
    error,
    orders: orders.map((o) => ({
      id: o.id,
      name: o.name,
      createdAt: o.createdAt,
      fulfilmentStatus: o.fulfilmentStatus,
      financialStatus: o.financialStatus,
      isCod: o.isCod,
      codAmount: o.codAmount,
      currency: o.currency,
      customerName: o.customerName,
      courier: o.courier,
      itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0),
      total: o.total,
      fulfilmentCount: o.fulfillments.length,
      refundCount: o.refunds.length,
      refundedTotal: o.refunds
        .reduce((sum, r) => sum + Number(r.totalRefunded), 0)
        .toFixed(2),
    })),
    draftError,
    drafts: drafts.map((o) => ({
      id: o.id,
      name: o.name,
      createdAt: o.createdAt,
      draftStatus: o.draftStatus,
      currency: o.currency,
      customerName: o.customerName,
      itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0),
      total: o.total,
    })),
    defaults: {
      documents: shop.defaultDocuments.split(",") as DocumentType[],
      paperSize: (isPaperSize(shop.defaultPaperSize) ? shop.defaultPaperSize : "a4") as PaperSize,
      sortBy: shop.defaultSort as SortBy,
      pickListMode: shop.pickListMode as PickListMode,
      byFulfilment: shop.printByFulfilment,
    },
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      documentTypes: p.documentTypes,
      paperSize: p.paperSize,
      sortBy: p.sortBy,
      pickListMode: p.pickListMode,
      byFulfilment: p.byFulfilment,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "save-preset") {
    const name = String(form.get("presetName") ?? "").trim();
    if (name) {
      await db.savedPreset.create({
        data: {
          shopId: shop.id,
          name,
          documentTypes:
            form.getAll("documents").join(",") || "packing_slip,invoice",
          paperSize: isPaperSize(String(form.get("paperSize") ?? "a4")) ? String(form.get("paperSize")) : "a4",
          sortBy: String(form.get("sortBy") ?? "age"),
          pickListMode: String(form.get("pickListMode") ?? "consolidated"),
          byFulfilment: form.get("byFulfilment") === "on",
        },
      });
    }
  }
  if (intent === "delete-preset") {
    await db.savedPreset.deleteMany({
      where: { id: String(form.get("presetId") ?? ""), shopId: shop.id },
    });
  }
  return null;
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function OrdersPage() {
  const data = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [documents, setDocuments] = useState<DocumentType[]>(
    data.defaults.documents,
  );
  const [paperSize, setPaperSize] = useState<PaperSize>(
    data.defaults.paperSize,
  );
  const [sortBy, setSortBy] = useState<SortBy>(data.defaults.sortBy);
  const [pickListMode, setPickListMode] = useState<PickListMode>(
    data.defaults.pickListMode,
  );
  const [byFulfilment, setByFulfilment] = useState(data.defaults.byFulfilment);
  const [presetId, setPresetId] = useState("");
  const [selectedDrafts, setSelectedDrafts] = useState<Set<string>>(new Set());
  const [draftDocuments, setDraftDocuments] = useState<DocumentType[]>([
    "invoice",
    "packing_slip",
  ]);
  const [presetName, setPresetName] = useState("");
  // Filter controls are controlled so the Polaris value attributes always
  // match what the GET form submits.
  const [filterFulfilment, setFilterFulfilment] = useState(
    data.filters.fulfilmentStatus,
  );
  const [filterPayment, setFilterPayment] = useState(data.filters.payment);
  const [filterSearch, setFilterSearch] = useState(data.filters.search);
  const [filterTag, setFilterTag] = useState(data.filters.tag);

  const pages = useMemo(
    () =>
      estimatePages(selected.size, {
        documents,
        paperSize,
        sortBy,
        pickListMode,
        byFulfilment,
      }),
    [selected.size, documents, paperSize, sortBy, pickListMode, byFulfilment],
  );

  const toggleOrder = (id: string, checked: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!checked) next.delete(id);
      else if (next.size < MAX_BATCH_SIZE) next.add(id);
      return next;
    });

  const toggleDocument = (doc: DocumentType, checked: boolean) =>
    setDocuments((prev) =>
      checked
        ? [...prev.filter((d) => d !== doc), doc]
        : prev.filter((d) => d !== doc),
    );

  const applyPreset = (id: string) => {
    setPresetId(id);
    const preset = data.presets.find((p) => p.id === id);
    if (!preset) return;
    setDocuments(preset.documentTypes.split(",") as DocumentType[]);
    setPaperSize(preset.paperSize as PaperSize);
    setSortBy(preset.sortBy as SortBy);
    setPickListMode(preset.pickListMode as PickListMode);
    setByFulfilment(preset.byFulfilment);
  };

  // One-click print setups for common store jobs — no need to touch
  // every control. Merchants can still tweak anything afterwards.
  const QUICK_SETUPS: Array<{
    label: string;
    hint: string;
    documents: DocumentType[];
    paperSize: PaperSize;
    sortBy: SortBy;
    pickListMode: PickListMode;
  }> = [
    { label: "📦 Parcel pack", hint: "Slip + invoice · A4", documents: ["packing_slip", "invoice"], paperSize: "a4", sortBy: "age", pickListMode: "consolidated" },
    { label: "🏷️ Thermal labels", hint: "Slip + invoice · 4×6", documents: ["packing_slip", "invoice"], paperSize: "thermal_4x6", sortBy: "age", pickListMode: "consolidated" },
    { label: "🧾 Receipt printer", hint: "Invoice · 80mm", documents: ["invoice"], paperSize: "receipt_80mm", sortBy: "age", pickListMode: "consolidated" },
    { label: "🗂️ Pick & pack batch", hint: "Pick list + slip + invoice · A4", documents: ["pick_list", "packing_slip", "invoice"], paperSize: "a4", sortBy: "sku", pickListMode: "consolidated" },
    { label: "💵 COD first", hint: "Slip + invoice · COD parcels first", documents: ["packing_slip", "invoice"], paperSize: "a4", sortBy: "cod", pickListMode: "consolidated" },
  ];
  const applyQuickSetup = (setup: (typeof QUICK_SETUPS)[number]) => {
    setDocuments(setup.documents);
    setPaperSize(setup.paperSize);
    setSortBy(setup.sortBy);
    setPickListMode(setup.pickListMode);
    setPresetId("");
  };

  const selectableCount = Math.min(data.orders.length, MAX_BATCH_SIZE);
  const allSelected = selectableCount > 0 && selected.size === selectableCount;
  const someSelected = selected.size > 0 && !allSelected;

  return (
    <s-page heading="Orders queue">
      {data.error ? (
        <s-banner
          slot="supplemental-start"
          tone="critical"
          heading="Could not load orders"
        >
          {data.error}
        </s-banner>
      ) : null}

      <s-section>
        <PageIntro title="Bulk print, in parcel order" text="Filter, select up to 500 orders, and print pick list + packing slips + invoices collated for packing. COD orders can go first." />
      </s-section>

      <s-section
        heading="Filter orders"
        subheading="Narrow the queue, then select the orders to print as one collated batch."
      >
        <Form method="get">
          <s-stack gap="base">
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(170px, 1fr))"
              gap="base"
              alignItems="end"
            >
              <s-select
                label="Fulfilment"
                name="fulfilment"
                value={filterFulfilment}
                onChange={(e) => setFilterFulfilment(eventValue(e))}
              >
                <s-option value="unfulfilled">Unfulfilled</s-option>
                <s-option value="partial">Partially fulfilled</s-option>
                <s-option value="fulfilled">Fulfilled</s-option>
                <s-option value="any">Any</s-option>
              </s-select>
              <s-select
                label="Payment"
                name="payment"
                value={filterPayment}
                onChange={(e) => setFilterPayment(eventValue(e))}
              >
                <s-option value="any">COD + prepaid</s-option>
                <s-option value="cod">COD only</s-option>
                <s-option value="prepaid">Prepaid only</s-option>
              </s-select>
              <s-search-field
                label="Search"
                name="q"
                value={filterSearch}
                placeholder="#1001 or customer"
                onInput={(e) => setFilterSearch(eventValue(e))}
                onChange={(e) => setFilterSearch(eventValue(e))}
              />
              <s-text-field
                label="Tag"
                name="tag"
                value={filterTag}
                placeholder="e.g. cod"
                onInput={(e) => setFilterTag(eventValue(e))}
                onChange={(e) => setFilterTag(eventValue(e))}
              />
            </s-grid>
            <s-stack direction="inline" gap="small-100">
              <s-button type="submit" variant="primary" icon="search">
                Apply filters
              </s-button>
              {searchParams.toString() ? (
                <s-button variant="tertiary" href="/app/orders">
                  Clear
                </s-button>
              ) : null}
            </s-stack>
          </s-stack>
        </Form>
      </s-section>

      {/* Print setup + selection: submitted with the App Bridge session
          token and opened as a Blob tab (see components/print-form). */}
      <PrintForm>
        {(printing) => (
          <>
            <s-section
              heading="Step 1 — Print setup"
              subheading="Pick a quick setup or choose documents and paper. Everything prints collated in parcel order, pick list first."
            >
              <s-stack gap="base">
                <s-stack gap="small-100">
                  <s-text type="strong">Quick setup — one click</s-text>
                  <s-stack direction="inline" gap="small-100">
                    {QUICK_SETUPS.map((setup) => (
                      <s-button
                        key={setup.label}
                        type="button"
                        variant="secondary"
                        onClick={() => applyQuickSetup(setup)}
                      >
                        {setup.label}
                      </s-button>
                    ))}
                  </s-stack>
                  <s-text color="subdued">
                    Then just tick orders below and press Print. Change any
                    detail afterwards if you need to.
                  </s-text>
                </s-stack>
                <s-divider />
                <s-grid
                  gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))"
                  gap="base"
                  alignItems="start"
                >
                  <s-stack gap="small-100">
                    <s-text type="strong">Documents</s-text>
                    {(
                      [
                        ["pick_list", "Pick list"],
                        ["packing_slip", "Packing slip"],
                        ["invoice", "Invoice"],
                        ["credit_note", "Credit note (refunds)"],
                      ] as Array<[DocumentType, string]>
                    ).map(([doc, label]) => (
                      <s-checkbox
                        key={doc}
                        label={label}
                        name="documents"
                        value={doc}
                        {...checkedProp(documents.includes(doc))}
                        onChange={(e) => toggleDocument(doc, eventChecked(e))}
                      />
                    ))}
                  </s-stack>
                  <s-select
                    label="Paper size"
                    name="paperSize"
                    value={paperSize}
                    onChange={(e) => setPaperSize(eventValue(e) as PaperSize)}
                  >
                    <PaperOptions />
                  </s-select>
                  <s-select
                    label="Sort parcels by"
                    name="sortBy"
                    value={sortBy}
                    onChange={(e) => setSortBy(eventValue(e) as SortBy)}
                  >
                    <s-option value="age">Order age (oldest first)</s-option>
                    <s-option value="courier">Courier</s-option>
                    <s-option value="cod">COD first</s-option>
                    <s-option value="sku">First SKU</s-option>
                  </s-select>
                  <s-select
                    label="Pick list"
                    name="pickListMode"
                    value={pickListMode}
                    onChange={(e) =>
                      setPickListMode(eventValue(e) as PickListMode)
                    }
                  >
                    <s-option value="consolidated">
                      Consolidated (totals)
                    </s-option>
                    <s-option value="per_order">Per order</s-option>
                  </s-select>
                  {data.presets.length > 0 ? (
                    <s-select
                      label="Saved preset"
                      value={presetId}
                      placeholder="Choose…"
                      onChange={(e) => applyPreset(eventValue(e))}
                    >
                      <s-option value="">Choose…</s-option>
                      {data.presets.map((p) => (
                        <s-option key={p.id} value={p.id}>
                          {p.name}
                        </s-option>
                      ))}
                    </s-select>
                  ) : null}
                </s-grid>

                <s-switch
                  label="Print by fulfilment (partial shipments print only shipped items)"
                  name="byFulfilment"
                  value="on"
                  {...checkedProp(byFulfilment)}
                  onChange={(e) => setByFulfilment(eventChecked(e))}
                />

                <s-divider />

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
                    <s-badge tone={selected.size > 0 ? "info" : "neutral"}>
                      {selected.size} of up to {MAX_BATCH_SIZE} selected
                    </s-badge>
                    <s-text color="subdued">
                      {documents.length} document type
                      {documents.length === 1 ? "" : "s"} · ≈{pages} page
                      {pages === 1 ? "" : "s"} collated in parcel order (pick
                      list first)
                    </s-text>
                  </s-stack>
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
                      : `Print ${selected.size > 0 ? `${selected.size} orders` : "selected orders"}`}
                  </s-button>
                  <ExportButton
                    orderIds={[...selected]}
                    documents={documents}
                    paperSize={paperSize}
                    sortBy={sortBy}
                    pickListMode={pickListMode}
                    byFulfilment={byFulfilment}
                    disabled={selected.size === 0 || documents.length === 0}
                  />
                </s-stack>
                {selected.size === 0 ? (
                  <s-text color="subdued">
                    Select at least one order below to enable printing.
                  </s-text>
                ) : documents.length === 0 ? (
                  <s-text color="subdued">
                    Choose at least one document type to enable printing.
                  </s-text>
                ) : null}
              </s-stack>
            </s-section>

            <s-section
              heading={`Step 2 — Select orders (${data.orders.length})`}
              subheading={
                data.orders.length > 0
                  ? `${selected.size} selected for this batch`
                  : undefined
              }
            >
              {data.orders.length === 0 && !data.error ? (
                <s-empty-state heading="No orders match these filters">
                  <s-text slot="subheading">
                    Try a different fulfilment status, payment type, search, or
                    tag — or clear the filters to see the full queue.
                  </s-text>
                  <s-button
                    slot="primary-action"
                    variant="primary"
                    href="/app/orders"
                  >
                    Clear filters
                  </s-button>
                </s-empty-state>
              ) : (
                <s-stack gap="base">
                  <s-checkbox
                    label={`Select all (max ${MAX_BATCH_SIZE})`}
                    {...checkedProp(allSelected)}
                    {...indeterminateProp(someSelected)}
                    onChange={(e) =>
                      setSelected(
                        eventChecked(e)
                          ? new Set(
                              data.orders
                                .slice(0, MAX_BATCH_SIZE)
                                .map((o) => o.id),
                            )
                          : new Set(),
                      )
                    }
                  />
                  <s-table>
                    <s-table-header-row>
                      <s-table-header listSlot="inline">
                        <s-text color="subdued">Select</s-text>
                      </s-table-header>
                      <s-table-header listSlot="primary">Order</s-table-header>
                      <s-table-header>Date</s-table-header>
                      <s-table-header>Customer</s-table-header>
                      <s-table-header format="numeric">Items</s-table-header>
                      <s-table-header format="currency">Total</s-table-header>
                      <s-table-header>Payment</s-table-header>
                      <s-table-header>Fulfilment</s-table-header>
                      <s-table-header>Courier</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {data.orders.map((order) => (
                        <s-table-row key={order.id}>
                          <s-table-cell>
                            <s-checkbox
                              label={`Select order ${order.name}`}
                              labelAccessibilityVisibility="exclusive"
                              name="orderIds"
                              value={order.id}
                              {...checkedProp(selected.has(order.id))}
                              onChange={(e) =>
                                toggleOrder(order.id, eventChecked(e))
                              }
                            />
                          </s-table-cell>
                          <s-table-cell>
                            <s-text type="strong">{order.name}</s-text>
                          </s-table-cell>
                          <s-table-cell>
                            {formatDate(order.createdAt)}
                          </s-table-cell>
                          <s-table-cell>
                            {order.customerName ?? "—"}
                          </s-table-cell>
                          <s-table-cell>{order.itemCount}</s-table-cell>
                          <s-table-cell>
                            {formatMoney(order.total, order.currency)}
                          </s-table-cell>
                          <s-table-cell>
                            {order.refundCount > 0 ? (
                              <s-stack
                                direction="inline"
                                gap="small-100"
                                alignItems="center"
                              >
                                <s-badge tone="warning">
                                  Refunded{" "}
                                  {formatMoney(
                                    order.refundedTotal,
                                    order.currency,
                                  )}
                                </s-badge>
                              </s-stack>
                            ) : null}
                            {order.isCod ? (
                              <s-stack
                                direction="inline"
                                gap="small-100"
                                alignItems="center"
                              >
                                <s-badge tone="warning">COD</s-badge>
                                <s-text>
                                  {formatMoney(
                                    order.codAmount ?? order.total,
                                    order.currency,
                                  )}
                                </s-text>
                              </s-stack>
                            ) : order.financialStatus.toUpperCase() ===
                              "PAID" ? (
                              <s-badge tone="success">Paid</s-badge>
                            ) : (
                              <s-badge tone="caution">
                                {statusLabel(order.financialStatus)}
                              </s-badge>
                            )}
                          </s-table-cell>
                          <s-table-cell>
                            <s-badge
                              tone={fulfilmentTone(order.fulfilmentStatus)}
                            >
                              {statusLabel(order.fulfilmentStatus)}
                              {order.fulfilmentCount > 0
                                ? ` (${order.fulfilmentCount})`
                                : ""}
                            </s-badge>
                          </s-table-cell>
                          <s-table-cell>{order.courier ?? "—"}</s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                </s-stack>
              )}
            </s-section>
          </>
        )}
      </PrintForm>

      <s-section
        heading={`Draft orders (${data.drafts.length})`}
        subheading="Print an invoice or packing slip for a draft order before it is completed."
      >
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
                      ["invoice", "Invoice"],
                      ["packing_slip", "Packing slip"],
                    ] as Array<[DocumentType, string]>
                  ).map(([doc, label]) => (
                    <s-checkbox
                      key={doc}
                      label={label}
                      name="documents"
                      value={doc}
                      {...checkedProp(draftDocuments.includes(doc))}
                      onChange={(e) =>
                        setDraftDocuments((prev) =>
                          eventChecked(e)
                            ? [...prev.filter((d) => d !== doc), doc]
                            : prev.filter((d) => d !== doc),
                        )
                      }
                    />
                  ))}
                  <input type="hidden" name="paperSize" value={paperSize} />
                  <input type="hidden" name="sortBy" value="age" />
                  <input type="hidden" name="pickListMode" value="per_order" />
                  <s-button
                    type="submit"
                    variant="primary"
                    icon="print"
                    {...loadingProp(printing)}
                    {...disabledProp(
                      printing ||
                        selectedDrafts.size === 0 ||
                        draftDocuments.length === 0,
                    )}
                  >
                    {printing
                      ? "Preparing print…"
                      : `Print ${selectedDrafts.size} draft${selectedDrafts.size === 1 ? "" : "s"}`}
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
                            {...checkedProp(selectedDrafts.has(draft.id))}
                            onChange={(e) =>
                              setSelectedDrafts((prev) => {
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
      </s-section>

      <s-section
        heading="Save this setup as a preset"
        subheading="Reuse this document, paper, and sort combination in one click next time."
      >
        <s-stack gap="base">
          <Form method="post">
            <input type="hidden" name="intent" value="save-preset" />
            {documents.map((doc) => (
              <input key={doc} type="hidden" name="documents" value={doc} />
            ))}
            <input type="hidden" name="paperSize" value={paperSize} />
            <input type="hidden" name="sortBy" value={sortBy} />
            <input type="hidden" name="pickListMode" value={pickListMode} />
            {byFulfilment ? (
              <input type="hidden" name="byFulfilment" value="on" />
            ) : null}
            <s-stack direction="inline" gap="small-100" alignItems="end">
              <s-text-field
                label="Preset name"
                name="presetName"
                value={presetName}
                placeholder="e.g. Morning COD batch"
                onInput={(e) => setPresetName(eventValue(e))}
                onChange={(e) => setPresetName(eventValue(e))}
              />
              <s-button type="submit" variant="secondary" icon="plus">
                Save preset
              </s-button>
            </s-stack>
          </Form>

          {data.presets.length > 0 ? (
            <s-stack gap="small-100">
              <s-text type="strong">Saved presets</s-text>
              {data.presets.map((preset, index) => (
                <s-stack key={preset.id} gap="small-100">
                  {index > 0 ? <s-divider /> : null}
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
                      <s-text type="strong">{preset.name}</s-text>
                      <s-badge tone="neutral">
                        {paperLabel(preset.paperSize)}
                      </s-badge>
                      <s-text color="subdued">
                        {preset.documentTypes
                          .replace(/,/g, ", ")
                          .replace(/_/g, " ")}
                        {preset.byFulfilment ? " · by fulfilment" : ""}
                      </s-text>
                    </s-stack>
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="delete-preset"
                      />
                      <input type="hidden" name="presetId" value={preset.id} />
                      <s-button
                        type="submit"
                        variant="tertiary"
                        tone="critical"
                        icon="delete"
                        accessibilityLabel={`Delete preset ${preset.name}`}
                      >
                        Delete
                      </s-button>
                    </Form>
                  </s-stack>
                </s-stack>
              ))}
            </s-stack>
          ) : (
            <s-text color="subdued">
              No presets saved yet — name this setup above to reuse it.
            </s-text>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
