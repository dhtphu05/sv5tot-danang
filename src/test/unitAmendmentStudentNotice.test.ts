import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UnitAmendmentNotice } from '../entities/application/ui/UnitAmendmentNotice';

test('student sees the unit attribution, affected criterion, local time and explicitly closed request', () => {
  const output = renderToStaticMarkup(createElement(UnitAmendmentNotice, {
    amendment: {
      unitName: 'Đơn vị sơ tuyển', criteria: ['academic'], publishedAt: '2026-12-10T07:00:00Z',
      closedRequestIds: ['request-1'],
    },
  }));
  assert.match(output, /Đơn vị sơ tuyển đã bổ sung hồ sơ/);
  assert.match(output, /Học tập tốt/);
  assert.match(output, /14:00/);
  assert.match(output, /Đơn vị đã xử lý/);
});

test('unamended dossier shows no notice and an open request is not shown as closed', () => {
  assert.equal(renderToStaticMarkup(createElement(UnitAmendmentNotice)), '');
  assert.doesNotMatch(renderToStaticMarkup(createElement(UnitAmendmentNotice, {
    amendment: { unitName: 'Đơn vị sơ tuyển', criteria: ['WB02'], publishedAt: '2026-12-10T07:00:00Z', closedRequestIds: [] },
  })), /Đơn vị đã xử lý/);
});
