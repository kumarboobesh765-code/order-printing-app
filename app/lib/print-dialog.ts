// Pure logic for the Orders print dialog (Task 5): grouping the
// templates shown when printing, counting the documents a batch
// will produce, validating the choice, and applying saved presets.
// Kept free of Shopify/DB/React imports so smoke tests cover it
// directly; the dialog component only renders this.

import {
  documentsForTemplateIds,
  type PrintSetup,
} from "./orders-page.ts";
import { isPaperSize, type DocumentType } from "./types.ts";

/** A template the dialog can offer (Settings "Show when printing"
 *  on). Hidden/deleted templates never reach the dialog. */
export interface PrintDialogTemplate {
  id: string;
  name: string;
  documentType: DocumentType;
  kind: "builtin" | "custom";
}

/** Queue-row facts the document count needs. */
export interface PrintDialogOrder {
  refundCount: number;
  fulfilmentCount?: number;
}

export interface SavedPrintPreset {
  id: string;
  name: string;
  /** Legacy preset shape: document types, csv. */
  documentTypes: string;
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
  /** Exact template ids saved with newer presets (filtersJson);
   *  absent on presets saved before the print dialog. */
  templateIds?: string[];
}

/** Group order in the dialog, matching Settings. */
export const PRINT_DIALOG_GROUP_ORDER: DocumentType[] = [
  "packing_slip",
  "invoice",
  "receipt",
  "proforma",
  "delivery_note",
  "pick_list",
  "credit_note",
];

export function groupPrintTemplates(
  templates: PrintDialogTemplate[],
): Array<{ documentType: DocumentType; templates: PrintDialogTemplate[] }> {
  return PRINT_DIALOG_GROUP_ORDER.map((documentType) => ({
    documentType,
    templates: templates.filter((t) => t.documentType === documentType),
  })).filter((group) => group.templates.length > 0);
}

/** "Print 1 order" / "Print N orders" — the dialog title. */
export function printDialogTitle(orderCount: number): string {
  return `Print ${orderCount} order${orderCount === 1 ? "" : "s"}`;
}

/** Main dialog action: "Print 1 document" / "Print N documents",
 *  or the loading label while the batch is being prepared. */
export function printButtonLabel(
  documentCount: number,
  printing: boolean,
): string {
  if (printing) return "Preparing print…";
  return `Print ${documentCount} document${documentCount === 1 ? "" : "s"}`;
}

/**
 * How many documents the batch will produce, mirroring the renderer
 * (renderBatchDocumentsWithFailures):
 * - combined (consolidated) pick list: once per pick-list template;
 * - per-order pick list / invoice / receipt / proforma: once per
 *   order per template;
 * - packing slip / delivery note: per order, or per fulfilment
 *   when "Only print
 *   shipped items" (byFulfilment) is on and the order has
 *   fulfilments;
 * - credit note: per refund per template — orders without refunds
 *   contribute no credit notes.
 */
export function countPrintDocuments(
  orders: PrintDialogOrder[],
  selectedTemplates: PrintDialogTemplate[],
  setup: Pick<PrintSetup, "pickListMode" | "byFulfilment">,
): number {
  if (orders.length === 0) return 0;
  let count = 0;
  for (const template of selectedTemplates) {
    switch (template.documentType) {
      case "pick_list":
        count += setup.pickListMode === "consolidated" ? 1 : orders.length;
        break;
      case "credit_note":
        count += orders.reduce(
          (sum, order) => sum + Math.max(0, order.refundCount || 0),
          0,
        );
        break;
      case "packing_slip":
        count += setup.byFulfilment
          ? orders.reduce(
              (sum, order) => sum + Math.max(1, order.fulfilmentCount || 0),
              0,
            )
          : orders.length;
        break;
      case "invoice":
      case "receipt":
      case "proforma":
        count += orders.length;
        break;
      case "delivery_note":
        count += setup.byFulfilment
          ? orders.reduce(
              (sum, order) => sum + Math.max(1, order.fulfilmentCount || 0),
              0,
            )
          : orders.length;
        break;
    }
  }
  return count;
}

export type PrintDialogValidationCode =
  | "no_templates_turned_on"
  | "choose_template"
  | "credit_notes_no_refunds";

export interface PrintDialogValidation {
  code: PrintDialogValidationCode;
  message: string;
}

export const NO_TEMPLATES_TURNED_ON_MESSAGE =
  "No templates are turned on. Turn one on in Settings → Templates shown when printing, then try again.";
export const CHOOSE_TEMPLATE_MESSAGE = "Choose at least one template.";
export const CREDIT_NOTES_NO_REFUNDS_MESSAGE =
  "Nothing to print: credit notes only print for orders with refunds, and none of the selected orders has a refund. Choose another template, or select an order with a refund.";

/**
 * Why this dialog choice cannot print yet, or null when it can.
 * Checked in this order: nothing turned on in Settings, nothing
 * ticked, then only credit notes ticked for orders with no refunds
 * (which would produce zero documents).
 */
export function validatePrintDialog(input: {
  shownTemplates: PrintDialogTemplate[];
  selectedTemplates: PrintDialogTemplate[];
  orders: PrintDialogOrder[];
}): PrintDialogValidation | null {
  if (input.shownTemplates.length === 0) {
    return {
      code: "no_templates_turned_on",
      message: NO_TEMPLATES_TURNED_ON_MESSAGE,
    };
  }
  if (input.selectedTemplates.length === 0) {
    return { code: "choose_template", message: CHOOSE_TEMPLATE_MESSAGE };
  }
  const onlyCreditNotes = input.selectedTemplates.every(
    (t) => t.documentType === "credit_note",
  );
  const refundCount = input.orders.reduce(
    (sum, order) => sum + Math.max(0, order.refundCount || 0),
    0,
  );
  if (onlyCreditNotes && refundCount === 0) {
    return {
      code: "credit_notes_no_refunds",
      message: CREDIT_NOTES_NO_REFUNDS_MESSAGE,
    };
  }
  return null;
}

/** Tick/untick one template, keeping the setup's document list and
 *  template order in sync with the shown grouping. */
export function toggleTemplateInSetup(
  setup: PrintSetup,
  shownTemplates: PrintDialogTemplate[],
  templateId: string,
  checked: boolean,
): PrintSetup {
  const wanted = new Set(setup.templateIds);
  if (checked) wanted.add(templateId);
  else wanted.delete(templateId);
  const templateIds = shownTemplates
    .map((t) => t.id)
    .filter((id) => wanted.has(id));
  return {
    ...setup,
    templateIds,
    documents: documentsForTemplateIds(shownTemplates, templateIds),
  };
}

/**
 * Restore a saved preset into the dialog. Newer presets carry exact
 * template ids (stale/deleted/turned-off ids are ignored); older
 * presets only stored document types, which map to each document's
 * current default template when it is shown. Paper/sort/pick-list/
 * shipped-only come from the preset as saved.
 */
export function setupFromPreset(
  preset: SavedPrintPreset,
  shownTemplates: PrintDialogTemplate[],
  documentDefaultTemplateIds: Record<string, string | null>,
): PrintSetup {
  const shownIds = new Set(shownTemplates.map((t) => t.id));
  let templateIds: string[];
  if (preset.templateIds && preset.templateIds.length > 0) {
    const wanted = new Set(preset.templateIds);
    templateIds = shownTemplates
      .map((t) => t.id)
      .filter((id) => wanted.has(id));
  } else {
    templateIds = preset.documentTypes
      .split(",")
      .map((doc) => documentDefaultTemplateIds[doc.trim()])
      .filter((id): id is string => Boolean(id) && shownIds.has(id as string));
    // Keep shown-group order, deduped.
    const wanted = new Set(templateIds);
    templateIds = shownTemplates
      .map((t) => t.id)
      .filter((id) => wanted.has(id));
  }
  return {
    templateIds,
    documents: documentsForTemplateIds(shownTemplates, templateIds),
    paperSize: isPaperSize(preset.paperSize) ? preset.paperSize : "a4",
    sortBy: ["age", "courier", "cod", "sku"].includes(preset.sortBy)
      ? preset.sortBy
      : "age",
    pickListMode: ["consolidated", "per_order"].includes(preset.pickListMode)
      ? preset.pickListMode
      : "consolidated",
    byFulfilment: preset.byFulfilment,
  };
}

/** Template ids stored on a preset row's filtersJson, if any.
 *  Malformed JSON / shapes yield undefined (legacy preset). */
export function presetTemplateIdsFromFiltersJson(
  filtersJson: string | null | undefined,
): string[] | undefined {
  if (!filtersJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(filtersJson);
    if (!parsed || typeof parsed !== "object") return undefined;
    const ids = (parsed as { templateIds?: unknown }).templateIds;
    if (!Array.isArray(ids)) return undefined;
    const clean = ids.filter(
      (id): id is string => typeof id === "string" && id.trim() !== "",
    );
    return clean.length > 0 ? clean : undefined;
  } catch {
    return undefined;
  }
}
