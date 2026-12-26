// Printable-template registry (Task 1: multi-template print/export;
// Task 2: "Templates shown when printing" + "Selected by default").
//
// One shared list of every template a shop can print with:
//   - built-in designs: every TEMPLATE_THEMES design for every document
//     type, with stable ids `builtin:<documentType>:<themeId>`
//     (e.g. `builtin:invoice:classic`);
//   - custom templates: every entry in settings.templateLibrary, with
//     ids `custom:<libraryId>`.
//
// `enabled` = shown when printing (Settings → "Templates shown when
// printing", stored as settings.templateVisibility in
// templateSettingsJson — no migration):
//   - no visibility config (an existing shop that has not configured
//     it yet): only the current design / applied custom template per
//     document type is shown, exactly what printed before Task 2;
//   - visibility present: an explicit false hides the template, an
//     explicit true shows it, and a missing entry stays shown (so a
//     template created after configuring auto-shows; create/duplicate
//     also write an explicit true and can be turned off in Settings).
// "Selected by default" ids live in
// settings.defaultSelectedTemplateIds; absent derives from the shop's
// default documents. Server-side validation rejects unknown / deleted
// / hidden / other-shop ids — the browser only ever sends ids, never
// HTML. Auto-print documents are chosen separately (Settings →
// Auto-print) and are not changed by show/default choices.

import { TEMPLATE_THEMES, applyTemplateTheme, themeById } from "./themes.ts";
import {
  DOCUMENT_TYPES,
  isDesignThemeId,
  isDocumentType,
  type DesignThemeId,
  type DocumentType,
  type TemplateSettings,
} from "./types.ts";

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  invoice: "Invoice",
  packing_slip: "Packing slip",
  pick_list: "Pick list",
  credit_note: "Credit note",
  receipt: "Receipt",
  proforma: "Proforma invoice",
  delivery_note: "Delivery note",
};

/** Group order in Settings and the print dialog. */
export const TEMPLATE_GROUP_ORDER: DocumentType[] = [
  "packing_slip",
  "invoice",
  "receipt",
  "proforma",
  "delivery_note",
  "pick_list",
  "credit_note",
];

export interface PrintableTemplate {
  id: string;
  name: string;
  documentType: DocumentType;
  kind: "builtin" | "custom";
  enabled: boolean;
  /** Custom templates only: "visual" templates are a Pro feature for
   *  new documents (downgraded shops keep them readable). */
  editorKind?: "code" | "visual";
}

/** A printable template plus what the renderer needs. Never sent to or
 *  accepted from the browser (customHtml stays server-side). */
export interface ResolvedPrintableTemplate extends PrintableTemplate {
  themeId?: DesignThemeId;
  customHtml?: string;
}

export function builtinTemplateId(
  documentType: DocumentType,
  themeId: DesignThemeId,
): string {
  return `builtin:${documentType}:${themeId}`;
}

export function customTemplateId(libraryId: string): string {
  return `custom:${libraryId}`;
}

/**
 * The template a document type prints with today, ignoring show/hide:
 * the applied custom template when one is enabled, else the built-in
 * design in the shop's current theme. This is the one template per
 * document an existing (unconfigured) shop shows when printing.
 */
export function currentTemplateIdForDocument(
  settings: TemplateSettings,
  documentType: DocumentType,
): string {
  const activeId = settings.activeTemplateIds?.[documentType];
  const activeCustom = settings.customTemplates?.[documentType];
  if (
    activeId &&
    activeCustom?.enabled &&
    (settings.templateLibrary ?? []).some(
      (t) => t.id === activeId && t.documentType === documentType,
    )
  ) {
    return customTemplateId(activeId);
  }
  // Pre-library legacy shape: enabled custom HTML adopted as a library
  // entry with the same HTML (parseTemplateSettings normally adopts it
  // as active; this keeps pure callers correct too).
  if (activeCustom?.enabled && activeCustom.html.trim()) {
    const match = (settings.templateLibrary ?? []).find(
      (t) => t.documentType === documentType && t.html === activeCustom.html,
    );
    if (match) return customTemplateId(match.id);
  }
  const currentTheme = isDesignThemeId(settings.designTheme ?? "")
    ? settings.designTheme
    : themeById(settings.designTheme ?? "classic").id;
  return builtinTemplateId(documentType, currentTheme);
}

/** Shown-by-default ids for an unconfigured shop: the current design /
 *  applied custom template for every document type. */
export function initialShownTemplateIds(
  settings: TemplateSettings,
): string[] {
  return TEMPLATE_GROUP_ORDER.map((doc) =>
    currentTemplateIdForDocument(settings, doc),
  );
}

function isEnabled(
  settings: TemplateSettings,
  id: string,
  initialShown: Set<string>,
): boolean {
  const visibility = settings.templateVisibility;
  if (!visibility) return initialShown.has(id);
  if (Object.prototype.hasOwnProperty.call(visibility, id)) {
    return visibility[id] === true;
  }
  // A shop that configured visibility before a document type existed
  // has no built-in entries for it: show only its current design (the
  // initial shown set), not all five designs at once. Once Settings
  // saves, every template gets an explicit entry. Custom templates
  // created later still auto-show (missing custom entry = shown).
  if (id.startsWith("builtin:")) {
    const documentType = id.split(":")[1];
    const configured = Object.keys(visibility).some((key) =>
      key.startsWith(`builtin:${documentType}:`),
    );
    if (!configured) return initialShown.has(id);
  }
  return true;
}

/**
 * Every template this shop can print with, grouped by document type
 * (TEMPLATE_GROUP_ORDER): built-in designs in gallery order,
 * then that document's custom library templates in saved order (so a
 * rename in Templates propagates everywhere by id). Hidden templates
 * are included with enabled=false so Settings can list them;
 * validation rejects printing them and the print dialog omits them.
 */
export function listPrintableTemplates(
  settings: TemplateSettings,
): PrintableTemplate[] {
  const initialShown = new Set(initialShownTemplateIds(settings));
  const templates: PrintableTemplate[] = [];
  for (const documentType of TEMPLATE_GROUP_ORDER) {
    for (const theme of TEMPLATE_THEMES) {
      const id = builtinTemplateId(documentType, theme.id);
      templates.push({
        id,
        name: `${DOCUMENT_LABELS[documentType]} — ${theme.name}`,
        documentType,
        kind: "builtin",
        enabled: isEnabled(settings, id, initialShown),
      });
    }
    for (const entry of settings.templateLibrary ?? []) {
      if (entry.documentType !== documentType) continue;
      const id = customTemplateId(entry.id);
      templates.push({
        id,
        name: entry.name,
        documentType: entry.documentType,
        kind: "custom",
        enabled: isEnabled(settings, id, initialShown),
        editorKind: entry.editorKind === "visual" ? "visual" : "code",
      });
    }
  }
  return templates;
}

/** Templates the print dialog offers: shown (enabled) ones only, in
 *  group order. A deleted custom template is absent here and in
 *  Settings because both derive from the library by id. */
export function shownPrintableTemplates(
  settings: TemplateSettings,
): PrintableTemplate[] {
  return listPrintableTemplates(settings).filter((t) => t.enabled);
}

function resolveOne(
  settings: TemplateSettings,
  template: PrintableTemplate,
): ResolvedPrintableTemplate {
  if (template.kind === "builtin") {
    const themeId = template.id.split(":")[2] as DesignThemeId;
    return { ...template, themeId };
  }
  const libraryId = template.id.slice("custom:".length);
  const entry = (settings.templateLibrary ?? []).find(
    (t) => t.id === libraryId,
  );
  return { ...template, customHtml: entry?.html ?? "" };
}

export interface InvalidTemplateSelection {
  id: string;
  reason: "unknown" | "disabled";
  message: string;
}

export interface TemplateResolution {
  templates: ResolvedPrintableTemplate[];
  invalid: InvalidTemplateSelection[];
}

/**
 * Validate template ids against THIS shop's templates. Unknown ids
 * (deleted custom templates, another shop's custom id, malformed ids)
 * and disabled ids are reported with a clear message; nothing is
 * silently substituted or dropped. Duplicates collapse, order kept.
 */
export function resolvePrintableTemplates(
  settings: TemplateSettings,
  ids: string[],
): TemplateResolution {
  const byId = new Map(
    listPrintableTemplates(settings).map((t) => [t.id, t]),
  );
  const templates: ResolvedPrintableTemplate[] = [];
  const invalid: InvalidTemplateSelection[] = [];
  const seen = new Set<string>();
  for (const rawId of ids) {
    const id = String(rawId ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const template = byId.get(id);
    if (!template) {
      invalid.push({
        id,
        reason: "unknown",
        message:
          `Template "${id}" was not found for this shop — it may have ` +
          `been deleted or belong to another shop. Choose a template ` +
          `from this shop and try again.`,
      });
      continue;
    }
    if (!template.enabled) {
      invalid.push({
        id,
        reason: "disabled",
        message:
          `Template "${template.name}" (${id}) is disabled for this ` +
          `shop. Show it in Settings → Templates shown when printing, ` +
          `or choose another template.`,
      });
      continue;
    }
    templates.push(resolveOne(settings, template));
  }
  return { templates, invalid };
}

/**
 * The shop's current default template for a document type — what the
 * old `documents` input prints, and what a reprint falls back to when
 * its original template was deleted/disabled:
 *   1. the applied custom template (activeTemplateIds), when it still
 *      exists and is enabled;
 *   2. the built-in design in the shop's current theme, when enabled;
 *   3. the first enabled built-in design for the document;
 *   4. the first enabled custom template for the document;
 *   5. null when every template for the document is disabled.
 */
export function defaultTemplateForDocument(
  settings: TemplateSettings,
  documentType: DocumentType,
): ResolvedPrintableTemplate | null {
  const all = listPrintableTemplates(settings).filter(
    (t) => t.documentType === documentType && t.enabled,
  );
  const activeId = settings.activeTemplateIds?.[documentType];
  const activeCustom = settings.customTemplates?.[documentType];
  if (activeId && activeCustom?.enabled) {
    const active = all.find((t) => t.id === customTemplateId(activeId));
    if (active) return resolveOne(settings, active);
  }
  // Pre-library legacy shape: enabled custom HTML whose library entry
  // exists but was never marked active (parseTemplateSettings normally
  // adopts it as active; this keeps pure callers correct too).
  if (activeCustom?.enabled && activeCustom.html.trim()) {
    const match = (settings.templateLibrary ?? []).find(
      (t) => t.documentType === documentType && t.html === activeCustom.html,
    );
    const found = match
      ? all.find((t) => t.id === customTemplateId(match.id))
      : undefined;
    if (found) return resolveOne(settings, found);
  }
  const currentTheme = isDesignThemeId(settings.designTheme ?? "")
    ? settings.designTheme
    : themeById(settings.designTheme ?? "classic").id;
  const current = all.find(
    (t) => t.id === builtinTemplateId(documentType, currentTheme),
  );
  if (current) return resolveOne(settings, current);
  const firstBuiltin = all.find((t) => t.kind === "builtin");
  if (firstBuiltin) return resolveOne(settings, firstBuiltin);
  const firstCustom = all.find((t) => t.kind === "custom");
  return firstCustom ? resolveOne(settings, firstCustom) : null;
}

/**
 * Effective "Selected by default" template ids for the print dialog.
 * Stored ids win (filtered to templates that still exist and are
 * shown, so a deleted/hidden template drops out); when nothing is
 * stored yet (existing shop) they derive from the shop's default
 * documents — each one's current design / applied custom template.
 */
export function defaultSelectedTemplateIds(
  settings: TemplateSettings,
  defaultDocuments: string[],
): string[] {
  const shown = shownPrintableTemplates(settings);
  if (settings.defaultSelectedTemplateIds) {
    const wanted = new Set(settings.defaultSelectedTemplateIds);
    return shown.filter((t) => wanted.has(t.id)).map((t) => t.id);
  }
  const ids: string[] = [];
  for (const doc of defaultDocuments) {
    if (!isDocumentType(doc)) continue;
    const fallback = defaultTemplateForDocument(settings, doc);
    if (fallback && !ids.includes(fallback.id)) ids.push(fallback.id);
  }
  const order = new Map(shown.map((t, i) => [t.id, i]));
  return ids.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

/**
 * Settings save for "Templates shown when printing": replace only the
 * show/default choices, preserving every other setting (store details,
 * library, theme, …) so Settings and Templates saves merge instead of
 * overwriting each other. Unknown ids are dropped; a template can be
 * selected by default only when it is shown. Writes an explicit
 * visibility entry for every current template.
 */
export function withTemplateShowSettings(
  settings: TemplateSettings,
  shownIds: string[],
  defaultSelectedIds: string[],
): TemplateSettings {
  const shown = new Set(shownIds);
  const templateVisibility: Record<string, boolean> = {};
  for (const template of listPrintableTemplates(settings)) {
    templateVisibility[template.id] = shown.has(template.id);
  }
  const wantedDefault = new Set(defaultSelectedIds);
  return {
    ...settings,
    templateVisibility,
    defaultSelectedTemplateIds: listPrintableTemplates(settings)
      .filter((t) => shown.has(t.id) && wantedDefault.has(t.id))
      .map((t) => t.id),
  };
}

/** Make sure ids are shown. With no visibility config the shown set is
 *  derived from the current/applied template, which already covers
 *  apply/deactivate paths, so nothing is written; once configured, an
 *  explicit true is recorded. */
export function ensureTemplatesShown(
  settings: TemplateSettings,
  ids: string[],
): TemplateSettings {
  if (!settings.templateVisibility) return settings;
  const templateVisibility = { ...settings.templateVisibility };
  const initialShown = new Set(initialShownTemplateIds(settings));
  for (const id of ids) {
    // First built-in entry for a document type (e.g. applying a theme
    // after new document types shipped): materialise that type's
    // built-in visibility from the initial shown set first, so the
    // other designs do not suddenly appear in the print dialog.
    if (id.startsWith("builtin:")) {
      const documentType = id.split(":")[1];
      const configured = Object.keys(templateVisibility).some((key) =>
        key.startsWith(`builtin:${documentType}:`),
      );
      if (!configured) {
        for (const theme of TEMPLATE_THEMES) {
          const builtinId = `builtin:${documentType}:${theme.id}`;
          templateVisibility[builtinId] = initialShown.has(builtinId);
        }
      }
    }
    templateVisibility[id] = true;
  }
  return { ...settings, templateVisibility };
}

/**
 * A newly created/duplicated template auto-shows when printing but is
 * not selected by default. `before` is the settings prior to creation:
 * an unconfigured shop's shown set is materialised from it (current
 * design / applied custom per document) so creating one template does
 * not suddenly show every design, and — when the new template is
 * applied immediately — its default-selected set is materialised from
 * `before` too, so the new template does not become a default just by
 * being applied. It can be turned off in Settings like any other.
 */
export function withAutoShownTemplate(
  before: TemplateSettings,
  after: TemplateSettings,
  newTemplateId: string,
  options: { applied: boolean; defaultDocuments?: string[] },
): TemplateSettings {
  let templateVisibility: Record<string, boolean>;
  if (before.templateVisibility) {
    templateVisibility = {
      ...before.templateVisibility,
      [newTemplateId]: true,
    };
  } else {
    const initial = new Set(initialShownTemplateIds(before));
    templateVisibility = {};
    for (const template of listPrintableTemplates(after)) {
      templateVisibility[template.id] =
        template.id === newTemplateId || initial.has(template.id);
    }
  }
  const nextDefaultSelectedIds =
    options.applied && !before.defaultSelectedTemplateIds
      ? defaultSelectedTemplateIds(
          before,
          options.defaultDocuments ?? ["packing_slip", "invoice"],
        )
      : after.defaultSelectedTemplateIds;
  return {
    ...after,
    templateVisibility,
    defaultSelectedTemplateIds: nextDefaultSelectedIds,
  };
}

/** Remove template ids everywhere they are stored (delete cleanup):
 *  show/hide entries and default-selected ids. */
export function withoutTemplateIds(
  settings: TemplateSettings,
  ids: string[],
): TemplateSettings {
  const drop = new Set(ids);
  let next = settings;
  if (next.templateVisibility) {
    const templateVisibility = { ...next.templateVisibility };
    for (const id of drop) delete templateVisibility[id];
    next = { ...next, templateVisibility };
  }
  if (next.defaultSelectedTemplateIds) {
    next = {
      ...next,
      defaultSelectedTemplateIds: next.defaultSelectedTemplateIds.filter(
        (id) => !drop.has(id),
      ),
    };
  }
  return next;
}

/**
 * Point a document type's default-selected choice at a newly applied
 * template (applying in Templates is the merchant saying "print with
 * this"), replacing that document's previous default-selected ids.
 * Only when defaults were explicitly configured and that document had
 * a default-selected template; unconfigured shops derive defaults
 * from the applied template already, and a document with no default
 * stays without one.
 */
export function replaceDefaultSelectedForDocument(
  settings: TemplateSettings,
  documentType: DocumentType,
  templateId: string | null,
  options: { onlyKind?: "builtin" | "custom" } = {},
): TemplateSettings {
  const stored = settings.defaultSelectedTemplateIds;
  if (!stored) return settings;
  const byId = new Map(listPrintableTemplates(settings).map((t) => [t.id, t]));
  const matches = (id: string) => {
    const template = byId.get(id);
    return (
      template?.documentType === documentType &&
      (!options.onlyKind || template.kind === options.onlyKind)
    );
  };
  if (!stored.some(matches)) return settings;
  const kept = stored.filter((id) => !matches(id) && id !== templateId);
  return {
    ...settings,
    defaultSelectedTemplateIds: templateId ? [...kept, templateId] : kept,
  };
}

/**
 * Gallery one-click apply with show/default kept coherent: the new
 * design shows for every document without an applied custom template
 * (a custom template still overrides the design for its document),
 * and replaces that document's default-selected design. Everything
 * else (store details, library, custom templates) is preserved.
 */
export function withAppliedDesignTheme(
  settings: TemplateSettings,
  themeId: string,
): TemplateSettings {
  if (!isDesignThemeId(themeId)) return settings;
  let next = applyTemplateTheme(settings, themeId);
  for (const doc of TEMPLATE_GROUP_ORDER) {
    const activeId = next.activeTemplateIds?.[doc];
    const hasActiveCustom =
      Boolean(activeId) && next.customTemplates?.[doc]?.enabled;
    if (hasActiveCustom) continue;
    const id = builtinTemplateId(doc, themeId);
    next = ensureTemplatesShown(next, [id]);
    // Only built-in defaults follow the design; a custom template the
    // merchant default-selected in Settings stays selected.
    next = replaceDefaultSelectedForDocument(next, doc, id, {
      onlyKind: "builtin",
    });
  }
  return next;
}

/** Resolve one template for preview, shown or hidden — previewing a
 *  hidden template in Settings must render that template, not a
 *  substitute. Null for an unknown/deleted id. */
export function resolvePrintableTemplateForPreview(
  settings: TemplateSettings,
  id: string,
): ResolvedPrintableTemplate | null {
  const template = listPrintableTemplates(settings).find((t) => t.id === id);
  return template ? resolveOne(settings, template) : null;
}


export interface TemplateSelectionInput {
  /** Old input: document types to print with their default template. */
  documents: DocumentType[];
  /** New input: explicit template ids (several allowed, any mix). */
  templateIds: string[];
  /** Template ids the merchant chose to continue without after a
   *  custom-template render failure. Dropped from the selection. */
  continueWithoutTemplateIds?: string[];
}

export interface TemplateSelection {
  templates: ResolvedPrintableTemplate[];
  /** Document types covered, in canonical order. */
  documents: DocumentType[];
  /** Clear, merchant-readable problem; null when the selection is usable. */
  error: string | null;
}

/**
 * Resolve a print/export selection from either input shape:
 *   - templateIds only: exactly those templates;
 *   - documents only (auto-print, drafts, presets, history, email-era
 *     callers): the current default template per document type;
 *   - both: the explicit templates, plus the default template for any
 *     requested document type they don't already cover (mixed legacy /
 *     templated history batches reprint whole).
 * continueWithoutTemplateIds are removed last. Unknown/disabled ids
 * and document types with no enabled template are errors, never
 * silently substituted.
 */
export function resolveTemplateSelection(
  settings: TemplateSettings,
  input: TemplateSelectionInput,
): TemplateSelection {
  const { templates, invalid } = resolvePrintableTemplates(
    settings,
    input.templateIds,
  );
  if (invalid.length > 0) {
    return { templates: [], documents: [], error: invalid[0].message };
  }
  const covered = new Set(templates.map((t) => t.documentType));
  const selected = [...templates];
  for (const documentType of input.documents) {
    if (covered.has(documentType)) continue;
    const fallback = defaultTemplateForDocument(settings, documentType);
    if (!fallback) {
      return {
        templates: [],
        documents: [],
        error:
          `No enabled template for ${DOCUMENT_LABELS[documentType]} — ` +
          `every ${DOCUMENT_LABELS[documentType].toLowerCase()} template ` +
          `is disabled for this shop. Show one in Settings → Templates ` +
          `shown when printing and try again.`,
      };
    }
    selected.push(fallback);
    covered.add(documentType);
  }
  const drop = new Set(
    (input.continueWithoutTemplateIds ?? []).map((id) => String(id).trim()),
  );
  const kept = selected.filter((t) => !drop.has(t.id));
  if (kept.length === 0) {
    return {
      templates: [],
      documents: [],
      error:
        drop.size > 0
          ? "Nothing left to print — every selected template was removed. Choose at least one template and try again."
          : "No documents or templates selected. Choose at least one and try again.",
    };
  }
  return {
    templates: kept,
    documents: DOCUMENT_TYPES.filter((doc) =>
      kept.some((t) => t.documentType === doc),
    ),
    error: null,
  };
}


/**
 * Deterministic CSS scope class for one template id, so each document's
 * design (built-in theme or custom <style>) only applies to itself.
 * A short hash suffix keeps ids that sanitise alike (custom:a/b vs
 * custom:a-b) in separate scopes.
 */
export function templateScopeClass(templateId: string): string {
  const id = String(templateId ?? "");
  let hash = 5381;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) + hash + id.charCodeAt(i)) >>> 0;
  }
  const slug = id.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `tpl-scope-${slug || "template"}-${hash.toString(36)}`;
}

/** Template ids from a print/export form: repeated `templateIds`
 *  fields (a single `templateId` and comma-joined values also work).
 *  Ids only — HTML from the browser is never accepted. */
export function templateIdsFromForm(form: FormData): string[] {
  return [...form.getAll("templateIds"), ...form.getAll("templateId")]
    .flatMap((value) => String(value).split(","))
    .map((id) => id.trim())
    .filter(Boolean);
}

/** Continue-without ids from a resubmitted print/export form. */
export function continueWithoutTemplateIdsFromForm(form: FormData): string[] {
  return form
    .getAll("continueWithoutTemplateIds")
    .flatMap((value) => String(value).split(","))
    .map((id) => id.trim())
    .filter(Boolean);
}

export interface TemplateFallbackInput {
  fromTemplateId: string;
  toTemplateId: string;
}

/** Deleted-template reprint fallbacks: repeated `templateFallback`
 *  fields, each JSON `{"fromTemplateId": "...", "toTemplateId": "..."}`.
 *  The route validates the original is gone and the replacement is
 *  the current default before honouring one. */
export function templateFallbacksFromForm(
  form: FormData,
): TemplateFallbackInput[] {
  const fallbacks: TemplateFallbackInput[] = [];
  for (const value of form.getAll("templateFallback")) {
    try {
      const parsed: unknown = JSON.parse(String(value));
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as TemplateFallbackInput).fromTemplateId === "string" &&
        typeof (parsed as TemplateFallbackInput).toTemplateId === "string"
      ) {
        fallbacks.push(parsed as TemplateFallbackInput);
      }
    } catch {
      // Malformed fallback entries are ignored; the reprint then has
      // to match history exactly or is refused.
    }
  }
  return fallbacks;
}

export interface TemplateRenderFailure {
  templateId: string;
  templateName: string;
  documentType: DocumentType;
  message: string;
}

/**
 * Error payload for a custom-template render failure. The print/export
 * clients show `error`, name the failed template(s), and offer a
 * "continue without it" resubmit carrying continueWithoutTemplateIds.
 * No substitute design is ever printed silently.
 */
export function templateFailurePayload(failures: TemplateRenderFailure[]) {
  const names = failures
    .map((f) => `"${f.templateName}" (${DOCUMENT_LABELS[f.documentType]})`)
    .join(", ");
  return {
    code: "template_render_failed" as const,
    error:
      `Custom template ${names} could not be rendered: ` +
      `${failures[0]?.message ?? "unknown error"}. Nothing was printed. ` +
      `Fix the template in Templates, or continue without it.`,
    failedTemplates: failures,
    continueField: "continueWithoutTemplateIds",
    continueWithoutTemplateIds: failures.map((f) => f.templateId),
  };
}
