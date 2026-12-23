// Smoke: visual editor initial render (SSR) for every document type,
// every preset, and malformed saved data — opening the editor must
// never crash with "Application Error". Run via npm run test:smoke.
import assert from "node:assert";
import { renderToString } from "react-dom/server";
import {
  VisualEditorErrorBoundary,
  VisualTemplateEditor,
} from "../app/components/visual-template-editor";
import { BLOCK_PRESETS, defaultBlockTemplate } from "../app/lib/block-template";
import { addLibraryTemplate } from "../app/lib/template-library";
import { DEFAULT_TEMPLATE_SETTINGS, DOCUMENT_TYPES } from "../app/lib/types";

const render = (template: unknown, settings: unknown = DEFAULT_TEMPLATE_SETTINGS) =>
  renderToString(
    <VisualEditorErrorBoundary>
      <VisualTemplateEditor
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        template={template as any}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        settings={settings as any}
        realOrder={null}
        busy={false}
        onSubmit={() => {}}
      />
    </VisualEditorErrorBoundary>,
  );

for (const doc of DOCUMENT_TYPES) {
  const created = addLibraryTemplate(
    { ...DEFAULT_TEMPLATE_SETTINGS },
    {
      id: `v-${doc}`, name: `Visual ${doc}`, documentType: doc, html: "",
      editorKind: "visual", blockTemplate: defaultBlockTemplate(doc),
      source: "default", defaultDocuments: ["packing_slip", "invoice"],
    },
  );
  const html = render(created.template, created.settings);
  assert.ok(html.includes("Blocks"), `${doc}: blocks column renders`);
  assert.ok(html.includes("Preview"), `${doc}: preview renders`);
  assert.ok(html.includes("Publish"), `${doc}: publish renders`);
}
for (const preset of BLOCK_PRESETS) {
  const created = addLibraryTemplate(
    { ...DEFAULT_TEMPLATE_SETTINGS },
    {
      id: `p-${preset.id}`, name: preset.name,
      documentType: preset.documentType, html: "", editorKind: "visual",
      blockTemplate: preset.template, source: "default",
    },
  );
  assert.ok(render(created.template, created.settings).includes("Blocks"),
    `${preset.id}: preset editor renders`);
}
// Malformed saved data (missing block template, bad versions, partial
// settings) must open with defaults, not crash.
const malformed = render(
  { id: "bad", name: undefined, documentType: "nope", editorKind: "visual",
    blockVersions: [{ version: "x" }, null, { savedAt: 42 }] },
  {},
);
assert.ok(malformed.includes("Blocks"), "malformed template still opens");
assert.ok(malformed.includes("Version history"), "bad versions tolerated");

console.log("visual editor render assertions passed");
