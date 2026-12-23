import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { branding } from "../config/branding";
import { APP_NAV_ITEMS, isNavActive } from "../lib/navigation";

// In-app left sidebar (Home … Settings) inside the embedded app, in
// addition to the Shopify App Bridge nav (s-app-nav in routes/app.tsx).
// Desktop: dark sidebar, collapsible to icons. Mobile: top bar with a
// horizontally scrolling pill nav. Links preserve the embedded query
// string (host/shop) so navigation never drops the Shopify session.

const SHELL_CSS = `
  .app-shell { display: flex; align-items: stretch; min-height: 100vh;
    background: #f6f6f7; color: #1a1a1a;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
      Helvetica, Arial, sans-serif; }
  .app-sidebar { position: sticky; top: 0; height: 100vh; flex: 0 0 auto;
    width: 232px; display: flex; flex-direction: column; gap: 4px;
    padding: 16px 12px; box-sizing: border-box; overflow-y: auto;
    overflow-x: hidden;
    background: linear-gradient(180deg, #17181c 0%, #101114 100%);
    color: #e8e9ec; transition: width .18s ease; z-index: 20; }
  .app-sidebar.is-collapsed { width: 72px; padding-left: 10px; padding-right: 10px; }
  .app-brand { display: flex; align-items: center; gap: 10px;
    padding: 4px 8px 14px; min-height: 40px; }
  .app-brand-mark { flex: 0 0 auto; width: 34px; height: 34px;
    display: grid; place-items: center; border-radius: 9px;
    background: #008060; color: #fff; font-weight: 800; font-size: 15px; }
  .app-brand-text { min-width: 0; flex: 1 1 auto; }
  .app-brand-name { display: block; font-weight: 700; font-size: 15px;
    line-height: 1.2; white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis; }
  .app-brand-sub { display: block; font-size: 12px; color: #9ea3ad;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-collapsed .app-brand-text, .is-collapsed .app-nav-label,
  .is-collapsed .app-nav-hint, .is-collapsed .app-collapse-label { display: none; }
  .app-nav { display: flex; flex-direction: column; gap: 2px; }
  .app-nav-link { display: flex; align-items: center; gap: 11px;
    padding: 9px 10px; border-radius: 9px; color: #c9ccd3;
    text-decoration: none; line-height: 1.25; }
  .app-nav-link:hover { background: rgba(255,255,255,.07); color: #fff; }
  .app-nav-link:focus-visible { outline: 2px solid #4cc2ff; outline-offset: 1px; }
  .app-nav-link.is-active { background: rgba(255,255,255,.13); color: #fff;
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.08); }
  .app-nav-icon { flex: 0 0 auto; display: grid; place-items: center;
    width: 22px; height: 22px; }
  .app-nav-text { min-width: 0; flex: 1 1 auto; }
  .app-nav-label { display: block; font-size: 14.5px; font-weight: 550;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-active .app-nav-label { font-weight: 700; }
  .app-nav-hint { display: block; font-size: 11.5px; color: #8b9099;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-active .app-nav-hint { color: #b9bdc6; }
  .app-sidebar-foot { margin-top: auto; padding-top: 12px;
    border-top: 1px solid rgba(255,255,255,.09); }
  .app-collapse { display: flex; align-items: center; gap: 11px; width: 100%;
    padding: 9px 10px; border: 0; border-radius: 9px; cursor: pointer;
    background: transparent; color: #c9ccd3; font: inherit; font-size: 14px;
    text-align: left; }
  .app-collapse:hover { background: rgba(255,255,255,.07); color: #fff; }
  .app-main { flex: 1 1 auto; min-width: 0; -webkit-font-smoothing: antialiased; }
  .app-main ::selection { background: #bfe3d8; }
  .app-mobile-bar { display: none; }
  @media (max-width: 860px) {
    .app-shell { flex-direction: column; }
    .app-sidebar { position: sticky; top: 0; height: auto; width: 100%;
      flex-direction: row; align-items: center; gap: 10px;
      padding: 10px 12px; overflow: visible; }
    .app-sidebar.is-collapsed { width: 100%; }
    .app-brand { padding: 0; min-height: 0; flex: 0 0 auto; }
    .app-brand-sub { display: none; }
    .is-collapsed .app-brand-text { display: block; }
    .app-nav { flex-direction: row; gap: 6px; overflow-x: auto;
      padding-bottom: 2px; scrollbar-width: none; }
    .app-nav::-webkit-scrollbar { display: none; }
    .app-nav-link { flex: 0 0 auto; padding: 7px 11px; border-radius: 999px; }
    .app-nav-hint { display: none; }
    .is-collapsed .app-nav-label { display: inline; }
    .app-sidebar-foot { display: none; }
  }
`;

function NavIcon({ path }: { path: string }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  // Remember the merchant's collapse choice on this device.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time device preference read after mount (SSR-safe)
      setCollapsed(window.localStorage.getItem("app-nav-collapsed") === "1");
    } catch {
      // Storage unavailable in some embedded contexts — default open.
    }
  }, []);
  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      try {
        window.localStorage.setItem("app-nav-collapsed", prev ? "0" : "1");
      } catch {
        // Non-fatal.
      }
      return !prev;
    });
  };

  return (
    <div className="app-shell">
      <style>{SHELL_CSS}</style>
      <aside
        className={`app-sidebar${collapsed ? " is-collapsed" : ""}`}
        aria-label="App navigation"
      >
        <div className="app-brand">
          <span className="app-brand-mark" aria-hidden="true">
            {branding.appName.charAt(0)}
          </span>
          <span className="app-brand-text">
            <span className="app-brand-name">{branding.appName}</span>
            <span className="app-brand-sub">Print station</span>
          </span>
        </div>
        <nav className="app-nav">
          {APP_NAV_ITEMS.map((item) => {
            const active = isNavActive(location.pathname, item.href);
            return (
              <Link
                key={item.href}
                to={{ pathname: item.href, search: location.search }}
                className={`app-nav-link${active ? " is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                title={collapsed ? item.label : item.hint}
              >
                <span className="app-nav-icon">
                  <NavIcon path={item.iconPath} />
                </span>
                <span className="app-nav-text">
                  <span className="app-nav-label">{item.label}</span>
                  <span className="app-nav-hint">{item.hint}</span>
                </span>
              </Link>
            );
          })}
        </nav>
        <div className="app-sidebar-foot">
          <button
            type="button"
            className="app-collapse"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <span className="app-nav-icon" aria-hidden="true">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path
                  d={
                    collapsed
                      ? "M9 5l7 7-7 7"
                      : "M15 5l-7 7 7 7"
                  }
                />
              </svg>
            </span>
            <span className="app-collapse-label">Collapse</span>
          </button>
        </div>
      </aside>
      <main className="app-main">{children}</main>
    </div>
  );
}
