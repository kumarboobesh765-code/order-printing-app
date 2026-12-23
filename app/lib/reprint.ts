// Reprint verification — pure logic, smoke-testable.
//
// Reprints are included on every plan and never count against monthly
// usage, so the print route must not trust a client-supplied
// isReprint=true: anyone could flag a fresh batch as a "reprint" and
// bypass the Free limit. A reprint is only honoured when every
// requested document matches this shop's print history (PrintJobItem
// rows, scoped to the shop by the caller):
//   - per-order documents: a history item with the same order id +
//     document type (and the same fulfilment, when one is targeted);
//   - a consolidated pick list: a history job whose consolidated pick
//     list covered at least the requested orders (its item carries no
//     single order id).
// When templates are requested, the history item must also carry the
// same template id — reprints use the same template they printed
// with. The one exception is a deleted/disabled template: the caller
// validates that the original is gone and the replacement is the
// shop's current default, and passes it as a templateFallback; here
// the history item must carry the ORIGINAL template id.
// Legacy history items (templateId null, printed before templates were
// recorded) vouch for document-type reprints only.
// Anything else is refused and must go through a normal print, which
// counts against usage as usual.
import type { DocumentType, PickListMode } from "./types.ts";

export interface HistoryDocument {
  orderId: string; // "" for a consolidated pick list
  documentType: string;
  fulfilmentId: string | null;
  templateId?: string | null;
}

export interface HistoryJobDocuments {
  orderIds: string[]; // orders the job covered
  items: HistoryDocument[];
}

export interface ReprintTemplateRequest {
  id: string;
  documentType: DocumentType;
}

export interface ReprintTemplateFallback {
  /** Template id recorded in history (now deleted/disabled). */
  fromTemplateId: string;
  /** Current default template id being printed instead. */
  toTemplateId: string;
  documentType: DocumentType;
}

export interface ReprintRequest {
  orderIds: string[];
  /** Document types requested without an explicit template (legacy). */
  documents: DocumentType[];
  /** Explicit templates requested (reprint with the same template). */
  templates?: ReprintTemplateRequest[];
  templateFallbacks?: ReprintTemplateFallback[];
  pickListMode: PickListMode;
  fulfilmentId: string | null;
  /** Orders that actually have refunds (from Shopify, server-side).
   *  Credit notes only render for those orders, so history only has
   *  to vouch for credit notes on them — a batch mixing refunded
   *  and non-refunded orders can still "Print again". When omitted,
   *  credit notes must be vouched for every requested order. */
  creditNoteOrderIds?: string[];
}

export function verifyReprintRequest(
  history: HistoryJobDocuments[],
  request: ReprintRequest,
): boolean {
  const orderIds = [...new Set(request.orderIds.filter(Boolean))];
  const templates = request.templates ?? [];
  const coveredTypes = new Set(templates.map((t) => t.documentType));
  const documents = [...new Set(request.documents)].filter(
    (doc) => !coveredTypes.has(doc),
  );
  if (orderIds.length === 0) return false;
  if (documents.length === 0 && templates.length === 0) return false;

  // A fulfilment-targeted reprint is a single document of a single
  // order (the history page's per-document button). Anything broader
  // is not a shape history can vouch for.
  if (
    request.fulfilmentId &&
    (orderIds.length !== 1 || documents.length + templates.length !== 1)
  ) {
    return false;
  }

  const fallbacks = request.templateFallbacks ?? [];
  /** History template ids that can vouch for a requested template:
   *  itself, or the deleted original it replaces. */
  const vouchedBy = (template: ReprintTemplateRequest): string[] => [
    template.id,
    ...fallbacks
      .filter(
        (f) =>
          f.toTemplateId === template.id &&
          f.documentType === template.documentType,
      )
      .map((f) => f.fromTemplateId),
  ];

  const items = history.flatMap((job) => job.items);

  const consolidatedCovered = (
    matches: (item: HistoryDocument) => boolean,
  ): boolean =>
    history.some(
      (job) =>
        job.items.some(
          (item) =>
            item.documentType === "pick_list" && !item.orderId && matches(item),
        ) && orderIds.every((id) => job.orderIds.includes(id)),
    );

  const perOrderCovered = (
    documentType: DocumentType,
    matches: (item: HistoryDocument) => boolean,
  ): boolean => {
    const ids =
      documentType === "credit_note" && request.creditNoteOrderIds
        ? orderIds.filter((id) => request.creditNoteOrderIds?.includes(id))
        : orderIds;
    return ids.every((orderId) =>
      items.some(
        (item) =>
          item.orderId === orderId &&
          item.documentType === documentType &&
          (!request.fulfilmentId ||
            item.fulfilmentId === request.fulfilmentId) &&
          matches(item),
      ),
    );
  };

  for (const template of templates) {
    const ids = vouchedBy(template);
    const matches = (item: HistoryDocument) =>
      item.templateId != null && ids.includes(item.templateId);
    const covered =
      template.documentType === "pick_list" &&
      request.pickListMode === "consolidated"
        ? consolidatedCovered(matches)
        : perOrderCovered(template.documentType, matches);
    if (!covered) return false;
  }

  for (const documentType of documents) {
    const covered =
      documentType === "pick_list" && request.pickListMode === "consolidated"
        ? consolidatedCovered(() => true)
        : perOrderCovered(documentType, () => true);
    if (!covered) return false;
  }
  return true;
}
