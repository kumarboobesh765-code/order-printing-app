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
import { safeStorageGet, safeStorageSet } from "../lib/browser-storage";
import {
  ORDERS_RANGE_NOTE,
  ORDERS_TABS,
  computePrintedOrderIds,
  nextOrdersShownCount,
  orderMatchesTab,
  ordersEmptyHeading,
  pageOrders,
  parseOrdersShownCount,
  parseOrdersTab,
  parseStoredSetup,
  selectionAfterListChange,
  selectionAfterSelectAllToggle,
  selectionBarState,
  selectionKeptForShown,
  toggleSelection,
  withPrintedFlag,
  type PrintSetup,
} from "../lib/orders-page";
import { ensureShop, parseTemplateSettings } from "../lib/settings.server";
import {
  TEMPLATE_GROUP_ORDER,
  defaultSelectedTemplateIds,
  defaultTemplateForDocument,
  shownPrintableTemplates,
} from "../lib/printable-templates";
import { presetTemplateIdsFromFiltersJson } from "../lib/print-dialog";
import { PrintForm, type PrintPreparedInfo } from "../components/print-form";
import { ExportButton } from "../components/export-button";
import { PdfButtons } from "../components/pdf-buttons";
import { ORDERS_PAGE_CSS, OrderList } from "../components/orders/order-list";
import { OrdersTopBar } from "../components/orders/orders-top-bar";
import { PrintDialog } from "../components/orders/print-dialog";
import { disabledProp, eventValue, loadingProp } from "../components/ui";
import { isPaperSize } from "../lib/types";
import { getPdfAvailability } from "../lib/pdf-availability.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const url = new URL(request.url);
  const tab = parseOrdersTab(url.searchParams.get("tab"));
  const search = url.searchParams.get("q") ?? "";
  const tag = url.searchParams.get("tag") ?? "";
  const moreFulfilment = url.searchParams.get("fulfilment") ?? "";
  // 50 at a time; "Load more" raises `show` by one page.
  const shownCount = parseOrdersShownCount(url.searchParams.get("show"));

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

  // All (the default) and Printed span every fulfilment status;
  // To print / COD to print are unfulfilled-or-partial only. The
  // queue query returns newest first. More-filters can override.
  const fulfilmentStatus =
    moreFulfilment ||
    (tab === "to_print" || tab === "cod" ? "unfulfilled_or_partial" : "any");
  let orders: ReturnType<
    typeof withPrintedFlag<
      Awaited<ReturnType<typeof fetchQueueOrdersWithMeta>>["orders"][number]
    >
  > = [];
  let hasMoreOrders = false;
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
      // One past the page: its presence means "Load more" applies.
      shownCount + 1,
      (order) => orderMatchesTab(order, tab, printedIds),
    );
    const page = pageOrders(result.orders, shownCount);
    orders = withPrintedFlag(page.orders, printedIds);
    hasMoreOrders = page.hasMore;
    hitFetchLimit = result.hitFetchLimit;
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not load orders.";
  }
  const presets = await db.savedPreset.findMany({
    where: { shopId: shop.id },
    orderBy: { createdAt: "desc" },
  });
  const templateSettings = parseTemplateSettings(shop.templateSettingsJson);
  const shownTemplates = shownPrintableTemplates(templateSettings);
  const defaultTemplateIds = defaultSelectedTemplateIds(
    templateSettings,
    shop.defaultDocuments.split(","),
  );
  const pdfAvailable = (await getPdfAvailability()).available;
  return {
    pdfAvailable,
    tab,
    search,
    tag,
    moreFulfilment,
    error,
    orders,
    shownCount,
    hasMoreOrders,
    hitFetchLimit,
    shopDomain: session.shop,
    // Print dialog: only templates shown when printing (Settings),
    // ticked from the last setup used on this device, else the
    // templates "Selected by default" in Settings (existing shops:
    // current design / applied custom for the shop's default
    // documents). documentDefaultTemplateIds restores legacy
    // presets that stored document types instead of template ids.
    templates: shownTemplates,
    documentDefaultTemplateIds: Object.fromEntries(
      TEMPLATE_GROUP_ORDER.map((doc) => [
        doc,
        defaultTemplateForDocument(templateSettings, doc)?.id ?? null,
      ]),
    ) as Record<string, string | null>,
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      documentTypes: p.documentTypes,
      paperSize: p.paperSize,
      sortBy: p.sortBy,
      pickListMode: p.pickListMode,
      byFulfilment: p.byFulfilment,
      templateIds: presetTemplateIdsFromFiltersJson(p.filtersJson),
    })),
    defaults: {
      documents: TEMPLATE_GROUP_ORDER.filter((doc) =>
        shownTemplates.some(
          (t) => t.documentType === doc && defaultTemplateIds.includes(t.id),
        ),
      ),
      templateIds: defaultTemplateIds,
      paperSize: isPaperSize(shop.defaultPaperSize)
        ? shop.defaultPaperSize
        : "a4",
      sortBy: shop.defaultSort,
      pickListMode: shop.pickListMode,
      byFulfilment: shop.printByFulfilment,
    } satisfies PrintSetup,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  if (form.get("intent") === "save-preset") {
    const name = String(form.get("presetName") ?? "").trim().slice(0, 80);
    if (name) {
      // Exact template ids ride in filtersJson (no migration);
      // documentTypes stays for older readers. Ids are validated
      // against this shop's shown templates — stale/hidden/other
      // ids are dropped, never stored.
      const templateSettings = parseTemplateSettings(
        shop.templateSettingsJson,
      );
      const shownIds = new Set(
        shownPrintableTemplates(templateSettings).map((t) => t.id),
      );
      const templateIds = form
        .getAll("templateIds")
        .map(String)
        .filter((id) => shownIds.has(id));
      const documents = form
        .getAll("documents")
        .map(String)
        .filter((doc) =>
          (TEMPLATE_GROUP_ORDER as string[]).includes(doc),
        );
      const sortBy = String(form.get("sortBy") ?? "age");
      const pickListMode = String(form.get("pickListMode") ?? "consolidated");
      await db.savedPreset.create({
        data: {
          shopId: shop.id,
          name,
          documentTypes: documents.join(",") || "packing_slip,invoice",
          paperSize: isPaperSize(String(form.get("paperSize") ?? "a4"))
            ? String(form.get("paperSize"))
            : "a4",
          sortBy: ["age", "courier", "cod", "sku"].includes(sortBy)
            ? sortBy
            : "age",
          pickListMode: ["consolidated", "per_order"].includes(pickListMode)
            ? pickListMode
            : "consolidated",
          byFulfilment: form.get("byFulfilment") === "on",
          filtersJson: JSON.stringify({ templateIds }),
        },
      });
      return { savedPreset: true };
    }
  }
  return { savedPreset: false };
};

export const headers: HeadersFunction = (h) => boundary.headers(h);

export default function OrdersPage() {
  const data = useLoaderData<typeof loader>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const presetFetcher = useFetcher<typeof action>();
  // Selection is keyed by tab+search+filters: changing any of them
  // clears it, so hidden orders are never printed. The shown count
  // is deliberately not in the key: "Load more" keeps the selection.
  const listKey = `${data.tab}|${data.search}|${data.tag}|${data.moreFulfilment}`;
  const [selectionState, setSelectionState] = useState<{
    key: string;
    selected: Set<string>;
  }>({ key: listKey, selected: new Set() });
  const shownIds = data.orders.map((o) => o.id);
  const selected =
    selectionState.key === listKey
      ? selectionKeptForShown(selectionState.selected, shownIds)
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
  const [lastPrint, setLastPrint] = useState<{
    orderIds: string[];
    setup: PrintSetup;
  } | null>(null);
  const [showPrintAgain, setShowPrintAgain] = useState(false);
  // Print-again is a verified reprint only after "Yes, it printed";
  // after "No" it is a normal print (usage already counted this
  // month, so it is not charged again).
  const [printAgainAsReprint, setPrintAgainAsReprint] = useState(false);
  // Print dialog session: snapshot of the selection + choices taken
  // when the dialog opens, so counts/title stay stable while the
  // batch prepares and a failure keeps every choice in place.
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogSession, setDialogSession] = useState(0);
  const [dialogOrderIds, setDialogOrderIds] = useState<string[]>([]);
  const [dialogOrders, setDialogOrders] = useState<
    Array<{ refundCount: number; fulfilmentCount: number }>
  >([]);
  const [dialogSetup, setDialogSetup] = useState<PrintSetup | null>(null);
  const [dialogPrinting, setDialogPrinting] = useState(false);
  // Last setup actually used (this session), for ZIP export.
  const [usedSetup, setUsedSetup] = useState<PrintSetup | null>(null);
  const searchTimer = useRef<number | undefined>(undefined);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  // "Load more" keeps the current list (and selection) on screen
  // while the next page loads; tab/search/filter changes (which drop
  // the `show` param) show the loading state instead, as before.
  const pendingShow =
    navigation.state === "loading" && navigation.location
      ? new URLSearchParams(navigation.location.search).get("show")
      : null;
  const loadingMoreActive =
    pendingShow !== null &&
    parseOrdersShownCount(pendingShow) > data.shownCount;
  const loading = navigation.state === "loading" && !loadingMoreActive;

  // The dialog opens ticked with the last setup used on this
  // device (stale/turned-off templates ignored), else Settings'
  // "Selected by default" templates with the shop's paper/sort/
  // pick-list/fulfilment defaults. ZIP export uses the same setup
  // until a print actually uses a newer one.
  const storageKey = `orders-print-setup:${data.shopDomain}`;
  const storedSetupRaw = useSyncExternalStore(
    () => () => {},
    () => safeStorageGet(undefined, storageKey),
    () => null,
  );
  const initialSetup = parseStoredSetup(
    usedSetup ? JSON.stringify(usedSetup) : storedSetupRaw,
    data.defaults,
    data.templates,
  );
  const setup = initialSetup;

  // Tab/search/filter changes clear the selection and start again
  // from the first page of 50.
  const updateParams = (patch: Record<string, string>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("show");
    setSelected(selectionAfterListChange());
    setSearchParams(next);
  };

  // "Load more" only raises the shown count: selection, tab, search
  // and filters all stay as they are.
  const loadMore = () => {
    const nextCount = nextOrdersShownCount(data.shownCount);
    if (nextCount <= data.shownCount) return;
    const next = new URLSearchParams(searchParams);
    next.set("show", String(nextCount));
    setSearchParams(next);
  };

  const onSearchInput = (value: string) => {
    setSearchText(value);
    window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      if (value !== data.search) updateParams({ q: value });
    }, 300);
  };

  // Enter searches immediately instead of waiting for the debounce.
  // (Listener on the wrapper; the search field is the control.)
  useEffect(() => {
    const wrap = searchWrapRef.current;
    if (!wrap) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      window.clearTimeout(searchTimer.current);
      if (searchText !== data.search) updateParams({ q: searchText });
    };
    wrap.addEventListener("keydown", onKeyDown);
    return () => wrap.removeEventListener("keydown", onKeyDown);
  });

  const bar = selectionBarState(shownIds, selected, MAX_BATCH_SIZE);
  const handleSelectAllChange = (checked: boolean) =>
    setSelected(selectionAfterSelectAllToggle(checked, shownIds, MAX_BATCH_SIZE));

  // Top-bar Print opens the dialog with a fresh snapshot: last-used
  // setup on this device, else "Selected by default" — cancelled
  // edits from a previous open are not carried over.
  const openPrintDialog = () => {
    if (dialogPrinting) {
      // Dismissed mid-load: bring the same dialog back instead of
      // starting a second batch.
      setDialogOpen(true);
      return;
    }
    if (selected.size === 0) return;
    setShowPrintAgain(false);
    setDialogOrderIds([...selected]);
    setDialogOrders(
      data.orders
        .filter((order) => selected.has(order.id))
        .map((order) => ({
          refundCount: order.refundCount,
          fulfilmentCount: order.fulfilmentCount,
        })),
    );
    setDialogSetup(initialSetup);
    setDialogSession((n) => n + 1);
    setDialogOpen(true);
  };

  const effectiveDialogSetup = dialogSetup ?? initialSetup;

  const handleDialogPrepared = (info: PrintPreparedInfo) => {
    // Recorded server-side. Remember the setup actually used
    // (minus any template continued without) as this device's
    // last-used setup, and keep it for "Print again".
    const drop = new Set(info.continueWithoutTemplateIds);
    const used: PrintSetup = {
      ...effectiveDialogSetup,
      templateIds: effectiveDialogSetup.templateIds.filter(
        (id) => !drop.has(id),
      ),
      documents: effectiveDialogSetup.documents.filter((doc) =>
        data.templates.some(
          (t) =>
            t.documentType === doc &&
            effectiveDialogSetup.templateIds.includes(t.id) &&
            !drop.has(t.id),
        ),
      ),
    };
    setDialogSetup(used);
    setUsedSetup(used);
    setLastPrint({ orderIds: dialogOrderIds, setup: used });
    // Storage blocked (private mode / iframe policy): the setup
    // still applies this session, defaults apply next reload.
    safeStorageSet(undefined, storageKey, JSON.stringify(used));
  };

  const handleDialogAfterPrint = () => {
    // The browser print window closed (Print or Cancel — not proof
    // of printing): close the dialog and clear the selection. The
    // "Did it print?" prompt (from the print form) decides what
    // happens next; print-again is offered only after the answer.
    setDialogOpen(false);
    setSelected(new Set());
    revalidator.revalidate();
  };

  const handlePrintConfirmation = (answer: "yes" | "no" | "later") => {
    if (answer === "later") {
      setShowPrintAgain(false);
    } else {
      setPrintAgainAsReprint(answer === "yes");
      setShowPrintAgain(true);
    }
    revalidator.revalidate();
  };

  const handleDialogFailure = () => {
    // Failure keeps the dialog and every choice — reopen it if the
    // merchant dismissed it (Escape/backdrop) while it was loading.
    setDialogOpen(true);
  };

  const savePreset = (name: string) => {
    const formData = new FormData();
    formData.set("intent", "save-preset");
    formData.set("presetName", name);
    for (const doc of effectiveDialogSetup.documents) {
      formData.append("documents", doc);
    }
    for (const id of effectiveDialogSetup.templateIds) {
      formData.append("templateIds", id);
    }
    formData.set("paperSize", effectiveDialogSetup.paperSize);
    formData.set("sortBy", effectiveDialogSetup.sortBy);
    formData.set("pickListMode", effectiveDialogSetup.pickListMode);
    if (effectiveDialogSetup.byFulfilment) {
      formData.set("byFulfilment", "on");
    }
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
                documents={[]}
                templateIds={setup.templateIds}
                paperSize={setup.paperSize}
                sortBy={setup.sortBy}
                pickListMode={setup.pickListMode}
                byFulfilment={setup.byFulfilment}
                disabled={selected.size === 0 || setup.templateIds.length === 0}
              />
              {data.pdfAvailable ? (
              <PdfButtons
                orderIds={[...selected]}
                templateIds={setup.templateIds}
                paperSize={setup.paperSize}
                sortBy={setup.sortBy}
                pickListMode={setup.pickListMode}
                byFulfilment={setup.byFulfilment}
                disabled={selected.size === 0 || setup.templateIds.length === 0}
              />
              ) : null}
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
          {showPrintAgain && lastPrint ? (
            <s-banner tone="info">
              <s-stack direction="inline" gap="small-100" alignItems="center">
                <s-text>Didn&apos;t print?</s-text>
                <PrintForm
                  mode="iframe"
                  onPrepared={(info) => {
                    if (info.continueWithoutTemplateIds.length > 0) {
                      const drop = new Set(info.continueWithoutTemplateIds);
                      setLastPrint((prev) =>
                        prev
                          ? {
                              ...prev,
                              setup: {
                                ...prev.setup,
                                templateIds: prev.setup.templateIds.filter(
                                  (id) => !drop.has(id),
                                ),
                              },
                            }
                          : prev,
                      );
                    }
                  }}
                  onAfterPrint={() => setShowPrintAgain(true)}
                  onConfirmation={handlePrintConfirmation}
                >
                  {(printing) => (
                    <>
                      {lastPrint.orderIds.map((id) => (
                        <input key={id} type="hidden" name="orderIds" value={id} />
                      ))}
                      {lastPrint.setup.templateIds.map((id) => (
                        <input key={id} type="hidden" name="templateIds" value={id} />
                      ))}
                      <input type="hidden" name="paperSize" value={lastPrint.setup.paperSize} />
                      <input type="hidden" name="sortBy" value={lastPrint.setup.sortBy} />
                      <input type="hidden" name="pickListMode" value={lastPrint.setup.pickListMode} />
                      {lastPrint.setup.byFulfilment ? (
                        <input type="hidden" name="byFulfilment" value="on" />
                      ) : null}
                      {printAgainAsReprint ? (
                        <input type="hidden" name="isReprint" value="true" />
                      ) : null}
                      <s-button
                        type="submit"
                        variant="secondary"
                        icon="print"
                        {...disabledProp(printing)}
                        {...loadingProp(printing)}
                      >
                        {printing ? "Preparing print…" : "Print again"}
                      </s-button>
                    </>
                  )}
                </PrintForm>
              </s-stack>
            </s-banner>
          ) : null}

          {/* One sticky top bar for every state: tabs + search while
              nothing is selected, selection actions + Print once
              orders are ticked. Print opens the print dialog. */}
          <s-stack gap="base">
            <OrdersTopBar
              bar={bar}
              onSelectAllChange={handleSelectAllChange}
              onClear={() => setSelected(selectionAfterListChange())}
              onPrintClick={openPrintDialog}
            >
              <div
                className="orders-tabs"
                role="group"
                aria-label="Order lists"
              >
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
                <div
                  ref={searchWrapRef}
                  style={{ flex: "1 1 220px", minWidth: 140 }}
                >
                  <s-search-field
                    label="Search orders"
                    labelAccessibilityVisibility="exclusive"
                    value={searchText}
                    placeholder="Search order number or customer"
                    onInput={(e) => onSearchInput(eventValue(e))}
                    onChange={(e) => onSearchInput(eventValue(e))}
                  />
                </div>
              </div>
            </OrdersTopBar>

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
              <>
                <s-empty-state
                  heading={ordersEmptyHeading(data.tab, data.search)}
                >
                  {data.search ? (
                    <s-button
                      slot="primary-action"
                      type="button"
                      variant="primary"
                      onClick={() => updateParams({ q: "" })}
                    >
                      Clear
                    </s-button>
                  ) : null}
                </s-empty-state>
                <s-text color="subdued">{ORDERS_RANGE_NOTE}</s-text>
              </>
            ) : (
              <>
                {bar.capped || data.hitFetchLimit ? (
                  <s-stack gap="small-100">
                    {bar.capped ? (
                      <s-text color="subdued">
                        More than {MAX_BATCH_SIZE} orders are shown. Only
                        the first {MAX_BATCH_SIZE} can be selected at once.
                      </s-text>
                    ) : null}
                    {data.hitFetchLimit ? (
                      <s-text color="subdued">
                        Older orders may not be shown.
                      </s-text>
                    ) : null}
                  </s-stack>
                ) : null}

                <OrderList
                  orders={data.orders}
                  selected={selected}
                  bar={bar}
                  onSelectAllChange={handleSelectAllChange}
                  onToggle={(id) =>
                    setSelected((prev) =>
                      toggleSelection(prev, id, MAX_BATCH_SIZE),
                    )
                  }
                />

                {data.hasMoreOrders &&
                nextOrdersShownCount(data.shownCount) > data.shownCount ? (
                  <div style={{ textAlign: "center" }}>
                    <s-button
                      type="button"
                      variant="secondary"
                      {...disabledProp(loadingMoreActive)}
                      {...loadingProp(loadingMoreActive)}
                      onClick={loadMore}
                    >
                      {loadingMoreActive ? "Loading…" : "Load more"}
                    </s-button>
                  </div>
                ) : null}
                <s-text color="subdued">{ORDERS_RANGE_NOTE}</s-text>
              </>
            )}
          </s-stack>

          <PrintDialog
            key={dialogSession}
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            orderIds={dialogOrderIds}
            orders={dialogOrders}
            templates={data.templates}
            setup={effectiveDialogSetup}
            onSetupChange={setDialogSetup}
            presets={data.presets}
            documentDefaultTemplateIds={data.documentDefaultTemplateIds}
            onSavePreset={savePreset}
            presetSaving={presetFetcher.state !== "idle"}
            isReprint={false}
            onPrepared={handleDialogPrepared}
            onAfterPrint={handleDialogAfterPrint}
            onConfirmation={handlePrintConfirmation}
            onError={handleDialogFailure}
            onTemplateFailure={handleDialogFailure}
            onPrintingChange={setDialogPrinting}
          />
        </s-stack>
      </s-section>
    </s-page>
  );
}
