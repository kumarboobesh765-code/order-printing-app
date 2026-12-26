import { useEffect, useRef, useState } from "react";
import type { PrintSetup } from "../../lib/orders-page";
import {
  countPrintDocuments,
  groupPrintTemplates,
  printButtonLabel,
  printDialogTitle,
  setupFromPreset,
  toggleTemplateInSetup,
  validatePrintDialog,
  type PrintDialogOrder,
  type PrintDialogTemplate,
  type SavedPrintPreset,
} from "../../lib/print-dialog";
import { DOCUMENT_LABELS } from "../../lib/printable-templates";
import { PrintForm, type PrintPreparedInfo } from "../print-form";
import {
  PaperOptions,
  checkedProp,
  disabledProp,
  eventChecked,
  eventValue,
  loadingProp,
} from "../ui";

// Orders print dialog (Task 5): a Polaris modal titled
// "Print N orders". Only templates turned on in Settings ("Show
// when printing") appear, grouped by document type with a Custom
// label on library templates; the page ticks the last setup used
// on this device, else Settings' "Selected by default". Paper sits
// below the templates; sort / pick-list type / "Only print shipped
// items" / saved presets live in "More options", closed by default.
// The main action counts the documents that will actually print
// (credit notes only for orders with refunds). A failed print keeps
// the dialog and every choice; the dialog closes only after the
// browser print window closes, and the page then offers
// "Didn't print? Print again" — afterprint is not proof of printing.

export const PRINT_DIALOG_CSS = `
.print-dialog-group{border:0;margin:0;padding:0;min-width:0}
.print-dialog-group legend{font-weight:600;padding:0;margin-bottom:4px}
.print-dialog-template{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-height:44px;padding:2px 0}
.print-dialog-more summary{cursor:pointer;font-weight:600;min-height:44px;display:flex;align-items:center}
.print-dialog-more summary:focus-visible{outline:2px solid #005bd3;outline-offset:2px;border-radius:4px}
.print-dialog-validation:focus{outline:2px solid #005bd3;outline-offset:2px;border-radius:8px}
@media (max-width:640px){
  .print-dialog-template{min-height:48px}
}
`;

type ModalElement = HTMLElementTagNameMap["s-modal"];

export function PrintDialog({
  open,
  onOpenChange,
  orderIds,
  orders,
  templates,
  setup,
  onSetupChange,
  presets,
  documentDefaultTemplateIds,
  onSavePreset,
  presetSaving,
  isReprint,
  onPrepared,
  onAfterPrint,
  onConfirmation,
  onError,
  onTemplateFailure,
  onPrintingChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Snapshot of the selection taken when the dialog opened. */
  orderIds: string[];
  orders: PrintDialogOrder[];
  /** Templates shown when printing only (Settings). */
  templates: PrintDialogTemplate[];
  setup: PrintSetup;
  onSetupChange: (setup: PrintSetup) => void;
  presets: SavedPrintPreset[];
  documentDefaultTemplateIds: Record<string, string | null>;
  onSavePreset: (name: string) => void;
  presetSaving: boolean;
  /** Verified reprint (only after a confirmed print). Retries of an
   *  unconfirmed batch print normally — usage counts once per
   *  order per month, so they are not charged twice. */
  isReprint: boolean;
  onPrepared: (info: PrintPreparedInfo) => void;
  onAfterPrint: () => void;
  onConfirmation?: (answer: "yes" | "no" | "later", jobId: string) => void;
  onError: (message: string) => void;
  onTemplateFailure: (message: string) => void;
  onPrintingChange: (printing: boolean) => void;
}) {
  const modalRef = useRef<ModalElement>(null);
  const shownRef = useRef(false);
  const validationRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [presetMessage, setPresetMessage] = useState<string | null>(null);
  const wasPresetSaving = useRef(false);

  // Keep the Polaris modal in sync with the page's open state:
  // Escape / backdrop / close button report through onHide, while
  // the page closes it after the print window closes and reopens
  // it if a print fails after the merchant dismissed it mid-load.
  useEffect(() => {
    const modal = modalRef.current;
    if (!modal) return;
    if (!open && shownRef.current) modal.hideOverlay?.();
    if (!open || shownRef.current) return;
    // The Polaris script may still be loading on a slow connection:
    // retry briefly until the element upgrades and can show.
    let attempts = 0;
    let timer: number | undefined;
    const show = () => {
      if (shownRef.current) return;
      if (typeof modal.showOverlay === "function") {
        modal.showOverlay();
      } else if (attempts < 50) {
        attempts += 1;
        timer = window.setTimeout(show, 100);
      }
    };
    show();
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (wasPresetSaving.current && !presetSaving) {
      setPresetMessage("Preset saved. Find it under Saved presets above.");
    }
    wasPresetSaving.current = presetSaving;
  }, [presetSaving]);

  const selectedTemplates = templates.filter((t) =>
    setup.templateIds.includes(t.id),
  );
  const documentCount = countPrintDocuments(orders, selectedTemplates, setup);
  const validation = validatePrintDialog({
    shownTemplates: templates,
    selectedTemplates,
    orders,
  });
  const title = printDialogTitle(orderIds.length);

  const changeSetup = (next: PrintSetup, fromPreset = false) => {
    if (!fromPreset) setSelectedPresetId("");
    onSetupChange(next);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (
      !name ||
      setup.templateIds.length === 0 ||
      presetSaving ||
      isPrinting
    ) {
      return;
    }
    setPresetMessage(null);
    onSavePreset(name);
    setPresetName("");
  };

  // Enter must not submit (print) from a checkbox/switch/preset
  // name; Space toggles, Enter in the preset name saves the preset.
  // (Listener on the wrapper: the Polaris controls are the
  // interactive elements, the wrapper only guards form submission.)
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const tag = (event.target as HTMLElement).tagName;
      if (tag === "S-TEXT-FIELD") {
        event.preventDefault();
        savePreset();
      } else if (tag === "S-CHECKBOX" || tag === "S-SWITCH") {
        event.preventDefault();
      }
    };
    content.addEventListener("keydown", onKeyDown);
    return () => content.removeEventListener("keydown", onKeyDown);
  });

  return (
    <PrintForm
      mode="iframe"
      errorPlacement="children"
      onPrepared={onPrepared}
      onAfterPrint={onAfterPrint}
      onConfirmation={onConfirmation}
      onError={onError}
      onTemplateFailure={onTemplateFailure}
      onPrintingChange={(next) => {
        setIsPrinting(next);
        onPrintingChange(next);
      }}
    >
      {(printing, errorBanner) => (
        <s-modal
          ref={modalRef}
          id="print-orders-dialog"
          heading={title}
          accessibilityLabel={title}
          size="base"
          onShow={() => {
            shownRef.current = true;
          }}
          onHide={() => {
            shownRef.current = false;
            onOpenChange(false);
          }}
        >
          <style>{PRINT_DIALOG_CSS}</style>
          {orderIds.map((id) => (
            <input key={id} type="hidden" name="orderIds" value={id} />
          ))}
          {setup.templateIds.map((id) => (
            <input key={id} type="hidden" name="templateIds" value={id} />
          ))}
          <input type="hidden" name="paperSize" value={setup.paperSize} />
          <input type="hidden" name="sortBy" value={setup.sortBy} />
          <input type="hidden" name="pickListMode" value={setup.pickListMode} />
          {setup.byFulfilment ? (
            <input type="hidden" name="byFulfilment" value="on" />
          ) : null}
          {isReprint ? (
            <input type="hidden" name="isReprint" value="true" />
          ) : null}

          <div ref={contentRef}>
            <s-stack gap="base">
              {errorBanner}

              {validation ? (
                <div
                  ref={validationRef}
                  className="print-dialog-validation"
                  tabIndex={-1}
                  role="alert"
                >
                  <s-banner
                    tone={
                      validation.code === "choose_template"
                        ? "critical"
                        : "warning"
                    }
                  >
                    <s-stack gap="small-100">
                      <s-text>{validation.message}</s-text>
                      {validation.code === "no_templates_turned_on" ? (
                        <s-link href="/app/settings#templates-shown-when-printing">
                          Open Settings → Templates shown when printing
                        </s-link>
                      ) : null}
                    </s-stack>
                  </s-banner>
                </div>
              ) : null}

              {templates.length > 0 ? (
                <s-stack gap="base">
                  {groupPrintTemplates(templates).map((group) => (
                    <fieldset
                      key={group.documentType}
                      className="print-dialog-group"
                    >
                      <legend>{DOCUMENT_LABELS[group.documentType]}</legend>
                      {group.templates.map((template) => (
                        <div key={template.id} className="print-dialog-template">
                          <s-checkbox
                            label={template.name}
                            accessibilityLabel={`${DOCUMENT_LABELS[group.documentType]} template ${template.name}${template.kind === "custom" ? ", custom" : ""}`}
                            {...checkedProp(
                              setup.templateIds.includes(template.id),
                            )}
                            {...disabledProp(printing)}
                            onChange={(e) =>
                              changeSetup(
                                toggleTemplateInSetup(
                                  setup,
                                  templates,
                                  template.id,
                                  eventChecked(e),
                                ),
                              )
                            }
                          />
                          {template.kind === "custom" ? (
                            <s-badge tone="neutral">Custom</s-badge>
                          ) : null}
                        </div>
                      ))}
                    </fieldset>
                  ))}
                </s-stack>
              ) : null}

              <s-select
                label="Paper size"
                value={setup.paperSize}
                {...disabledProp(printing)}
                onChange={(e) =>
                  changeSetup({ ...setup, paperSize: eventValue(e) })
                }
              >
                <PaperOptions />
              </s-select>

              <div aria-live="polite">
                <s-text color="subdued">
                  {documentCount} document{documentCount === 1 ? "" : "s"}{" "}
                  for {orderIds.length} order
                  {orderIds.length === 1 ? "" : "s"}
                  {selectedTemplates.some(
                    (t) => t.documentType === "credit_note",
                  )
                    ? " — credit notes only print for orders with refunds"
                    : ""}
                  .
                </s-text>
              </div>

              <details className="print-dialog-more">
                <summary>More options</summary>
                <s-stack gap="base">
                  <s-grid
                    gridTemplateColumns="repeat(auto-fit, minmax(170px, 1fr))"
                    gap="base"
                    alignItems="start"
                  >
                    <s-select
                      label="Sort orders by"
                      value={setup.sortBy}
                      {...disabledProp(printing)}
                      onChange={(e) =>
                        changeSetup({ ...setup, sortBy: eventValue(e) })
                      }
                    >
                      <s-option value="age">Oldest first</s-option>
                      <s-option value="courier">Courier</s-option>
                      <s-option value="cod">COD first</s-option>
                      <s-option value="sku">First SKU</s-option>
                    </s-select>
                    <s-select
                      label="Pick list type"
                      value={setup.pickListMode}
                      {...disabledProp(printing)}
                      onChange={(e) =>
                        changeSetup({
                          ...setup,
                          pickListMode: eventValue(e),
                        })
                      }
                    >
                      <s-option value="consolidated">
                        One list for all orders
                      </s-option>
                      <s-option value="per_order">One list per order</s-option>
                    </s-select>
                  </s-grid>

                  <s-switch
                    label="Only print shipped items"
                    details="Packing slips print per shipment, with only that shipment's items."
                    {...checkedProp(setup.byFulfilment)}
                    {...disabledProp(printing)}
                    onChange={(e) =>
                      changeSetup({
                        ...setup,
                        byFulfilment: eventChecked(e),
                      })
                    }
                  />

                  <s-stack gap="small-100">
                    <s-text type="strong">Saved presets</s-text>
                    {presets.length > 0 ? (
                      <s-select
                        label="Saved preset"
                        labelAccessibilityVisibility="exclusive"
                        value={selectedPresetId}
                        {...disabledProp(printing)}
                        onChange={(e) => {
                          const presetId = eventValue(e);
                          setSelectedPresetId(presetId);
                          const preset = presets.find(
                            (p) => p.id === presetId,
                          );
                          if (preset) {
                            changeSetup(
                              setupFromPreset(
                                preset,
                                templates,
                                documentDefaultTemplateIds,
                              ),
                              true,
                            );
                          }
                        }}
                      >
                        <s-option value="">Choose a preset…</s-option>
                        {presets.map((preset) => (
                          <s-option key={preset.id} value={preset.id}>
                            {preset.name}
                          </s-option>
                        ))}
                      </s-select>
                    ) : (
                      <s-text color="subdued">
                        No saved presets yet. Save this setup below to reuse
                        it.
                      </s-text>
                    )}
                    <s-stack
                      direction="inline"
                      gap="small-100"
                      alignItems="end"
                    >
                      <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                        <s-text-field
                          label="Preset name"
                          value={presetName}
                          placeholder="e.g. Morning COD"
                          {...disabledProp(printing || presetSaving)}
                          onInput={(e) => setPresetName(eventValue(e))}
                          onChange={(e) => setPresetName(eventValue(e))}
                        />
                      </div>
                      <s-button
                        type="button"
                        variant="secondary"
                        {...disabledProp(
                          printing ||
                            presetSaving ||
                            !presetName.trim() ||
                            setup.templateIds.length === 0,
                        )}
                        {...loadingProp(presetSaving)}
                        onClick={savePreset}
                      >
                        {presetSaving ? "Saving preset…" : "Save as preset"}
                      </s-button>
                    </s-stack>
                    {presetMessage ? (
                      <div aria-live="polite">
                        <s-text color="subdued">{presetMessage}</s-text>
                      </div>
                    ) : null}
                  </s-stack>
                </s-stack>
              </details>
            </s-stack>
          </div>

          <s-button
            slot="secondary-actions"
            type="button"
            variant="secondary"
            {...disabledProp(printing)}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </s-button>
          <s-button
            slot="primary-action"
            type="submit"
            variant="primary"
            icon="print"
            {...disabledProp(printing)}
            {...loadingProp(printing)}
            onClick={(e) => {
              if (printing || validation) {
                e.preventDefault();
                if (validation) validationRef.current?.focus();
              }
            }}
          >
            {printButtonLabel(documentCount, printing)}
          </s-button>
        </s-modal>
      )}
    </PrintForm>
  );
}
