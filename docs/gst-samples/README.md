# GST sample documents (Phase 4)

Sample tax invoices / credit note rendered by the app's own document
renderer with sample data only (supplier "Acme Textiles Pvt Ltd",
GSTINs are format/checksum-valid examples, not real registrations).
Regenerate with:

```powershell
node --experimental-strip-types scripts/generate-gst-samples.mjs
```

| File | Case | Taxable value | GST | Split |
| --- | --- | ---: | ---: | --- |
| `01-same-state-cgst-sgst.html` | Karnataka → Karnataka, goods ₹1,000 + shipping ₹100 @18% | ₹1,100 | ₹198 | CGST ₹99 + SGST ₹99 |
| `02-other-state-igst.html` | Karnataka → Maharashtra | ₹1,100 | ₹198 | IGST ₹198 |
| `03-union-territory-cgst-utgst.html` | Chandigarh → Chandigarh | ₹1,100 | ₹198 | CGST ₹99 + UTGST ₹99 |
| `04-b2b-customer-gstin.html` | B2B, customer GSTIN from order attribute | ₹1,100 | ₹198 | CGST ₹99 + SGST ₹99 |
| `05-b2c-no-gstin.html` | B2C, no customer GSTIN, Karnataka → Tamil Nadu | ₹1,100 | ₹198 | IGST ₹198 |
| `06-discount.html` | ₹1,000 less ₹100 discount, no shipping | ₹900 | ₹162 | CGST ₹81 + SGST ₹81 |
| `07-shipping-taxed.html` | Goods ₹1,000 + shipping ₹500 @18% (SAC 9968) | ₹1,500 | ₹270 | CGST ₹135 + SGST ₹135 |
| `08-mixed-rates.html` | Apparel ₹1,000 @18% (HSN 6109) + book ₹500 @5% (HSN 4901, confirmed tag rule) | ₹1,500 | ₹205 | CGST ₹102.50 + SGST ₹102.50 |
| `09-refund-credit-note.html` | Full refund of the ₹1,000 item, credit note CN-0001 against INV-0001 | ₹1,000 | ₹180 | CGST ₹90 + SGST ₹90 |

Every sample shows: supplier legal name/address/GSTIN, consecutive
series number (≤16 characters), issue date, recipient GSTIN when
B2B, place of supply with state name + code, reverse-charge flag,
per-line description/HSN-SAC/quantity/taxable value/rate/tax split,
HSN/SAC summary, amount in words (Indian numbering), authorised
signatory block, and the disclaimer that the app does not file GST
returns or create government e-invoices.

## Rule references checked

Checked on **2026-12-23** against the CBIC Tax Information Portal
(CGST Rules, 2017):

- **Rule 46 — Tax invoice** (particulars (a)–(s): supplier
  name/address/GSTIN; consecutive serial number ≤16 characters,
  unique for a financial year, letters/numerals/hyphen/slash; issue
  date; recipient name/address/GSTIN if registered; HSN code;
  description; quantity; total value; taxable value after discount;
  rate and amount of central/State/integrated/UT tax; place of
  supply with State name for inter-State supply; delivery address
  where different; reverse charge; signature; IRN QR where Rule
  48(4) e-invoicing applies; Rule 46(s) declaration where it
  applies):
  https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html
- **Rule 53(1A) — Credit/debit notes** (supplier details, nature of
  document, consecutive serial number ≤16 characters unique for a
  financial year, issue date, recipient details, corresponding tax
  invoice serial number + date, taxable value, rate and tax
  credited/debited, signature):
  https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule53_v1.00.html

Implementation choices stricter than the rules: series numbers use
only letters, numbers and hyphens (no slash), so a series is valid
under Rule 46(b)/53(1A)(c) either way.

## Caveats for the accountant to verify

- The app **does not file GST returns, generate IRNs/e-invoices, or
  create e-way bills**. Merchants who must e-invoice under Rule
  48(4) still need the government portal; the Rule 46(s) declaration
  can be switched on in Settings → GST when an accountant says it
  applies.
- HSN/SAC codes and rates are merchant-confirmed (default or tax
  rules); the app never guesses an HSN. Required HSN digit count
  (4 vs 6 by turnover) is the merchant's/accountant's call.
- Place of supply defaults to the shipping state (goods movement
  assumption); services, exports/SEZ, and other special place-of-
  supply cases need a per-order correction with a recorded reason,
  and export/SEZ endorsements are not generated.
- Quantity is shown without a unit/UQC (Shopify orders carry no
  UQC); cess is not calculated. Tax-inclusive and tax-exclusive
  Shopify orders are both handled, and a calculated-vs-Shopify tax
  difference over ₹1 marks the document **Needs review** instead of
  hiding it.
- Delhi, Jammu & Kashmir and Puducherry are treated as CGST+SGST;
  Chandigarh, Dadra and Nagar Haveli and Daman and Diu,
  Lakshadweep, Andaman and Nicobar Islands and Ladakh as
  CGST+UTGST.
