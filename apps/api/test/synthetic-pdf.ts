export function syntheticPdf(pageBodies: string[]): Buffer {
  const parts: Buffer[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const push = (text: string) => {
    const buf = Buffer.from(text, "latin1");
    parts.push(buf);
    length += buf.length;
  };
  const addObj = (id: number, body: string) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  push("%PDF-1.4\n");
  const pageIds = pageBodies.map((_, index) => 4 + index * 2);
  const contentIds = pageBodies.map((_, index) => 5 + index * 2);
  const maxId = 3 + pageBodies.length * 2;
  addObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  addObj(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageBodies.length} >>`,
  );
  addObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pageBodies.forEach((stream, index) => {
    const pageId = pageIds[index];
    const contentId = contentIds[index];
    if (pageId === undefined || contentId === undefined) return;
    addObj(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    );
    addObj(contentId, `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  });
  const xrefStart = length;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  push(xref);
  return Buffer.concat(parts);
}

export const textPdf = syntheticPdf([
  "BT /F1 12 Tf 72 720 Td (Hello from page one) Tj ET",
  "BT /F1 12 Tf 14 TL 72 700 Td (Clause 4.2 applies.) Tj T* (Second line.) Tj ET",
  "0 0 0 rg 100 100 80 80 re f",
]);

export const scannedPdf = syntheticPdf(["0 0 0 rg 100 100 80 80 re f"]);
