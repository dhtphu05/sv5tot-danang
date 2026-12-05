import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mergeStudentProfileObjects } from '../../backend/src/modules/domainPortal/domainPortal.state';
import { PublicSignupPage } from '../components/public/PublicSignupPage';
import { mergeStudentProfileSnapshots, StudentProfileView } from '../components/profile/StudentProfileView';
import { DEFAULT_CANONICAL_STUDENT_PROFILE } from '../demo/fixtures/studentProfileFixtures';

test('student signup provides an editable text field for the faculty name', () => {
  const markup = renderToStaticMarkup(createElement(PublicSignupPage, {
    onSignupSuccess: () => {},
    onNavigateToLogin: () => {},
    onNavigateToLanding: () => {},
  }));

  const input = markup.match(/<input\b[^>]*\bid="signup-faculty"[^>]*>/)?.[0];
  assert.ok(input, 'Expected a faculty text field on signup');
  assert.match(input, /\btype="text"/);
  assert.match(input, /\bname="facultyName"/);
  assert.doesNotMatch(input, /\b(?:disabled|list)=/);
});

test('student profile displays the saved faculty name in an editable text field', () => {
  const markup = renderToStaticMarkup(createElement(StudentProfileView, {
    initialProfileSnapshot: {
      ...DEFAULT_CANONICAL_STUDENT_PROFILE,
      institutionId: 'inst-dut',
      facultyDepartmentId: 'legacy-faculty-id',
      faculty: 'Khoa Kỹ thuật Máy tính',
    },
  }));

  const input = markup.match(/<input\b[^>]*\bid="student-profile-faculty"[^>]*>/)?.[0];
  assert.ok(input, 'Expected a faculty text field for a school with a faculty catalog');
  assert.match(input, /\btype="text"/);
  assert.match(input, /\bvalue="Khoa Kỹ thuật Máy tính"/);
  assert.doesNotMatch(input, /\b(?:disabled|list)=/);
});

test('student profile pre-fills the faculty name for a legacy faculty ID', () => {
  const markup = renderToStaticMarkup(createElement(StudentProfileView, {
    initialProfileSnapshot: {
      ...DEFAULT_CANONICAL_STUDENT_PROFILE,
      institutionId: 'inst-dut',
      facultyDepartmentId: 'fac-dut-cntt',
    },
  }));

  const input = markup.match(/<input\b[^>]*\bid="student-profile-faculty"[^>]*>/)?.[0];
  assert.ok(input?.includes('value="Khoa Công nghệ Thông tin"'));
});

test('saving a typed faculty name clears the previous catalog ID across profile reloads', () => {
  const previous = { institutionId: 'inst-dut', facultyDepartmentId: 'fac-dut-cntt' };
  const saved = mergeStudentProfileObjects(previous, {
    facultyDepartmentId: '',
    facultyName: 'Viện Nghiên cứu Liên ngành',
  });
  const reloaded = mergeStudentProfileObjects(saved, { institutionId: 'inst-dut' });
  const profile = mergeStudentProfileSnapshots(previous, reloaded);

  assert.equal(profile.facultyName, 'Viện Nghiên cứu Liên ngành');
  assert.equal(profile.facultyDepartmentId, '');
});
