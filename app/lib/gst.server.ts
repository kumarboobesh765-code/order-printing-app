// GST persistence (Phase 4): tax rules + per-order overrides.
// Narrow DB interface like issued-documents.server.ts — the generated
// Prisma client in the build VM is stale; Render/CI generate it.
// Every query is scoped to the shop from the session.

import db from "../db.server";
import type { GstOrderOverride, GstTaxRule, PrintOrder } from "./types";

export interface TaxRuleRow extends GstTaxRule {
  id: string;
  createdAt: Date;
}

export interface GstOverrideRow extends GstOrderOverride {
  id: string;
  orderId: string;
  orderName: string;
  updatedAt: Date;
}

interface GstDb {
  taxRule: {
    findMany: (args: unknown) => Promise<TaxRuleRow[]>;
    create: (args: unknown) => Promise<TaxRuleRow>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  orderGstOverride: {
    findMany: (args: unknown) => Promise<GstOverrideRow[]>;
    upsert: (args: unknown) => Promise<GstOverrideRow>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
}

const gstDb = db as unknown as GstDb;

export async function listTaxRules(shopId: string): Promise<TaxRuleRow[]> {
  return gstDb.taxRule.findMany({
    where: { shopId },
    orderBy: [{ matchType: "asc" }, { createdAt: "asc" }],
    take: 500,
  });
}

export async function createTaxRule(
  shopId: string,
  rule: GstTaxRule,
): Promise<TaxRuleRow> {
  return gstDb.taxRule.create({
    data: {
      shopId,
      matchType: rule.matchType,
      matchValue: rule.matchValue.trim(),
      matchLabel: rule.matchLabel?.trim() || null,
      hsnSac: rule.hsnSac.trim(),
      taxRate: rule.taxRate.trim(),
      hsnConfirmed: rule.hsnConfirmed,
    },
  });
}

export async function deleteTaxRule(shopId: string, id: string): Promise<void> {
  await gstDb.taxRule.deleteMany({ where: { id, shopId } });
}

export async function listGstOverrides(
  shopId: string,
  limit = 50,
): Promise<GstOverrideRow[]> {
  return gstDb.orderGstOverride.findMany({
    where: { shopId },
    orderBy: { updatedAt: "desc" },
    take: limit,
  });
}

export async function upsertGstOverride(
  shopId: string,
  orderId: string,
  orderName: string,
  override: GstOrderOverride,
): Promise<GstOverrideRow> {
  const data = {
    orderName,
    customerGstin: override.customerGstin,
    placeOfSupplyStateCode: override.placeOfSupplyStateCode,
    placeOfSupplyReason: override.placeOfSupplyReason,
    reverseCharge: override.reverseCharge,
  };
  return gstDb.orderGstOverride.upsert({
    where: { shopId_orderId: { shopId, orderId } },
    create: { shopId, orderId, ...data },
    update: data,
  });
}

export async function deleteGstOverride(
  shopId: string,
  orderId: string,
): Promise<void> {
  await gstDb.orderGstOverride.deleteMany({ where: { shopId, orderId } });
}

/** customers/redact: remove per-order GST corrections (they can hold
 *  a customer GSTIN) for the listed orders. */
export async function redactGstOverrides(
  shopId: string,
  orderIds: string[],
): Promise<number> {
  if (orderIds.length === 0) return 0;
  const result = await gstDb.orderGstOverride.deleteMany({
    where: { shopId, orderId: { in: orderIds } },
  });
  return result.count;
}

/**
 * Attach this shop's tax rules + per-order overrides to the orders
 * about to be issued, so rendering (and the issued snapshot) carries
 * exactly the GST data used. No-op data-wise for non-GST shops —
 * callers only invoke it when GST is enabled.
 */
export async function loadGstContext(
  shopId: string,
  orders: PrintOrder[],
): Promise<void> {
  if (orders.length === 0) return;
  const [rules, overrides] = await Promise.all([
    listTaxRules(shopId),
    gstDb.orderGstOverride.findMany({
      where: { shopId, orderId: { in: orders.map((o) => o.id) } },
    }),
  ]);
  const plainRules: GstTaxRule[] = rules.map((rule) => ({
    id: rule.id,
    matchType: rule.matchType,
    matchValue: rule.matchValue,
    matchLabel: rule.matchLabel ?? undefined,
    hsnSac: rule.hsnSac,
    taxRate: rule.taxRate,
    hsnConfirmed: rule.hsnConfirmed,
  }));
  const byOrderId = new Map(overrides.map((row) => [row.orderId, row]));
  for (const order of orders) {
    order.gstRules = plainRules;
    const row = byOrderId.get(order.id);
    order.gstOverride = row
      ? {
          customerGstin: row.customerGstin,
          placeOfSupplyStateCode: row.placeOfSupplyStateCode,
          placeOfSupplyReason: row.placeOfSupplyReason,
          reverseCharge: row.reverseCharge,
        }
      : null;
  }
}
