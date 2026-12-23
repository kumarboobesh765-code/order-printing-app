// In-app sidebar navigation (mirrors the Shopify App Bridge nav in
// routes/app.tsx — both stay, so merchants can use whichever is in
// reach). Pure data + active-state logic, smoke-testable.

export interface AppNavItem {
  href: string;
  label: string;
  /** One-line hint shown under the label / as a tooltip. */
  hint: string;
  /** Inline SVG path (24×24, stroke) drawn by the sidebar. */
  iconPath: string;
}

export const APP_NAV_ITEMS: AppNavItem[] = [
  {
    href: "/app",
    label: "Home",
    hint: "Setup, usage and recent prints",
    iconPath: "M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5M9.5 21v-6h5v6",
  },
  {
    href: "/app/orders",
    label: "Orders queue",
    hint: "Pick orders and bulk-print",
    iconPath: "M4 6h16M4 12h16M4 18h10M18.5 16.5l2 2 3.5-4",
  },
  {
    href: "/app/templates",
    label: "Templates",
    hint: "Designs, paper and custom code",
    iconPath: "M5 3h14v18H5zM5 8h14M9 12h6M9 16h4",
  },
  {
    href: "/app/history",
    label: "Print history",
    hint: "Reprint any single document",
    iconPath: "M4 5a8 8 0 1 1-1 6M3 4v5h5M12 8v5l3.5 2",
  },
  {
    href: "/app/station",
    label: "Print station",
    hint: "Auto-print new orders, no clicks",
    iconPath: "M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z",
  },
  {
    href: "/app/plans",
    label: "Plans",
    hint: "Free, Basic and Pro",
    iconPath: "M4 8h16v11H4zM4 8l2-4h12l2 4M4 13h16",
  },
  {
    href: "/app/settings",
    label: "Settings",
    hint: "Print defaults and auto-print",
    iconPath: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.06-.4.1-.8.1-1.2Z",
  },
];

/** Active when the path is the item itself or nested under it.
 *  Home (/app) is exact-only so it doesn't light up everywhere. */
export function isNavActive(pathname: string, href: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (href === "/app") return path === "/app";
  return path === href || path.startsWith(`${href}/`);
}

export function activeNavItem(pathname: string): AppNavItem | null {
  return APP_NAV_ITEMS.find((item) => isNavActive(pathname, item.href)) ?? null;
}
