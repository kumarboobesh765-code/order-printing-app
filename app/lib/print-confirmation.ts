// Manual-print confirmation (Phase 3 task 1): preparing a print
// batch is not proof it printed — the browser dialog can be
// cancelled, the printer can jam, the tab can close. A manual
// PrintJob therefore starts awaiting_confirmation and the merchant
// answers "Did it print?" after the dialog closes:
//   Yes   -> printed (reprint for a verified reprint)
//   No    -> not_printed (order stays in the to-print queue)
//   Later -> unconfirmed (explicit "not sure yet"; still answerable
//            from Print history, as is a job left awaiting because
//            the browser closed before the question was answered)
// Print-station batches answer through the AutoPrintJob queue's
// own Yes/No (linked via AutoPrintJob.printJobId) instead of a
// second prompt; silent printing answers Yes automatically.
// Pure helpers — smoke-tested directly, no server imports.

export const CONFIRMATION_ANSWERS = ["yes", "no", "later"] as const;
export type ConfirmationAnswer = (typeof CONFIRMATION_ANSWERS)[number];

export function isConfirmationAnswer(
  value: string,
): value is ConfirmationAnswer {
  return (CONFIRMATION_ANSWERS as readonly string[]).includes(value);
}

/** Status a freshly prepared PrintJob is recorded with. */
export function initialPrintJobStatus(input: {
  embeddedPrint: boolean;
  isReprint: boolean;
}): string {
  void input;
  return "awaiting_confirmation";
}

/** True while the merchant has not answered Yes/No yet. */
export function isAwaitingConfirmation(status: string): boolean {
  return status === "awaiting_confirmation" || status === "unconfirmed";
}

/**
 * Next status for an answer, or null when the answer must not
 * change the job (already answered, exported, or a bogus answer) —
 * duplicate/late answers are no-ops, never flips.
 */
export function statusAfterConfirmation(
  status: string,
  answer: string,
  isReprint: boolean,
): string | null {
  if (!isAwaitingConfirmation(status)) return null;
  if (!isConfirmationAnswer(answer)) return null;
  if (answer === "yes") return isReprint ? "reprint" : "printed";
  if (answer === "no") return "not_printed";
  return "unconfirmed";
}

/** Merchant-facing label for a PrintJob status. */
export function printConfirmationLabel(status: string): string {
  switch (status) {
    case "awaiting_confirmation":
      return "Unconfirmed — awaiting confirmation";
    case "unconfirmed":
      return "Unconfirmed";
    case "not_printed":
      return "Did not print";
    case "printed":
      return "Printed";
    case "reprint":
      return "Reprinted";
    case "exported":
      return "Exported";
    default:
      return status.replace(/_/g, " ");
  }
}
