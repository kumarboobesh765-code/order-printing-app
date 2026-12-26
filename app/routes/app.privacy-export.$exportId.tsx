import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { ensureShop } from "../lib/settings.server";
import { isCustomerExportExpired } from "../lib/privacy";
import {
  deleteCustomerDataExport,
  getCustomerDataExport,
  markCustomerDataExportDownloaded,
} from "../lib/privacy.server";
import { getStorage } from "../lib/storage.server";

// Secure in-app download for a compiled customers/data_request
// export. Authenticated embedded-app session, scoped to this shop,
// and restricted to the store account owner (Shopify sends the
// data request to the owner). No signed/public link exists for
// these exports. Expired exports are deleted, not served.
export const loader = async ({ params, request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);

  const sessionRow = await db.session.findUnique({
    where: { id: session.id },
    select: { accountOwner: true },
  });
  const onlineOwner =
    session.onlineAccessInfo?.associated_user?.account_owner === true;
  if (!sessionRow?.accountOwner && !onlineOwner) {
    return new Response(
      "Only the store account owner can download a customer data " +
        "request export. Ask the account owner to open the app Home page.",
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const record = await getCustomerDataExport(shop.id, params.exportId ?? "");
  if (!record || record.status !== "ready" || typeof record.fileKey !== "string") {
    return new Response("This customer data export is not available.", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (isCustomerExportExpired(new Date(String(record.expiresAt)))) {
    await deleteCustomerDataExport(record).catch(() => undefined);
    return new Response(
      "This customer data export has expired and has been deleted.",
      { status: 410, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const data = await getStorage().get(record.fileKey);
  await markCustomerDataExportDownloaded(String(record.id)).catch(
    () => undefined,
  );
  const fileName = String(record.fileName ?? "customer-data-export.zip")
    .replaceAll('"', "");
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store",
    },
  });
};
