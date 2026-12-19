import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';

const parser = createRequire(import.meta.url).resolve('pdf-lib');

// Keep untrusted page trees and compressed objects outside the worker's heap.
// The child gets only the library path and PDF bytes on stdin, never service credentials.
const preflight = `
  const { PDFDocument } = require(process.argv[1]);
  const { buffer } = require('node:stream/consumers');
  process.exitCode = 1;
  buffer(process.stdin).then(bytes => PDFDocument.load(bytes, {
    throwOnInvalidObject: true, ignoreEncryption: false, updateMetadata: false,
  })).then(doc => {
    const count = doc.catalog.Pages().Count().asNumber();
    if (!doc.context.trailerInfo.Encrypt && count >= 1 && count <= 10 && doc.getPageCount() === count) {
      process.exitCode = 0;
    }
  }).catch(() => { process.exitCode = 1; });
`;

// pdf-lib can recover a page tree from a truncated file even when the cross-reference table is missing.
function hasTrailer(bytes: Buffer): boolean {
  const tail = bytes.subarray(-1024).toString('latin1').trimEnd();
  const index = tail.lastIndexOf('startxref');
  if (index < 0 || !tail.endsWith('%%EOF')) return false;
  const offset = Number(tail.slice(index + 'startxref'.length, -'%%EOF'.length).trim());
  return Number.isSafeInteger(offset) && offset > 0 && offset < bytes.lastIndexOf('startxref');
}

export async function checkPdfPages(bytes: Buffer): Promise<void> {
  const invalid = () => new Error('CITY_AI_INVALID_PDF');
  if (bytes.length > 15 * 1024 * 1024 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-' ||
      !hasTrailer(bytes)) throw invalid();
  return new Promise<void>((resolve, reject) => {
    const child = execFile(process.execPath, [
      '--max-old-space-size=96', '--no-addons', '--input-type=commonjs', '--eval', preflight, parser,
    ], {
      env: {}, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4096,
    }, error => error ? reject(invalid()) : resolve());
    child.stdin?.on('error', () => reject(invalid())).end(bytes);
  });
}
