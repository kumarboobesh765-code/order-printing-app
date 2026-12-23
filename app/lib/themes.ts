// Built-in design themes — the free template gallery.
//
// Five ready-made designs, each styled separately for every document
// type (invoice, packing slip, pick list, credit note, receipt,
// proforma, delivery note) through the
// shared document classes in documents.ts. Applying a theme only sets
// `designTheme` + the theme's accent colour in TemplateSettings:
// store details, toggles, numbering, bank details and custom
// HTML/Liquid templates are untouched, and an enabled custom template
// still overrides the theme for that document.
//
// Pure data + string builders (no server imports) so the gallery,
// previews and print CSS all share one source and smoke tests can
// render every theme × document combination.

import type { DesignThemeId, PaperSize, TemplateSettings } from "./types.ts";

export interface TemplateTheme {
  id: DesignThemeId;
  name: string;
  /** One-line merchant-facing description for the gallery card. */
  tagline: string;
  /** "Best for …" hint so a store can choose in seconds. */
  bestFor: string;
  /** Accent applied with the theme (merchant can recolour after). */
  accentColour: string;
  /** Paper this design shines on; gallery suggests, never forces. */
  recommendedPaper: PaperSize;
  /** All gallery themes are free on every plan. */
  free: true;
}

export const TEMPLATE_THEMES: TemplateTheme[] = [
  {
    id: "classic",
    name: "Classic",
    tagline: "Clean ruled header, clear tables — the safe all-rounder.",
    bestFor: "Best for most stores, A4 / Letter invoices",
    accentColour: "#111827",
    recommendedPaper: "a4",
    free: true,
  },
  {
    id: "modern",
    name: "Modern Minimal",
    tagline: "Soft cards, rounded corners, lots of breathing room.",
    bestFor: "Best for D2C brands that want a premium feel",
    accentColour: "#2563eb",
    recommendedPaper: "a4",
    free: true,
  },
  {
    id: "bold",
    name: "Bold Header",
    tagline: "Big dark header block warehouse staff can spot fast.",
    bestFor: "Best for busy packing benches, COD-heavy stores",
    accentColour: "#b91c1c",
    recommendedPaper: "a5",
    free: true,
  },
  {
    id: "compact_thermal",
    name: "Compact Thermal",
    tagline: "Tight monospace layout with dashed tear-off separators.",
    bestFor: "Best for 4×6 labels and 80mm / 58mm receipt printers",
    accentColour: "#111111",
    recommendedPaper: "thermal_4x6",
    free: true,
  },
  {
    id: "elegant",
    name: "Elegant Serif",
    tagline: "Centred serif masthead with fine gold rules.",
    bestFor: "Best for boutique, jewellery, gifting and B2B invoices",
    accentColour: "#7c5c2e",
    recommendedPaper: "a4",
    free: true,
  },
];

export function themeById(id: string): TemplateTheme {
  return TEMPLATE_THEMES.find((t) => t.id === id) ?? TEMPLATE_THEMES[0];
}

/**
 * Gallery "Apply" logic: switch design + accent, preserve everything
 * else (store details, toggles, numbering, bank details, custom
 * Liquid templates). Pure so it is smoke-testable and the Templates
 * page can preview instantly before the save round-trips.
 */
export function applyTemplateTheme(
  settings: TemplateSettings,
  themeId: DesignThemeId,
): TemplateSettings {
  const theme = themeById(themeId);
  return {
    ...settings,
    designTheme: theme.id,
    accentColour: theme.accentColour,
  };
}

/**
 * Theme CSS layered over the base print CSS in documents.ts. Scoped to
 * `.doc.theme-<id>:not(.doc-custom)` so merchant custom HTML/Liquid
 * templates keep full control of their own styling. `accent` is the
 * merchant's (validated) accent colour, so recolouring after applying
 * a theme still works.
 */
export function themeCss(themeId: DesignThemeId, accent: string): string {
  const d = `.doc.theme-${themeId}:not(.doc-custom)`;
  switch (themeId) {
    case "modern":
      return `
    ${d} { font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2430; }
    ${d} .doc-header { border-bottom: 0; background: #f4f7fe; border-radius: 14px; padding: 16px 18px; }
    ${d} .doc-title h1 { letter-spacing: 0.01em; text-transform: none; font-weight: 750; }
    ${d} .doc-subtitle { background: #fff; border-color: #dbe4f5; }
    ${d} .cod { border-radius: 14px; border-left: 0; background: ${accent}; }
    ${d} .prepaid { border-radius: 999px; }
    ${d} .address { border: 0; background: #f7f8fa; border-radius: 12px; padding: 12px 14px; }
    ${d} table.items thead th { background: transparent; border-bottom: 1px solid #dbe4f5; color: ${accent}; }
    ${d} table.items tbody td { border-bottom: 1px solid #eef1f6; }
    ${d} table.items tbody tr:nth-child(even) td { background: transparent; }
    ${d} table.totals tr.grand td { background: #f4f7fe; border-top: 0; border-radius: 8px; }
    ${d} .note { border: 0; border-radius: 12px; background: #fff8e6; }
    ${d} .bank-details { border: 0; border-radius: 12px; background: #f7f8fa; }
    ${d} .refund-banner { border: 0; border-radius: 999px; }
    ${d} .doc-footer { border-top: 1px solid #eef1f6; }`;
    case "bold":
      return `
    ${d} { font-family: "Archivo", "Helvetica Neue", Arial, Helvetica, sans-serif; }
    ${d} .doc-header { background: #111827; color: #fff; border-bottom: 6px solid ${accent}; border-radius: 4px; padding: 16px 18px; }
    ${d} .doc-header .muted { color: #c9ced8; }
    ${d} .doc-header .tax-number { color: #fff; }
    ${d} .store { text-transform: uppercase; letter-spacing: 0.03em; font-size: 1.5em; }
    ${d} .doc-title h1 { color: #fff; font-size: 1.9em; letter-spacing: 0.08em; }
    ${d} .order-name { font-size: 1.45em; }
    ${d} .doc-subtitle { background: ${accent}; border-color: ${accent}; color: #fff; border-radius: 3px; text-transform: uppercase; }
    ${d} .cod { border-radius: 3px; border-left: 0; background: ${accent}; padding: 16px; }
    ${d} .cod-amount { font-size: 2.3em; }
    ${d} .address { border: 2px solid #111827; border-radius: 3px; background: #fff; }
    ${d} .address-label { color: ${accent}; }
    ${d} table.items thead th { background: #111827; color: #fff; border-bottom: 0; }
    ${d} table.items tbody td { border-bottom: 2px solid #e6e8ed; }
    ${d} .qty { font-size: 1.25em; }
    ${d} table.totals tr.grand td { background: #111827; color: #fff; border-top: 0; }
    ${d} table.totals tr.grand td.num { color: #fff; }
    ${d} .note { border: 2px solid ${accent}; border-radius: 3px; background: #fff5f5; }
    ${d} .bank-details { border: 2px solid #111827; border-radius: 3px; }
    ${d} .refund-banner { border: 2px solid ${accent}; border-radius: 3px; text-transform: uppercase; }
    ${d} .doc-footer { border-top: 3px solid #111827; }`;
    case "compact_thermal":
      return `
    ${d} { font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; line-height: 1.35; }
    ${d} .doc-header { border-bottom: 2px dashed ${accent}; padding-bottom: 8px; margin-bottom: 8px; gap: 12px; }
    ${d} .store { font-size: 1.15em; text-transform: uppercase; }
    ${d} .doc-title h1 { color: ${accent}; font-size: 1.25em; letter-spacing: 0.12em; }
    ${d} .logo { max-height: 34px; max-width: 130px; }
    ${d} .cod { background: #fff; color: ${accent}; border: 2px solid ${accent}; border-radius: 0; padding: 8px; margin: 8px 0; }
    ${d} .cod-amount { font-size: 1.7em; }
    ${d} .prepaid { background: #fff; color: ${accent}; border: 1px dashed ${accent}; border-radius: 0; padding: 5px 8px; margin: 8px 0; }
    ${d} .addresses { gap: 8px; margin-bottom: 8px; }
    ${d} .address { border: 0; border-top: 1px dashed #999; border-radius: 0; background: transparent; padding: 6px 0 0; }
    ${d} .address-label { color: ${accent}; }
    ${d} table.items thead th { background: transparent; border-bottom: 2px dashed ${accent}; padding: 4px 4px; color: ${accent}; }
    ${d} table.items tbody td { border-bottom: 1px dotted #bbb; padding: 4px; }
    ${d} table.items tbody tr:nth-child(even) td { background: transparent; }
    ${d} table.totals td { padding: 3px 4px; }
    ${d} table.totals tr.grand td { background: transparent; border-top: 2px dashed ${accent}; color: ${accent}; }
    ${d} table.totals tr.grand td.num { color: ${accent}; }
    ${d} .note { border: 1px dashed ${accent}; border-radius: 0; background: transparent; padding: 7px 9px; margin: 8px 0; }
    ${d} .bank-details { border: 1px dashed ${accent}; border-radius: 0; background: transparent; padding: 7px 9px; margin: 8px 0; }
    ${d} .refund-banner { background: #fff; color: ${accent}; border: 2px solid ${accent}; border-radius: 0; padding: 7px 9px; margin: 8px 0; }
    ${d} .doc-footer { border-top: 2px dashed ${accent}; margin-top: 10px; padding-top: 8px; }
    ${d} .barcode { max-width: 52mm; height: auto; }
    ${d} .qr { width: 52px; height: 52px; }`;
    case "elegant":
      return `
    ${d} { font-family: Georgia, "Times New Roman", "Nimbus Roman", serif; color: #2b2620; }
    ${d} .doc-header { flex-direction: column; align-items: center; text-align: center; gap: 6px; border-bottom: 4px double ${accent}; padding-bottom: 14px; }
    ${d} .store-block { text-align: center; }
    ${d} .logo { margin: 0 auto 6px; }
    ${d} .store { font-size: 1.7em; font-weight: 600; letter-spacing: 0.06em; }
    ${d} .doc-title { text-align: center; }
    ${d} .doc-title h1 { color: ${accent}; font-weight: 600; letter-spacing: 0.28em; font-size: 1.3em; }
    ${d} .order-name { font-weight: 600; }
    ${d} .doc-subtitle { border-color: ${accent}; color: ${accent}; background: transparent; }
    ${d} .cod { background: transparent; color: #2b2620; border: 1px solid ${accent}; border-left: 1px solid ${accent}; border-radius: 2px; }
    ${d} .cod-label { letter-spacing: 0.2em; color: ${accent}; }
    ${d} .prepaid { background: transparent; border: 1px solid #cfe0cf; color: #3d5c3d; border-radius: 2px; }
    ${d} .address { border: 0; background: transparent; padding: 4px 0; }
    ${d} .address-label { color: ${accent}; letter-spacing: 0.22em; }
    ${d} table.items thead th { background: transparent; border-bottom: 1px solid ${accent}; color: ${accent}; letter-spacing: 0.14em; }
    ${d} table.items tbody td { border-bottom: 1px solid #ece5d8; }
    ${d} table.items tbody tr:nth-child(even) td { background: transparent; }
    ${d} .item-title { font-weight: 600; }
    ${d} table.totals tr.grand td { background: transparent; border-top: 4px double ${accent}; }
    ${d} table.totals tr.grand td.num { color: ${accent}; }
    ${d} .note { border: 1px solid #e3d9c6; border-left: 1px solid ${accent}; border-radius: 2px; background: #fdfaf3; }
    ${d} .bank-details { border: 1px solid #e3d9c6; border-radius: 2px; background: #fdfaf3; }
    ${d} .bank-label { color: ${accent}; letter-spacing: 0.22em; }
    ${d} .refund-banner { background: #fdfaf3; border: 1px solid ${accent}; color: ${accent}; border-radius: 2px; }
    ${d} .doc-footer { border-top: 4px double ${accent}; }
    ${d} .footer-text { font-style: italic; font-weight: 500; }`;
    case "classic":
    default:
      // Classic is the original built-in design (base CSS in
      // documents.ts) — only pin the accent-driven rules explicitly so
      // the theme is self-describing in tests/previews.
      return `
    ${d} .doc-header { border-bottom: 3px solid ${accent}; }
    ${d} .doc-title h1 { color: ${accent}; }
    ${d} table.items thead th { border-bottom: 2px solid ${accent}; }
    ${d} table.totals tr.grand td { border-top: 2px solid ${accent}; }`;
  }
}
