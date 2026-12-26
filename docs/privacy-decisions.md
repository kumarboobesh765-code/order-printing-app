# Privacy decisions — Prinvera

Recorded 2026-12-26 (Phase 2 privacy). These are product decisions
implemented in code; they are **not legal advice** and still need
legal review before public launch (see "Legal review" below).

## Issued invoice / credit-note copies: kept while installed

Decision: exact issued-document snapshots (`DocumentSnapshot`,
including customer name, addresses, email, notes, tags, custom
attributes and any customer GSTIN correction as issued) are kept
for the whole duration of installation, with no automatic expiry.
Reasons:

- A reprint must reproduce the document exactly as issued, even
  after the order or template changes; corrections create new
  versions and old versions stay for old reprints.
- Invoices/credit notes are accounting records merchants may need
  for tax/audit periods that outlast any short retention window
  the app could pick for them.

Boundaries that still apply:

- `customers/redact`: customer-identifying fields are scrubbed
  from snapshots for the listed orders (amounts/items/order id
  and name remain as the accounting record).
- `shop/redact` (after uninstall): stored files are deleted
  first, then all shop rows including issued documents and
  snapshots. Nothing is retained after a completed shop/redact.
- Generated PDF/ZIP files are separate from issued copies and
  expire after the merchant's retention setting (30 days default).
- Compiled customer data-request exports expire after 30 days.

Merchant warning: the Documents page tells merchants to export before uninstall — download issued copies they need for their
records, because shop/redact deletion cannot be undone. Each
issued document there has a "Download issued copy" link
(authenticated, shop-scoped).

## Legal review

Needs legal review before launch, specifically:

- Whether keeping issued snapshots for the duration of
  installation (rather than a fixed period) is acceptable for the
  markets/GST record-keeping rules merchants operate under, and
  what the privacy policy must say about it.
- Whether scrubbed snapshots + invoice-number assignments kept
  after `customers/redact` (order id/name, amounts, items) are an
  acceptable accounting-record retention.
- The draft `/privacy` page as a whole (marked draft in the app).

Until that review happens, the retention above is the implemented
decision and the privacy page describes it as-is.
