import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';

for (const Paper of [Exam, MockExam]) {
  test(`${Paper.modelName} tracks and serializes thumbnails on the paper itself`, () => {
    const existingPaper = Paper.hydrate({ title: 'Maths paper' });
    assert.equal(existingPaper.toJSON().thumbnailUrl, null);

    const url = 'https://media.example.test/thumbnails/paper.png';
    existingPaper.thumbnailUrl = url;
    assert.ok(existingPaper.isModified('thumbnailUrl'));
    assert.equal(existingPaper.toJSON().thumbnailUrl, url);
  });
}
