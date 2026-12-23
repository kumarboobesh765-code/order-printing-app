// Server-side support contact: reads SUPPORT_EMAIL from the
// environment (see lib/support.ts for the resolution rules).
import { resolveSupportContact, type SupportContact } from "./support";

let warned = false;

export function getSupportContact(): SupportContact {
  const contact = resolveSupportContact(
    process.env.SUPPORT_EMAIL,
    process.env.NODE_ENV,
  );
  if (contact.setupWarning && !warned) {
    warned = true;
    console.warn(contact.setupWarning);
  }
  return contact;
}
