// Visual block editor: blocks left, live preview centre, settings
// right; stacks on phones (preview + simple settings). Preview uses
// the same compile + Liquid render path as print/PDF.
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BLOCK_FONTS, BLOCK_LABELS, BLOCK_TYPES, addBlock, compileBlockTemplate,
  duplicateBlock, moveBlock, moveBlockTo, normalizeBlockTemplate,
  removeBlock, updateBlock,
  type BlockTemplate, type BlockType,
} from "../lib/block-template";
import { renderCustomTemplate } from "../lib/custom-template";
import { customTemplateContext, printCspMeta } from "../lib/documents";
import { SAMPLE_ORDER, SAMPLE_ORDER_40 } from "../lib/sample-order";
import { DEFAULT_TEMPLATE_SETTINGS, PAPER_OPTIONS, isDocumentType } from "../lib/types";
import type { PrintOrder, SavedCustomTemplate, TemplateSettings } from "../lib/types";

interface Props {
  template: SavedCustomTemplate;
  settings: TemplateSettings;
  realOrder: PrintOrder | null;
  busy: boolean;
  localOnly?: boolean;
  onSubmit: (fields: Record<string, string>) => void;
}

const inputStyle: React.CSSProperties = {
  width: "100%", padding: "7px 9px", border: "1px solid #c9ced6",
  borderRadius: 8, boxSizing: "border-box", fontSize: 14,
};
const labelStyle: React.CSSProperties = { display: "block", fontSize: 12, fontWeight: 600, margin: "10px 0 4px" };

/** Never let a malformed saved template take the whole Templates page
 *  down with React Router's "Application Error": show a clear message
 *  and a retry instead. The saved template itself is untouched. */
export class VisualEditorErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) {
    console.error("Visual template editor failed to open", error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ border: "1px solid #e3e6ea", borderRadius: 10, padding: 16 }}>
        <strong>The visual editor could not open this template.</strong>
        <p style={{ margin: "8px 0" }}>
          Your saved template has not been changed. Try again, or pick a
          different template. If it keeps happening, contact support and
          mention: {this.state.error.message}
        </p>
        <button type="button" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    );
  }
}

export function VisualTemplateEditor({ template, settings: rawSettings, realOrder, busy, localOnly, onSubmit }: Props) {
  // Defensive: a malformed/partial saved entry must still open.
  const documentType = isDocumentType(template?.documentType ?? "")
    ? template.documentType : "invoice";
  const settings = useMemo<TemplateSettings>(() => ({
    ...DEFAULT_TEMPLATE_SETTINGS, ...(rawSettings ?? {}),
    customTemplates: rawSettings?.customTemplates ?? DEFAULT_TEMPLATE_SETTINGS.customTemplates,
    templateLibrary: Array.isArray(rawSettings?.templateLibrary) ? rawSettings.templateLibrary : [],
    activeTemplateIds: rawSettings?.activeTemplateIds ?? {},
  }), [rawSettings]);
  const versions = (Array.isArray(template?.blockVersions) ? template.blockVersions : [])
    .filter((v) => v && typeof v === "object")
    .map((v, i) => ({
      version: Number.isFinite(Number(v.version)) ? Number(v.version) : i + 1,
      savedAt: typeof v.savedAt === "string" ? v.savedAt : "",
    }));
  const initial = useMemo(
    () => normalizeBlockTemplate(template?.draftBlockTemplate ?? template?.blockTemplate, documentType),
    [template?.id], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [doc, setDoc] = useState<BlockTemplate>(initial);
  const [name, setName] = useState(typeof template?.name === "string" ? template.name : "Visual template");
  const [selectedId, setSelectedId] = useState<string | null>(initial.blocks[0]?.id ?? null);
  const [previewKind, setPreviewKind] = useState<"sample" | "real" | "stress">("sample");
  const [past, setPast] = useState<BlockTemplate[]>([]);
  const [future, setFuture] = useState<BlockTemplate[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirtyRef.current) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const change = (next: BlockTemplate) => {
    setPast((p) => [...p.slice(-49), doc]); setFuture([]); setDoc(next);
    setDirty(true); dirtyRef.current = true;
  };
  const undo = () => { const prev = past.at(-1); if (!prev) return;
    setPast(past.slice(0, -1)); setFuture([doc, ...future]); setDoc(prev); };
  const redo = () => { const next = future[0]; if (!next) return;
    setFuture(future.slice(1)); setPast([...past, doc]); setDoc(next); };

  const selected = doc.blocks.find((b) => b.id === selectedId) ?? null;
  const previewOrder = previewKind === "stress" ? SAMPLE_ORDER_40
    : previewKind === "real" && realOrder ? realOrder : SAMPLE_ORDER;
  const previewHtml = useMemo(() => {
    try {
      // PRINT_DOCUMENT_CSP meta + sandboxed iframe: preview HTML
      // can never run script or load external resources.
      return printCspMeta() + renderCustomTemplate(compileBlockTemplate(doc),
        customTemplateContext(previewOrder, settings, {}, {}, undefined, documentType));
    } catch (e) { return `<p>Preview error: ${String(e)}</p>`; }
  }, [doc, previewOrder, settings, documentType]);

  const submit = (intent: string, extra: Record<string, string> = {}) => {
    onSubmit({ intent, templateId: template?.id ?? "", templateName: name,
      blockTemplate: JSON.stringify(doc), ...extra });
    setDirty(false); dirtyRef.current = false;
  };

  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <input aria-label="Template name" value={name} style={{ ...inputStyle, width: 220 }}
          onChange={(e) => { setName(e.target.value); setDirty(true); dirtyRef.current = true; }} />
        <span style={{ fontSize: 12, background: "#eaf2ff", borderRadius: 999, padding: "3px 9px" }}>{localOnly ? "Visual · new draft — not published yet" : `Visual · published v${Number.isFinite(Number(template?.publishedVersion)) ? Number(template.publishedVersion) : 1}`}</span>
        {dirty ? <span style={{ fontSize: 12, background: "#fff4d6", borderRadius: 999, padding: "3px 9px" }}>Unsaved changes</span> : null}
        {localOnly ? <span style={{ fontSize: 12 }}>Not saved yet — Save draft or Publish to keep it.</span> : null}
        <button type="button" onClick={undo} disabled={!past.length}>Undo</button>
        <button type="button" onClick={redo} disabled={!future.length}>Redo</button>
        <span style={{ flex: 1 }} />
        <button type="button" disabled={busy} onClick={() => submit("visual-save-draft")}>Save draft</button>
        <button type="button" disabled={busy} onClick={() => submit("visual-publish")}
          style={{ background: "#111827", color: "#fff", borderRadius: 8, padding: "7px 14px", border: "none" }}>
          Publish
        </button>
      </div>

      <div className="visual-editor-grid" style={{
        display: "grid", gap: 14,
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
        alignItems: "start",
      }}>
        {/* Blocks */}
        <div aria-label="Blocks">
          <strong>Blocks</strong>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, margin: "8px 0" }}>
            {BLOCK_TYPES.map((type: BlockType) => (
              <button key={type} type="button" style={{ fontSize: 12 }}
                onClick={() => { const next = addBlock(doc, type); change(next);
                  setSelectedId(next.blocks.at(-1)?.id ?? null); }}>
                + {BLOCK_LABELS[type]}
              </button>
            ))}
          </div>
          {doc.blocks.map((block) => (
            <div key={block.id} draggable
              onDragStart={() => setDragId(block.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => { if (dragId) change(moveBlockTo(doc, dragId, block.id)); setDragId(null); }}
              style={{ display: "flex", gap: 4, alignItems: "center", padding: "6px 8px",
                border: block.id === selectedId ? "2px solid #2c6ecb" : "1px solid #e3e6ea",
                borderRadius: 8, marginBottom: 5, opacity: block.hidden ? 0.5 : 1, background: "#fff" }}>
              <button type="button" style={{ flex: 1, textAlign: "left", background: "none", border: "none", cursor: "grab" }}
                onClick={() => setSelectedId(block.id)} aria-label={`Select ${BLOCK_LABELS[block.type]} block`}>
                {BLOCK_LABELS[block.type]}{block.hidden ? " (hidden)" : ""}
              </button>
              <button type="button" aria-label="Move up" onClick={() => change(moveBlock(doc, block.id, -1))}>↑</button>
              <button type="button" aria-label="Move down" onClick={() => change(moveBlock(doc, block.id, 1))}>↓</button>
              <button type="button" aria-label="Duplicate block"
                onClick={() => change(duplicateBlock(doc, block.id))}>⧉</button>
              <button type="button" aria-label={block.hidden ? "Show block" : "Hide block"}
                onClick={() => change(updateBlock(doc, block.id, { hidden: !block.hidden }))}>
                {block.hidden ? "Show" : "Hide"}
              </button>
              <button type="button" aria-label="Remove block"
                onClick={() => change(removeBlock(doc, block.id))}>✕</button>
            </div>
          ))}
        </div>

        {/* Preview */}
        <div aria-label="Preview">
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <strong>Preview</strong>
            <select aria-label="Preview order" value={previewKind}
              onChange={(e) => setPreviewKind(e.target.value as typeof previewKind)}>
              <option value="sample">Sample order</option>
              <option value="real" disabled={!realOrder}>Latest real order{realOrder ? ` ${realOrder.name}` : " (none)"}</option>
              <option value="stress">40 items, long address</option>
            </select>
          </div>
          <iframe title="Template preview" sandbox="" srcDoc={previewHtml}
            style={{ width: "100%", height: 560, border: "1px solid #e3e6ea",
              borderRadius: 10, background: "#fff", marginTop: 8 }} />
        </div>

        {/* Settings */}
        <div aria-label="Block settings">
          <strong>Page</strong>
          <div style={labelStyle}>Paper size</div>
          <select style={inputStyle} value={doc.page.size}
            onChange={(e) => change({ ...doc, page: { ...doc.page, size: e.target.value as BlockTemplate["page"]["size"] } })}>
            {PAPER_OPTIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <div style={labelStyle}>Orientation</div>
          <select style={inputStyle} value={doc.page.orientation}
            onChange={(e) => change({ ...doc, page: { ...doc.page, orientation: e.target.value as "portrait" | "landscape" } })}>
            <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
          </select>
          <div style={labelStyle}>Margin (mm)</div>
          <input style={inputStyle} type="number" min={0} max={40} value={doc.page.marginMm}
            onChange={(e) => change({ ...doc, page: { ...doc.page, marginMm: Number(e.target.value) } })} />

          {selected ? (
            <div style={{ marginTop: 16 }}>
              <strong>{BLOCK_LABELS[selected.type]} settings</strong>
              {(selected.type === "text" || selected.type === "terms" ||
                selected.type === "title" || selected.type === "footer" ||
                selected.type === "columns") && (
                <><div style={labelStyle}>Text{selected.type === "columns" ? " (separate columns with --- on its own line)" : ""}</div>
                <textarea style={inputStyle} rows={4} value={selected.text}
                  onChange={(e) => change(updateBlock(doc, selected.id, { text: e.target.value }))} /></>
              )}
              {selected.type === "image" && (
                <><div style={labelStyle}>Image link (https)</div>
                <input style={inputStyle} value={selected.imageUrl} placeholder="https://…"
                  onChange={(e) => change(updateBlock(doc, selected.id, { imageUrl: e.target.value }))} /></>
              )}
              {(selected.type === "spacer" || selected.type === "image") && (
                <><div style={labelStyle}>Height (px)</div>
                <input style={inputStyle} type="number" min={0} max={400} value={selected.height}
                  onChange={(e) => change(updateBlock(doc, selected.id, { height: Number(e.target.value) }))} /></>
              )}
              <div style={labelStyle}>Font</div>
              <select style={inputStyle} value={selected.style.fontFamily}
                onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, fontFamily: e.target.value } }))}>
                {BLOCK_FONTS.map((f) => <option key={f} value={f}>{f.split(",")[0]}</option>)}
              </select>
              <div style={labelStyle}>Size / colour</div>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={inputStyle} type="number" min={8} max={48} value={selected.style.fontSize} aria-label="Font size"
                  onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, fontSize: Number(e.target.value) } }))} />
                <input type="color" value={selected.style.colour} aria-label="Colour"
                  onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, colour: e.target.value } }))} />
              </div>
              <div style={labelStyle}>Weight / alignment</div>
              <div style={{ display: "flex", gap: 6 }}>
                <select style={inputStyle} value={selected.style.fontWeight} aria-label="Font weight"
                  onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, fontWeight: e.target.value as "normal" | "bold" } }))}>
                  <option value="normal">Normal</option><option value="bold">Bold</option>
                </select>
                <select style={inputStyle} value={selected.style.align} aria-label="Alignment"
                  onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, align: e.target.value as "left" | "center" | "right" } }))}>
                  <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
                </select>
              </div>
              <div style={labelStyle}>Spacing below (px)</div>
              <input style={inputStyle} type="number" min={0} max={80} value={selected.style.spacing}
                onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, spacing: Number(e.target.value) } }))} />
              <div style={{ display: "flex", gap: 6, marginTop: 10, fontSize: 14 }}>
                <input type="checkbox" checked={selected.style.border}
                  onChange={(e) => change(updateBlock(doc, selected.id, { style: { ...selected.style, border: e.target.checked } }))} />
                Border box
              </div>
              {(selected.type === "table" || selected.type === "columns") && (
                <div>
                  <div style={labelStyle}>Columns (show, label, width %)</div>
                  {selected.columns.map((col, i) => (
                    <div key={col.key} style={{ display: "flex", gap: 5, marginBottom: 5, alignItems: "center" }}>
                      <input type="checkbox" checked={col.visible} aria-label={`Show ${col.key}`}
                        onChange={(e) => { const columns = selected.columns.map((c, j) => j === i ? { ...c, visible: e.target.checked } : c);
                          change(updateBlock(doc, selected.id, { columns })); }} />
                      <input style={inputStyle} value={col.label} aria-label="Column label"
                        onChange={(e) => { const columns = selected.columns.map((c, j) => j === i ? { ...c, label: e.target.value } : c);
                          change(updateBlock(doc, selected.id, { columns })); }} />
                      <input style={{ ...inputStyle, width: 70 }} type="number" min={5} max={100} value={col.width} aria-label="Column width"
                        onChange={(e) => { const columns = selected.columns.map((c, j) => j === i ? { ...c, width: Number(e.target.value) } : c);
                          change(updateBlock(doc, selected.id, { columns })); }} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : <p>Select a block to edit its settings.</p>}

          <div style={{ marginTop: 18, borderTop: "1px solid #e3e6ea", paddingTop: 12 }}>
            <strong>Version history</strong>
            {versions.map((v) => (
              <div key={v.version} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginTop: 5 }}>
                <span>v{v.version}{v.savedAt ? ` · ${v.savedAt.slice(0, 10)}` : ""}</span>
                <button type="button" disabled={busy || localOnly}
                  onClick={() => submit("visual-restore-version", { version: String(v.version) })}>
                  Restore
                </button>
              </div>
            ))}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
              <button type="button" disabled={busy || localOnly} onClick={() => submit("visual-restore-default")}>
                Restore default layout
              </button>
              <button type="button" disabled={busy || localOnly}
                onClick={() => { if (window.confirm(
                  "Convert to code? This is one-way: block editing will be removed and the compiled HTML will open in the code editor."))
                  submit("visual-convert-code"); }}>
                Convert to code (one-way)
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
