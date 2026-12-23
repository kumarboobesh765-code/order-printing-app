import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { getStorage, verifyDownloadToken } from "../lib/storage.server";

// Expiring signed download link (private storage; token is shop+doc
// scoped and time-limited). No session needed for the link itself.
export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  // Narrow interface: generated Prisma client in the build VM is
  // stale (engine download network-blocked); Render/CI generate it.
  const downloadDb = db as unknown as {
    document: {
      findUnique: (args: unknown) => Promise<{
        id: string; shopId: string; status: string; fileKey: string | null;
        contentType: string; fileName: string | null;
      } | null>;
    };
  };
  const doc = await downloadDb.document.findUnique({ where: { id: params.documentId ?? "" } });
  if (!doc || doc.status !== "ready" || !doc.fileKey) return new Response("Document not found or not ready.", { status: 404 });
  if (!verifyDownloadToken(doc.id, doc.shopId, token)) return new Response("This download link has expired. Open Documents in the app for a new link.", { status: 403 });
  const data = await getStorage().get(doc.fileKey);
  return new Response(new Uint8Array(data), { headers: {
    "Content-Type": doc.contentType,
    "Content-Disposition": `attachment; filename="${(doc.fileName ?? "document.pdf").replaceAll('"', "")}"`,
    "Cache-Control": "private, no-store",
  }});
};
