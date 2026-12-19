// Small, valid PDF with a classic cross-reference table and the requested number of blank pages.
export function ocrPdf(pages = 1): Buffer {
  const pageObjects = Array.from({ length: pages }, () =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>');
  const refs = pageObjects.map((_, i) => `${i + 3} 0 R`).join(' ');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${refs}] >>`, ...pageObjects];
  let data = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const start = data.length;
    data += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(start).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = data.length;
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`;
  data += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(data, 'ascii');
}
