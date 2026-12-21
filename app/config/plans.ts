// Plan config (Plan v2 pricing). Billing/plan gating is Phase 2 — these
// constants + PrintJob usage counting exist now so gating can plug in later.
// Free tier is a HARD STOP at the limit: never auto-charge (competitor
// complaint theme — surprise charges after free limits).
export interface Plan {
  handle: "free" | "starter" | "growth";
  name: string;
  priceUsd: number;
  monthlyOrderLimit: number | null; // printed orders/month; null = unlimited
  maxBatchSize: number;
  autoPrint: boolean; // Phase 2
  multiLocation: boolean;
}

export const PLANS: Plan[] = [
  { handle: "free", name: "Free", priceUsd: 0, monthlyOrderLimit: 50, maxBatchSize: 500, autoPrint: false, multiLocation: false },
  { handle: "starter", name: "Starter", priceUsd: 12.99, monthlyOrderLimit: 1000, maxBatchSize: 500, autoPrint: false, multiLocation: false },
  { handle: "growth", name: "Growth", priceUsd: 24.99, monthlyOrderLimit: null, maxBatchSize: 500, autoPrint: true, multiLocation: true },
];

export const MAX_BATCH_SIZE = 500;

export function planByHandle(handle: string | null | undefined): Plan {
  return PLANS.find((p) => p.handle === handle) ?? PLANS[0];
}
