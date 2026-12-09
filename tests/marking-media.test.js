import assert from 'node:assert/strict';
import { describe, it } from './helpers/tenant.js';

import { questionImage } from './helpers/media.js';
import { normalizePaperMarking, resolveMarks, totalMarksOf } from '#modules/exams/marking.js';
import { assertMediaReferences, createUploadAuth } from '#modules/media/media.service.js';

/** Pure rules: no database or Redis needed. */
describe('marking schemes', () => {
  const section = { _id: 's1', marksPerQuestion: 4, negativeMarksPerQuestion: 1 };

  it('takes marks from the section under section-wise marking', () => {
    assert.deepEqual(resolveMarks('section', section, { marks: 99, negativeMarks: 9 }), {
      marks: 4,
      negativeMarks: 1,
    });
  });

  it('takes marks from the question under question-wise marking', () => {
    assert.deepEqual(resolveMarks('question', section, { marks: 3 }), {
      marks: 3,
      negativeMarks: 0,
    });
  });

  it('sums total marks with the active scheme only', () => {
    const questions = [
      { sectionId: 's1', marks: 10 },
      { sectionId: 's1', marks: 1 },
    ];
    assert.equal(totalMarksOf('section', [section], questions), 8);
    assert.equal(totalMarksOf('question', [section], questions), 11);
  });

  it('drops values that belong to the other scheme', () => {
    const [bySection] = normalizePaperMarking({
      markingScheme: 'section',
      sections: [{ title: 'A', marksPerQuestion: 2, questions: [{ questionId: 'q1', marks: 7 }] }],
    });
    assert.deepEqual(bySection.questions, [{ questionId: 'q1' }]);

    const [byQuestion] = normalizePaperMarking({
      markingScheme: 'question',
      sections: [{ title: 'A', marksPerQuestion: 2, questions: [{ questionId: 'q1', marks: 7 }] }],
    });
    assert.equal(byQuestion.marksPerQuestion, undefined);
    assert.deepEqual(byQuestion.questions, [{ questionId: 'q1', marks: 7, negativeMarks: 0 }]);
  });

  it('names every invalid field', () => {
    assert.throws(
      () =>
        normalizePaperMarking({
          markingScheme: 'question',
          sections: [
            {
              title: 'A',
              questions: [{ questionId: 'q1' }, { questionId: 'q2', marks: 1, negativeMarks: 2 }],
            },
          ],
        }),
      (error) => {
        assert.equal(error.code, 'INVALID_MARKING');
        assert.deepEqual(
          error.details.map((issue) => issue.field),
          ['sections.0.questions.0.marks', 'sections.0.questions.1.negativeMarks'],
        );
        return true;
      },
    );
  });
});

describe('media uploads', () => {
  const teacher = { id: 'u1', role: 'teacher', subjects: ['64b7f1a2c3d4e5f6a7b8c9d0'] };

  it('directs uploads to the authenticated organisation route', () => {
    const auth = createUploadAuth({}, teacher, '/api/v1/orgs/test-school/media');
    assert.equal(auth.uploadUrl, '/api/v1/orgs/test-school/media/upload');
    assert.equal(auth.signature, undefined);
  });

  it('refuses a folder for a subject the teacher is not assigned to', () => {
    assert.throws(() => createUploadAuth({ subjectId: '64b7f1a2c3d4e5f6a7b8c9d1' }, teacher), {
      statusCode: 403,
    });
  });

  it('accepts uploaded media from the current organisation only', () => {
    assert.doesNotThrow(() => assertMediaReferences([questionImage('cell')]));
    assert.throws(
      () => assertMediaReferences([questionImage('cell', '610000000000000000000002')]),
      { code: 'INVALID_MEDIA_URL' },
    );
    assert.throws(
      () => assertMediaReferences([{ url: 'https://example.org/cell.png', fileId: 'a' }]),
      { code: 'INVALID_MEDIA_URL' },
    );
  });
});
