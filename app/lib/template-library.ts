// Named custom-template library: many saved HTML/CSS/Liquid templates
// per document type, one applied at a time. Pure logic (no server
// imports) so CRUD is smoke-testable; settings.server.ts sanitizes on
// save and the print engine sanitizes again on render.
//
// Storage: TemplateSettings.templateLibrary + activeTemplateIds inside
// templateSettingsJson — no DB migration. Applying a library template
// copies its HTML into customTemplates[doc] (the active slot documents.ts
// reads), so printing/auto-print/reprints need no changes.

import { sanitizeCustomHtml } from "./custom-template.ts";
import {
  DOCUMENT_LABELS,
  builtinTemplateId,
  customTemplateId,
  ensureTemplatesShown,
  replaceDefaultSelectedForDocument,
  withAutoShownTemplate,
  withoutTemplateIds,
} from "./printable-templates.ts";

export { DOCUMENT_LABELS };
import {
  DOCUMENT_TYPES,
  isDocumentType,
  type DocumentType,
  type SavedCustomTemplate,
  type SavedTemplateSource,
  type TemplateSettings,
} from "./types.ts";

export const MAX_LIBRARY_TEMPLATES = 50;
export const MAX_TEMPLATE_NAME_LENGTH = 60;

export function cleanTemplateName(name: string, fallback: string): string {
  const cleaned = String(name ?? "").trim().replace(/\s+/g, " ");
  return (cleaned || fallback).slice(0, MAX_TEMPLATE_NAME_LENGTH);
}

/** Unique-ish name: "My invoice", "My invoice (2)", … */
export function uniqueTemplateName(
  settings: TemplateSettings,
  documentType: DocumentType,
  wanted: string,
  exceptId?: string,
): string {
  const base = cleanTemplateName(
    wanted,
    `My ${DOCUMENT_LABELS[documentType].toLowerCase()} template`,
  );
  const taken = new Set(
    settings.templateLibrary
      .filter((t) => t.documentType === documentType && t.id !== exceptId)
      .map((t) => t.name.toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base} (${n})`.slice(0, MAX_TEMPLATE_NAME_LENGTH);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

export interface NewTemplateInput {
  id: string;
  name: string;
  documentType: DocumentType;
  html: string;
  source?: SavedTemplateSource;
  now?: string;
  /** Apply immediately (default true — "Add template" opens it live). */
  apply?: boolean;
  /** Shop default documents, to materialise "Selected by default"
   *  before an applied new template could become a default. */
  defaultDocuments?: string[];
}

/** Create + (by default) apply a library template. Returns the new
 *  settings and the created entry, or null entry when the library is
 *  full so callers can show a clear message instead of dropping work. */
export function addLibraryTemplate(
  settings: TemplateSettings,
  input: NewTemplateInput,
): { settings: TemplateSettings; template: SavedCustomTemplate | null } {
  if (settings.templateLibrary.length >= MAX_LIBRARY_TEMPLATES) {
    return { settings, template: null };
  }
  const now = input.now ?? new Date().toISOString();
  const template: SavedCustomTemplate = {
    id: input.id,
    name: uniqueTemplateName(settings, input.documentType, input.name),
    documentType: input.documentType,
    html: sanitizeCustomHtml(input.html),
    source: input.source ?? "custom",
    createdAt: now,
    updatedAt: now,
  };
  const withEntry: TemplateSettings = {
    ...settings,
    templateLibrary: [template, ...settings.templateLibrary],
  };
  const applied = input.apply !== false;
  const next = applied
    ? applyLibraryTemplateInternal(withEntry, template.id)
    : withEntry;
  // Created templates auto-show when printing, never selected by
  // default; the merchant can turn them off in Settings.
  return {
    settings: withAutoShownTemplate(settings, next, customTemplateId(template.id), {
      applied,
      defaultDocuments: input.defaultDocuments,
    }),
    template,
  };
}

/** Save edits (name/html/document) to an existing library entry.
 *  If it is the applied template, the active slot updates too so the
 *  next print uses the new code. */
export function updateLibraryTemplate(
  settings: TemplateSettings,
  id: string,
  patch: { name?: string; html?: string; now?: string },
): TemplateSettings {
  const existing = settings.templateLibrary.find((t) => t.id === id);
  if (!existing) return settings;
  const updated: SavedCustomTemplate = {
    ...existing,
    name:
      patch.name === undefined
        ? existing.name
        : uniqueTemplateName(settings, existing.documentType, patch.name, id),
    html:
      patch.html === undefined
        ? existing.html
        : sanitizeCustomHtml(patch.html),
    updatedAt: patch.now ?? new Date().toISOString(),
  };
  const next: TemplateSettings = {
    ...settings,
    templateLibrary: settings.templateLibrary.map((t) =>
      t.id === id ? updated : t,
    ),
  };
  // Rename/edit keeps the same id, so show/default choices (stored by
  // id) follow the new name in Settings and the print dialog.
  return settings.activeTemplateIds[existing.documentType] === id
    ? applyLibraryTemplateInternal(next, id)
    : next;
}

/** Apply without show/default side effects (create/edit paths manage
 *  those themselves). */
function applyLibraryTemplateInternal(
  settings: TemplateSettings,
  id: string,
): TemplateSettings {
  const template = settings.templateLibrary.find((t) => t.id === id);
  if (!template) return settings;
  return {
    ...settings,
    customTemplates: {
      ...settings.customTemplates,
      [template.documentType]: { enabled: true, html: template.html },
    },
    activeTemplateIds: {
      ...settings.activeTemplateIds,
      [template.documentType]: template.id,
    },
  };
}

/** Apply: copy HTML into the active custom slot + remember the id.
 *  The applied template shows when printing and becomes its
 *  document's default-selected template (replacing the previous one)
 *  when defaults were configured in Settings. */
export function applyLibraryTemplate(
  settings: TemplateSettings,
  id: string,
): TemplateSettings {
  const template = settings.templateLibrary.find((t) => t.id === id);
  if (!template) return settings;
  const applied = applyLibraryTemplateInternal(settings, id);
  const shown = ensureTemplatesShown(applied, [customTemplateId(id)]);
  return replaceDefaultSelectedForDocument(
    shown,
    template.documentType,
    customTemplateId(id),
  );
}

/** Turn the custom template off for a document (back to the built-in
 *  design) without deleting anything from the library. The built-in
 *  design shows when printing and takes over as the document's
 *  default-selected template when defaults were configured. */
export function deactivateCustomTemplate(
  settings: TemplateSettings,
  documentType: DocumentType,
): TemplateSettings {
  const activeTemplateIds = { ...settings.activeTemplateIds };
  delete activeTemplateIds[documentType];
  const next: TemplateSettings = {
    ...settings,
    customTemplates: {
      ...settings.customTemplates,
      [documentType]: {
        ...settings.customTemplates[documentType],
        enabled: false,
      },
    },
    activeTemplateIds,
  };
  const builtinId = builtinTemplateId(documentType, next.designTheme);
  return replaceDefaultSelectedForDocument(
    ensureTemplatesShown(next, [builtinId]),
    documentType,
    builtinId,
    { onlyKind: "custom" },
  );
}

/** Delete from the library: the template disappears from Settings and
 *  the print dialog and its id is cleaned out of the show/default
 *  choices. Deleting the applied template also turns custom printing
 *  off for that document (the built-in design returns and shows when
 *  printing) — never leaves a ghost template printing. */
export function deleteLibraryTemplate(
  settings: TemplateSettings,
  id: string,
): TemplateSettings {
  const template = settings.templateLibrary.find((t) => t.id === id);
  if (!template) return settings;
  const cleaned = withoutTemplateIds(
    {
      ...settings,
      templateLibrary: settings.templateLibrary.filter((t) => t.id !== id),
    },
    [customTemplateId(id)],
  );
  if (settings.activeTemplateIds[template.documentType] !== id) {
    return cleaned;
  }
  const activeTemplateIds = { ...cleaned.activeTemplateIds };
  delete activeTemplateIds[template.documentType];
  const next: TemplateSettings = {
    ...cleaned,
    customTemplates: {
      ...cleaned.customTemplates,
      [template.documentType]: {
        ...cleaned.customTemplates[template.documentType],
        enabled: false,
      },
    },
    activeTemplateIds,
  };
  return ensureTemplatesShown(next, [
    builtinTemplateId(template.documentType, next.designTheme),
  ]);
}

/** Duplicate an entry ("Name copy"); the copy is not applied. */
export function duplicateLibraryTemplate(
  settings: TemplateSettings,
  id: string,
  newId: string,
  now?: string,
  defaultDocuments?: string[],
): { settings: TemplateSettings; template: SavedCustomTemplate | null } {
  const source = settings.templateLibrary.find((t) => t.id === id);
  if (!source) return { settings, template: null };
  return addLibraryTemplate(settings, {
    id: newId,
    name: `${source.name} copy`,
    documentType: source.documentType,
    html: source.html,
    source: "duplicate",
    now,
    apply: false,
    defaultDocuments,
  });
}

export function libraryForDocument(
  settings: TemplateSettings,
  documentType: DocumentType,
): SavedCustomTemplate[] {
  return settings.templateLibrary.filter(
    (t) => t.documentType === documentType,
  );
}

export function activeLibraryTemplate(
  settings: TemplateSettings,
  documentType: DocumentType,
): SavedCustomTemplate | null {
  const id = settings.activeTemplateIds[documentType];
  return settings.templateLibrary.find((t) => t.id === id) ?? null;
}

/** Validate/normalise a library read back from JSON storage. Drops
 *  malformed entries, caps the count, sanitizes HTML, and repairs
 *  active ids that point at missing entries. Legacy shops (custom
 *  template saved before the library existed) get their active HTML
 *  adopted as a named entry so nothing is lost. */
export function normalizeTemplateLibrary(
  rawLibrary: unknown,
  rawActiveIds: unknown,
  settings: TemplateSettings,
): Pick<TemplateSettings, "templateLibrary" | "activeTemplateIds"> {
  const seen = new Set<string>();
  const library: SavedCustomTemplate[] = [];
  if (Array.isArray(rawLibrary)) {
    for (const raw of rawLibrary) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as Record<string, unknown>;
      const id = typeof entry.id === "string" ? entry.id : "";
      const documentType =
        typeof entry.documentType === "string" &&
        isDocumentType(entry.documentType)
          ? entry.documentType
          : null;
      if (!id || seen.has(id) || !documentType) continue;
      seen.add(id);
      const now = new Date().toISOString();
      library.push({
        id,
        name: cleanTemplateName(
          typeof entry.name === "string" ? entry.name : "",
          `My ${DOCUMENT_LABELS[documentType].toLowerCase()} template`,
        ),
        documentType,
        html: sanitizeCustomHtml(
          typeof entry.html === "string" ? entry.html : "",
        ),
        source:
          entry.source === "blank" ||
          entry.source === "default" ||
          entry.source === "duplicate"
            ? entry.source
            : "custom",
        createdAt:
          typeof entry.createdAt === "string" ? entry.createdAt : now,
        updatedAt:
          typeof entry.updatedAt === "string" ? entry.updatedAt : now,
      });
      if (library.length >= MAX_LIBRARY_TEMPLATES) break;
    }
  }

  const activeTemplateIds: TemplateSettings["activeTemplateIds"] = {};
  if (rawActiveIds && typeof rawActiveIds === "object") {
    for (const doc of DOCUMENT_TYPES) {
      const id = (rawActiveIds as Record<string, unknown>)[doc];
      if (
        typeof id === "string" &&
        library.some((t) => t.id === id && t.documentType === doc)
      ) {
        activeTemplateIds[doc] = id;
      }
    }
  }

  // Legacy adoption: an enabled custom template with no library entry
  // (saved before the library shipped) becomes a named entry, applied.
  for (const doc of DOCUMENT_TYPES) {
    const active = settings.customTemplates[doc];
    if (!active?.enabled || !active.html.trim()) continue;
    if (activeTemplateIds[doc]) continue;
    const match = library.find(
      (t) => t.documentType === doc && t.html === active.html,
    );
    if (match) {
      activeTemplateIds[doc] = match.id;
      continue;
    }
    if (library.length >= MAX_LIBRARY_TEMPLATES) continue;
    const now = new Date().toISOString();
    const adopted: SavedCustomTemplate = {
      id: `legacy-${doc}`,
      name: `My ${DOCUMENT_LABELS[doc].toLowerCase()} template`,
      documentType: doc,
      html: active.html,
      source: "custom",
      createdAt: now,
      updatedAt: now,
    };
    if (!seen.has(adopted.id)) {
      library.unshift(adopted);
      activeTemplateIds[doc] = adopted.id;
    }
  }

  return { templateLibrary: library, activeTemplateIds };
}

/** Blank starting point for "code from scratch": a commented skeleton
 *  with the most-used variables, valid HTML/CSS/Liquid out of the box. */
export function blankTemplateHtml(documentType: DocumentType): string {
  const title = DOCUMENT_LABELS[documentType];
  return `<!-- ${title} template — HTML + CSS + Liquid variables.
     Edit freely: the preview updates as you type.
     JavaScript is removed for security; use Liquid if / for tags. -->
<style>
  .my-doc { font-family: Arial, Helvetica, sans-serif; color: #16181d; }
  .my-doc h1 { margin: 0 0 4px; font-size: 24px; }
  .my-doc table { width: 100%; border-collapse: collapse; margin-top: 12px; }
  .my-doc th, .my-doc td { border-bottom: 1px solid #e6e8ed; padding: 7px 8px; text-align: left; }
  .my-doc .num { text-align: right; }
</style>
<div class="my-doc">
  <h1>{{ shop.name }}</h1>
  <p>${title} for order <strong>{{ order.name }}</strong> · {{ order.created_at | date }}</p>

  {% if order.cod %}
  <p><strong>COD — collect {{ order.cod_amount | money }}</strong></p>
  {% endif %}

  <p>{{ shipping_address_html }}</p>

  <table>
    <thead>
      <tr><th>Item</th><th>SKU</th><th class="num">Qty</th><th class="num">Total</th></tr>
    </thead>
    <tbody>
      {% for item in order.line_items %}
      <tr>
        <td>{{ item.title }}{% if item.variant_title %} — {{ item.variant_title }}{% endif %}</td>
        <td>{{ item.sku }}</td>
        <td class="num">{{ item.quantity }}</td>
        <td class="num">{{ item.line_total | money }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>

  <p style="text-align:right"><strong>Grand total: {{ order.total | money }}</strong></p>
  <p>{{ shop.footer_text }}</p>
</div>`;
}
