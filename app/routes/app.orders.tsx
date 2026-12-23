import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Link,
  useFetcher,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
} from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { MAX_BATCH_SIZE } from "../config/plans";
import db from "../db.server";
import { fetchQueueOrdersWithMeta } from "../lib/orders.server";
import {
  ORDERS_TABS,
  computePrintedOrderIds,
  orderMatchesTab,
  ordersEmptyHeading,
  parseOrdersTab,
  parseStoredSetup,
  selectAllShown,
  selectionAfterListChange,
  toggleSelection,
  type PrintSetup,
} from "../lib/orders-page";
import { ensureShop } from "../lib/settings.server";
import { PrintForm } from "../components/print-form";
import { ExportButton } from "../components/export-button";
import { ORDERS_PAGE_CSS, OrderList } from "../components/orders/order-list";
import { ChangePanel, PrintBar } from "../components/orders/print-setup";
import {
  checkedProp,
  eventChecked,
  eventValue,
  indeterminateProp,
} from "../components/ui";
import { isPaperSize } from "../lib/types";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const url = new URL(request.url);
  const tab = parseOrdersTab(url.searchParams.get("tab"));
  const search = url.searchParams.get("q") ?? "";
  const tag = url.searchParams.get("tag") ?? "";
  const moreFulfilment = url.searchParams.get("fulfilment") ?? "";

  // Printed status from our own history for this shop: a normal print
  // job or a completed auto-print job. ZIP exports do not count.
  const [printItems, autoJobs] = await Promise.all([
    db.printJobItem.findMany({
      where: {
        printJob: { shopId: shop.id, isReprint: false, status: "printed" },
      },
      select: { orderId: true },
      distinct: ["orderId"],
    }),
    db.autoPrintJob.findMany({
      where: { shopId: shop.id, status: "done" },
      select: { orderId: true, status: true },
    }),
  ]);
  const printedIds = computePrintedOrderIds(
    printItems.map((i) => ({ orderId: i.orderId, status: "printed" })),
    autoJobs,
  );

  const fulfilmentStatus =
    moreFulfilment ||
    (tab === "to_print" || tab === "cod" ? "unfulfilled_or_partial" : "any");
  let orders: Awaited<ReturnType<typeof fetchQueueOrdersWithMeta>>["orders"] = [];
  let hitFetchLimit = false;
  let error: string | null = null;
  try {
    const result = await fetchQueueOrdersWithMeta(
      admin,
      {
        fulfilmentStatus,
        payment: tab === "cod" ? "cod" : "any",
        search,
        tag,
      },
      MAX_BATCH_SIZE,
      (order) => orderMatchesTab(order, tab, printedIds),
    );
    orders = result.orders;
    hitFetchLimit = result.hitFetchLimit;
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not load orders.";
  }
  const presets = await db.savedPreset.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
  });
  return {
    tab,
    search,
    tag,
    moreFulfilment,
    error,
    orders,
    hitFetchLimit,
    shopDomain: session.shop,
    defaults: {
      documents: shop.defaultDocuments.split(",").filter(Boolean),
      paperSize: isPaperSize(shop.defaultPaperSize)
        ? shop.defaultPaperSize
        : "a4",
      sortBy: shop.defaultSort,
      pickListMode: shop.pickListMode,
      byFulfilment: shop.printByFulfilment,
    } satisfies PrintSetup,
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
          paperSize: isPaperSize(String(form.get("paperSize") ?? "a4"))
            ? String(form.get("paperSize"))
            : "a4",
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
  const [searchParams, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const presetFetcher = useFetcher();
  // Selection is keyed by tab+search: changing either clears it, so
  // hidden orders are never printed.
  const listKey = `${data.tab}|${data.search}`;
  const [selectionState, setSelectionState] = useState<{
    key: string;
    selected: Set<string>;
  }>({ key: listKey, selected: new Set() });
  const selected =
    selectionState.key === listKey
      ? selectionState.selected
      : selectionAfterListChange();
  const setSelected = (
    next: Set<string> | ((prev: Set<string>) => Set<string>),
  ) =>
    setSelectionState((prev) => ({
      key: listKey,
      selected:
        typeof next === "function"
          ? next(prev.key === listKey ? prev.selected : new Set())
          : next,
    }));
  const [setupOverride, setSetup] = useState<PrintSetup | null>(null);
  const [showChange, setShowChange] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [searchState, setSearchState] = useState({
    server: data.search,
    text: data.search,
  });
  const searchText =
    searchState.server === data.search ? searchState.text : data.search;
  const setSearchText = (text: string) =>
    setSearchState({ server: data.search, text });
  const [filterFulfilment, setFilterFulfilment] = useState(data.moreFulfilment);
  const [filterTag, setFilterTag] = useState(data.tag);
  const [message, setMessage] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [lastPrint, setLastPrint] = useState<{
    orderIds: string[];
    setup: PrintSetup;
  } | null>(null);
  const [showPrintAgain, setShowPrintAgain] = useState(false);
  const searchTimer = useRef<number | undefined>(undefined);

  const loading = navigation.state === "loading";

  // Remember the last setup on this device; shop defaults first time.
  const storageKey = `orders-print-setup:${data.shopDomain}`;
  const storedSetupRaw = useSyncExternalStore(
    () => () => {},
    () => window.localStorage.getItem(storageKey),
    () => null,
  );
  const setup = setupOverride ?? parseStoredSetup(storedSetupRaw, data.defaults);
  useEffect(() => {
    if (setupOverride) {
      window.localStorage.setItem(storageKey, JSON.stringify(setupOverride));
    }
  }, [setupOverride, storageKey]);

  const updateParams = (patch: Record<string, string>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSelected(selectionAfterListChange());
    setSearchParams(next);
  };

  const onSearchInput = (value: string) => {
    setSearchText(value);
    window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      if (value !== data.search) updateParams({ q: value });
    }, 300);
  };

  const shownIds = data.orders.map((o) => o.id);
  const { capped } = selectAllShown(shownIds, MAX_BATCH_SIZE);
  const allSelected =
    shownIds.length > 0 &&
    selected.size === Math.min(shownIds.length, MAX_BATCH_SIZE);
  const someSelected = selected.size > 0 && !allSelected;

  const handlePrintClick = (): boolean => {
    setMessage(null);
    setPrintError(null);
    if (selected.size === 0) {
      setMessage("Tick at least one order first.");
      return false;
    }
    if (setup.documents.length === 0) {
      setMessage("Choose at least one document first. Use Change.");
      return false;
    }
    setLastPrint({ orderIds: [...selected], setup });
    setShowPrintAgain(false);
    return true;
  };

  const savePreset = (name: string) => {
    const formData = new FormData();
    formData.set("intent", "save-preset");
    formData.set("presetName", name);
    for (const doc of setup.documents) formData.append("documents", doc);
    formData.set("paperSize", setup.paperSize);
    formData.set("sortBy", setup.sortBy);
    formData.set("pickListMode", setup.pickListMode);
    if (setup.byFulfilment) formData.set("byFulfilment", "on");
    presetFetcher.submit(formData, { method: "post" });
  };

  const draftsHref = `/app/drafts?${searchParams.toString()}`;

  return (
    <s-page heading="Orders">
      <style>{ORDERS_PAGE_CSS}</style>
      <s-button
        slot="primary-action"
        variant="secondary"
        onClick={() => setShowMore((v) => !v)}
      >
        More
      </s-button>

      {showMore ? (
        <s-section heading="More">
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-100" alignItems="center">
              <Link to={draftsHref}>Draft orders</Link>
              <ExportButton
                orderIds={[...selected]}
                documents={setup.documents}
                paperSize={setup.paperSize}
                sortBy={setup.sortBy}
                pickListMode={setup.pickListMode}
                byFulfilment={setup.byFulfilment}
                disabled={selected.size === 0 || setup.documents.length === 0}
              />
            </s-stack>
            <s-text type="strong">More filters</s-text>
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(170px, 1fr))"
              gap="base"
              alignItems="end"
            >
              <s-select
                label="Fulfilment status"
                value={filterFulfilment}
                onChange={(e) => setFilterFulfilment(eventValue(e))}
              >
                <s-option value="">As tab shows</s-option>
                <s-option value="unfulfilled">Unfulfilled</s-option>
                <s-option value="partial">Partly shipped</s-option>
                <s-option value="fulfilled">Shipped</s-option>
                <s-option value="any">Any</s-option>
              </s-select>
              <s-text-field
                label="Tag"
                value={filterTag}
                placeholder="e.g. cod"
                onInput={(e) => setFilterTag(eventValue(e))}
                onChange={(e) => setFilterTag(eventValue(e))}
              />
            </s-grid>
            <s-stack direction="inline" gap="small-100">
              <s-button
                type="button"
                variant="primary"
                onClick={() =>
                  updateParams({ fulfilment: filterFulfilment, tag: filterTag })
                }
              >
                Apply filters
              </s-button>
              <s-button
                type="button"
                variant="tertiary"
                onClick={() => {
                  setFilterFulfilment("");
                  setFilterTag("");
                  updateParams({ fulfilment: "", tag: "" });
                }}
              >
                Clear filters
              </s-button>
            </s-stack>
          </s-stack>
        </s-section>
      ) : null}

      <s-section>
        <s-stack gap="base">
          <div className="orders-tabs" role="group" aria-label="Order lists">
            {ORDERS_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                className="orders-tab"
                aria-pressed={data.tab === tab.value}
                onClick={() => updateParams({ tab: tab.value })}
              >
                {tab.label}
              </button>
            ))}
            <form
              style={{ flex: "1 1 220px", minWidth: 180 }}
              onSubmit={(e) => {
                e.preventDefault();
                window.clearTimeout(searchTimer.current);
                updateParams({ q: searchText });
              }}
            >
              <s-search-field
                label="Search orders"
                labelAccessibilityVisibility="exclusive"
                value={searchText}
                placeholder="Search order number or customer"
                onInput={(e) => onSearchInput(eventValue(e))}
                onChange={(e) => onSearchInput(eventValue(e))}
              />
            </form>
          </div>

          {message ? <s-banner tone="warning">{message}</s-banner> : null}
          {printError ? (
            <s-banner tone="critical" heading="Printing did not start">
              {printError}
            </s-banner>
          ) : null}
          {showPrintAgain && lastPrint ? (
            <s-banner tone="info">
              <s-stack direction="inline" gap="small-100" alignItems="center">
                <s-text>Didn&apos;t print?</s-text>
                <PrintForm
                  mode="iframe"
                  onAfterPrint={() => setShowPrintAgain(true)}
                  onError={(m) => setPrintError(m)}
                >
                  {(printing) => (
                    <>
                      {lastPrint.orderIds.map((id) => (
                        <input key={id} type="hidden" name="orderIds" value={id} />
                      ))}
                      {lastPrint.setup.documents.map((doc) => (
                        <input key={doc} type="hidden" name="documents" value={doc} />
                      ))}
                      <input type="hidden" name="paperSize" value={lastPrint.setup.paperSize} />
                      <input type="hidden" name="sortBy" value={lastPrint.setup.sortBy} />
                      <input type="hidden" name="pickListMode" value={lastPrint.setup.pickListMode} />
                      {lastPrint.setup.byFulfilment ? (
                        <input type="hidden" name="byFulfilment" value="on" />
                      ) : null}
                      <input type="hidden" name="isReprint" value="true" />
                      <s-button type="submit" variant="secondary" icon="print">
                        {printing ? "Preparing print…" : "Print again"}
                      </s-button>
                    </>
                  )}
                </PrintForm>
              </s-stack>
            </s-banner>
          ) : null}

          {loading ? (
            <s-stack gap="small-100" aria-busy="true">
              <s-text color="subdued">Loading orders…</s-text>
              <s-spinner accessibilityLabel="Loading orders" />
            </s-stack>
          ) : data.error ? (
            <s-banner tone="critical" heading="Could not load orders">
              <s-stack gap="small-100">
                <s-text>{data.error}</s-text>
                <s-button
                  type="button"
                  variant="secondary"
                  onClick={() => revalidator.revalidate()}
                >
                  Retry
                </s-button>
              </s-stack>
            </s-banner>
          ) : data.orders.length === 0 ? (
            <s-empty-state
              heading={ordersEmptyHeading(data.tab, data.search)}
            >
              {data.search ? (
                <s-button
                  slot="primary-action"
                  variant="primary"
                  onClick={() => updateParams({ q: "" })}
                >
                  Clear
                </s-button>
              ) : null}
            </s-empty-state>
          ) : (
            <PrintForm
              mode="iframe"
              onPrepared={() => {
                setSelected(new Set());
                revalidator.revalidate();
              }}
              onAfterPrint={() => setShowPrintAgain(true)}
              onError={(m) => setPrintError(m)}
            >
              {(printing) => (
                <s-stack gap="base">
                  {[...selected].map((id) => (
                    <input key={id} type="hidden" name="orderIds" value={id} />
                  ))}
                  {setup.documents.map((doc) => (
                    <input key={doc} type="hidden" name="documents" value={doc} />
                  ))}
                  <input type="hidden" name="paperSize" value={setup.paperSize} />
                  <input type="hidden" name="sortBy" value={setup.sortBy} />
                  <input type="hidden" name="pickListMode" value={setup.pickListMode} />
                  {setup.byFulfilment ? (
                    <input type="hidden" name="byFulfilment" value="on" />
                  ) : null}

                  <s-stack gap="small-100">
                    <s-checkbox
                      label={`Select all shown (${Math.min(shownIds.length, MAX_BATCH_SIZE)})`}
                      {...checkedProp(allSelected)}
                      {...indeterminateProp(someSelected)}
                      onChange={(e) =>
                        setSelected(
                          eventChecked(e)
                            ? selectAllShown(shownIds, MAX_BATCH_SIZE).selected
                            : new Set(),
                        )
                      }
                    />
                    {capped ? (
                      <s-text color="subdued">
                        More than {MAX_BATCH_SIZE} orders are shown. Only the
                        first {MAX_BATCH_SIZE} can be selected at once.
                      </s-text>
                    ) : null}
                    {data.hitFetchLimit ? (
                      <s-text color="subdued">
                        Older orders may not be shown.
                      </s-text>
                    ) : null}
                  </s-stack>

                  <OrderList
                    orders={data.orders}
                    selected={selected}
                    onToggle={(id) =>
                      setSelected((prev) =>
                        toggleSelection(prev, id, MAX_BATCH_SIZE),
                      )
                    }
                  />

                  {showChange ? (
                    <ChangePanel
                      setup={setup}
                      onChange={setSetup}
                      presets={data.presets}
                      onSavePreset={savePreset}
                    />
                  ) : null}

                  <PrintBar
                    selectedCount={selected.size}
                    setup={setup}
                    printing={printing}
                    onChangeClick={() => setShowChange((v) => !v)}
                    onPrintClick={handlePrintClick}
                  />
                  <div className="orders-page-spacer" />
                </s-stack>
              )}
            </PrintForm>
          )}

          {/* Print bar stays visible on empty tabs too. */}
          {!loading && !data.error && data.orders.length === 0 ? (
            <>
              {showChange ? (
                <ChangePanel
                  setup={setup}
                  onChange={setSetup}
                  presets={data.presets}
                  onSavePreset={savePreset}
                />
              ) : null}
              <PrintBar
                selectedCount={selected.size}
                setup={setup}
                printing={false}
                onChangeClick={() => setShowChange((v) => !v)}
                onPrintClick={handlePrintClick}
              />
              <div className="orders-page-spacer" />
            </>
          ) : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}
