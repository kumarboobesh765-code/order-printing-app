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

/** Read value/checked off a Polaris form-control event (null-safe,
 *  capture synchronously — see lib/events.ts). */
export { eventChecked, eventValue } from "../lib/events";

/** "2026-12-23T10:30:00.000Z" -> "23 Dec 2026, 10:30 AM" (local time). */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  return d.toLocaleString(undefined, {
    day: "numeric", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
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

/** Usage meter: plan badge, big usage number, limit visual. */
export function UsageMeter({
  usage, limit, planName,
}: { usage: number; limit: number | null; planName?: string }) {
  const remaining = limit === null ? null : Math.max(0, limit - usage);
  const tone = limit === null ? "success"
    : usage >= limit ? "critical" : usage >= limit * 0.8 ? "warning" : "success";
  return (
    <div className="ui-usage">
      <s-stack direction="inline" gap="small-100" alignItems="center" justifyContent="space-between">
        {planName ? <s-badge tone="info">{planName} plan</s-badge> : <span />}
        <s-text color="subdued">This month</s-text>
      </s-stack>
      <div className="ui-usage-number">
        {usage}
        <span className="ui-usage-limit">{limit === null ? " / unlimited" : ` / ${limit}`}</span>
      </div>
      <div className="ui-usage-label">printed orders</div>
      {limit === null ? (
        <s-badge tone="success" icon="check">No monthly limit</s-badge>
      ) : (
        <s-stack gap="small-500">
          <s-progress value={Math.min(usage, limit)} max={limit} tone={tone}
            accessibilityLabel={`Monthly usage: ${usage} of ${limit} printed orders`} />
          <s-text color="subdued">
            {remaining && remaining > 0 ? `${remaining} orders left this month`
              : "Limit reached — printing pauses until next month or an upgrade. Never auto-charged."}
          </s-text>
        </s-stack>
      )}
    </div>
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

