// Headless Chromium PDF rendering (worker only, never web request).
// puppeteer-core + system Chromium (CHROMIUM_PATH). Graceful clear
// error when Chromium is not installed (e.g. free web tier).
//
// Hardening (Phase 1 security):
// - JavaScript disabled in the page; request interception allows
//   only data:/about: — file://, http(s):, blob:, ws: all abort, so
//   template HTML can never read local files or reach the network
//   from inside Chromium. A strict CSP meta backs this up.
// - Remote images are fetched by Node (never by Chromium) over
//   https only, with the connection pinned to a DNS-validated
//   public IP (anti DNS-rebinding), TLS verified against the
//   hostname, no redirects, and a streaming size cap.
// - Chromium's own sandbox stays ON. Some container hosts cannot
//   provide user namespaces / the setuid sandbox helper; only then
//   may the operator set CHROMIUM_ALLOW_NO_SANDBOX=true (documented
//   in DEPLOY.md) to retry with --no-sandbox. The container runs as
//   a non-root user either way (see Dockerfile).
import { existsSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { printCss, escapeHtml, PRINT_DOCUMENT_CSP, type RenderedDocument } from "./documents.ts";
import { pdfExtraCss, pdfFooterTemplate, pdfPageSpec, remoteImageUrlAllowed, isPrivateIp, MAX_REMOTE_IMAGE_BYTES, REMOTE_IMAGE_TIMEOUT_MS } from "./pdf.ts";
import type { PaperSize, TemplateSettings } from "./types.ts";

export function chromiumPath(): string | null {
  const candidates = [process.env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"].filter(Boolean) as string[];
  return candidates.find((c) => existsSync(c)) ?? null;
}
export const CHROMIUM_UNAVAILABLE = "PDF generation is not available yet. Browser printing and HTML ZIP export still work.";

type DnsLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

/**
 * Resolve a hostname and return one public IP to connect to.
 * Fails closed: if ANY answer is private/reserved the name is
 * rejected (mixed answers are a rebinding signal), so the IP that
 * was checked is the IP that gets connected to.
 */
export async function resolvePublicIp(
  hostname: string,
  lookupFn: DnsLookup = (host) => lookup(host, { all: true }),
): Promise<{ address: string; family: number }> {
  const literal = hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(literal);
  if (literalFamily) {
    if (isPrivateIp(literal)) throw new Error("private IP blocked");
    return { address: literal, family: literalFamily };
  }
  const records = await lookupFn(hostname);
  if (records.length === 0) throw new Error("DNS returned no addresses");
  if (records.some((r) => isPrivateIp(r.address))) {
    throw new Error("private IP in DNS answer blocked");
  }
  return records[0];
}

/** Read a body with a hard streaming cap: abort the moment the
 *  limit is exceeded instead of buffering the whole response. */
export async function readBodyWithLimit(
  body: AsyncIterable<Buffer | Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("size limit exceeded");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp",
  "image/bmp", "image/avif",
]);

function sniffImageType(buf: Buffer): string | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf.subarray(0, 6).toString("ascii").startsWith("GIF8")) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.length >= 2 && buf.subarray(0, 2).toString("ascii") === "BM") return "image/bmp";
  return null;
}

/**
 * Fetch one https image with the connection pinned to the validated
 * IP. TLS SNI + certificate verification still use the hostname
 * (servername), so pinning does not weaken TLS. No redirects: a
 * redirect target would need the full validation dance again, and
 * logo/product CDNs serve images directly.
 */
async function fetchRemoteImage(url: string): Promise<string> {
  if (!remoteImageUrlAllowed(url)) throw new Error("blocked URL");
  const parsed = new URL(url);
  const pinned = await resolvePublicIp(parsed.hostname);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        servername: isIP(parsed.hostname.replace(/^\[|\]$/g, "")) ? undefined : parsed.hostname,
        // Pin the connection to the validated IP: DNS is never
        // re-queried between the check and the connect, so a
        // rebinding answer cannot swap in a private address.
        lookup: (_host, _options, callback) => {
          callback(null, pinned.address, pinned.family);
        },
        headers: {
          accept: "image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif",
          "user-agent": "Prinvera-PDF/1.0",
        },
        timeout: REMOTE_IMAGE_TIMEOUT_MS,
      },
      (res) => {
        void (async () => {
          try {
            if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
            const declared = Number(res.headers["content-length"] || 0);
            if (declared > MAX_REMOTE_IMAGE_BYTES) throw new Error("size limit exceeded");
            const headerType = (res.headers["content-type"] || "")
              .split(";")[0].trim().toLowerCase();
            const buf = await readBodyWithLimit(res, MAX_REMOTE_IMAGE_BYTES);
            const type = ALLOWED_IMAGE_TYPES.has(headerType)
              ? headerType
              : sniffImageType(buf);
            if (!type) throw new Error("not an allowed image type");
            resolve(`data:${type};base64,${buf.toString("base64")}`);
          } catch (error) {
            res.destroy();
            reject(error instanceof Error ? error : new Error("image fetch failed"));
          }
        })();
      },
    );
    req.on("timeout", () => req.destroy(new Error("image fetch timed out")));
    req.on("error", reject);
    req.end();
  });
}

/** Inline remote https images with SSRF/size/time limits; drop others. */
export async function inlineRemoteImages(html: string): Promise<string> {
  const urls = [...new Set(
    [...html.matchAll(/<img[^>]+src=(?:"(https?:[^"]+)"|'(https?:[^']+)')/gi)]
      .map((m) => m[1] ?? m[2]),
  )];
  let out = html;
  for (const url of urls.slice(0, 20)) {
    let replacement = "";
    try {
      replacement = await fetchRemoteImage(url);
    } catch { replacement = ""; }
    out = out.split(url).join(replacement);
  }
  // Strip any remaining non-data img srcs (http, file, blocked,
  // overflow past the cap): Chromium must never fetch anything.
  return out.replace(
    /<img([^>]+)src=(?:"(?!data:)[^"]*"|'(?!data:)[^']*')/gi,
    '<img$1src=""',
  );
}

export function pdfHtml(docs: RenderedDocument[], paperSize: PaperSize, settings: TemplateSettings, title: string): string {
  const csp = PRINT_DOCUMENT_CSP.replace("img-src https: data:", "img-src data:");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="${csp}" /><title>${escapeHtml(title)}</title><style>${printCss(paperSize, settings.accentColour, settings.designTheme ?? "classic")}${pdfExtraCss()}</style></head><body class="paper-${paperSize}">${docs.map((d) => d.html).join("\n")}</body></html>`;
}

async function launchChromium(exe: string) {
  const puppeteer = (await import("puppeteer-core")).default;
  const baseArgs = [
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--mute-audio",
  ];
  try {
    // Sandbox ON (default): renderer isolation for merchant HTML.
    return await puppeteer.launch({ executablePath: exe, headless: true, args: baseArgs });
  } catch (error) {
    if (process.env.CHROMIUM_ALLOW_NO_SANDBOX !== "true") throw error;
    // Explicit operator opt-in for hosts without user namespaces /
    // setuid sandbox helper (see DEPLOY.md). JS stays off, request
    // interception and CSP still apply, container is non-root.
    console.warn(
      "[pdf] Chromium sandbox unavailable and CHROMIUM_ALLOW_NO_SANDBOX=true; " +
      "retrying with --no-sandbox. Fix host sandboxing if possible.",
    );
    return puppeteer.launch({
      executablePath: exe, headless: true,
      args: [...baseArgs, "--no-sandbox", "--disable-setuid-sandbox"],
    });
  }
}

export async function renderPdf(html: string, paperSize: PaperSize): Promise<Buffer> {
  const exe = chromiumPath();
  if (!exe) throw new Error(CHROMIUM_UNAVAILABLE);
  const browser = await launchChromium(exe);
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      // Only inline data and the blank page itself. file://,
      // http(s):, blob:, ws: — everything else aborts.
      if (url.startsWith("data:") || url.startsWith("about:")) void req.continue();
      else void req.abort();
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
