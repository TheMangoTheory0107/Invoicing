import { Document, Page, View, Text, Image, Link, StyleSheet } from "@react-pdf/renderer";
import { formatDateDMY, formatDateTimeIST } from "@/lib/fy";
import { darken } from "@/lib/color";

const TEXT = "#000000";
const NEAR_BLACK = "#15110a";
// Warm paper tone instead of flat white — the page's actual background now, with ROW_ALT (a
// plain white) used for the table's alternating rows so the zebra-striping still shows up
// against it.
const PAGE_BG = "#FDF6E3";
const ROW_ALT = "#FFFFFF";

// The header bar, table header row, and grand-total bar are solid blocks of the company's own
// Accent color (Settings > Accent color) — not a fixed black/near-black — so switching that one
// setting (e.g. to a warm orange or yellow) re-themes every one of them at once, same as it
// already re-themes the rest of the app. Rounded corners and gently tinted panels (instead of
// flat grey) still give it the same "card" language as the invoice email.
function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Whichever color is on the solid accent bars above, the text sitting on top of them needs to
// stay readable — a dark accent (navy, maroon, near-black) wants white text, but a light one
// (yellow, cream, light orange) wants near-black text instead. Picked once per render from the
// accent's own WCAG relative luminance rather than hardcoded either way.
function readableTextOn(hex: string): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const channel = (i: number) => {
    const c = (parseInt(full.slice(i, i + 2), 16) || 0) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return luminance > 0.45 ? "#1a1208" : "#ffffff";
}

// Built per-render from the company's brand color, so a customized accent color flows through
// every element that used to be hardcoded teal.
function getStyles(accent: string) {
  const tint = hexToRgba(accent, 0.07);
  // Framing lines (table/totals borders, the header's underline) are black-based rather than
  // accent-tinted — a deliberate "hint of black" running through the design without touching
  // the big solid-accent blocks (header bar, table header, grand total), which stay full color.
  const tintBorder = "rgba(21, 17, 10, 0.18)";
  const barText = readableTextOn(accent);
  // Small accent-colored text sitting directly on the cream page (section labels, link text)
  // is blended toward black rather than left at full strength — partly the same "hint of
  // black" treatment, partly because a light accent like yellow reads poorly at full strength
  // on a light page.
  const textAccent = darken(accent, 0.45);
  return StyleSheet.create({
    page: {
      paddingTop: 0,
      paddingHorizontal: 32,
      backgroundColor: PAGE_BG,
      paddingBottom: 22,
      fontSize: 9.2,
      fontFamily: "Helvetica",
      color: TEXT,
    },
    headerBar: {
      backgroundColor: accent,
      marginHorizontal: -32,
      marginBottom: 16,
      paddingHorizontal: 32,
      paddingVertical: 20,
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      borderBottomLeftRadius: 10,
      borderBottomRightRadius: 10,
      borderBottomWidth: 3,
      borderBottomColor: NEAR_BLACK,
    },
    headerBarLogo: { height: 95, maxWidth: 260, objectFit: "contain" },
    headerBarCompanyName: { fontSize: 15, fontWeight: 700, color: barText, letterSpacing: 0.2 },
    headerBarDocType: { fontSize: 18, fontWeight: 700, color: barText, textTransform: "uppercase", letterSpacing: 1.3 },
    companyName: { fontSize: 11, fontWeight: 700, color: TEXT, marginBottom: 3 },
    bottomBanner: { position: "absolute", bottom: 0, left: 0, right: 0, height: 7, backgroundColor: NEAR_BLACK },
    row: { flexDirection: "row", justifyContent: "space-between" },
    headerLeft: { width: "55%", flexDirection: "column", alignItems: "flex-start", gap: 6 },
    addressLine: { fontSize: 9, color: TEXT, marginBottom: 1 },
    bold: { fontWeight: 700 },
    sectionTitle: {
      fontSize: 9,
      fontWeight: 700,
      color: textAccent,
      textTransform: "uppercase",
      letterSpacing: 0.6,
      marginBottom: 5,
      marginTop: 7,
    },
    metaBox: {
      alignSelf: "flex-start",
    },
    metaLabel: { fontSize: 8, fontWeight: 700, color: "#666", textAlign: "right", textTransform: "uppercase", letterSpacing: 0.4 },
    metaValue: { fontSize: 9.5, fontWeight: 700, textAlign: "right", marginBottom: 5, color: TEXT },
    partyBlock: { fontSize: 9.2, lineHeight: 1.4 },
    table: {
      marginTop: 6,
      borderRadius: 7,
      borderWidth: 0.75,
      borderColor: tintBorder,
      overflow: "hidden",
    },
    tableHeaderRow: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 6, backgroundColor: accent },
    tableHeaderCell: { fontSize: 8, fontWeight: 700, color: barText, textTransform: "uppercase", letterSpacing: 0.4 },
    tableRow: { flexDirection: "row", paddingVertical: 3.5, paddingHorizontal: 6, alignItems: "center" },
    tableCell: { fontSize: 8.6 },
    tableCellBold: { fontSize: 8.6, fontWeight: 700 },
    colDescription: { width: "50%", paddingRight: 8 },
    colLink: { width: "11%" },
    colQty: { width: "8%", textAlign: "right" },
    colAmount: { width: "20%", textAlign: "right" },
    linkText: { fontSize: 8.2, color: textAccent },
    summaryRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 12 },
    termsCol: { width: "48%" },
    rightCol: { width: "46%" },
    totalsBlock: {
      backgroundColor: tint,
      borderRadius: 7,
      borderWidth: 0.75,
      borderColor: tintBorder,
      padding: 11,
      overflow: "hidden",
    },
    totalsRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      paddingVertical: 2.5,
      borderBottomWidth: 0.5,
      borderBottomColor: tintBorder,
    },
    totalsLabel: { fontSize: 9, color: TEXT },
    totalsValue: { fontSize: 9, fontWeight: 700 },
    grandTotalRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: 6,
      paddingHorizontal: 11,
      marginTop: 8,
      marginHorizontal: -11,
      marginBottom: -11,
      backgroundColor: accent,
    },
    grandTotalLabel: { fontSize: 11, fontWeight: 700, color: barText, textTransform: "uppercase", letterSpacing: 0.4 },
    grandTotalValue: { fontSize: 13, fontWeight: 700, color: barText },
    signatureBlock: { marginTop: 6, alignItems: "flex-end" },
    signatureFor: { fontSize: 9.2, fontWeight: 700, color: TEXT, marginBottom: 6 },
    signatureImageWrap: { position: "relative", width: 140, alignItems: "center" },
    signatureImage: { width: 120, height: 42, objectFit: "contain" },
    signatureTimestampOverlay: {
      position: "absolute",
      top: 17,
      fontSize: 5.5,
      color: "#00000090",
      width: 140,
      textAlign: "center",
    },
    signatureLabel: { fontSize: 9, color: TEXT, borderTopWidth: 1, borderTopColor: "#999", paddingTop: 3, marginTop: 4, width: 140, textAlign: "center" },
    signatureNote: { fontSize: 7.3, color: "#555", marginTop: 4 },
    footerLine: { fontSize: 8.3, marginBottom: 4, lineHeight: 1.25 },
    detailRow: { flexDirection: "row", marginBottom: 5 },
    detailLabel: { width: 64, fontSize: 9, fontWeight: 700, color: TEXT },
    detailValue: { fontSize: 9, color: TEXT },
    creatorRow: { fontSize: 8.5, marginBottom: 2 },
    creatorCaptionRow: {
      flexDirection: "row",
      paddingVertical: 5,
      paddingHorizontal: 2,
      borderBottomWidth: 0.5,
      borderBottomColor: "#ddd",
    },
    creatorCaptionLabel: { fontSize: 8, fontWeight: 700, color: textAccent, textTransform: "uppercase", letterSpacing: 0.4, width: 58 },
  });
}

export interface InvoicePdfData {
  type: "SALES" | "PURCHASE" | "COMMISSION";
  number: string;
  date: string;
  poNumber?: string | null;
  collaborationBrand?: string | null;
  brandColor: string;
  logoPath?: string | null;
  signaturePath?: string | null;
  company: {
    name: string;
    addressLine1: string;
    addressLine2: string;
    addressLine3: string;
    sacCode: string;
    gstin: string;
  };
  // Bank details to show in the "Payment Details" block — the company's own for a Sales
  // invoice (client pays TheMangoTheory), or the creator's for a Purchase bill (TheMangoTheory
  // pays the creator).
  paymentDetails: {
    accName: string;
    bankName: string;
    accNo: string;
    ifsc: string;
    upiId: string;
    pan: string;
  };
  billedParty: {
    name: string;
    gstin?: string | null;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
  } | null;
  creators: {
    name: string;
    address?: string | null;
    email?: string | null;
    phone?: string | null;
    pageHandle?: string | null;
    gstNumber?: string | null;
    link1?: string | null;
    link2?: string | null;
  }[];
  lineItems: {
    description: string;
    link1?: string | null;
    link2?: string | null;
    qty: number;
    rate: number;
    amount: number;
  }[];
  billAmount: number;
  gstAmount: number;
  reimbursements: number;
  totalAmount: number;
  termsAndConditions?: string | null;
  // When this invoice was first created — shown as a fixed "digitally generated on" stamp,
  // so it stays the same every time the PDF is re-downloaded (not the download time).
  generatedAt: string;
}

function money(n: number): string {
  return `Rs. ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export default function InvoiceDocument({ data }: { data: InvoicePdfData }) {
  const partyLabel = data.type === "PURCHASE" ? "Payment to" : "Invoice to";
  const styles = getStyles(data.brandColor || "#134F5C");

  // Client-billed invoices (Sales/Commission) split GST into CGST+SGST when the client is in
  // the same state as us (GST prefix matches), or show it as a single IGST line otherwise —
  // the total tax amount is identical either way, only the presentation/labeling differs.
  // Purchase bills (paying creators) keep the plain "GST" line — that rule was only about
  // billing clients.
  const billsAClient = data.type === "SALES" || data.type === "COMMISSION";
  const companyState = data.company.gstin?.trim().slice(0, 2);
  const clientState = data.billedParty?.gstin?.trim().slice(0, 2);
  const isIntraState = billsAClient && !!companyState && companyState === clientState;
  const showGstSplit = billsAClient && data.gstAmount > 0;
  const docType = data.type === "PURCHASE" ? "Purchase Bill" : data.type === "COMMISSION" ? "Commission Invoice" : "Tax Invoice";

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerBar}>
          {data.logoPath ? (
            <Image src={data.logoPath} style={styles.headerBarLogo} />
          ) : (
            <Text style={styles.headerBarCompanyName}>{data.company.name}</Text>
          )}
          <Text style={styles.headerBarDocType}>{docType}</Text>
        </View>
        <View style={styles.row}>
          <View style={styles.headerLeft}>
            <View>
            <Text style={styles.companyName}>{data.company.name}</Text>
            <Text style={styles.addressLine}>{data.company.addressLine1}</Text>
            <Text style={styles.addressLine}>{data.company.addressLine2}</Text>
            <Text style={styles.addressLine}>{data.company.addressLine3}</Text>
            {data.company.sacCode ? (
              <Text style={[styles.addressLine, styles.bold]}>SAC code: {data.company.sacCode}</Text>
            ) : null}
            {data.company.gstin ? (
              <Text style={[styles.addressLine, styles.bold]}>GSTIN:- {data.company.gstin}</Text>
            ) : null}
            </View>
          </View>
          <View style={[styles.metaBox, { width: "38%", marginTop: 12 }]}>
            <Text style={styles.metaLabel}>Invoice No:</Text>
            <Text style={styles.metaValue}>{data.number}</Text>
            <Text style={styles.metaLabel}>Invoice date</Text>
            <Text style={[styles.metaValue, data.poNumber ? {} : { marginBottom: 0 }]}>
              {formatDateDMY(new Date(data.date))}
            </Text>
            {data.poNumber && (
              <>
                <Text style={styles.metaLabel}>PO Number</Text>
                <Text style={[styles.metaValue, { marginBottom: 0 }]}>{data.poNumber}</Text>
              </>
            )}
          </View>
        </View>

        {data.billedParty && (
          <View>
            <Text style={styles.sectionTitle}>{partyLabel}:</Text>
            <View style={styles.partyBlock}>
              <Text style={styles.bold}>{data.billedParty.name}</Text>
              {data.billedParty.address ? <Text>{data.billedParty.address}</Text> : null}
              {data.billedParty.gstin ? <Text>GST Number: {data.billedParty.gstin}</Text> : null}
              {data.billedParty.email ? <Text>Email: {data.billedParty.email}</Text> : null}
              {data.billedParty.phone ? <Text>Phone: {data.billedParty.phone}</Text> : null}
            </View>
          </View>
        )}

        {data.collaborationBrand ? (
          <Text style={[styles.addressLine, { marginTop: 6 }]}>
            Collaboration brand: {data.collaborationBrand}
          </Text>
        ) : null}

        <View style={styles.table}>
          {data.creators.length > 0 && (
            <View style={styles.creatorCaptionRow}>
              <Text style={styles.creatorCaptionLabel}>Creators:</Text>
              <View style={{ flex: 1 }}>
                {data.creators.map((c, i) => (
                  <View key={i} style={{ flexDirection: "row", marginBottom: 1 }}>
                    <Text style={styles.creatorRow}>
                      {c.name}
                      {c.pageHandle ? ` (${c.pageHandle})` : ""}
                      {c.gstNumber ? ` — GST: ${c.gstNumber}` : ""}
                    </Text>
                    {c.link1 ? (
                      <Link src={c.link1} style={[styles.linkText, { marginLeft: 6 }]}>
                        Link 1
                      </Link>
                    ) : null}
                    {c.link2 ? (
                      <Link src={c.link2} style={[styles.linkText, { marginLeft: 6 }]}>
                        Link 2
                      </Link>
                    ) : null}
                  </View>
                ))}
              </View>
            </View>
          )}
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.tableHeaderCell, styles.colDescription]}>Description</Text>
            <Text style={[styles.tableHeaderCell, styles.colLink]}>Live Link 1</Text>
            <Text style={[styles.tableHeaderCell, styles.colLink]}>Live Link 2</Text>
            <Text style={[styles.tableHeaderCell, styles.colQty]}>Qty</Text>
            <Text style={[styles.tableHeaderCell, styles.colAmount]}>Amount</Text>
          </View>
          {data.lineItems.map((li, i) => (
            <View
              key={i}
              style={[styles.tableRow, i % 2 === 0 ? { backgroundColor: ROW_ALT } : {}]}
            >
              <Text style={[styles.tableCell, styles.colDescription]}>{li.description}</Text>
              <View style={styles.colLink}>
                {li.link1 ? (
                  <Link src={li.link1} style={styles.linkText}>
                    View
                  </Link>
                ) : null}
              </View>
              <View style={styles.colLink}>
                {li.link2 ? (
                  <Link src={li.link2} style={styles.linkText}>
                    View
                  </Link>
                ) : null}
              </View>
              <Text style={[styles.tableCell, styles.colQty]}>{li.qty}</Text>
              <Text style={[styles.tableCellBold, styles.colAmount]}>{money(li.amount)}</Text>
            </View>
          ))}
        </View>

        <View style={{ flexGrow: 1, minHeight: 4 }} />

        <View style={styles.summaryRow}>
          <View style={styles.termsCol}>
            <Text style={[styles.sectionTitle, { marginTop: 0, marginBottom: 8 }]}>Payment Details :</Text>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Acc Name:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.accName}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Bank Name:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.bankName}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>PAN:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.pan}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Acc No:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.accNo}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>IFSC:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.ifsc}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>UPI ID:</Text>
              <Text style={styles.detailValue}>{data.paymentDetails.upiId}</Text>
            </View>
          </View>

          <View style={styles.rightCol}>
            <View style={styles.totalsBlock}>
              <View style={styles.totalsRow}>
                <Text style={styles.totalsLabel}>Bill Amount</Text>
                <Text style={styles.totalsValue}>{money(data.billAmount)}</Text>
              </View>
              {showGstSplit && isIntraState ? (
                <>
                  <View style={styles.totalsRow}>
                    <Text style={styles.totalsLabel}>CGST @9%</Text>
                    <Text style={styles.totalsValue}>{money(data.gstAmount / 2)}</Text>
                  </View>
                  <View style={styles.totalsRow}>
                    <Text style={styles.totalsLabel}>SGST @9%</Text>
                    <Text style={styles.totalsValue}>{money(data.gstAmount / 2)}</Text>
                  </View>
                </>
              ) : (
                <View style={styles.totalsRow}>
                  <Text style={styles.totalsLabel}>{showGstSplit ? "IGST @18%" : "GST"}</Text>
                  <Text style={styles.totalsValue}>{money(data.gstAmount)}</Text>
                </View>
              )}
              <View style={styles.totalsRow}>
                <Text style={styles.totalsLabel}>Reimbursements</Text>
                <Text style={styles.totalsValue}>{money(data.reimbursements)}</Text>
              </View>
              <View style={styles.grandTotalRow}>
                <Text style={styles.grandTotalLabel}>Total</Text>
                <Text style={styles.grandTotalValue}>{money(data.totalAmount)}</Text>
              </View>
            </View>
          </View>
        </View>

        {data.termsAndConditions ? (
          <View style={{ marginTop: 26 }}>
            <Text style={[styles.sectionTitle, { marginTop: 0 }]}>Terms and Conditions:</Text>
            <Text style={styles.footerLine}>{data.termsAndConditions}</Text>
          </View>
        ) : null}

        <View style={{ flexGrow: 1, minHeight: 4 }} />

        {data.type !== "PURCHASE" ? (
          <View style={styles.signatureBlock}>
            <Text style={styles.signatureFor}>For {data.company.name}</Text>
            {data.signaturePath ? (
              <>
                <View style={styles.signatureImageWrap}>
                  <Image src={data.signaturePath} style={styles.signatureImage} />
                  <Text style={styles.signatureTimestampOverlay}>
                    {formatDateTimeIST(data.generatedAt)}
                  </Text>
                </View>
                <Text style={styles.signatureLabel}>Authorized Signatory</Text>
              </>
            ) : (
              <>
                <Text style={[styles.signatureLabel, { marginTop: 26 }]}>Authorized Signatory</Text>
                <Text style={styles.signatureNote}>
                  Digitally generated by {data.company.name} on {formatDateTimeIST(data.generatedAt)} —
                  no physical signature required.
                </Text>
              </>
            )}
          </View>
        ) : null}
        <View style={styles.bottomBanner} fixed />
      </Page>
    </Document>
  );
}
