import type { ReactNode } from "react";
import { PAPER_OPTIONS, paperOption } from "../lib/types";

// Shared presentation helpers for the admin pages (Polaris web components).
//
// React 18 renders boolean props on custom elements as attributes with the
// literal value, e.g. checked={false} -> checked="false". Polaris boolean
// attributes are presence-based, so a present-but-"false" attribute can read
// as true. Spread these helpers so false means the attribute is absent:
//   <s-checkbox {...checkedProp(isChecked)} />
//   <s-button {...disabledProp(isDisabled)} {...loadingProp(isLoading)} />

export function checkedProp(
  checked: boolean,
): { checked: true } | Record<string, never> {
  return checked ? { checked: true } : {};
}

export function disabledProp(
  disabled: boolean,
): { disabled: true } | Record<string, never> {
  return disabled ? { disabled: true } : {};
}

export function loadingProp(
  loading: boolean,
): { loading: true } | Record<string, never> {
  return loading ? { loading: true } : {};
}

export function indeterminateProp(
  indeterminate: boolean,
): { indeterminate: true } | Record<string, never> {
  return indeterminate ? { indeterminate: true } : {};
}

/** Read value/checked off a Polaris form-control event (null-safe,
 *  capture synchronously — see lib/events.ts). */
export { eventChecked, eventValue } from "../lib/events";

/** "2026-12-23T10:30:00.000Z" -> "2026-12-23 10:30" (as before, no TZ shift). */
export function formatDateTime(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export function formatDate(iso: string): string {
  return iso.slice(0, 10);
}

/** Format a decimal-string amount with its currency, e.g. "₹999.00". */
export function formatMoney(
  amount: string | null | undefined,
  currency: string,
): string {
  if (amount === null || amount === undefined || amount === "") return "—";
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${currency} ${amount}`;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

export function paperLabel(paperSize: string): string {
  return paperOption(paperSize).label;
}

/** Every paper size as select options, grouped by plain-language
 *  labels with a "use this when" hint — same list everywhere
 *  (orders, settings, templates preview, station). */
export function PaperOptions() {
  return (
    <>
      {PAPER_OPTIONS.map((option) => (
        <s-option key={option.value} value={option.value}>
          {option.label} — {option.hint}
        </s-option>
      ))}
    </>
  );
}

export function documentLabel(documentType: string): string {
  return documentType
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** "pick_list,packing_slip" -> "Pick list, Packing slip" */
export function documentListLabel(documentTypes: string): string {
  return documentTypes.split(",").map(documentLabel).join(", ");
}

/** "PARTIALLY_FULFILLED" -> "Partially fulfilled" */
export function statusLabel(status: string): string {
  const words = status.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function fulfilmentTone(
  status: string,
): "success" | "warning" | "info" | "neutral" {
  const s = status.toUpperCase();
  if (s === "FULFILLED") return "success";
  if (s.includes("PARTIAL")) return "warning";
  if (s === "UNFULFILLED") return "info";
  return "neutral";
}

/** Usage meter + caption for a plan limit (null limit = unlimited). */
export function UsageMeter({
  usage,
  limit,
  planName,
}: {
  usage: number;
  limit: number | null;
  planName?: string;
}) {
  if (limit === null) {
    return (
      <s-stack gap="small-100">
        {planName ? (
          <s-stack direction="inline" gap="small-100" alignItems="center">
            <s-badge tone="info">{planName}</s-badge>
            <s-text>{usage} printed orders this month · unlimited</s-text>
          </s-stack>
        ) : (
          <s-text>{usage} printed orders this month · unlimited</s-text>
        )}
      </s-stack>
    );
  }
  const remaining = Math.max(0, limit - usage);
  const tone =
    usage >= limit ? "critical" : usage >= limit * 0.8 ? "warning" : "success";
  return (
    <s-stack gap="small-100">
      {planName ? (
        <s-stack direction="inline" gap="small-100" alignItems="center">
          <s-badge tone="info">{planName}</s-badge>
          <s-text>
            {usage} / {limit} printed orders this month
          </s-text>
        </s-stack>
      ) : (
        <s-text>
          {usage} / {limit} printed orders this month
        </s-text>
      )}
      <s-progress
        value={Math.min(usage, limit)}
        max={limit}
        tone={tone}
        accessibilityLabel={`Monthly usage: ${usage} of ${limit} printed orders`}
      />
      <s-text color="subdued">
        {remaining > 0
          ? `${remaining} orders left this month.`
          : "Limit reached — printing pauses until next month or an upgrade. You are never auto-charged."}
      </s-text>
    </s-stack>
  );
}

/** Hero banner (Home / Station). Styles: components/ui-styles ui-* CSS. */
export function Hero({
  eyebrow,
  title,
  sub,
  children,
}: {
  eyebrow: string;
  title: string;
  sub: string;
  children?: ReactNode;
}) {
  return (
    <div className="ui-hero">
      <div className="ui-eyebrow">{eyebrow}</div>
      <div className="ui-hero-title">{title}</div>
      <div className="ui-hero-sub">{sub}</div>
      {children}
    </div>
  );
}

export function StatCard({ value, label }: { value: string; label: string }) {
  return (
    <div className="ui-stat">
      <div className="ui-stat-value">{value}</div>
      <div className="ui-stat-label">{label}</div>
    </div>
  );
}

/** Soft intro strip at the top of a page section. */
export function PageIntro({ title, text }: { title: string; text: string }) {
  return (
    <div className="ui-intro">
      <div className="ui-intro-title">{title}</div>
      <div className="ui-intro-text">{text}</div>
    </div>
  );
}

export function ActionCard({
  href,
  icon,
  title,
  text,
}: {
  href: string;
  icon: string;
  title: string;
  text: string;
}) {
  return (
    <a className="ui-action-card" href={href}>
      <span className="ui-action-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ui-action-title">{title}</span>
      <div className="ui-action-text">{text}</div>
    </a>
  );
}

/** Loading placeholder rows (skeleton shimmer). */
export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" style={{ display: "grid", gap: 10 }}>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="ui-skeleton"
          style={{ width: `${92 - i * 14}%` }}
        />
      ))}
    </div>
  );
}
