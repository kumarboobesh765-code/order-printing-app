import db from "../db.server";
import { DEFAULT_TEMPLATE_SETTINGS, type TemplateSettings } from "./types";

export async function ensureShop(shopDomain: string) {
  return db.shop.upsert({
    where: { shopDomain },
    update: { uninstalledAt: null },
    create: { shopDomain },
  });
}

export function parseTemplateSettings(json: string | null): TemplateSettings {
  if (!json) return { ...DEFAULT_TEMPLATE_SETTINGS };
  try {
    return { ...DEFAULT_TEMPLATE_SETTINGS, ...JSON.parse(json) };
  } catch {
    return { ...DEFAULT_TEMPLATE_SETTINGS };
  }
}

export function templateSettingsFromForm(form: FormData): TemplateSettings {
  const str = (key: string) => String(form.get(key) ?? "").trim();
  const bool = (key: string) => form.get(key) === "on" || form.get(key) === "true";
  return {
    logoUrl: str("logoUrl"),
    storeName: str("storeName"),
    storeAddress: str("storeAddress"),
    taxNumber: str("taxNumber"),
    accentColour: /^#[0-9a-fA-F]{3,8}$/.test(str("accentColour"))
      ? str("accentColour")
      : DEFAULT_TEMPLATE_SETTINGS.accentColour,
    showPrices: bool("showPrices"),
    showSku: bool("showSku"),
    showBarcode: bool("showBarcode"),
    showCodAmount: bool("showCodAmount"),
    showNotes: bool("showNotes"),
    footerText: str("footerText"),
  };
}

/** Printed-order usage this calendar month (for Phase 2 plan gating).
 *  Reprints do not count against usage. */
export async function getMonthlyUsage(shopId: string): Promise<number> {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const agg = await db.printJob.aggregate({
    where: { shopId, isReprint: false, createdAt: { gte: start } },
    _sum: { orderCount: true },
  });
  return agg._sum.orderCount ?? 0;
}
