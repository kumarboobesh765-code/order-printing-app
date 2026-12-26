import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";
import { escapeHtml, printCss } from "../lib/documents";
import {
  parseSnapshotPayload,
  renderSnapshot,
} from "../lib/document-snapshot";
import { zipSafeName } from "../lib/zip";

// Download the exact issued copy (latest snapshot version) of an
// invoice/credit note as a standalone HTML file. Authenticated and
// scoped to this shop. Issued copies are kept while the app is
// installed and deleted on shop/redact after uninstall, so this is
// how merchants export them before uninstalling (see Documents).
export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const shopId = shop.id;

  const issuedDb = db as unknown as {
    document: {
      findFirst: (args: unknown) => Promise<{
        id: string;
        type: string;
        number: string | null;
        orderName: string | null;
        version: number;
      } | null>;
    };
    documentSnapshot: {
      findFirst: (args: unknown) => Promise<{
        version: number;
        dataJson: string;
      } | null>;
    };
  };
  const doc = await issuedDb.document.findFirst({
    where: { id: params.documentId ?? "", shopId, kind: "issued" },
    select: { id: true, type: true, number: true, orderName: true, version: true },
  });
  if (!doc) {
    return new Response("Issued document not found for this shop.", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const snapshot = await issuedDb.documentSnapshot.findFirst({
    where: { documentId: doc.id, shopId },
    orderBy: { version: "desc" },
    select: { version: true, dataJson: true },
  });
  const payload = snapshot ? parseSnapshotPayload(snapshot.dataJson) : null;
  if (!snapshot || !payload) {
    return new Response("The issued copy could not be read.", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const title = `${doc.type.replaceAll("_", " ")} ${doc.orderName ?? ""}`.trim();
  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
    `<title>${escapeHtml(title)}</title>` +
    `<style>${printCss("a4", payload.settings.accentColour, payload.settings.designTheme ?? "classic")}</style>` +
    `</head><body class="paper-a4">${renderSnapshot(payload)}</body></html>`;
  const fileName =
    `${zipSafeName(doc.orderName ?? "order")}-${zipSafeName(doc.type)}` +
    `-issued-v${snapshot.version}.html`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store",
    },
  });
};
