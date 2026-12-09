import { formatINR } from "@/lib/format";
import { formatDateDMY } from "@/lib/fy";

export function buildInvoiceEmailHtml(params: {
  companyName: string;
  brandColor: string;
  logoUrl?: string | null;
  clientName: string;
  invoiceLabel: string; // "Invoice" | "Commission Invoice"
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date | null;
  totalAmount: number;
  balance: number;
  note?: string;
}): string {
  const {
    companyName,
    brandColor,
    logoUrl,
    clientName,
    invoiceLabel,
    invoiceNumber,
    invoiceDate,
    dueDate,
    totalAmount,
    balance,
    note,
  } = params;

  const rows = [
    { label: `${invoiceLabel} number`, value: invoiceNumber },
    { label: "Date", value: formatDateDMY(invoiceDate) },
    ...(dueDate ? [{ label: "Due date", value: formatDateDMY(dueDate) }] : []),
    { label: "Total amount", value: formatINR(totalAmount) },
  ];

  return `
<!DOCTYPE html>
<html>
  <body style="margin:0; padding:0; background:#0b0b0d; font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
    <div style="max-width:560px; margin:0 auto;">
      <div style="background:#000000; padding:40px 24px 32px; text-align:center;">
        ${logoUrl ? `<img src="${logoUrl}" alt="${companyName}" style="max-width:160px; max-height:90px; margin-bottom:18px;" />` : ""}
        <p style="margin:0 0 6px; color:${brandColor}; font-size:12px; font-weight:700; letter-spacing:2.2px; text-transform:uppercase;">
          ${invoiceLabel}
        </p>
        <p style="margin:0; color:#ffffff; font-size:21px; font-weight:700;">${clientName || "there"} &times; ${companyName}</p>
        <div style="height:2px; width:64px; background:${brandColor}; margin:20px auto 0;"></div>
      </div>
      <div style="background:#ffffff; padding:32px 28px 36px;">
        <p style="margin:0 0 16px; color:#0f172a; font-size:15px;">Hi ${clientName || "there"},</p>
        <p style="margin:0 0 24px; color:#334155; font-size:14px; line-height:1.6;">
          Please find attached ${invoiceLabel.toLowerCase()} <strong>${invoiceNumber}</strong> from ${companyName}.
          ${note ? `<br /><br />${note}` : ""}
        </p>

        <p style="margin:0 0 4px; color:${brandColor}; font-size:11px; font-weight:700; letter-spacing:1.6px; text-transform:uppercase;">
          01 &middot; ${invoiceLabel.toUpperCase()} SUMMARY
        </p>
        <div style="height:2px; width:40px; background:${brandColor}; margin-bottom:16px;"></div>

        <table style="width:100%; border-collapse:collapse; border-radius:8px; overflow:hidden; margin-bottom:20px;">
          <tr style="background:#000000;">
            <td style="padding:10px 14px; color:${brandColor}; font-size:10.5px; font-weight:700; letter-spacing:0.8px; text-transform:uppercase;">
              Detail
            </td>
            <td style="padding:10px 14px; color:${brandColor}; font-size:10.5px; font-weight:700; letter-spacing:0.8px; text-transform:uppercase; text-align:right;">
              Value
            </td>
          </tr>
          ${rows
            .map(
              (r, i) => `<tr style="background:${i % 2 === 0 ? "#ffffff" : "#faf8f3"};">
            <td style="padding:10px 14px; color:#64748b; font-size:13px;">${r.label}</td>
            <td style="padding:10px 14px; color:#0f172a; font-size:13px; text-align:right; font-weight:600;">${r.value}</td>
          </tr>`
            )
            .join("")}
          <tr style="background:${rows.length % 2 === 0 ? "#ffffff" : "#faf8f3"};">
            <td style="padding:10px 14px; color:#64748b; font-size:13px;">Balance due</td>
            <td style="padding:10px 14px; color:${balance > 0.01 ? "#b45309" : "#0f7a5c"}; font-size:13px; text-align:right; font-weight:700;">
              ${formatINR(balance)}
            </td>
          </tr>
        </table>

        <p style="margin:0; color:#94a3b8; font-size:12px;">This is an automated email from ${companyName}'s invoicing system.</p>
      </div>
      <div style="height:6px; background:${brandColor};"></div>
    </div>
  </body>
</html>`;
}
