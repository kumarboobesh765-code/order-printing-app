// Shared ui-* styles used by the admin pages (components/ui.tsx and
// page markup). Navigation is Shopify's own s-app-nav (routes/app.tsx)
// — there is no custom in-app sidebar. Page background and text match
// Shopify admin (#f1f1f1 / #303030, ~11.7:1); secondary text #616161
// on white is ~6.2:1 — all text pairs meet WCAG AA (>= 4.5:1).

const UI_CSS = `
  .app-page { min-height: 100vh; background: #f1f1f1; color: #303030;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
      Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; }
  .app-page ::selection { background: #cce0ff; }
  .ui-hero { position:relative; overflow:hidden; border-radius:12px;
    padding:22px 24px; color:#303030; background:#ffffff;
    border:1px solid #e3e3e3; box-shadow:0 1px 0 rgba(0,0,0,.05); }
  .ui-eyebrow { font-size:11px; font-weight:700; letter-spacing:.12em;
    text-transform:uppercase; color:#616161; }
  .ui-hero-title { font-size:clamp(22px,3vw,30px); font-weight:700;
    line-height:1.15; margin:6px 0 8px; letter-spacing:-.02em; }
  .ui-hero-sub { font-size:14.5px; line-height:1.55; color:#4a4a4a;
    max-width:640px; }
  .ui-stats { display:grid;
    grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px;
    margin-top:16px; position:relative; z-index:1; }
  .ui-stat { background:#f7f7f7; border:1px solid #e3e3e3;
    border-radius:12px; padding:13px 15px; }
  .ui-stat-value { font-size:24px; font-weight:700; line-height:1.1; }
  .ui-stat-label { font-size:12px; color:#616161; margin-top:3px; }
  .ui-actions { display:grid;
    grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; }
  .ui-action-card { display:block; text-decoration:none; color:#303030;
    background:#ffffff; border:1px solid #e3e3e3; border-radius:12px;
    padding:16px; box-shadow:0 1px 0 rgba(0,0,0,.05);
    transition:border-color .15s ease, box-shadow .15s ease; }
  .ui-action-card:hover { border-color:#b5b5b5;
    box-shadow:0 2px 6px rgba(0,0,0,.08); }
  .ui-action-card:focus-visible { outline:2px solid #005bd3;
    outline-offset:2px; }
  .ui-action-icon { width:38px; height:38px; display:grid;
    place-items:center; border-radius:8px; font-size:19px;
    background:#f1f1f1; margin-bottom:10px; }
  .ui-action-title { font-weight:650; font-size:15px; }
  .ui-action-text { color:#616161; font-size:13px; line-height:1.45;
    margin-top:3px; }
  .ui-intro { border-radius:12px; padding:16px 18px; background:#f7f7f7;
    border:1px solid #e3e3e3; color:#303030; }
  .ui-intro-title { font-weight:700; font-size:16px; letter-spacing:-.01em; }
  .ui-intro-text { color:#4a4a4a; font-size:13.5px; line-height:1.55;
    margin-top:4px; }
  .ui-plan-card { background:#ffffff; border:1px solid #e3e3e3;
    border-radius:12px; padding:20px; height:100%; color:#303030;
    box-shadow:0 1px 0 rgba(0,0,0,.05); display:flex;
    flex-direction:column; gap:12px; box-sizing:border-box; }
  .ui-plan-card.is-popular { border:2px solid #303030; }
  .ui-price { font-size:32px; font-weight:750; letter-spacing:-.03em;
    line-height:1; }
  .ui-price small { font-size:13px; font-weight:600; color:#616161;
    letter-spacing:0; }
  .ui-check { display:flex; gap:8px; align-items:flex-start;
    font-size:13.5px; color:#303030; line-height:1.45; }
  .ui-check::before { content:"✓"; flex:0 0 auto; width:18px; height:18px;
    display:grid; place-items:center; border-radius:50%;
    background:#ebebeb; color:#303030; font-size:11px; font-weight:700;
    margin-top:1px; }
  .ui-row-card { background:#ffffff; border:1px solid #e3e3e3;
    border-radius:12px; padding:13px 15px;
    box-shadow:0 1px 0 rgba(0,0,0,.05); }
  .ui-usage { background:#f7f7f7; border:1px solid #e3e3e3; border-radius:12px;
    padding:16px; display:flex; flex-direction:column; gap:8px; }
  .ui-usage-number { font-size:36px; font-weight:750; line-height:1; letter-spacing:-.03em; color:#1a1a1a; }
  .ui-usage-limit { font-size:16px; font-weight:600; color:#616161; letter-spacing:0; }
  .ui-usage-label { font-size:13px; color:#616161; margin-top:-4px; }
  .ui-checklist { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:8px;
    font-size:13.5px; color:#303030; }
  .ui-checklist li { display:flex; gap:8px; align-items:flex-start; line-height:1.45; }
  .ui-check-mark { color:#007a5c; font-weight:700; flex:none; }
  @media (prefers-reduced-motion: reduce) {
    .ui-action-card { transition:none; }
  }
`;

export function SharedUiStyles() {
  return <style>{UI_CSS}</style>;
}
