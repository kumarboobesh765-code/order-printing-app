// Order-usage ledger (Phase 3 tasks 2+4): one OrderUsage row per
// shop + order + calendar month, inserted when a batch is prepared
// (print / export / PDF queueing). Reprints and repeats of an order
// already counted that month insert nothing and are never refused
// by the Free limit; the merchant's Yes/No answer never moves usage.
import { randomUUID } from "node:crypto";
import db from "../db.server";
import {
  monthKeyForDate,
  newUsageOrderIds,
  usageLimitDecision,
} from "./usage";

// Narrow DB interface (stale generated client in the build VM).
interface UsageTx {
  $queryRaw: (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<unknown>;
  orderUsage: {
    count: (args: unknown) => Promise<number>;
    findMany: (args: unknown) => Promise<Array<{ orderId: string }>>;
    createMany: (args: unknown) => Promise<{ count: number }>;
  };
}
interface UsageDb {
  orderUsage: {
    count: (args: unknown) => Promise<number>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  $transaction: <T>(
    fn: (tx: UsageTx) => Promise<T>,
    options?: { timeout?: number; maxWait?: number },
  ) => Promise<T>;
}
const usageDb = db as unknown as UsageDb;

/** Orders counted against plan usage this calendar month. */
export async function getMonthlyUsage(
  shopId: string,
  now: Date = new Date(),
): Promise<number> {
  return usageDb.orderUsage.count({
    where: { shopId, monthKey: monthKeyForDate(now) },
  });
}

export interface ReserveUsageResult {
  allowed: boolean;
  /** Usage this month before this batch. */
  used: number;
  limit: number | null;
  /** Orders newly counted by this reservation. */
  newOrderIds: string[];
  /** Ledger row ids created (for release on later failure). */
  newUsageIds: string[];
  /** Orders already counted this month (free repeat/reprint). */
  alreadyCountedOrderIds: string[];
}

/**
 * Reserve usage for a batch being prepared, in one DB transaction
 * serialized per shop. All-or-nothing against the limit: if the
 * NEW orders would pass it, nothing is inserted and allowed=false
 * (caller refuses the batch; never auto-charge).
 * Unlimited plans still record the ledger (usage display, and a
 * later downgrade in the same month sees the real count).
 */
export async function reserveOrderUsage(input: {
  shopId: string;
  orderIds: string[];
  limit: number | null;
  source: string; // manual|station|export|pdf
  now?: Date;
}): Promise<ReserveUsageResult> {
  const now = input.now ?? new Date();
  const monthKey = monthKeyForDate(now);
  const requested = [...new Set(input.orderIds.filter(Boolean))];
  // One transaction, serialized per shop on the Shop row lock:
  // concurrent batches (two tabs, station + manual, double-click)
  // queue behind each other, and each counts the ledger only after
  // the previous reservation committed — so usage can never pass
  // the Free limit (50) by racing. The unique (shop, order, month)
  // index is the second line of defence.
  return usageDb.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Shop" WHERE "id" = ${input.shopId} FOR UPDATE`;
      const used = await tx.orderUsage.count({
        where: { shopId: input.shopId, monthKey },
      });
      const existing = requested.length
        ? await tx.orderUsage.findMany({
            where: {
              shopId: input.shopId,
              monthKey,
              orderId: { in: requested },
            },
            select: { orderId: true },
          })
        : [];
      const alreadyCountedOrderIds = existing.map((row) => row.orderId);
      const fresh = newUsageOrderIds(alreadyCountedOrderIds, requested);
      const decision = usageLimitDecision(input.limit, used, fresh.length);
      if (!decision.allowed) {
        return {
          allowed: false,
          used,
          limit: input.limit,
          newOrderIds: [],
          newUsageIds: [],
          alreadyCountedOrderIds,
        };
      }
      const rows = fresh.map((orderId) => ({
        id: randomUUID(),
        shopId: input.shopId,
        orderId,
        monthKey,
        source: input.source,
      }));
      if (rows.length) {
        await tx.orderUsage.createMany({
          data: rows,
          skipDuplicates: true,
        });
      }
      return {
        allowed: true,
        used,
        limit: input.limit,
        newOrderIds: fresh,
        newUsageIds: rows.map((row) => row.id),
        alreadyCountedOrderIds,
      };
    },
    // A 500-order batch under lock is still fast; the timeout only
    // guards a pathological queue of concurrent batches.
    { timeout: 30_000, maxWait: 30_000 },
  );
}

/**
 * Undo a reservation whose batch then failed to prepare (e.g. the
 * PrintJob insert failed). Only rows this reservation created are
 * removed; orders counted by an earlier batch stay counted.
 */
export async function releaseOrderUsage(
  shopId: string,
  usageIds: string[],
): Promise<void> {
  if (!usageIds.length) return;
  await usageDb.orderUsage.deleteMany({
    where: { shopId, id: { in: usageIds } },
  });
}
