// Document label languages (Phase 6). Labels only — order data,
// product names and merchant text are never translated. Merchant
// overrides win over built-ins. Translations should be reviewed by
// a native speaker before relying on them for legal documents.
export type DocumentLanguage = "en" | "hi" | "ta" | "fr" | "de" | "es";
export const DOCUMENT_LANGUAGES: Array<{ value: DocumentLanguage; label: string }> = [
  { value: "en", label: "English" }, { value: "hi", label: "Hindi (हिन्दी)" },
  { value: "ta", label: "Tamil (தமிழ்)" }, { value: "fr", label: "French" },
  { value: "de", label: "German" }, { value: "es", label: "Spanish" },
];
export function isDocumentLanguage(v: string): v is DocumentLanguage {
  return DOCUMENT_LANGUAGES.some((l) => l.value === v);
}
/** Map a Shopify customer locale (en, hi-IN, fr-CA…) to a supported language. */
export function languageFromLocale(locale: string | null | undefined): DocumentLanguage | null {
  const base = (locale ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return isDocumentLanguage(base) ? base : null;
}
export type LabelKey = "invoice"|"packingSlip"|"pickList"|"creditNote"|"receipt"|"proforma"|"deliveryNote"|"item"|"qty"|"unitPrice"|"lineTotal"|"subtotal"|"discounts"|"shipping"|"tax"|"includesTax"|"total"|"shipTo"|"billTo"|"deliverTo"|"orderNote"|"codCollect"|"prepaid"|"printedWith"|"barcode"|"thankYou";
export const LABEL_KEYS: LabelKey[] = ["invoice","packingSlip","pickList","creditNote","receipt","proforma","deliveryNote","item","qty","unitPrice","lineTotal","subtotal","discounts","shipping","tax","includesTax","total","shipTo","billTo","deliverTo","orderNote","codCollect","prepaid","printedWith","barcode","thankYou"];
const en: Record<LabelKey,string> = {invoice:"Invoice",packingSlip:"Packing Slip",pickList:"Pick List",creditNote:"Credit Note",receipt:"Receipt",proforma:"Proforma Invoice",deliveryNote:"Delivery Note",item:"Item",qty:"Qty",unitPrice:"Unit price",lineTotal:"Line total",subtotal:"Subtotal",discounts:"Discounts",shipping:"Shipping",tax:"Tax",includesTax:"Includes tax",total:"Total",shipTo:"Ship to",billTo:"Bill to",deliverTo:"Deliver to",orderNote:"Order note",codCollect:"COD — COLLECT",prepaid:"PREPAID — paid online, do not collect payment",printedWith:"Printed with",barcode:"Barcode",thankYou:"Thank you for your order."};
export const DOCUMENT_LABELS_I18N: Record<DocumentLanguage, Record<LabelKey,string>> = {
  en,
  hi:{invoice:"चालान",packingSlip:"पैकिंग स्लिप",pickList:"पिक लिस्ट",creditNote:"क्रेडिट नोट",receipt:"रसीद",proforma:"प्रोफॉर्मा चालान",deliveryNote:"डिलीवरी नोट",item:"वस्तु",qty:"मात्रा",unitPrice:"इकाई मूल्य",lineTotal:"पंक्ति कुल",subtotal:"उप-कुल",discounts:"छूट",shipping:"शिपिंग",tax:"कर",includesTax:"कर शामिल है",total:"कुल",shipTo:"भेजें",billTo:"बिल भेजें",deliverTo:"डिलीवर करें",orderNote:"ऑर्डर नोट",codCollect:"COD — वसूल करें",prepaid:"PREPAID — ऑनलाइन भुगतान हो चुका है, भुगतान न लें",printedWith:"द्वारा मुद्रित",barcode:"बारकोड",thankYou:"आपके ऑर्डर के लिए धन्यवाद।"},
  ta:{invoice:"விலைப்பட்டியல்",packingSlip:"பேக்கிங் சீட்டு",pickList:"எடுப்புப் பட்டியல்",creditNote:"கடன் குறிப்பு",receipt:"ரசீது",proforma:"முன் விலைப்பட்டியல்",deliveryNote:"டெலிவரி குறிப்பு",item:"பொருள்",qty:"அளவு",unitPrice:"அலகு விலை",lineTotal:"வரி மொத்தம்",subtotal:"துணை மொத்தம்",discounts:"தள்ளுபடி",shipping:"அனுப்புதல்",tax:"வரி",includesTax:"வரி உள்ளடக்கியது",total:"மொத்தம்",shipTo:"அனுப்ப வேண்டிய முகவரி",billTo:"பில் முகவரி",deliverTo:"டெலிவரி முகவரி",orderNote:"ஆர்டர் குறிப்பு",codCollect:"COD — வசூலிக்கவும்",prepaid:"PREPAID — ஆன்லைனில் செலுத்தப்பட்டது, பணம் வாங்க வேண்டாம்",printedWith:"அச்சிட்டது",barcode:"பார்கோடு",thankYou:"உங்கள் ஆர்டருக்கு நன்றி."},
  fr:{invoice:"Facture",packingSlip:"Bon de préparation",pickList:"Liste de prélèvement",creditNote:"Avoir",receipt:"Reçu",proforma:"Facture pro forma",deliveryNote:"Bon de livraison",item:"Article",qty:"Qté",unitPrice:"Prix unitaire",lineTotal:"Total ligne",subtotal:"Sous-total",discounts:"Remises",shipping:"Livraison",tax:"Taxe",includesTax:"Taxe incluse",total:"Total",shipTo:"Livrer à",billTo:"Facturer à",deliverTo:"Livrer à",orderNote:"Note de commande",codCollect:"COD — À ENCAISSER",prepaid:"PRÉPAYÉ — payé en ligne, ne pas encaisser",printedWith:"Imprimé avec",barcode:"Code-barres",thankYou:"Merci pour votre commande."},
  de:{invoice:"Rechnung",packingSlip:"Packzettel",pickList:"Kommissionierliste",creditNote:"Gutschrift",receipt:"Quittung",proforma:"Proformarechnung",deliveryNote:"Lieferschein",item:"Artikel",qty:"Menge",unitPrice:"Einzelpreis",lineTotal:"Zeilensumme",subtotal:"Zwischensumme",discounts:"Rabatte",shipping:"Versand",tax:"Steuer",includesTax:"inkl. Steuer",total:"Gesamt",shipTo:"Lieferadresse",billTo:"Rechnungsadresse",deliverTo:"Lieferadresse",orderNote:"Bestellnotiz",codCollect:"COD — EINZIEHEN",prepaid:"VORAUSBEZAHLT — online bezahlt, keine Zahlung einziehen",printedWith:"Gedruckt mit",barcode:"Barcode",thankYou:"Vielen Dank für Ihre Bestellung."},
  es:{invoice:"Factura",packingSlip:"Albarán de embalaje",pickList:"Lista de recogida",creditNote:"Nota de crédito",receipt:"Recibo",proforma:"Factura proforma",deliveryNote:"Albarán de entrega",item:"Artículo",qty:"Cant.",unitPrice:"Precio unitario",lineTotal:"Total línea",subtotal:"Subtotal",discounts:"Descuentos",shipping:"Envío",tax:"Impuesto",includesTax:"Impuesto incluido",total:"Total",shipTo:"Enviar a",billTo:"Facturar a",deliverTo:"Entregar a",orderNote:"Nota del pedido",codCollect:"COD — COBRAR",prepaid:"PREPAGADO — pagado en línea, no cobrar",printedWith:"Impreso con",barcode:"Código de barras",thankYou:"Gracias por su pedido."},
};
export type LabelOverrides = Partial<Record<DocumentLanguage, Partial<Record<LabelKey,string>>>>;
export function normalizeLabelOverrides(raw: unknown): LabelOverrides {
  const out: LabelOverrides = {};
  if (!raw || typeof raw !== "object") return out;
  for (const lang of DOCUMENT_LANGUAGES.map(l=>l.value)) {
    const entry = (raw as Record<string,unknown>)[lang];
    if (!entry || typeof entry !== "object") continue;
    const clean: Partial<Record<LabelKey,string>> = {};
    for (const key of LABEL_KEYS) {
      const v = (entry as Record<string,unknown>)[key];
      if (typeof v === "string" && v.trim()) clean[key] = v.trim().slice(0,120);
    }
    if (Object.keys(clean).length) out[lang] = clean;
  }
  return out;
}
export function resolveDocumentLanguage(settings:{languageMode?:"fixed"|"customer";documentLanguage?:DocumentLanguage}, customerLocale?:string|null): DocumentLanguage {
  if (settings.languageMode === "customer") return languageFromLocale(customerLocale) ?? settings.documentLanguage ?? "en";
  return settings.documentLanguage ?? "en";
}
export function documentLabels(lang: DocumentLanguage, overrides?: LabelOverrides): Record<LabelKey,string> {
  return { ...DOCUMENT_LABELS_I18N[lang], ...(overrides?.[lang] ?? {}) };
}
/** QR/barcode scanability warnings (plain words for Settings). */
export function codeWarnings(opts:{qrSizeMm:number;barcodeHeightMm:number}): string[] {
  const w: string[] = [];
  if (opts.qrSizeMm < 15) w.push("QR code is under 15 mm — many phone cameras cannot scan it. Use 20 mm or more.");
  if (opts.barcodeHeightMm < 8) w.push("Barcode is under 8 mm tall — warehouse scanners may miss it. Use 10 mm or more.");
  return w;
}
