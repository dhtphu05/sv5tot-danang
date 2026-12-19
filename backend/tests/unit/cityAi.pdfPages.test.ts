import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { ocrPdf } from '../fixtures/ocrPdf';
import { checkPdfPages } from '../../src/modules/cityAi/pdfPages';

test('accepts real PDFs with classic or compressed object tables through ten pages inclusive', async () => {
  await checkPdfPages(ocrPdf());
  await checkPdfPages(ocrPdf(10));
  const document = await PDFDocument.load(ocrPdf(3));
  document.setTitle('/Type /Page '.repeat(20));
  const compressed = await document.save({ useObjectStreams: true });
  await checkPdfPages(Buffer.from(compressed));
});

test('rejects zero or excess pages, a forged page count, and an encryption dictionary', async () => {
  const encrypted = await PDFDocument.load(ocrPdf());
  encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: 'Standard' }));
  const mismatched = Buffer.from(ocrPdf(2).toString('ascii').replace('/Count 2', '/Count 1'));
  const compressed = await PDFDocument.load(ocrPdf(11));
  for (const bytes of [ocrPdf(0), ocrPdf(11), mismatched, Buffer.from(await encrypted.save()), Buffer.from(await compressed.save())]) {
    await assert.rejects(checkPdfPages(bytes), { message: 'CITY_AI_INVALID_PDF' });
  }
});

test('rejects malformed, truncated or oversized input before OCR', async () => {
  const valid = ocrPdf();
  for (const bytes of [
    Buffer.alloc(0), Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'), valid.subarray(0, -12),
    Buffer.concat([valid.subarray(0, valid.indexOf('xref')), Buffer.from('%%EOF')]),
    Buffer.alloc(15 * 1024 * 1024 + 1),
  ]) {
    await assert.rejects(checkPdfPages(bytes), { message: 'CITY_AI_INVALID_PDF' });
  }
});
