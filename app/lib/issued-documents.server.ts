// Issued invoice / credit-note persistence (Documents Phase 2).
//
// Issuing = a normal print, ZIP export, PDF generation or invoice
// email that renders an invoice/credit note. Each issuance upserts
// the canonical Document row (kind=issued; one credit note per
// shop+refund via the DB unique constraint, one invoice per
// order+template via issuedKey) and stores a DocumentSnapshot of the
// exact data. Unchanged re-issues reuse the latest snapshot version;
// an edit (order, template, settings, branding) creates the next
// version — a correction — while old versions remain for reprints of
// the original print.
//
// The generated Prisma client in the build VM is stale (engine
// download network-blocked), so the new delegates are accessed
// through a narrow local interface instead of `db.documentSnapshot`
// — same runtime client, no new typecheck errors. Render/CI generate
// the current client.

import db from "../db.server";
import {
  buildSnapshotPayload,
  issuedKeyFor,
  parseSnapshotPayload,
  scrubSnapshotCustomerData,
  snapshotDataHash,
  stableStringify,
  type DocumentSnapshotPayload,
  type IssuedDocumentType,
} from "./document-snapshot";
import type { DocumentBrandingOptions, RenderedDocument } from "./documents";
import { emailsMatch } from "./privacy";
import type { ResolvedPrintableTemplate } from "./printable-templates";
import type { PrintOrder, TemplateSettings } from "./types";

export interface IssuedRef {
  documentId: string;
  snapshotId: string;
  version: number;
  /** True when this issuance created a new snapshot version. */
  created: boolean;
}

interface SnapshotRow {
  id: string;
  documentId: string;
  type: string;
  orderId: string;
  orderName: string;
  refundId: string | null;
  number: string | null;
  templateId: string | null;
  templateName: string | null;
  version: number;
  dataJson: string;
  dataHash: string;
  customerRedactedAt: Date | null;
  issuedAt: Date;
}

interface IssuedDocumentRow {
  id: string;
  version: number;
}

interface IssuedDb {
  document: {
    upsert: (args: unknown) => Promise<IssuedDocumentRow>;
    findFirst: (args: unknown) => Promise<IssuedDocumentRow | null>;
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<{ count: number }>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  documentSnapshot: {
    findFirst: (args: unknown) => Promise<SnapshotRow | null>;
    findMany: (args: unknown) => Promise<SnapshotRow[]>;
    create: (args: unknown) => Promise<SnapshotRow>;
    update: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
}

const issuedDb = db as unknown as IssuedDb;

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "P2002"
  );
}

async function canonicalDocument(input: {
  shopId: string;
  documentType: IssuedDocumentType;
  order: PrintOrder;
  refundId: string | null;
  template: ResolvedPrintableTemplate;
  number: string | null;
  source: string;
}): Promise<IssuedDocumentRow> {
  const issuedKey = issuedKeyFor({
    shopId: input.shopId,
    documentType: input.documentType,
    orderId: input.order.id,
    refundId: input.refundId,
    templateId: input.template.id,
  });
  const data = {
    shopId: input.shopId,
    batchId: issuedKey,
    type: input.documentType,
    kind: "issued",
    issuedKey,
    number: input.number,
    orderId: input.order.id,
    orderName: input.order.name,
    // Only issued credit notes set refundId (DB unique shop+refund).
    refundId: input.documentType === "credit_note" ? input.refundId : null,
    templateId: input.template.id,
    templateName: input.template.name,
    status: "issued",
    contentType: "text/html",
    source: input.source,
    idempotencyKey: `issued:${issuedKey}`,
    expiresAt: null,
  };
  try {
    return await issuedDb.document.upsert({
      where: { issuedKey },
      create: data,
      update: {
        number: data.number,
        orderName: data.orderName,
        templateId: data.templateId,
        templateName: data.templateName,
        status: "issued",
        expiresAt: null,
      },
    });
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    // Concurrent issuance of the same credit note/invoice won the
    // insert; reuse its canonical row (one per shop+refund).
    const existing =
      (await issuedDb.document.findFirst({ where: { issuedKey } })) ??
      (input.refundId
        ? await issuedDb.document.findFirst({
            where: { shopId: input.shopId, refundId: input.refundId },
          })
        : null);
    if (!existing) throw error;
    return existing;
  }
}

async function issueOne(input: {
  shopId: string;
  documentType: IssuedDocumentType;
  order: PrintOrder;
  refundId: string | null;
  settings: TemplateSettings;
  template: ResolvedPrintableTemplate;
  branding?: DocumentBrandingOptions;
  source: string;
}): Promise<IssuedRef> {
  const refund =
    input.documentType === "credit_note"
      ? (input.order.refunds.find((r) => r.id === input.refundId) ?? null)
      : null;
  if (input.documentType === "credit_note" && !refund) {
    throw new Error("Credit note refund could not be found on the order");
  }
  const payload = buildSnapshotPayload({
    documentType: input.documentType,
    order: input.order,
    refund,
    settings: input.settings,
    template: {
      id: input.template.id,
      name: input.template.name,
      kind: input.template.kind,
      themeId: input.template.themeId,
      customHtml: input.template.customHtml,
    },
    branding: input.branding,
  });
  const dataHash = snapshotDataHash(payload);
  const document = await canonicalDocument({
    shopId: input.shopId,
    documentType: input.documentType,
    order: input.order,
    refundId: input.refundId,
    template: input.template,
    number: payload.number,
    source: input.source,
  });

  for (let attempt = 0; attempt < 5; attempt++) {
    const latest = await issuedDb.documentSnapshot.findFirst({
      where: { documentId: document.id },
      orderBy: { version: "desc" },
    });
    if (latest && latest.dataHash === dataHash) {
      return {
        documentId: document.id,
        snapshotId: latest.id,
        version: latest.version,
        created: false,
      };
    }
    const version = (latest?.version ?? 0) + 1;
    try {
      const snapshot = await issuedDb.documentSnapshot.create({
        data: {
          shopId: input.shopId,
          documentId: document.id,
          type: input.documentType,
          orderId: input.order.id,
          orderName: input.order.name,
          refundId: input.refundId,
          number: payload.number,
          templateId: input.template.id,
          templateName: input.template.name,
          version,
          dataJson: stableStringify(payload),
          dataHash,
        },
      });
      await issuedDb.document.update({
        where: { id: document.id },
        data: { version, templateVersion: String(version) },
      });
      return {
        documentId: document.id,
        snapshotId: snapshot.id,
        version,
        created: true,
      };
    } catch (error) {
      // Concurrent correction took this version; re-read and retry
      // (or reuse it when it carries the same data).
      if (!isUniqueConflict(error) || attempt === 4) throw error;
    }
  }
  throw new Error("Could not store the issued document snapshot");
}

/**
 * Issue every invoice/credit note in a rendered batch. Returns a ref
 * per rendered document (null for other types and draft invoices,
 * which are never issued). Sequential so several templates of one
 * credit note version deterministically under its single Document.
 */
export async function issueRenderedDocuments(input: {
  shopId: string;
  orders: PrintOrder[];
  documents: RenderedDocument[];
  templates: ResolvedPrintableTemplate[];
  settings: TemplateSettings;
  branding?: DocumentBrandingOptions;
  source: string;
}): Promise<Array<IssuedRef | null>> {
  const ordersById = new Map(input.orders.map((o) => [o.id, o]));
  const templatesById = new Map(input.templates.map((t) => [t.id, t]));
  const refs: Array<IssuedRef | null> = [];
  for (const doc of input.documents) {
    if (doc.documentType !== "invoice" && doc.documentType !== "credit_note") {
      refs.push(null);
      continue;
    }
    const order = ordersById.get(doc.orderId);
    const template = templatesById.get(doc.templateId);
    if (!order || order.isDraft || !template) {
      refs.push(null);
      continue;
    }
    refs.push(
      await issueOne({
        shopId: input.shopId,
        documentType: doc.documentType,
        order,
        refundId: doc.refundId,
        settings: input.settings,
        template,
        branding: input.branding,
        source: input.source,
      }),
    );
  }
  return refs;
}

export interface LoadedSnapshot {
  id: string;
  documentId: string;
  version: number;
  payload: DocumentSnapshotPayload;
}

/** Load snapshots by id, scoped to the shop. Unparseable rows are
 *  skipped (caller falls back to live rendering). */
export async function loadSnapshots(
  shopId: string,
  snapshotIds: string[],
): Promise<Map<string, LoadedSnapshot>> {
  const ids = [...new Set(snapshotIds.filter(Boolean))];
  const loaded = new Map<string, LoadedSnapshot>();
  if (ids.length === 0) return loaded;
  const rows = await issuedDb.documentSnapshot.findMany({
    where: { shopId, id: { in: ids } },
  });
  for (const row of rows) {
    const payload = parseSnapshotPayload(row.dataJson);
    if (payload) {
      loaded.set(row.id, {
        id: row.id,
        documentId: row.documentId,
        version: row.version,
        payload,
      });
    }
  }
  return loaded;
}

/** Latest issued snapshot for an invoice/credit note (email resend,
 *  PDF retry when no exact snapshot id is known). */
export async function latestIssuedSnapshot(
  shopId: string,
  input: {
    documentType: IssuedDocumentType;
    orderId: string;
    refundId?: string | null;
    templateId?: string | null;
  },
): Promise<LoadedSnapshot | null> {
  const row = await issuedDb.documentSnapshot.findFirst({
    where: {
      shopId,
      type: input.documentType,
      orderId: input.orderId,
      ...(input.refundId ? { refundId: input.refundId } : {}),
      ...(input.templateId ? { templateId: input.templateId } : {}),
    },
    orderBy: [{ version: "desc" }, { issuedAt: "desc" }],
  });
  if (!row) return null;
  const payload = parseSnapshotPayload(row.dataJson);
  return payload
    ? { id: row.id, documentId: row.documentId, version: row.version, payload }
    : null;
}

/**
 * customers/redact: scrub customer data from every snapshot for the
 * listed orders (exact order ids) and any snapshot whose stored
 * customer email exactly matches. Matching is never substring: one
 * customer's email cannot scrub another's snapshot, and Order/123
 * cannot scrub Order/1234. A snapshot for a listed order whose
 * payload cannot be parsed cannot be scrubbed field-by-field, so
 * the row is erased instead of silently kept. Idempotent: already
 * scrubbed rows are skipped, so a Shopify retry after a partial
 * failure finishes the rest. Errors throw to the caller.
 * Returns how many snapshots were scrubbed or erased.
 */
export async function redactSnapshotCustomerData(
  shopId: string,
  orderIds: string[],
  email: string | null,
): Promise<number> {
  if (orderIds.length === 0 && !email) return 0;
  const orderIdSet = new Set(orderIds);
  let scrubbed = 0;
  // Cursor-scan every unredacted snapshot for the shop: email
  // matching needs the parsed payload, and a first-batch-only scan
  // would miss matches deeper in the table.
  let cursor: string | undefined;
  for (;;) {
    const rows = await issuedDb.documentSnapshot.findMany({
      where: { shopId, customerRedactedAt: null },
      orderBy: { id: "asc" },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    for (const row of rows) {
      const matchesOrder = orderIdSet.has(row.orderId);
      const payload = parseSnapshotPayload(row.dataJson);
      const matchesEmail =
        email !== null && payload !== null && emailsMatch(payload.order.email, email);
      if (!matchesOrder && !matchesEmail) continue;
      if (!payload) {
        await issuedDb.documentSnapshot.deleteMany({
          where: { id: row.id, shopId },
        });
        scrubbed++;
        continue;
      }
      const clean = scrubSnapshotCustomerData(payload);
      await issuedDb.documentSnapshot.update({
        where: { id: row.id },
        data: {
          dataJson: stableStringify(clean),
          dataHash: snapshotDataHash(clean),
          customerRedactedAt: new Date(),
        },
      });
      scrubbed++;
    }
    if (rows.length < 500) break;
  }
  return scrubbed;
}
