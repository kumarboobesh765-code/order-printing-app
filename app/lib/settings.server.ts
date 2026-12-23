import db from "../db.server";
import { applyTemplateTheme } from "./themes";
import {
  DEFAULT_CUSTOM_TEMPLATES,
  isDesignThemeId,
  DEFAULT_TEMPLATE_SETTINGS,
  type CustomTemplates,
  type DocumentType,
  type TemplateSettings,
} from "./types";
import { sanitizeCustomHtml } from "./custom-template";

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
    const parsed = JSON.parse(json);
    const custom = (parsed.customTemplates ?? {}) as Partial<CustomTemplates>;
    const customTemplates = { ...DEFAULT_CUSTOM_TEMPLATES };
    for (const doc of Object.keys(customTemplates) as DocumentType[]) {
      const entry = custom[doc];
      if (entry && typeof entry === "object") {
        customTemplates[doc] = {
          enabled: entry.enabled === true,
          html: typeof entry.html === "string" ? entry.html : "",
        };
      }
    }
    return {
      ...DEFAULT_TEMPLATE_SETTINGS,
      ...parsed,
      designTheme:
        typeof parsed.designTheme === "string" &&
        isDesignThemeId(parsed.designTheme)
          ? parsed.designTheme
          : DEFAULT_TEMPLATE_SETTINGS.designTheme,
      invoiceNumberStart:
        Number.isFinite(Number(parsed.invoiceNumberStart)) &&
        Number(parsed.invoiceNumberStart) >= 1
          ? Math.floor(Number(parsed.invoiceNumberStart))
          : DEFAULT_TEMPLATE_SETTINGS.invoiceNumberStart,
      customTemplates,
    };
  } catch {
    return { ...DEFAULT_TEMPLATE_SETTINGS };
  }
}

export function templateSettingsFromForm(
  form: FormData,
  existing?: TemplateSettings,
): TemplateSettings {
  const str = (key: string) => String(form.get(key) ?? "").trim();
  const bool = (key: string) => form.get(key) === "on" || form.get(key) === "true";
  const designThemeRaw = str("designTheme");
  return {
    // Gallery theme travels in a hidden field; absent/invalid keeps
    // the saved theme so older forms never reset the design.
    designTheme: isDesignThemeId(designThemeRaw)
      ? designThemeRaw
      : (existing?.designTheme ?? DEFAULT_TEMPLATE_SETTINGS.designTheme),
    // No-code form doesn't carry custom HTML — preserve what's saved
    // (advanced editor saves via its own intent) so saving settings
    // never wipes merchant templates.
    customTemplates:
      existing?.customTemplates ?? DEFAULT_TEMPLATE_SETTINGS.customTemplates,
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
    invoiceNumberPrefix: str("invoiceNumberPrefix").slice(0, 20),
    invoiceNumberStart: Math.min(
      999999999,
      Math.max(1, Number.parseInt(str("invoiceNumberStart"), 10) || 1),
    ),
    bankDetails: String(form.get("bankDetails") ?? "")
      .trim()
      .slice(0, 1000),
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

/** Merge one custom template (advanced editor) into existing settings.
 *  HTML is sanitized on save as well as on render. */
export function withCustomTemplate(
  existing: TemplateSettings,
  documentType: DocumentType,
  html: string,
  enabled: boolean,
): TemplateSettings {
  return {
    ...existing,
    customTemplates: {
      ...existing.customTemplates,
      [documentType]: { enabled, html: sanitizeCustomHtml(html) },
    },
  };
}

/** Gallery one-click apply: theme + accent only, everything else
 *  (store details, toggles, custom Liquid) preserved. */
export function withDesignTheme(
  existing: TemplateSettings,
  themeId: string,
): TemplateSettings {
  return isDesignThemeId(themeId)
    ? applyTemplateTheme(existing, themeId)
    : existing;
}
