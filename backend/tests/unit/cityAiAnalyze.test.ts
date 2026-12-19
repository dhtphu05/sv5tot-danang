import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { maxOutputTokens } from '../../src/modules/cityAi/config';
import { ocrPdf } from '../fixtures/ocrPdf';
import { resetEnvironmentCache } from '../../src/config/environment';
import { analyzeCityAiFile } from '../../src/modules/cityAi/analyze';
import type { AiInput } from '../../src/modules/cityAi/types';
import { extractEvidenceWithOpenAI, getOcrExtractionByEvidenceId, getCachedOcrExtraction, buildOcrCacheKey } from '../../src/modules/copilot/openaiOcr.service';

const file = {
  evidenceId: 'ev-city-test', fileName: 'bang-diem.pdf', mimeType: 'application/pdf',
  fileBase64: ocrPdf().toString('base64'), fingerprint: 'different-file',
  criterionCode: 'ACADEMIC', schoolName: 'Trường Đại học A', studentCode: '20260001',
  declaredValue: 'Điểm trung bình', declaredDetail: 'GPA năm học 2025-2026',
} satisfies AiInput;
const png = { ...file, fileName: 'test.png', mimeType: 'image/png', fileBase64: 'iVBORw0KGgo=' };
const facts = {
  isReadable: true, documentType: 'Bảng điểm', extractedStudentName: 'Nguyễn A',
  extractedStudentCode: file.studentCode, extractedValue: 'GPA năm học 3.5/4', numericMetric: 3.5,
  issuingAuthority: 'Trường Đại học A', issueDate: '2026', hasRedStampOrSignature: 'verified',
  matchWithDeclaration: 'matched', discrepancyNote: null,
};
const config = { apiKey: 'test-only', model: 'gpt-5', baseUrl: 'https://provider.invalid/v1' };
const response = (data: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] });

describe('City AI worker — one authorized file at a time', () => {
  it('does not reuse or overwrite legacy evidence aliases and applies the individual threshold to fresh OCR', async () => {
    const old = await extractEvidenceWithOpenAI({
      ...file, fileBase64: 'data:application/pdf;base64,' + file.fileBase64,
    }, { ...config, fetchImpl: async () => response(facts) });
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.ok(init?.signal);
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.max_completion_tokens, maxOutputTokens);
      const [context, attachment] = body.messages[1].content;
      assert.ok(!context.text.includes(file.declaredDetail));
      assert.equal(attachment.file.file_data, 'data:application/pdf;base64,' + file.fileBase64);
      return response({ ...facts, extractedValue: 'GPA năm học 3.1/4', numericMetric: 3.1 });
    };
    const result = await analyzeCityAiFile(file, { ...config, fetchImpl });
    assert.equal(result.ocr.aiSource, 'openai');
    assert.equal(result.ocr.numericMetric, 3.1);
    assert.equal(result.preliminaryStatus, 'insufficient_evidence');
    assert.match(result.summary, /GPA/);
    assert.equal(getOcrExtractionByEvidenceId(file.evidenceId), old);
    assert.equal(getCachedOcrExtraction(buildOcrCacheKey(file)), old);
  });

  for (const [criterionCode, program, subject] of [['TT02', 'Tập thể', 'phong trào'], ['WB02', '9/1', 'Báo cáo']]) {
    it('provides the correct context and image for ' + criterionCode, async () => {
      const fileBase64 = 'data:image/png;base64,iVBORw0KGgo=';
      const input = { ...file, fileBase64, fileName: 'test.png', mimeType: 'image/png', criterionCode };
      const result = await analyzeCityAiFile(input, { ...config, fetchImpl: async (_url, init) => {
        const { messages } = JSON.parse(String(init?.body));
        const context = JSON.parse(messages[1].content[0].text);
        assert.ok(context.program.includes(program));
        assert.equal(context.criterionCode, criterionCode);
        assert.ok(context.criterionName.includes(subject));
        assert.equal(messages[1].content[1].image_url.url, fileBase64);
        return response({ ...facts, extractedValue: 'Xác nhận phong trào', extractedStudentCode: '', numericMetric: null });
      } });
      assert.equal(result.preliminaryStatus, 'insufficient_evidence');
      assert.equal(result.ocr.extractedStudentCode, undefined);
    });
  }

  it('only reads a signed object in the configured bucket and never forwards the signed URL', async () => {
    const original = { ...process.env };
    const origin = 'https://r2.invalid';
    process.env.R2_ENDPOINT = origin;
    process.env.R2_BUCKET_NAME = 'evidence';
    resetEnvironmentCache();
    try {
      const fileUrl = origin + '/evidence/private.pdf?X-Amz-Signature=test';
      const input = { ...file, fileBase64: undefined, fileUrl };
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url) === fileUrl) {
          assert.equal(init?.redirect, 'error');
          assert.ok(init?.signal);
          return new Response(new Uint8Array(ocrPdf()));
        }
        assert.doesNotMatch(String(init?.body), /X-Amz-Signature/);
        return response(facts);
      };
      assert.equal((await analyzeCityAiFile(input, { ...config, fetchImpl })).ocr.isReadable, true);
      for (const badUrl of [fileUrl.replace('r2.', 'other.'), fileUrl.replace('/evidence/', '/other/'), fileUrl.split('?')[0]]) {
        await assert.rejects(analyzeCityAiFile({ ...input, fileUrl: badUrl }, { ...config, fetchImpl }));
      }
      for (const bad of [new Response('not PDF'), new Response(null, { status: 403 }),
        new Response('%PDF', { headers: { 'content-length': String(16 * 1024 * 1024) } })]) {
        await assert.rejects(analyzeCityAiFile(input, { ...config, fetchImpl: async () => bad }));
      }
    } finally {
      for (const key of ['R2_ENDPOINT', 'R2_BUCKET_NAME']) {
        if (original[key] === undefined) delete process.env[key];
        else process.env[key] = original[key];
      }
      resetEnvironmentCache();
    }
  });

  it('never calls a provider or falls back to portal state with an unavailable or unsupported file', async () => {
    let calls = 0;
    const fetchImpl = async () => { calls++; return response(facts); };
    await assert.rejects(analyzeCityAiFile(file, { ...config, apiKey: '', fetchImpl }));
    for (const data of [{ fileBase64: undefined }, { fileBase64: 'data:image/png;base64,iVBORw0KGgo=' },
      { fileBase64: 'wrong content' }, { mimeType: 'image/heif' },
      { fileBase64: undefined, fileUrl: 'file:///private.pdf' }]) {
      await assert.rejects(analyzeCityAiFile({ ...file, ...data }, { ...config, fetchImpl }));
    }
    assert.equal(calls, 0);
  });

  it('rejects malformed and oversized page trees before a provider request', async () => {
    for (const source of [Buffer.from('not even a PDF'), Buffer.from('%PDF-truncated'), ocrPdf(11)]) {
      let calls = 0;
      await assert.rejects(analyzeCityAiFile({ ...file, fileBase64: source.toString('base64') }, {
        ...config, fetchImpl: async () => { calls++; return response(facts); },
      }), /CITY_AI_INVALID_PDF/);
      assert.equal(calls, 0);
    }
  });

  it('forwards provider token counts and does not ask for a GPA when checking research papers', async () => {
    const usage: number[] = [];
    await analyzeCityAiFile({ ...png, requirementId: 'academic-paper' }, {
      ...config, onUsage: (input, output) => usage.push(input, output), fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.store, false);
        assert.doesNotMatch(body.messages[1].content[0].text, /GPA/);
        return Response.json({ usage: { prompt_tokens: 145, completion_tokens: 70 },
          choices: [{ message: { content: JSON.stringify(facts) } }] });
      },
    });
    assert.deepEqual(usage, [145, 70]);
  });

  it('separates shared service interruptions from per-file rejections', async () => {
    await assert.rejects(analyzeCityAiFile(png, { ...config, fetchImpl: async () => {
      throw new DOMException('Document took too long', 'TimeoutError');
    } }), /CITY_AI_PROVIDER_ERROR/);
    for (const status of [401, 403, 429, 503]) {
      await assert.rejects(analyzeCityAiFile(png, { ...config, fetchImpl: async () => new Response(null, { status }) }),
        /CITY_AI_PROVIDER_UNAVAILABLE/);
    }
    await assert.rejects(analyzeCityAiFile(png, { ...config, fetchImpl: async () => new Response(null, { status: 400 }) }),
      /CITY_AI_PROVIDER_ERROR/);
  });

  it('throws on provider errors and malformed data instead of recording fallback results', async () => {
    for (const fetchImpl of [
      async () => { throw new Error('private provider information'); },
      async () => new Response('private', { status: 429 }),
      async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(facts) } }] }),
      async () => Response.json({ choices: [{ message: { content: JSON.stringify(facts), refusal: 'refused' } }] }),
      async () => response({}),
      async () => response({ ...facts, isReadable: 'false' }),
      async () => response({ ...facts, extractedValue: '' }),
    ]) {
      await assert.rejects(analyzeCityAiFile(png, { ...config, fetchImpl }), error => !String(error).includes('private'));
    }
  });

  it('flags unreadable, conflicting and unconfirmed facts for manual inspection', async () => {
    for (const change of [{ isReadable: false }, { matchWithDeclaration: 'mismatch' },
      { hasRedStampOrSignature: 'unclear' }, { extractedStudentCode: 'other' }]) {
      const result = await analyzeCityAiFile(png, { ...config, fetchImpl: async () => response({ ...facts, ...change }) });
      assert.equal(result.preliminaryStatus, 'insufficient_evidence');
    }
  });
});
