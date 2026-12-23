import { useState } from "react";
import type { PrintSetup } from "../../lib/orders-page";
import { setupSummary } from "../../lib/orders-page";
import type { DocumentType, PaperSize, PickListMode, SortBy } from "../../lib/types";
import {
  PaperOptions,
  checkedProp,
  eventChecked,
  eventValue,
  paperLabel,
} from "../ui";

export interface PresetOption {
  id: string;
  name: string;
  documentTypes: string;
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
}

const DOCUMENTS: Array<[DocumentType, string]> = [
  ["packing_slip", "Packing slip"],
  ["invoice", "Invoice"],
  ["pick_list", "Pick list"],
  ["credit_note", "Credit note (refunds)"],
];

export function ChangePanel({
  setup,
  onChange,
  presets,
  onSavePreset,
}: {
  setup: PrintSetup;
  onChange: (setup: PrintSetup) => void;
  presets: PresetOption[];
  onSavePreset: (name: string) => void;
}) {
  const [presetName, setPresetName] = useState("");
  const set = (patch: Partial<PrintSetup>) => onChange({ ...setup, ...patch });
  const toggleDocument = (doc: DocumentType, checked: boolean) =>
    set({
      documents: checked
        ? [...setup.documents.filter((d) => d !== doc), doc]
        : setup.documents.filter((d) => d !== doc),
    });

  return (
    <s-section heading="Print setup">
      <s-stack gap="base">
        <s-grid
          gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))"
          gap="base"
          alignItems="start"
        >
          <s-stack gap="small-100">
            <s-text type="strong">Documents</s-text>
            {DOCUMENTS.map(([doc, label]) => (
              <s-checkbox
                key={doc}
                label={label}
                {...checkedProp(setup.documents.includes(doc))}
                onChange={(e) => toggleDocument(doc, eventChecked(e))}
              />
            ))}
          </s-stack>
          <s-select
            label="Paper size"
            value={setup.paperSize}
            onChange={(e) => set({ paperSize: eventValue(e) as PaperSize })}
          >
            <PaperOptions />
          </s-select>
        </s-grid>

        {presets.length > 0 ? (
          <s-select
            label="Saved preset"
            value=""
            placeholder="Choose a preset…"
            onChange={(e) => {
              const preset = presets.find((p) => p.id === eventValue(e));
              if (preset) {
                onChange({
                  documents: preset.documentTypes.split(",").filter(Boolean),
                  paperSize: preset.paperSize,
                  sortBy: preset.sortBy,
                  pickListMode: preset.pickListMode,
                  byFulfilment: preset.byFulfilment,
                });
              }
            }}
          >
            <s-option value="">Choose a preset…</s-option>
            {presets.map((p) => (
              <s-option key={p.id} value={p.id}>
                {p.name}
              </s-option>
            ))}
          </s-select>
        ) : null}

        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>
            Advanced
          </summary>
          <s-stack gap="base">
            <s-grid
              gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))"
              gap="base"
              alignItems="start"
            >
              <s-select
                label="Sort orders by"
                value={setup.sortBy}
                onChange={(e) => set({ sortBy: eventValue(e) as SortBy })}
              >
                <s-option value="age">Oldest first</s-option>
                <s-option value="courier">Courier</s-option>
                <s-option value="cod">COD first</s-option>
                <s-option value="sku">First SKU</s-option>
              </s-select>
              <s-select
                label="Pick list"
                value={setup.pickListMode}
                onChange={(e) =>
                  set({ pickListMode: eventValue(e) as PickListMode })
                }
              >
                <s-option value="consolidated">One list for all orders</s-option>
                <s-option value="per_order">One list per order</s-option>
              </s-select>
            </s-grid>
            <s-switch
              label="Only print shipped items"
              {...checkedProp(setup.byFulfilment)}
              onChange={(e) => set({ byFulfilment: eventChecked(e) })}
            />
          </s-stack>
        </details>

        <s-stack direction="inline" gap="small-100" alignItems="end">
          <s-text-field
            label="Preset name"
            value={presetName}
            placeholder="e.g. Morning COD"
            onInput={(e) => setPresetName(eventValue(e))}
            onChange={(e) => setPresetName(eventValue(e))}
          />
          <s-button
            type="button"
            variant="secondary"
            onClick={() => {
              if (presetName.trim()) {
                onSavePreset(presetName.trim());
                setPresetName("");
              }
            }}
          >
            Save as preset
          </s-button>
        </s-stack>
      </s-stack>
    </s-section>
  );
}

export function PrintBar({
  selectedCount,
  setup,
  printing,
  onChangeClick,
  onPrintClick,
}: {
  selectedCount: number;
  setup: PrintSetup;
  printing: boolean;
  onChangeClick: () => void;
  /** Return false to stop the form submitting (nothing selected). */
  onPrintClick: () => boolean;
}) {
  return (
    <div className="orders-print-bar">
      <s-stack direction="inline" gap="small-100" alignItems="center">
        <s-text type="strong">
          {selectedCount} order{selectedCount === 1 ? "" : "s"} selected
        </s-text>
        <s-text color="subdued">
          {setupSummary(setup.documents, paperLabel(setup.paperSize))}
        </s-text>
        <s-button type="button" variant="tertiary" onClick={onChangeClick}>
          Change
        </s-button>
      </s-stack>
      <s-button
        type="submit"
        variant="primary"
        icon="print"
        onClick={(e) => {
          if (!onPrintClick()) e.preventDefault();
        }}
      >
        {printing
          ? "Preparing print…"
          : `Print ${selectedCount} order${selectedCount === 1 ? "" : "s"}`}
      </s-button>
    </div>
  );
}
