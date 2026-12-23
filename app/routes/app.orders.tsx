import { useMemo, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { MAX_BATCH_SIZE } from "../config/plans";
import db from "../db.server";
import { estimatePages } from "../lib/documents";
import { fetchOrders } from "../lib/orders.server";
import { ensureShop } from "../lib/settings.server";
import { PrintForm } from "../components/print-form";
import type { DocumentType, PaperSize, PickListMode, SortBy } from "../lib/types";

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
    orders = await fetchOrders(admin, filters);
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not load orders";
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
    })),
    defaults: {
      documents: shop.defaultDocuments.split(",") as DocumentType[],
      paperSize: shop.defaultPaperSize as PaperSize,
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
          documentTypes: form.getAll("documents").join(",") || "packing_slip,invoice",
          paperSize: String(form.get("paperSize") ?? "a4"),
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

const inputStyle = {
  padding: "6px 8px",
  border: "1px solid #c9cccf",
  borderRadius: 6,
} as const;

export default function OrdersPage() {
  const data = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [documents, setDocuments] = useState<DocumentType[]>(data.defaults.documents);
  const [paperSize, setPaperSize] = useState<PaperSize>(data.defaults.paperSize);
  const [sortBy, setSortBy] = useState<SortBy>(data.defaults.sortBy);
  const [pickListMode, setPickListMode] = useState<PickListMode>(data.defaults.pickListMode);
  const [byFulfilment, setByFulfilment] = useState(data.defaults.byFulfilment);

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

  const toggleOrder = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_BATCH_SIZE) next.add(id);
      return next;
    });

  const toggleDocument = (doc: DocumentType) =>
    setDocuments((prev) =>
      prev.includes(doc) ? prev.filter((d) => d !== doc) : [...prev, doc],
    );

  const applyPreset = (presetId: string) => {
    const preset = data.presets.find((p) => p.id === presetId);
    if (!preset) return;
    setDocuments(preset.documentTypes.split(",") as DocumentType[]);
    setPaperSize(preset.paperSize as PaperSize);
    setSortBy(preset.sortBy as SortBy);
    setPickListMode(preset.pickListMode as PickListMode);
    setByFulfilment(preset.byFulfilment);
  };

  return (
    <s-page heading="Orders queue">
      <s-section heading="Filter orders">
        <Form method="get" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <label>
            Fulfilment
            <br />
            <select name="fulfilment" defaultValue={data.filters.fulfilmentStatus} style={inputStyle}>
              <option value="unfulfilled">Unfulfilled</option>
              <option value="partial">Partially fulfilled</option>
              <option value="fulfilled">Fulfilled</option>
              <option value="any">Any</option>
            </select>
          </label>
          <label>
            Payment
            <br />
            <select name="payment" defaultValue={data.filters.payment} style={inputStyle}>
              <option value="any">COD + prepaid</option>
              <option value="cod">COD only</option>
              <option value="prepaid">Prepaid only</option>
            </select>
          </label>
          <label>
            Search
            <br />
            <input name="q" defaultValue={data.filters.search} placeholder="#1001 or customer" style={inputStyle} />
          </label>
          <label>
            Tag
            <br />
            <input name="tag" defaultValue={data.filters.tag} placeholder="e.g. cod" style={inputStyle} />
          </label>
          <button type="submit" style={{ ...inputStyle, cursor: "pointer" }}>
            Apply filters
          </button>
          {searchParams.toString() ? <Link to="/app/orders">Clear</Link> : null}
        </Form>
        {data.error ? <s-banner tone="critical">{data.error}</s-banner> : null}
      </s-section>

      {/* Print setup + selection: submitted with the App Bridge session
          token and opened as a Blob tab (see components/print-form). */}
      <PrintForm>
        {(printing) => (
          <>
        <s-section heading="Print setup">
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
              <legend>Documents</legend>
              {(
                [
                  ["pick_list", "Pick list"],
                  ["packing_slip", "Packing slip"],
                  ["invoice", "Invoice"],
                ] as Array<[DocumentType, string]>
              ).map(([doc, label]) => (
                <label key={doc} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    name="documents"
                    value={doc}
                    checked={documents.includes(doc)}
                    onChange={() => toggleDocument(doc)}
                  />{" "}
                  {label}
                </label>
              ))}
            </fieldset>
            <label>
              Paper
              <br />
              <select name="paperSize" value={paperSize} onChange={(e) => setPaperSize(e.target.value as PaperSize)} style={inputStyle}>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
                <option value="thermal_4x6">4×6 thermal</option>
              </select>
            </label>
            <label>
              Sort parcels by
              <br />
              <select name="sortBy" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} style={inputStyle}>
                <option value="age">Order age (oldest first)</option>
                <option value="courier">Courier</option>
                <option value="cod">COD first</option>
                <option value="sku">First SKU</option>
              </select>
            </label>
            <label>
              Pick list
              <br />
              <select name="pickListMode" value={pickListMode} onChange={(e) => setPickListMode(e.target.value as PickListMode)} style={inputStyle}>
                <option value="consolidated">Consolidated (totals)</option>
                <option value="per_order">Per order</option>
              </select>
            </label>
            <label style={{ alignSelf: "end" }}>
              <input
                type="checkbox"
                name="byFulfilment"
                checked={byFulfilment}
                onChange={(e) => setByFulfilment(e.target.checked)}
              />{" "}
              Print by fulfilment (partial shipments print only shipped items)
            </label>
            {data.presets.length > 0 ? (
              <label>
                Saved preset
                <br />
                <select defaultValue="" onChange={(e) => applyPreset(e.target.value)} style={inputStyle}>
                  <option value="">Choose…</option>
                  {data.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <s-paragraph>
            {selected.size} of up to {MAX_BATCH_SIZE} orders selected ·{" "}
            {documents.length} document type{documents.length === 1 ? "" : "s"} ·{" "}
            ≈{pages} page{pages === 1 ? "" : "s"} collated in parcel order
            (pick list first).
          </s-paragraph>
          <button
            type="submit"
            disabled={printing || selected.size === 0 || documents.length === 0}
            style={{ ...inputStyle, cursor: "pointer", fontWeight: 700 }}
          >
            {printing
              ? "Preparing print…"
              : `Print ${selected.size > 0 ? `${selected.size} orders` : "selected orders"}`}
          </button>
        </s-section>

        <s-section heading={`Orders (${data.orders.length})`}>
          <label>
            <input
              type="checkbox"
              checked={data.orders.length > 0 && selected.size === Math.min(data.orders.length, MAX_BATCH_SIZE)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? new Set(data.orders.slice(0, MAX_BATCH_SIZE).map((o) => o.id))
                    : new Set(),
                )
              }
            />{" "}
            Select all (max {MAX_BATCH_SIZE})
          </label>
          {data.orders.length === 0 && !data.error ? (
            <s-paragraph>No orders match these filters.</s-paragraph>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}>
              <thead>
                <tr>
                  <th></th>
                  <th style={{ textAlign: "left" }}>Order</th>
                  <th style={{ textAlign: "left" }}>Date</th>
                  <th style={{ textAlign: "left" }}>Customer</th>
                  <th style={{ textAlign: "left" }}>Items</th>
                  <th style={{ textAlign: "left" }}>Total</th>
                  <th style={{ textAlign: "left" }}>Payment</th>
                  <th style={{ textAlign: "left" }}>Fulfilment</th>
                  <th style={{ textAlign: "left" }}>Courier</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => (
                  <tr key={order.id} style={{ borderTop: "1px solid #e3e3e3" }}>
                    <td>
                      <input
                        type="checkbox"
                        name="orderIds"
                        value={order.id}
                        checked={selected.has(order.id)}
                        onChange={() => toggleOrder(order.id)}
                      />
                    </td>
                    <td>{order.name}</td>
                    <td>{order.createdAt.slice(0, 10)}</td>
                    <td>{order.customerName ?? "—"}</td>
                    <td>{order.itemCount}</td>
                    <td>
                      {order.currency} {order.total}
                    </td>
                    <td>
                      {order.isCod
                        ? `COD ${order.currency} ${order.codAmount ?? order.total}`
                        : order.financialStatus}
                    </td>
                    <td>
                      {order.fulfilmentStatus}
                      {order.fulfilmentCount > 0 ? ` (${order.fulfilmentCount})` : ""}
                    </td>
                    <td>{order.courier ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </s-section>
          </>
        )}
      </PrintForm>

      <s-section heading="Save this setup as a preset">
        <Form method="post" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input type="hidden" name="intent" value="save-preset" />
          {documents.map((doc) => (
            <input key={doc} type="hidden" name="documents" value={doc} />
          ))}
          <input type="hidden" name="paperSize" value={paperSize} />
          <input type="hidden" name="sortBy" value={sortBy} />
          <input type="hidden" name="pickListMode" value={pickListMode} />
          {byFulfilment ? <input type="hidden" name="byFulfilment" value="on" /> : null}
          <input name="presetName" placeholder="e.g. Morning COD batch" style={inputStyle} />
          <button type="submit" style={{ ...inputStyle, cursor: "pointer" }}>
            Save preset
          </button>
        </Form>
        {data.presets.map((preset) => (
          <Form method="post" key={preset.id} style={{ display: "inline-block", marginRight: 8, marginTop: 8 }}>
            <input type="hidden" name="intent" value="delete-preset" />
            <input type="hidden" name="presetId" value={preset.id} />
            <span>{preset.name} </span>
            <button type="submit" style={{ cursor: "pointer" }}>
              Delete
            </button>
          </Form>
        ))}
      </s-section>
    </s-page>
  );
}
