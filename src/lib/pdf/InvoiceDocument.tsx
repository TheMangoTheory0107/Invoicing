import { Document, Page, View, Text, Image, Link, Svg, Polygon, Line, StyleSheet } from "@react-pdf/renderer";
import { formatDateDMY, formatDateTimeIST } from "@/lib/fy";
import { darken } from "@/lib/color";

const TEXT = "#000000";
const INK = "#15110a";
// Warm paper tone instead of flat white — the page's actual background.
const PAGE_BG = "#FDF6E3";
// The header panel's own tone — a shade deeper than the page, fixed regardless of the
// company's Accent color, so a logo always sits on a neutral backdrop instead of fighting a
// bright color block. The diagonal edge and everything past it still carries the Accent color.
const PANEL_BEIGE = "#F2E3C4";
// A small fixed decorative accent (the grand-total "dot") — not tied to Settings, just part of
// this design's own look.
const LEAF = "#6B8E4E";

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
  // Framing lines (table/totals borders) are black-based rather than accent-tinted — a
  // deliberate "hint of black" running through the design without touching the big solid-accent
  // blocks (table header, diagonal edge, totals), which stay full color.
  const tintBorder = "rgba(21, 17, 10, 0.18)";
  const barText = readableTextOn(accent);
  // Small accent-colored text sitting directly on the cream page (section labels, link text)
  // is blended toward black rather than left at full strength — partly the same "hint of
  // black" treatment, partly because a light accent like yellow reads poorly at full strength
  // on a light page.
  const textAccent = darken(accent, 0.45);
  // Zebra-striping on the line-item table — a soft wash of the accent rather than flat grey,
  // so the "hint of yellow" (or whatever accent is set) carries into the table body too.
  const zebraTint = hexToRgba(accent, 0.08);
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
    // The header is a diagonal-cut panel (Svg polygon, drawn in the JSX) rather than a flat
    // bar — its own fill is the fixed neutral PANEL_BEIGE (see that constant's comment), with
    // only the diagonal seam itself carrying the Accent color, via an Svg line drawn on top.
    headerWrap: { position: "relative", height: 150, marginHorizontal: -32, marginBottom: 12 },
    headerContent: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: 32,
      flexDirection: "row",
      justifyContent: "space-between",
    },
    // Deliberately NOT symmetric: the logo runs almost the full height of the panel (its tall
    // left side), while "TAX INVOICE" sits lower, in a band that fits inside the shorter panel
    // height on the right (the diagonal cuts down to ~97pt there, not 150) — each positioned
    // with its own top offset rather than both centered against one shared box height.
    headerLogoBox: { height: 144, marginTop: 4, justifyContent: "flex-start", alignItems: "flex-start" },
    headerDocTypeBox: { marginTop: 40 },
    headerBarLogo: { height: 144, maxWidth: 340, objectFit: "contain" },
    headerBarCompanyName: { fontSize: 16, fontWeight: 700, color: INK, letterSpacing: 0.2 },
    // The document type is the loud, oversized element on the header now — no pill/box behind
    // it, just large bold type, per request.
    headerBarDocType: { fontSize: 25, fontWeight: 700, color: INK, textTransform: "uppercase", letterSpacing: 1.6 },
    companyName: { fontSize: 11, fontWeight: 700, color: TEXT, marginBottom: 3 },
    bottomRule: { position: "absolute", bottom: 9, left: 0, right: 0, height: 2, backgroundColor: accent },
    bottomBanner: { position: "absolute", bottom: 0, left: 0, right: 0, height: 7, backgroundColor: INK },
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
      borderRadius: 6,
      borderWidth: 1,
      borderColor: INK,
      overflow: "hidden",
    },
    tableHeaderRow: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 6, backgroundColor: accent },
    tableHeaderCell: { fontSize: 8.6, fontWeight: 700, color: barText, textTransform: "uppercase", letterSpacing: 0.4 },
    tableRow: { flexDirection: "row", paddingVertical: 3.5, paddingHorizontal: 6, alignItems: "center" },
    zebraRow: { backgroundColor: zebraTint },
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
      borderRadius: 6,
      borderWidth: 1,
      borderColor: INK,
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
    // Fixed ink, not accent-colored — the one deliberately dark anchor point of the page, with
    // the total figure itself (and a small leaf-colored dot) carrying the accent color instead.
    grandTotalRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: 8,
      paddingHorizontal: 11,
      marginTop: 8,
      marginHorizontal: -11,
      marginBottom: -11,
      backgroundColor: INK,
    },
    grandDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: LEAF, marginRight: 6 },
    grandLabelWrap: { flexDirection: "row", alignItems: "center" },
    grandTotalLabel: { fontSize: 11, fontWeight: 700, color: "#ffffff", textTransform: "uppercase", letterSpacing: 0.4 },
    grandTotalValue: { fontSize: 15, fontWeight: 700, color: accent },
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
  const accent = data.brandColor || "#134F5C";

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerWrap}>
          <Svg width="100%" height="150" viewBox="0 0 595 150">
            {/* Flat at full height under the logo (x up to 330), then slopes down toward the
                right where only "TAX INVOICE" sits — a logo big enough to use that full height
                would otherwise get clipped by a diagonal that starts sloping immediately. */}
            <Polygon points="0,0 595,0 595,97 330,150 0,150" fill={PANEL_BEIGE} />
            <Line x1="0" y1="150" x2="330" y2="150" stroke={accent} strokeWidth={3} />
            <Line x1="330" y1="150" x2="595" y2="97" stroke={accent} strokeWidth={3} />
          </Svg>
          <View style={styles.headerContent}>
            <View style={styles.headerLogoBox}>
              {data.logoPath ? (
                <Image src={data.logoPath} style={styles.headerBarLogo} />
              ) : (
                <Text style={styles.headerBarCompanyName}>{data.company.name}</Text>
              )}
            </View>
            <View style={styles.headerDocTypeBox}>
              <Text style={styles.headerBarDocType}>{docType}</Text>
            </View>
          </View>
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
          <View style={[styles.metaBox, { width: "38%", marginTop: 6 }]}>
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
          <Text style={[styles.addressLine, styles.bold, { marginTop: 6 }]}>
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
              style={[styles.tableRow, i % 2 === 0 ? styles.zebraRow : {}]}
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

        {/* wrap={false}: if this doesn't fit in what's left of the current page, react-pdf
            moves the whole block to the next page rather than splitting it mid-table — Payment
            Details and the totals card always stay together and intact. */}
        <View style={styles.summaryRow} wrap={false}>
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
                <View style={styles.grandLabelWrap}>
                  <View style={styles.grandDot} />
                  <Text style={styles.grandTotalLabel}>Total</Text>
                </View>
                <Text style={styles.grandTotalValue}>{money(data.totalAmount)}</Text>
              </View>
            </View>
          </View>
        </View>

        {data.termsAndConditions ? (
          <View style={{ marginTop: 14 }}>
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
                <Text style={[styles.signatureLabel, { marginTop: 16 }]}>Authorized Signatory</Text>
                <Text style={styles.signatureNote}>
                  Digitally generated by {data.company.name} on {formatDateTimeIST(data.generatedAt)} —
                  no physical signature required.
                </Text>
              </>
            )}
          </View>
        ) : null}
        <View style={styles.bottomRule} fixed />
        <View style={styles.bottomBanner} fixed />
      </Page>
    </Document>
  );
}
