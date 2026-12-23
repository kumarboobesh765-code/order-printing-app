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
// Anything else is refused and must go through a normal print, which
// counts against usage as usual.
import type { DocumentType, PickListMode } from "./types.ts";

export interface HistoryDocument {
  orderId: string; // "" for a consolidated pick list
  documentType: string;
  fulfilmentId: string | null;
}

export interface HistoryJobDocuments {
  orderIds: string[]; // orders the job covered
  items: HistoryDocument[];
}

export interface ReprintRequest {
  orderIds: string[];
  documents: DocumentType[];
  pickListMode: PickListMode;
  fulfilmentId: string | null;
}

export function verifyReprintRequest(
  history: HistoryJobDocuments[],
  request: ReprintRequest,
): boolean {
  const orderIds = [...new Set(request.orderIds.filter(Boolean))];
  const documents = [...new Set(request.documents)];
  if (orderIds.length === 0 || documents.length === 0) return false;

  // A fulfilment-targeted reprint is a single document of a single
  // order (the history page's per-document button). Anything broader
  // is not a shape history can vouch for.
  if (request.fulfilmentId && (orderIds.length !== 1 || documents.length !== 1)) {
    return false;
  }

  const items = history.flatMap((job) => job.items);

  for (const documentType of documents) {
    if (documentType === "pick_list" && request.pickListMode === "consolidated") {
      const covered = history.some(
        (job) =>
          job.items.some(
            (item) => item.documentType === "pick_list" && !item.orderId,
          ) && orderIds.every((id) => job.orderIds.includes(id)),
      );
      if (!covered) return false;
      continue;
    }
    for (const orderId of orderIds) {
      const matched = items.some(
        (item) =>
          item.orderId === orderId &&
          item.documentType === documentType &&
          (!request.fulfilmentId ||
            item.fulfilmentId === request.fulfilmentId),
      );
      if (!matched) return false;
    }
  }
  return true;
}
