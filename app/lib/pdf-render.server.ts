// Headless Chromium PDF rendering (worker only, never web request).
// puppeteer-core + system Chromium (CHROMIUM_PATH). Graceful clear
// error when Chromium is not installed (e.g. free web tier).
import { existsSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { printCss, escapeHtml, type RenderedDocument } from "./documents";
import { pdfExtraCss, pdfFooterTemplate, pdfPageSpec, remoteImageUrlAllowed, isPrivateIp, MAX_REMOTE_IMAGE_BYTES, REMOTE_IMAGE_TIMEOUT_MS } from "./pdf";
import type { PaperSize, TemplateSettings } from "./types";

export function chromiumPath(): string | null {
  const candidates = [process.env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"].filter(Boolean) as string[];
  return candidates.find((c) => existsSync(c)) ?? null;
}
export const CHROMIUM_UNAVAILABLE = "PDF rendering is not available on this server yet (Chromium/worker not installed). Browser printing and HTML ZIP export still work.";

/** Inline remote https images with SSRF/size/time limits; drop others. */
export async function inlineRemoteImages(html: string): Promise<string> {
  const urls = [...new Set([...html.matchAll(/<img[^>]+src="(https?:[^"]+)"/gi)].map((m) => m[1]))];
  let out = html;
  for (const url of urls.slice(0, 20)) {
    let replacement = "";
    try {
      if (!remoteImageUrlAllowed(url)) throw new Error("blocked");
      const host = new URL(url).hostname;
      if (!/^[\d.]+$/.test(host)) {
        const records = await lookup(host, { all: true });
        if (records.some((r) => isPrivateIp(r.address))) throw new Error("private");
      }
      const res = await fetch(url, { signal: AbortSignal.timeout(REMOTE_IMAGE_TIMEOUT_MS), redirect: "error" });
      const len = Number(res.headers.get("content-length") || 0);
      if (!res.ok || len > MAX_REMOTE_IMAGE_BYTES) throw new Error("size");
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_REMOTE_IMAGE_BYTES) throw new Error("size");
      const type = res.headers.get("content-type") || "image/png";
      if (!type.startsWith("image/")) throw new Error("type");
      replacement = `data:${type};base64,${buf.toString("base64")}`;
    } catch { replacement = ""; }
    out = out.split(url).join(replacement);
  }
  // Strip any remaining remote img srcs (http, blocked, overflow).
  return out.replace(/<img([^>]+)src="https?:[^"]*"/gi, '<img$1src=""');
}

export function pdfHtml(docs: RenderedDocument[], paperSize: PaperSize, settings: TemplateSettings, title: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><style>${printCss(paperSize, settings.accentColour, settings.designTheme ?? "classic")}${pdfExtraCss()}</style></head><body class="paper-${paperSize}">${docs.map((d) => d.html).join("\n")}</body></html>`;
}

export async function renderPdf(html: string, paperSize: PaperSize): Promise<Buffer> {
  const exe = chromiumPath();
  if (!exe) throw new Error(CHROMIUM_UNAVAILABLE);
  const puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({ executablePath: exe, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("data:") || url.startsWith("about:") || url.startsWith("file://")) void req.continue();
      else void req.abort(); // no network from templates (SSRF)
    });
    const inlined = await inlineRemoteImages(html);
    await page.setContent(inlined, { waitUntil: "load", timeout: 30000 });
    const spec = pdfPageSpec(paperSize);
    const pdf = await page.pdf({
      width: `${spec.widthMm}mm`,
      ...(spec.heightMm ? { height: `${spec.heightMm}mm` } : {}),
      printBackground: true, displayHeaderFooter: true,
      headerTemplate: "<span></span>", footerTemplate: pdfFooterTemplate(),
      margin: { top: "10mm", bottom: "14mm", left: "10mm", right: "10mm" },
    });
    return Buffer.from(pdf);
  } finally { await browser.close(); }
}
