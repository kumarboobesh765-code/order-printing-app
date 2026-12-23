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
  BLOCK_PRESETS, MAX_BLOCK_VERSIONS, compileBlockTemplate, defaultBlockTemplate,
  normalizeBlockTemplate, validateBlockTemplate,
  type BlockTemplate,
} from "./block-template.ts";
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

/** Open the visual editor purely client-side: build a local template
 *  object from a preset (or the default layout) WITHOUT touching
 *  settings or the server. It is only persisted on Save draft /
 *  Publish, so a preset click can never trigger an action,
 *  revalidation, or Application Error. */
export function openVisualTemplateLocally(input: {
  id: string; presetId?: string; documentType: DocumentType; now?: string;
}): SavedCustomTemplate {
  const preset = BLOCK_PRESETS.find((x) => x.id === input.presetId);
  const documentType = preset?.documentType ?? input.documentType;
  const blockTemplate = normalizeBlockTemplate(
    preset?.template ?? defaultBlockTemplate(documentType), documentType);
  const now = input.now ?? new Date().toISOString();
  return {
    id: input.id, editorKind: "visual", blockTemplate,
    draftBlockTemplate: blockTemplate,
    blockVersions: [{ version: 1, savedAt: now, template: blockTemplate }],
    publishedVersion: 1,
    name: preset?.name ?? `Visual ${DOCUMENT_LABELS[documentType].toLowerCase()}`,
    documentType, html: compileBlockTemplate(blockTemplate),
    source: "default", createdAt: now, updatedAt: now,
  };
}

export interface NewTemplateInput {
  id: string;
  name: string;
  documentType: DocumentType;
  html: string;
  source?: SavedTemplateSource;
  editorKind?: "code" | "visual";
  blockTemplate?: BlockTemplate;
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
  const visual = input.editorKind === "visual";
  const blockTemplate = visual
    ? normalizeBlockTemplate(input.blockTemplate ?? defaultBlockTemplate(input.documentType), input.documentType)
    : undefined;
  const template: SavedCustomTemplate = {
    id: input.id,
    editorKind: visual ? "visual" : "code",
    blockTemplate,
    draftBlockTemplate: blockTemplate,
    blockVersions: blockTemplate
      ? [{ version: 1, savedAt: now, template: blockTemplate }] : undefined,
    publishedVersion: blockTemplate ? 1 : undefined,
    name: uniqueTemplateName(settings, input.documentType, input.name),
    documentType: input.documentType,
    html: blockTemplate ? compileBlockTemplate(blockTemplate) : sanitizeCustomHtml(input.html),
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
    editorKind: source.editorKind,
    blockTemplate: source.blockTemplate,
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
      const visual = entry.editorKind === "visual";
      const blockTemplate = visual
        ? normalizeBlockTemplate(entry.blockTemplate, documentType) : undefined;
      const versions = Array.isArray(entry.blockVersions)
        ? entry.blockVersions.slice(0, MAX_BLOCK_VERSIONS)
            .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
            .map((v, i) => ({
              version: Number.isFinite(Number(v.version)) ? Number(v.version) : i + 1,
              savedAt: typeof v.savedAt === "string" ? v.savedAt : now,
              template: normalizeBlockTemplate(v.template, documentType),
            }))
        : undefined;
      library.push({
        id,
        editorKind: visual ? "visual" : "code",
        blockTemplate,
        draftBlockTemplate: visual
          ? normalizeBlockTemplate(entry.draftBlockTemplate ?? entry.blockTemplate, documentType)
          : undefined,
        blockVersions: versions,
        publishedVersion: Number.isFinite(Number(entry.publishedVersion))
          ? Number(entry.publishedVersion) : undefined,
        name: cleanTemplateName(
          typeof entry.name === "string" ? entry.name : "",
          `My ${DOCUMENT_LABELS[documentType].toLowerCase()} template`,
        ),
        documentType,
        html: blockTemplate
          ? compileBlockTemplate(blockTemplate)
          : sanitizeCustomHtml(typeof entry.html === "string" ? entry.html : ""),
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

/** Save visual draft only — published template keeps printing. */
export function saveVisualDraft(settings: TemplateSettings, id: string,
  raw: unknown, name?: string): TemplateSettings {
  const entry = settings.templateLibrary.find((t) => t.id === id);
  if (!entry || entry.editorKind !== "visual") return settings;
  const draft = normalizeBlockTemplate(raw, entry.documentType);
  return { ...settings, templateLibrary: settings.templateLibrary.map((t) =>
    t.id === id ? { ...t, draftBlockTemplate: draft,
      name: name === undefined ? t.name
        : uniqueTemplateName(settings, entry.documentType, name, id),
      updatedAt: new Date().toISOString() } : t) };
}

/** Publish draft: compile, version it, update active slot if applied.
 *  Returns error string instead of publishing an invalid template. */
export function publishVisualTemplate(settings: TemplateSettings, id: string,
  raw?: unknown, name?: string): { settings: TemplateSettings; error: string | null } {
  const entry = settings.templateLibrary.find((t) => t.id === id);
  if (!entry || entry.editorKind !== "visual")
    return { settings, error: "Visual template not found." };
  const template = normalizeBlockTemplate(
    raw ?? entry.draftBlockTemplate ?? entry.blockTemplate, entry.documentType);
  const error = validateBlockTemplate(template);
  if (error) return { settings, error };
  const version = (entry.publishedVersion ?? 0) + 1;
  const now = new Date().toISOString();
  const next: TemplateSettings = { ...settings,
    templateLibrary: settings.templateLibrary.map((t) => t.id === id ? {
      ...t, blockTemplate: template, draftBlockTemplate: template,
      html: compileBlockTemplate(template), publishedVersion: version,
      name: name === undefined ? t.name
        : uniqueTemplateName(settings, entry.documentType, name, id),
      blockVersions: [{ version, savedAt: now, template },
        ...(t.blockVersions ?? [])].slice(0, MAX_BLOCK_VERSIONS),
      updatedAt: now } : t) };
  return { settings: settings.activeTemplateIds[entry.documentType] === id
    ? applyLibraryTemplateInternal(next, id) : next, error: null };
}

/** Restore a previous published version as a new publish. */
export function restoreVisualVersion(settings: TemplateSettings, id: string,
  version: number): { settings: TemplateSettings; error: string | null } {
  const entry = settings.templateLibrary.find((t) => t.id === id);
  const found = entry?.blockVersions?.find((v) => v.version === version);
  if (!found) return { settings, error: "That version was not found." };
  return publishVisualTemplate(settings, id, found.template);
}

/** Restore the default layout for the document type (new publish). */
export function restoreVisualDefault(settings: TemplateSettings, id: string) {
  const entry = settings.templateLibrary.find((t) => t.id === id);
  if (!entry) return { settings, error: "Visual template not found." };
  return publishVisualTemplate(settings, id, defaultBlockTemplate(entry.documentType));
}

/** One-way: visual -> code. Block data is dropped; compiled HTML stays. */
export function convertVisualToCode(settings: TemplateSettings, id: string): TemplateSettings {
  return { ...settings, templateLibrary: settings.templateLibrary.map((t) =>
    t.id === id && t.editorKind === "visual"
      ? { ...t, editorKind: "code" as const, blockTemplate: undefined,
          draftBlockTemplate: undefined, blockVersions: undefined,
          publishedVersion: undefined, updatedAt: new Date().toISOString() }
      : t) };
}
