import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { ensureShop } from "../lib/settings.server";
import { confirmPrintJob } from "../lib/print-confirmation.server";
import { isConfirmationAnswer } from "../lib/print-confirmation";

// "Did it print?" answer for a manual print job (Phase 3 task 1).
// POST jobId + answer (yes|no|later). Shop-scoped and atomic in
// lib/print-confirmation.server.ts; answering twice never flips a
// settled job. Usage was already counted when the batch was
// prepared — this only records whether it actually printed.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const form = await request.formData();
  const jobId = String(form.get("jobId") ?? "");
  const answer = String(form.get("answer") ?? "");
  if (!jobId || !isConfirmationAnswer(answer)) {
    return Response.json(
      { ok: false, error: "Answer yes, no or later for a print job." },
      { status: 400 },
    );
  }
  const result = await confirmPrintJob(shop.id, jobId, answer);
  if (!result.status) {
    return Response.json(
      { ok: false, error: "Print job not found for this shop." },
      { status: 404 },
    );
  }
  return Response.json(result, { status: result.ok ? 200 : 400 });
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return new Response("POST a print confirmation here.", {
    status: 405,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
