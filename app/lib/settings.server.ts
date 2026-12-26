import db from "../db.server";
import {
  customTemplateId,
  ensureTemplatesShown,
  withAppliedDesignTheme,
} from "./printable-templates";
import {
  DEFAULT_CUSTOM_TEMPLATES,
  isDesignThemeId,
  DEFAULT_TEMPLATE_SETTINGS,
  type CustomTemplates,
  type DocumentType,
  type TemplateSettings,
} from "./types";
import { sanitizeCustomHtml } from "./custom-template";
import {
  isSettingsVersionCurrent,
  settingsVersion,
} from "./concurrency";
import { normalizeGstSettings } from "./gst.ts";
import { isDocumentLanguage, normalizeLabelOverrides } from "./i18n.ts";
import { getMonthlyUsage } from "./usage.server";
import {
  addLibraryTemplate,
  applyLibraryTemplate,
  deactivateCustomTemplate,
  deleteLibraryTemplate,
  duplicateLibraryTemplate,
  normalizeTemplateLibrary,
  updateLibraryTemplate,
} from "./template-library";

export { getMonthlyUsage };
export {
  addLibraryTemplate,
  applyLibraryTemplate,
  deactivateCustomTemplate,
  deleteLibraryTemplate,
  duplicateLibraryTemplate,
  updateLibraryTemplate,
};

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
          // Clean on load too: templates stored before the
          // allowlist sanitizer (or written by another path) are
          // never handed to a renderer unsanitized.
          html: typeof entry.html === "string" ? sanitizeCustomHtml(entry.html) : "",
        };
      }
    }
    // Template show/hide (Settings → "Templates shown when printing"):
    // keep only boolean entries keyed by printable-template id;
    // absent = existing shop, only current design / applied custom
    // per document shown.
    const templateVisibility: Record<string, boolean> = {};
    if (parsed.templateVisibility && typeof parsed.templateVisibility === "object") {
      for (const [id, value] of Object.entries(parsed.templateVisibility)) {
        if (typeof value === "boolean" && id.length <= 200) {
          templateVisibility[id] = value;
        }
      }
    }
    // "Selected by default" ids: an explicit list (even empty) is the
    // merchant's choice; absent derives from shop default documents.
    const defaultSelectedTemplateIds = Array.isArray(
      parsed.defaultSelectedTemplateIds,
    )
      ? [
          ...new Set(
            parsed.defaultSelectedTemplateIds.filter(
              (id: unknown): id is string =>
                typeof id === "string" && id.length <= 200,
            ),
          ),
        ].slice(0, 100)
      : undefined;
    const base: TemplateSettings = {
      ...DEFAULT_TEMPLATE_SETTINGS,
      ...parsed,
      customTemplates,
      templateLibrary: [],
      activeTemplateIds: {},
      templateVisibility:
        Object.keys(templateVisibility).length > 0
          ? templateVisibility
          : undefined,
      defaultSelectedTemplateIds,
      designTheme:
        typeof parsed.designTheme === "string" &&
        isDesignThemeId(parsed.designTheme)
          ? parsed.designTheme
          : DEFAULT_TEMPLATE_SETTINGS.designTheme,
      pickListSort:
        parsed.pickListSort === "name" || parsed.pickListSort === "location"
          ? parsed.pickListSort
          : "sku",
      invoiceNumberStart:
        Number.isFinite(Number(parsed.invoiceNumberStart)) &&
        Number(parsed.invoiceNumberStart) >= 1
          ? Math.floor(Number(parsed.invoiceNumberStart))
          : DEFAULT_TEMPLATE_SETTINGS.invoiceNumberStart,
      languageMode: parsed.languageMode === "customer" ? "customer" : "fixed",
      documentLanguage: typeof parsed.documentLanguage === "string" && isDocumentLanguage(parsed.documentLanguage) ? parsed.documentLanguage : "en",
      labelOverrides: normalizeLabelOverrides(parsed.labelOverrides),
      showProductBarcodes: parsed.showProductBarcodes === true,
      qrMode: ["order","tracking","custom","none"].includes(parsed.qrMode) ? parsed.qrMode : "order",
      qrCustomText: typeof parsed.qrCustomText === "string" ? parsed.qrCustomText.slice(0,500) : "",
      qrSizeMm: Math.min(60, Math.max(8, Number(parsed.qrSizeMm) || 20)),
      qrPosition: parsed.qrPosition === "header" ? "header" : "footer",
      barcodeHeightMm: Math.min(30, Math.max(5, Number(parsed.barcodeHeightMm) || 12)),
      gst: normalizeGstSettings(parsed.gst, {
        taxNumber: typeof parsed.taxNumber === "string" ? parsed.taxNumber : "",
        storeName: typeof parsed.storeName === "string" ? parsed.storeName : "",
        storeAddress:
          typeof parsed.storeAddress === "string" ? parsed.storeAddress : "",
      }),
    };
    // Library + active ids validated/repaired; a pre-library enabled
    // custom template is adopted as a named entry (nothing lost).
    return {
      ...base,
      ...normalizeTemplateLibrary(
        parsed.templateLibrary,
        parsed.activeTemplateIds,
        base,
      ),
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
    // Same for the named library + which template is applied.
    templateLibrary:
      existing?.templateLibrary ?? DEFAULT_TEMPLATE_SETTINGS.templateLibrary,
    activeTemplateIds:
      existing?.activeTemplateIds ??
      DEFAULT_TEMPLATE_SETTINGS.activeTemplateIds,
    // Same for template show/hide + selected-by-default — saving
    // store details in Templates must not overwrite the choices made
    // in Settings (and vice versa: the Settings template form only
    // replaces these two fields on the latest saved settings).
    templateVisibility: existing?.templateVisibility,
    defaultSelectedTemplateIds: existing?.defaultSelectedTemplateIds,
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
    pickListSort:
      str("pickListSort") === "name" || str("pickListSort") === "location"
        ? (str("pickListSort") as "name" | "location")
        : str("pickListSort") === "sku"
          ? "sku"
          : (existing?.pickListSort ?? DEFAULT_TEMPLATE_SETTINGS.pickListSort),
    // GST settings are saved from Settings → GST; the Templates form
    // must never wipe them.
    gst: existing?.gst ?? DEFAULT_TEMPLATE_SETTINGS.gst,
    languageMode: existing?.languageMode ?? "fixed",
    documentLanguage: existing?.documentLanguage ?? "en",
    labelOverrides: existing?.labelOverrides ?? {},
    showProductBarcodes: existing?.showProductBarcodes ?? false,
    qrMode: existing?.qrMode ?? "order",
    qrCustomText: existing?.qrCustomText ?? "",
    qrSizeMm: existing?.qrSizeMm ?? 20,
    qrPosition: existing?.qrPosition ?? "footer",
    barcodeHeightMm: existing?.barcodeHeightMm ?? 12,
  };
}


/** Merge one custom template (advanced editor) into existing settings.
 *  HTML is sanitized on save as well as on render. */
export function withCustomTemplate(
  existing: TemplateSettings,
  documentType: DocumentType,
  html: string,
  enabled: boolean,
): TemplateSettings {
  const clean = sanitizeCustomHtml(html);
  const activeId = existing.activeTemplateIds[documentType];
  // Keep the library copy in sync when the applied template is edited
  // through this path; disabling clears the applied marker.
  const templateLibrary = activeId
    ? existing.templateLibrary.map((t) =>
        t.id === activeId
          ? { ...t, html: clean, updatedAt: new Date().toISOString() }
          : t,
      )
    : existing.templateLibrary;
  const activeTemplateIds = { ...existing.activeTemplateIds };
  if (!enabled) delete activeTemplateIds[documentType];
  const next: TemplateSettings = {
    ...existing,
    templateLibrary,
    activeTemplateIds,
    customTemplates: {
      ...existing.customTemplates,
      [documentType]: { enabled, html: clean },
    },
  };
  return enabled && activeId
    ? ensureTemplatesShown(next, [customTemplateId(activeId)])
    : next;
}

/** Gallery one-click apply: theme + accent, everything else (store
 *  details, toggles, custom Liquid) preserved; the new design shows
 *  when printing and takes over default-selected for documents
 *  without an applied custom template. */
export function withDesignTheme(
  existing: TemplateSettings,
  themeId: string,
): TemplateSettings {
  return isDesignThemeId(themeId)
    ? withAppliedDesignTheme(existing, themeId)
    : existing;
}


/**
 * Optimistic-concurrency save of the template-settings blob.
 * `expectedVersion` is the token the page loaded; if the stored
 * JSON changed since (another tab/staff member saved), nothing is
 * written and the caller shows SETTINGS_CONFLICT_MESSAGE. The
 * conditional updateMany on the exact stored JSON closes the race
 * between this request's read and write too.
 */
export async function saveTemplateSettings(
  shop: { id: string; templateSettingsJson: string | null },
  settings: TemplateSettings,
  expectedVersion: string | null | undefined,
): Promise<{ ok: boolean; version: string }> {
  const currentVersion = settingsVersion(shop.templateSettingsJson);
  if (!isSettingsVersionCurrent(expectedVersion, shop.templateSettingsJson)) {
    return { ok: false, version: currentVersion };
  }
  const nextJson = JSON.stringify(settings);
  const updated = await db.shop.updateMany({
    where: { id: shop.id, templateSettingsJson: shop.templateSettingsJson },
    data: { templateSettingsJson: nextJson },
  });
  if (updated.count === 0) {
    const fresh = await db.shop.findUnique({
      where: { id: shop.id },
      select: { templateSettingsJson: true },
    });
    return { ok: false, version: settingsVersion(fresh?.templateSettingsJson) };
  }
  return { ok: true, version: settingsVersion(nextJson) };
}
