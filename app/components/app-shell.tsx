import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigation } from "react-router";
import { branding } from "../config/branding";
import { APP_NAV_ITEMS, isNavActive } from "../lib/navigation";

// The single in-app left sidebar (Home … Settings) inside the embedded
// app. No Shopify App Bridge s-app-nav: that duplicated this menu in the
// Shopify admin sidebar, so admin shows only the app name.
// Desktop: dark sidebar, collapsible to icons. Mobile: top bar with a
// horizontally scrolling pill nav. Links preserve the embedded query
// string (host/shop) so navigation never drops the Shopify session.

const SHELL_CSS = `
  .app-shell { display: flex; align-items: stretch; min-height: 100vh;
    background: radial-gradient(1100px 480px at 85% -120px, #dbeafe 0%, rgba(219,234,254,0) 55%), linear-gradient(180deg,#f8fbff,#eef4fc); color: #0f1f3d;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
      Helvetica, Arial, sans-serif; }
  .app-sidebar { position: sticky; top: 0; height: 100vh; flex: 0 0 auto;
    width: 232px; display: flex; flex-direction: column; gap: 4px;
    padding: 16px 12px; box-sizing: border-box; overflow-y: auto;
    overflow-x: hidden;
    background: linear-gradient(180deg, #0a1f44 0%, #06142e 100%);
    color: #eaf2ff; transition: width .18s ease; z-index: 20; }
  .app-sidebar.is-collapsed { width: 72px; padding-left: 10px; padding-right: 10px; }
  .app-brand { display: flex; align-items: center; gap: 10px;
    padding: 4px 8px 14px; min-height: 40px; }
  .app-brand-mark { flex: 0 0 auto; width: 34px; height: 34px;
    display: grid; place-items: center; border-radius: 9px;
    background: linear-gradient(145deg,#3b82f6,#1d4ed8); box-shadow: 0 6px 16px rgba(37,99,235,.45); color: #fff; font-weight: 800; font-size: 15px; }
  .app-brand-text { min-width: 0; flex: 1 1 auto; }
  .app-brand-name { display: block; font-weight: 700; font-size: 15px;
    line-height: 1.2; white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis; }
  .app-brand-sub { display: block; font-size: 12px; color: #9db8dd;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-collapsed .app-brand-text, .is-collapsed .app-nav-label,
  .is-collapsed .app-nav-hint, .is-collapsed .app-collapse-label { display: none; }
  .app-nav { display: flex; flex-direction: column; gap: 2px; }
  .app-nav-link { display: flex; align-items: center; gap: 11px;
    padding: 9px 10px; border-radius: 9px; color: #c7d7f2;
    text-decoration: none; line-height: 1.25; }
  .app-nav-link:hover { background: rgba(255,255,255,.07); color: #fff; }
  .app-nav-link:focus-visible { outline: 2px solid #4cc2ff; outline-offset: 1px; }
  .app-nav-link { position:relative; transition: background .15s ease; }
  .app-nav-link.is-active { background: linear-gradient(90deg, rgba(59,130,246,.42), rgba(255,255,255,.10)); color:#fff;
    box-shadow: inset 0 0 0 1px rgba(255,255,255,.10), 0 4px 14px rgba(0,0,0,.22); }
  .app-nav-link.is-active::before { content:""; position:absolute; left:-12px; top:20%; bottom:20%;
    width:3px; border-radius:99px; background:#60a5fa; }
  .app-nav-icon { flex: 0 0 auto; display: grid; place-items: center;
    width: 22px; height: 22px; }
  .app-nav-text { min-width: 0; flex: 1 1 auto; }
  .app-nav-label { display: block; font-size: 14.5px; font-weight: 550;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-active .app-nav-label { font-weight: 700; }
  .app-nav-hint { display: block; font-size: 11.5px; color: #8fa9cc;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .is-active .app-nav-hint { color: #c2d6f5; }
  .app-sidebar-foot { margin-top: auto; padding-top: 12px;
    border-top: 1px solid rgba(255,255,255,.09); }
  .app-collapse { display: flex; align-items: center; gap: 11px; width: 100%;
    padding: 9px 10px; border: 0; border-radius: 9px; cursor: pointer;
    background: transparent; color: #c7d7f2; font: inherit; font-size: 14px;
    text-align: left; }
  .app-collapse:hover { background: rgba(255,255,255,.07); color: #fff; }
  .app-main { flex: 1 1 auto; min-width: 0; -webkit-font-smoothing: antialiased; }
  .app-main ::selection { background: #bfdbfe; }
  .app-mobile-bar { display: none; }
  /* Design system: shared ui-* helpers (components/ui.tsx) */
  .ui-hero { position:relative; overflow:hidden; border-radius:18px; padding:22px 24px; color:#fff;
    background:linear-gradient(125deg,#071633 0%,#0f3d8f 52%,#2f7de1 130%);
    box-shadow:0 14px 34px rgba(15,61,143,.32); }
  .ui-hero::after { content:""; position:absolute; right:-70px; top:-90px; width:260px; height:260px;
    border-radius:50%; background:radial-gradient(circle,rgba(255,255,255,.28),rgba(255,255,255,0) 65%); pointer-events:none; }
  .ui-eyebrow { font-size:11px; font-weight:800; letter-spacing:.14em; text-transform:uppercase; opacity:.82; }
  .ui-hero-title { font-size:clamp(22px,3vw,30px); font-weight:800; line-height:1.15; margin:6px 0 8px; letter-spacing:-.02em; }
  .ui-hero-sub { font-size:14.5px; line-height:1.55; color:rgba(255,255,255,.88); max-width:640px; }
  .ui-stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin-top:16px; position:relative; z-index:1; }
  .ui-stat { background:rgba(255,255,255,.12); border:1px solid rgba(255,255,255,.20); border-radius:14px; padding:13px 15px; }
  .ui-stat-value { font-size:24px; font-weight:800; line-height:1.1; }
  .ui-stat-label { font-size:12px; color:rgba(255,255,255,.82); margin-top:3px; }
  .ui-actions { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; }
  .ui-action-card { display:block; text-decoration:none; color:#0f1f3d; background:#fff; border:1px solid #dbe7fb;
    border-radius:16px; padding:16px; box-shadow:0 1px 3px rgba(16,24,40,.06);
    transition:transform .15s ease, box-shadow .15s ease, border-color .15s ease; }
  .ui-action-card:hover { transform:translateY(-2px); border-color:#93c5fd; box-shadow:0 12px 26px rgba(16,24,40,.12); }
  .ui-action-card:focus-visible { outline:2px solid #2563eb; outline-offset:2px; }
  .ui-action-icon { width:38px; height:38px; display:grid; place-items:center; border-radius:11px; font-size:19px;
    background:linear-gradient(145deg,#eaf2ff,#dbeafe); margin-bottom:10px; }
  .ui-action-title { font-weight:750; font-size:15px; }
  .ui-action-text { color:#5c6270; font-size:13px; line-height:1.45; margin-top:3px; }
  .ui-intro { border-radius:16px; padding:16px 18px; background:linear-gradient(120deg,#eff6ff,#f8fbff); border:1px solid #dbeafe; }
  .ui-intro-title { font-weight:800; font-size:16px; letter-spacing:-.01em; }
  .ui-intro-text { color:#4c5563; font-size:13.5px; line-height:1.55; margin-top:4px; }
  .ui-plan-card { background:#fff; border:1px solid #dbe7fb; border-radius:18px; padding:20px; height:100%;
    box-shadow:0 1px 3px rgba(16,24,40,.06); display:flex; flex-direction:column; gap:12px; box-sizing:border-box;
    transition:transform .15s ease, box-shadow .15s ease; }
  .ui-plan-card:hover { transform:translateY(-2px); box-shadow:0 14px 30px rgba(16,24,40,.12); }
  .ui-plan-card.is-popular { border:2px solid #2563eb; box-shadow:0 14px 34px rgba(37,99,235,.20); }
  .ui-price { font-size:32px; font-weight:850; letter-spacing:-.03em; line-height:1; }
  .ui-price small { font-size:13px; font-weight:600; color:#5c6270; letter-spacing:0; }
  .ui-check { display:flex; gap:8px; align-items:flex-start; font-size:13.5px; color:#333a45; line-height:1.45; }
  .ui-check::before { content:"✓"; flex:0 0 auto; width:18px; height:18px; display:grid; place-items:center;
    border-radius:50%; background:#eaf2ff; color:#1d4ed8; font-size:11px; font-weight:800; margin-top:1px; }
  .ui-row-card { background:#fff; border:1px solid #dbe7fb; border-radius:14px; padding:13px 15px;
    box-shadow:0 1px 2px rgba(16,24,40,.05); }
  .ui-skeleton { border-radius:12px; min-height:16px;
    background:linear-gradient(90deg,#eceef1 25%,#f7f8f9 50%,#eceef1 75%); background-size:200% 100%;
    animation:ui-shimmer 1.4s infinite; }
  @keyframes ui-shimmer { to { background-position:-200% 0; } }
  @media (prefers-reduced-motion: reduce) {
    .ui-action-card,.ui-plan-card,.app-nav-link { transition:none; }
    .ui-skeleton { animation:none; }
  }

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
  const navigation = useNavigation();
  const isLoading = navigation.state !== "idle";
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
      <main className="app-main" aria-busy={isLoading}>
        {isLoading ? (
          <div style={{ padding: "18px 24px 0" }} aria-hidden="true">
            <div className="ui-skeleton" style={{ height: 26, width: "38%", marginBottom: 12 }} />
            <div className="ui-skeleton" style={{ height: 120 }} />
          </div>
        ) : null}
        {children}
      </main>
    </div>
  );
}
