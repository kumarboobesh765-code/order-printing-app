// Pure PDF helpers (no server imports) — unit-tested in smoke tests.
import type { PaperSize } from "./types.ts";

export interface PdfPageSpec { widthMm: number; heightMm: number | null; }
export const PDF_PAGE_SPECS: Record<string, PdfPageSpec> = {
  a4: { widthMm: 210, heightMm: 297 },
  a5: { widthMm: 148, heightMm: 210 },
  letter: { widthMm: 216, heightMm: 279 },
  legal: { widthMm: 216, heightMm: 356 },
  thermal_4x6: { widthMm: 101.6, heightMm: 152.4 },
  label_3x5: { widthMm: 76.2, heightMm: 127 },
  receipt_80mm: { widthMm: 80, heightMm: null },
  roll_76mm: { widthMm: 76, heightMm: null },
  thermal_58mm: { widthMm: 58, heightMm: null },
};
export function pdfPageSpec(paper: PaperSize | string): PdfPageSpec {
  return PDF_PAGE_SPECS[paper] ?? PDF_PAGE_SPECS.a4;
}
/** Extra CSS for PDF: repeated table headers, no split rows, system Noto fonts (installed in Docker via fonts-noto-core: rupee, Hindi/Devanagari, Tamil, European). */
export function pdfExtraCss(): string {
  return `
  body{font-family:"Noto Sans","Noto Sans Devanagari","Noto Sans Tamil","DejaVu Sans",Arial,sans-serif}
  table.items thead{display:table-header-group}
  table.items tr{break-inside:avoid;page-break-inside:avoid}
  .doc{break-after:page;page-break-after:always}
  .doc:last-child{break-after:auto;page-break-after:auto}`;
}
export function pdfFooterTemplate(): string {
  return `<div style="font-size:8px;color:#666;width:100%;text-align:center;font-family:Arial">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`;
}
/** SSRF guard: only https, no private/loopback/link-local hosts/IPs. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || a >= 224;
  }
  const lower = ip.toLowerCase();
  return lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") ||
    lower.startsWith("fd") || lower.startsWith("::ffff:127.") || lower.startsWith("::ffff:10.") ||
    lower.startsWith("::ffff:192.168.");
}
export function remoteImageUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^[\d.]+$/.test(host) || host.includes(":")) return !isPrivateIp(host.replace(/^\[|\]$/g, ""));
    return true;
  } catch { return false; }
}
export const MAX_REMOTE_IMAGE_BYTES = 2 * 1024 * 1024;
export const REMOTE_IMAGE_TIMEOUT_MS = 5000;
export function retentionCutoff(days: number, now = new Date()): Date {
  const d = Math.min(365, Math.max(1, Math.floor(days) || 30));
  return new Date(now.getTime() - d * 86400000);
}
export function shouldRunInBackground(documentCount: number): boolean {
  return documentCount > 20;
}
export function documentFileName(orderName: string, type: string, templateName: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
  return `${clean(orderName)}-${clean(type.replaceAll("_", "-"))}-${clean(templateName)}.pdf`;
}
