import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";

// Embedded-app print submission.
//
// A plain <form target="_blank"> opens /app/print in a new tab WITHOUT the
// App Bridge session token, so authenticate.admin fails there and the tab
// renders blank. Instead the print HTML is fetched with the session token
// in the Authorization header, then printed from a Blob URL.
//
// Two modes:
// - "tab" (default, manual prints): open a blank tab synchronously on
//   submit (popup blockers allow it during the user gesture), then
//   navigate it to the Blob URL and drive window.print() from here.
//   The print document itself runs no script (strict CSP), so the
//   parent is the only printer driver. onSuccess fires once the tab
//   is open.
// - "iframe" (Print station auto-print): print from a hidden,
//   sandboxed iframe on this page — no popup for the browser to
//   block, and the parent can hear the dialog close. The sandbox is
//   minimal: allow-same-origin (parent print()/afterprint access to
//   the Blob document) + allow-modals (the print dialog), never
//   allow-scripts, so template HTML cannot execute. onAfterPrint
//   fires when the print dialog closes (Print OR Cancel —
//   afterprint is not proof of printing).
//   If iframe printing is blocked (no content window, load failure,
//   print() throws), it falls back to a print tab; if that is blocked
//   too, onError fires so the station can fail the batch with Retry.

declare global {
  interface Window {
    shopify?: {
      idToken: () => Promise<string>;
    };
  }
}

export interface PrintPreparedInfo {
  /** Templates the merchant continued without after a render
   *  failure, so callers can drop them from the remembered setup. */
  continueWithoutTemplateIds: string[];
  /** PrintJob recorded awaiting_confirmation for this batch. */
  printJobId: string | null;
}

interface PrintFormProps {
  children:
    | ReactNode
    | ((printing: boolean, errorBanner: ReactNode) => ReactNode);
  style?: CSSProperties;
  mode?: "tab" | "iframe";
  // Ask "Did it print?" after the dialog closes (default). The
  // print station turns this off: its queue Yes/No answers instead.
  askConfirmation?: boolean;
  // Where the error banner renders: "form" (default, above the
  // children) or "children" (handed to the render prop so a modal
  // can place it inside the dialog instead of behind it).
  errorPlacement?: "form" | "children";
  // Tab mode: print tab opened. Iframe mode: print handed to browser.
  onSuccess?: () => void;
  // The print HTML was fetched and recorded server-side (a PrintJob
  // exists), even if the dialog is then cancelled or blocked.
  onPrepared?: (info: PrintPreparedInfo) => void;
  // Iframe mode: the print dialog closed (afterprint). Not proof the
  // documents printed — callers confirm with the merchant unless
  // silent/kiosk printing is on.
  onAfterPrint?: () => void;
  // The merchant answered "Did it print?" for the prepared job.
  onConfirmation?: (answer: "yes" | "no" | "later", jobId: string) => void;
  onError?: (message: string) => void;
  // A custom template failed to render; nothing was printed or
  // recorded and the banner offers to continue without it. Separate
  // from onError so the station does not fail its claimed batch.
  onTemplateFailure?: (message: string) => void;
  onPrintingChange?: (printing: boolean) => void;
}

const IFRAME_LOAD_TIMEOUT_MS = 15_000;
// Grace period after print() returns for afterprint to arrive before
// treating the dialog as closed (some browsers return from print()
// before firing it; Chrome blocks in print() until the dialog closes).
const AFTERPRINT_GRACE_MS = 1_500;

export function PrintForm({
  children,
  style,
  mode = "tab",
  askConfirmation = true,
  errorPlacement = "form",
  onSuccess,
  onPrepared,
  onAfterPrint,
  onConfirmation,
  onError,
  onTemplateFailure,
  onPrintingChange,
}: PrintFormProps) {
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A custom template failed to render server-side: keep the exact
  // submission so the merchant can continue without that template
  // (nothing was printed or recorded yet).
  const [continueWithout, setContinueWithout] = useState<{
    formData: FormData;
    templateIds: string[];
  } | null>(null);
  // Manual print prepared server-side (awaiting_confirmation): after
  // the dialog closes, ask "Did it print?" Yes/No/Later. Unanswered
  // jobs stay unconfirmed and answerable in Print history.
  const [pendingConfirmation, setPendingConfirmation] = useState<string | null>(null);
  const [confirmationMessage, setConfirmationMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const busyRef = useRef(false);

  useEffect(
    () => () => {
      cleanupRef.current?.();
    },
    [],
  );

  useEffect(() => {
    onPrintingChange?.(printing);
  }, [printing, onPrintingChange]);

  const fail = (message: string) => {
    setError(message);
    onError?.(message);
  };

  /** Drive printing in a tab the parent opened: navigate it to the
   *  Blob URL, wait for load, call print() from here (the document
   *  is CSP-locked and runs no script of its own). Resolves true
   *  once the dialog closes / the tab is closed, false if the tab
   *  was popup-blocked. */
  const driveTabPrint = (
    printWindow: Window,
    url: string,
  ): Promise<boolean> =>
    new Promise((resolve) => {
      onSuccess?.();
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        window.clearInterval(poll);
        onAfterPrint?.();
        resolve(true);
      };
      let attached = false;
      const poll = window.setInterval(() => {
        if (printWindow.closed) {
          settle();
          return;
        }
        try {
          if (!attached && printWindow.document.readyState === "complete") {
            attached = true;
            printWindow.addEventListener("afterprint", settle);
            printWindow.focus();
            // Match the old in-document delay so layout/fonts and
            // logo images are ready before the dialog snapshots.
            window.setTimeout(() => {
              try {
                printWindow.print();
                // Grace period for afterprint, as in iframe mode,
                // so the form never stays stuck "printing".
                window.setTimeout(settle, AFTERPRINT_GRACE_MS);
              } catch {
                settle();
              }
            }, 350);
          }
        } catch {
          // Cross-origin while navigating; keep polling.
        }
      }, 250);
      cleanupRef.current = () => window.clearInterval(poll);
      try {
        if (printWindow.location.href !== url) {
          printWindow.location.href = url;
        }
      } catch {
        printWindow.location.href = url;
      }
    });

  /** Fallback when iframe printing is blocked: a print tab. */
  const printInTab = (url: string): Promise<boolean> => {
    const printWindow = window.open(url, "_blank");
    if (!printWindow) return Promise.resolve(false);
    return driveTabPrint(printWindow, url);
  };

  /** Print the fetched HTML from the hidden iframe. */
  const printInIframe = (url: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const iframe = iframeRef.current;
      if (!iframe) {
        reject(new Error("Print frame unavailable."));
        return;
      }
      let settled = false;
      let graceTimer: number | undefined;
      const cleanup = () => {
        window.clearTimeout(loadTimer);
        if (graceTimer) window.clearTimeout(graceTimer);
        iframe.removeEventListener("load", onLoad);
        try {
          iframe.contentWindow?.removeEventListener("afterprint", onAfter);
        } catch {
          // Frame already gone; nothing to detach.
        }
      };
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };
      const onAfter = () =>
        settle(() => {
          onAfterPrint?.();
          resolve();
        });
      const onLoad = () => {
        window.clearTimeout(loadTimer);
        // Match the tab flow's settle delay so layout/fonts are ready.
        window.setTimeout(() => {
          if (settled) return;
          try {
            const win = iframe.contentWindow;
            if (!win) throw new Error("Print frame was blocked.");
            win.addEventListener("afterprint", onAfter);
            win.focus();
            onSuccess?.();
            win.print();
            // print() returned: the dialog has closed (Chrome) or is
            // closing. Give afterprint a grace period, then treat the
            // dialog as closed so the batch is not stuck "printing".
            graceTimer = window.setTimeout(onAfter, AFTERPRINT_GRACE_MS);
          } catch (e) {
            settle(() =>
              reject(
                e instanceof Error ? e : new Error("Iframe printing blocked."),
              ),
            );
          }
        }, 350);
      };
      const loadTimer = window.setTimeout(() => {
        settle(() => reject(new Error("Print frame did not load.")));
      }, IFRAME_LOAD_TIMEOUT_MS);
      cleanupRef.current = cleanup;
      iframe.addEventListener("load", onLoad);
      iframe.src = url;
    });

  const execute = async (
    formData: FormData,
    printWindow: Window | null,
  ): Promise<void> => {
    setPrinting(true);
    setError(null);
    try {
      const token = await window.shopify?.idToken();
      if (!token) {
        throw new Error(
          "Could not get a Shopify session token. Reopen the app inside Shopify admin and try again.",
        );
      }
      const response = await fetch("/app/print", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const html = await response.text();
      if (!response.ok) {
        // Custom-template failure: name it and offer to continue
        // without it instead of failing the batch (the station must
        // not mark claimed orders failed for a fixable template).
        try {
          const payload = JSON.parse(html) as {
            code?: string;
            error?: string;
            continueWithoutTemplateIds?: string[];
          };
          if (
            payload.code === "template_render_failed" &&
            payload.continueWithoutTemplateIds?.length
          ) {
            printWindow?.close();
            const message =
              payload.error ??
              "A custom template could not be rendered. Nothing was printed.";
            setError(message);
            onTemplateFailure?.(message);
            setContinueWithout({
              formData,
              templateIds: payload.continueWithoutTemplateIds,
            });
            return;
          }
        } catch {
          // Plain-text error below.
        }
        throw new Error(html || `Print failed (HTTP ${response.status}).`);
      }
      setContinueWithout(null);
      const preparedJobId = response.headers.get("X-Print-Job-Id");
      const needsConfirmation =
        response.headers.get("X-Print-Confirmation") ===
        "awaiting_confirmation";
      onPrepared?.({
        continueWithoutTemplateIds: formData
          .getAll("continueWithoutTemplateIds")
          .map(String),
        printJobId: preparedJobId,
      });
      const url = URL.createObjectURL(
        new Blob([html], { type: "text/html; charset=utf-8" }),
      );
      // Give the frame/tab time to load before releasing the blob.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (mode === "iframe") {
        try {
          await printInIframe(url);
        } catch {
          // Iframe printing blocked — fall back to a print tab.
          if (!(await printInTab(url))) {
            throw new Error(
              "Your browser blocked printing on this page and blocked the fallback print tab. Allow popups for this app, check the printer, then Retry.",
            );
          }
        }
      } else if (printWindow && !printWindow.closed) {
        await driveTabPrint(printWindow, url);
      } else if (!(await printInTab(url))) {
        throw new Error(
          "Your browser blocked the print tab. Allow popups for this app and try again.",
        );
      }
      // Dialog closed (Print or Cancel — afterprint cannot tell):
      // only the merchant knows, so ask. Station prints are
      // confirmed on the AutoPrintJob queue, not here.
      if (askConfirmation && needsConfirmation && preparedJobId) {
        setPendingConfirmation(preparedJobId);
        setConfirmationMessage(null);
      }
    } catch (e) {
      printWindow?.close();
      fail(e instanceof Error ? e.message : "Print failed. Try again.");
    } finally {
      busyRef.current = false;
      setPrinting(false);
      if (iframeRef.current) iframeRef.current.src = "about:blank";
    }
  };

  const openPrintTab = (): Window | null => {
    if (mode !== "tab") return null;
    const printWindow = window.open("", "_blank");
    if (printWindow) {
      printWindow.document.write(
        "<!doctype html><title>Preparing print…</title><p style=\"font-family:sans-serif;padding:24px\">Preparing your print documents…</p>",
      );
      printWindow.document.close();
    }
    return printWindow;
  };

  const answerConfirmation = async (answer: "yes" | "no" | "later") => {
    if (!pendingConfirmation || confirming) return;
    setConfirming(true);
    try {
      const token = await window.shopify?.idToken();
      if (!token) throw new Error("Could not get a Shopify session token.");
      const formData = new FormData();
      formData.set("jobId", pendingConfirmation);
      formData.set("answer", answer);
      const response = await fetch("/app/print/confirm", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: string;
        error?: string;
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? "Could not save your answer.");
      }
      const answeredJobId = pendingConfirmation;
      setPendingConfirmation(null);
      onConfirmation?.(answer, answeredJobId);
      setConfirmationMessage(
        answer === "yes"
          ? "Marked as printed."
          : answer === "no"
            ? "Marked as did not print — the orders stay in your to-print queue."
            : "Left unconfirmed — you can answer later in Print history.",
      );
    } catch (e) {
      // Keep the question up so the answer is not lost.
      setError(
        e instanceof Error
          ? `${e.message} Did it print? Please answer again.`
          : "Could not save your answer. Did it print? Please answer again.",
      );
    } finally {
      setConfirming(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    const formData = new FormData(event.currentTarget);
    // Open the tab now, while we still have the click gesture (tab mode).
    const printWindow = openPrintTab();
    if (mode === "iframe") {
      // Iframe mode drives window.print() itself; flag the job as
      // station/automation-sourced for history.
      formData.set("embeddedPrint", "true");
    }
    await execute(formData, printWindow);
  };

  const handleContinueWithout = async () => {
    if (!continueWithout || busyRef.current) return;
    busyRef.current = true;
    const formData = new FormData();
    for (const [key, value] of continueWithout.formData.entries()) {
      formData.append(key, value);
    }
    for (const id of continueWithout.templateIds) {
      formData.append("continueWithoutTemplateIds", id);
    }
    const printWindow = openPrintTab();
    setContinueWithout(null);
    await execute(formData, printWindow);
  };

  const errorBanner = error ? (
    <s-banner tone="critical" heading="Printing did not start">
      <s-stack gap="small-100">
        <s-text>{error}</s-text>
        {continueWithout ? (
          <s-button
            type="button"
            variant="secondary"
            onClick={handleContinueWithout}
          >
            Continue without the failed template
            {continueWithout.templateIds.length === 1 ? "" : "s"}
          </s-button>
        ) : null}
      </s-stack>
    </s-banner>
  ) : null;

  const confirmationBanner = pendingConfirmation ? (
    <s-banner tone="info" heading="Did it print?">
      <s-stack gap="small-100">
        <s-text>
          The print dialog closed, but that does not prove anything
          printed. Did these documents print?
        </s-text>
        <s-stack direction="inline" gap="small-100">
          <s-button
            type="button"
            variant="primary"
            onClick={() => void answerConfirmation("yes")}
          >
            Yes, it printed
          </s-button>
          <s-button
            type="button"
            variant="secondary"
            onClick={() => void answerConfirmation("no")}
          >
            No, it did not print
          </s-button>
          <s-button
            type="button"
            variant="tertiary"
            onClick={() => void answerConfirmation("later")}
          >
            Not sure yet
          </s-button>
        </s-stack>
      </s-stack>
    </s-banner>
  ) : confirmationMessage ? (
    <s-banner tone="success" heading={confirmationMessage} />
  ) : null;

  return (
    <form method="post" action="/app/print" onSubmit={handleSubmit} style={style}>
      {errorPlacement === "form" ? errorBanner : null}
      {confirmationBanner}
      {mode === "iframe" ? (
        <iframe
          ref={iframeRef}
          sandbox="allow-same-origin allow-modals"
          title="Print documents"
          aria-hidden="true"
          tabIndex={-1}
          style={{
            position: "fixed",
            left: "-10000px",
            top: 0,
            width: "800px",
            height: "600px",
            border: 0,
            opacity: 0,
            pointerEvents: "none",
          }}
        />
      ) : null}
      {typeof children === "function"
        ? children(printing, errorBanner)
        : children}
    </form>
  );
}
