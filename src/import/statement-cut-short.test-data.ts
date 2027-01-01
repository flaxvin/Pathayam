/**
 * 01-01-2027 · A synthetic two-page statement PDF, written object by object
 * so a test can cut it at a known place. Nothing here is a real statement.
 */

type Cell = [x: number, text: string];

function page(rows: Cell[][]): string {
  let y = 760;
  let out = "BT /F1 9 Tf\n";
  for (const row of rows) {
    for (const [x, text] of row) out += `1 0 0 1 ${x} ${y} Tm (${text}) Tj\n`;
    y -= 14;
  }
  return out + "ET\n";
}

const HEADER: Cell[] = [[40, "Date"], [110, "Narration"], [300, "Withdrawal"], [380, "Deposit"], [460, "Closing Balance"]];

const PAGE_ONE = page([
  [[40, "ZZ Bank"]],
  [[40, "Opening Balance"], [460, "10,000.00"]],
  HEADER,
  [[40, "28/12/2026"], [110, "UPI/SWIGGY"], [300, "450.00"], [460, "9,550.00"]],
  [[40, "30/12/2026"], [110, "NEFT-ZZ CORP SALARY"], [380, "85,000.00"], [460, "94,550.00"]],
]);

const PAGE_TWO = page([
  HEADER,
  [[40, "31/12/2026"], [110, "ATM WDL KOCHI"], [300, "10,000.00"], [460, "84,550.00"]],
  [[40, "02/01/2027"], [110, "UPI/ZZ SHOP"], [300, "1,234.50"], [460, "83,315.50"]],
  [[40, "Closing Balance"], [460, "83,315.50"]],
]);

/** The whole file, and the byte offsets a test cuts it at. */
export function twoPageStatement(): {
  bytes: Uint8Array;
  /** Where page two's content object begins. */
  pageTwoContentAt: number;
  /** A place inside page two's stream, after its first row. */
  insidePageTwoAt: number;
  /** Where the cross-reference table begins: every object is before it. */
  xrefAt: number;
} {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${PAGE_ONE.length} >>\nstream\n${PAGE_ONE}endstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    `<< /Length ${PAGE_TWO.length} >>\nstream\n${PAGE_TWO}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  // Pages and the font first, the two content streams last, as a writer that
  // streams pages out does: what a cut loses is the end of the statement.
  const order = [1, 2, 3, 5, 7, 4, 6];
  let file = "%PDF-1.4\n";
  const offsets = new Map<number, number>();
  for (const num of order) {
    offsets.set(num, file.length);
    file += `${num} 0 obj\n${objects[num - 1]}\nendobj\n`;
  }
  const xrefAt = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let num = 1; num <= objects.length; num++) {
    file += `${String(offsets.get(num)).padStart(10, "0")} 00000 n \n`;
  }
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return {
    bytes: new TextEncoder().encode(file),
    pageTwoContentAt: offsets.get(6)!,
    insidePageTwoAt: file.indexOf("(84,550.00) Tj", offsets.get(6)!) + "(84,550.00) Tj\n".length,
    xrefAt,
  };
}
