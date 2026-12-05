import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import { app, expectStatus, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';

const url = `${prefix}/questions`;

describe('question bank', () => {
  after(teardownTestEnv);

  let math;
  let physics;
  let mathTopic;
  let physicsTopic;
  let requiredDetails;
  let teacherToken;
  let otherTeacherToken;
  let moderatorToken;
  let adminToken;

  async function tokenFor(role, options) {
    const { email, password } = await createUser({ role, ...options });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );
    return response.body.data.accessToken;
  }

  const mcq = (overrides = {}) => ({
    ...requiredDetails,
    subjectId: math.id,
    topicIds: [overrides.subjectId === physics.id ? physicsTopic.id : mathTopic.id],
    type: 'mcq_single',
    stem: 'Which pigment drives photosynthesis?',
    options: [
      { key: 'a', text: 'Chlorophyll' },
      { key: 'b', text: 'Carotene' },
    ],
    correctAnswer: 'a',
    ...overrides,
  });

  const post = (token, body) =>
    request(app).post(url).set('authorization', `Bearer ${token}`).send(body);

  // Subjects and accounts are fixtures: built once, since no test mutates them.
  // Only the questions collection is cleared between cases, which keeps this
  // file from re-running four logins per test against a remote cluster.
  before(async () => {
    await setupTestEnv();
    await Topic.syncIndexes();

    math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    physics = await createSubject({ code: 'PHY', name: 'Physics' });
    const { user: topicAuthor } = await createUser({ role: ROLES.ADMIN });
    [mathTopic, physicsTopic] = await Topic.create([
      { subjectId: math.id, name: 'General mathematics', createdBy: topicAuthor._id },
      { subjectId: physics.id, name: 'General physics', createdBy: topicAuthor._id },
    ]);
    const board = await Board.create({ code: 'DEMO', name: 'Demo board' });
    const schoolClass = await SchoolClass.create({ code: 'DEMO', name: 'Demo class' });
    requiredDetails = { boardIds: [board.id], classIds: [schoolClass.id], difficulty: 'medium' };

    teacherToken = await tokenFor(ROLES.TEACHER, { subjects: [math.id], classes: [schoolClass.id] });
    otherTeacherToken = await tokenFor(ROLES.TEACHER, {
      subjects: [physics.id],
      classes: [schoolClass.id],
    });
    moderatorToken = await tokenFor(ROLES.MODERATOR);
    adminToken = await tokenFor(ROLES.ADMIN);
  });

  beforeEach(async () => {
    await Question.deleteMany({});
  });

  it('lets a teacher author a question in an assigned subject', async () => {
    const response = expectStatus(await post(teacherToken, mcq()), 201);
    const question = response.body.data;

    assert.equal(question.type, 'mcq_single');
    assert.equal(question.correctAnswer, 'a', 'author sees the answer key');
    assert.equal(question.subjectId.code, 'MATH');
    assert.equal(question.isActive, true);
  });

  it('requires topics, boards, classes, and difficulty for new questions', async () => {
    for (const field of ['topicIds', 'boardIds', 'classIds', 'difficulty']) {
      const response = expectStatus(await post(teacherToken, mcq({ [field]: undefined })), 422);
      assert.equal(response.body.error.details[0].field, `body.${field}`);
    }
    const { body } = await post(teacherToken, mcq()).expect(201);
    for (const field of ['topicIds', 'boardIds', 'classIds']) {
      await post(teacherToken, mcq({ [field]: [] })).expect(422);
      await request(app)
        .patch(`${url}/${body.data.id}`)
        .set('authorization', `Bearer ${teacherToken}`)
        .send({ [field]: [] })
        .expect(422);
    }
  });

  it('refuses a subject the teacher is not assigned to', async () => {
    const response = expectStatus(await post(teacherToken, mcq({ subjectId: physics.id })), 403);
    assert.equal(response.body.error.details.subjectId, physics.id);
  });

  it('refuses an archived or unknown subject', async () => {
    const archived = await createSubject({ code: 'HIST', name: 'History' });
    await request(app)
      .patch(`${prefix}/subjects/${archived.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(200);

    const unknown = expectStatus(
      await post(adminToken, mcq({ subjectId: '64b7f1a2c3d4e5f6a7b8c9d0' })),
      400,
    );
    assert.equal(unknown.body.error.code, 'UNKNOWN_SUBJECT');

    const archivedResponse = expectStatus(
      await post(adminToken, mcq({ subjectId: archived.id })),
      400,
    );
    assert.equal(archivedResponse.body.error.code, 'SUBJECT_ARCHIVED');
  });

  it('rejects an answer key that does not match the options', async () => {
    const unknownKey = expectStatus(await post(teacherToken, mcq({ correctAnswer: 'z' })), 422);
    assert.equal(unknownKey.body.error.code, 'INVALID_ANSWER_KEY');

    const duplicateOptions = expectStatus(
      await post(
        teacherToken,
        mcq({
          options: [
            { key: 'a', text: 'One' },
            { key: 'a', text: 'Two' },
          ],
        }),
      ),
      422,
    );
    assert.equal(duplicateOptions.body.error.details[0].field, 'options');

    const allCorrect = expectStatus(
      await post(teacherToken, mcq({ type: 'mcq_multi', correctAnswer: ['a', 'b'] })),
      422,
    );
    assert.match(allCorrect.body.error.details[0].message, /every option/i);
  });

  it('accepts image-only and text-plus-image questions and options', async () => {
    const diagram = {
      url: 'https://ik.imagekit.io/ems-test/exams/questions/610000000000000000000001/cell.png',
      fileId: 'file_cell',
      alt: 'Plant cell with one organelle labelled X',
    };
    const structure = {
      url: 'https://ik.imagekit.io/ems-test/exams/questions/610000000000000000000001/benzene.png',
      fileId: 'file_benzene',
    };

    const imageOnly = expectStatus(
      await post(
        teacherToken,
        mcq({
          stem: '',
          media: [diagram],
          options: [
            { key: 'a', text: '', image: structure },
            { key: 'b', text: 'Cyclohexane', image: structure },
          ],
        }),
      ),
      201,
    );

    assert.equal(imageOnly.body.data.stem, '');
    assert.equal(imageOnly.body.data.media[0].alt, diagram.alt);
    assert.equal(imageOnly.body.data.options[0].image.fileId, 'file_benzene');
    assert.equal(imageOnly.body.data.marks, undefined, 'bank questions carry no marks');

    const withImages = await request(app)
      .get(`${url}?hasImages=true`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(withImages.body.meta.total, 1);
  });

  it('rejects an empty question, an empty option and images from other hosts', async () => {
    const emptyQuestion = expectStatus(await post(teacherToken, mcq({ stem: '', media: [] })), 422);
    assert.equal(emptyQuestion.body.error.code, 'EMPTY_QUESTION');

    const emptyOption = expectStatus(
      await post(
        teacherToken,
        mcq({
          options: [
            { key: 'a', text: 'Chlorophyll' },
            { key: 'b', text: '' },
          ],
        }),
      ),
      422,
    );
    assert.equal(emptyOption.body.error.code, 'EMPTY_OPTION');
    assert.equal(emptyOption.body.error.details[0].field, 'options.1');

    const foreign = expectStatus(
      await post(
        teacherToken,
        mcq({ media: [{ url: 'https://evil.example/pixel.png', fileId: 'x' }] }),
      ),
      400,
    );
    assert.equal(foreign.body.error.code, 'INVALID_MEDIA_URL');
  });
  it('normalizes fill-in-the-blank answer keys', async () => {
    const response = expectStatus(
      await post(teacherToken, {
        ...requiredDetails,
        subjectId: math.id,
        topicIds: [mathTopic.id],
        type: 'fill_blank',
        stem: 'Name the process plants use to make food.',
        correctAnswer: ['  Photosynthesis ', 'photosynthesis', 'PHOTO SYNTHESIS'],
      }),
      201,
    );

    assert.deepEqual(response.body.data.correctAnswer, ['photosynthesis', 'photo synthesis']);
  });

  it('tags questions with boards and segregates the bank by board', async () => {
    const isc = await Board.create({ code: 'ISC', name: 'ISC' });
    const cbse = await Board.create({ code: 'CBSE', name: 'CBSE' });
    const retired = await Board.create({ code: 'OLD', name: 'Retired', isActive: false });

    // Subjects are one pool shared by every board: the same subject carries both.
    const shared = expectStatus(
      await post(adminToken, mcq({ stem: 'Shared question', boardIds: [isc.id, cbse.id] })),
      201,
    );
    assert.deepEqual(
      shared.body.data.boardIds.map((item) => item.code).sort(),
      ['CBSE', 'ISC'],
      'responses carry the boards',
    );
    await post(adminToken, mcq({ stem: 'ISC only', boardIds: [isc.id] })).expect(201);
    await post(adminToken, mcq({ stem: 'Demo board only' })).expect(201);
    await post(
      adminToken,
      mcq({ subjectId: physics.id, stem: 'Physics for ISC', boardIds: [isc.id] }),
    ).expect(201);

    const list = async (token, boardId) =>
      expectStatus(
        await request(app).get(`${url}?boardId=${boardId}`).set('authorization', `Bearer ${token}`),
        200,
      ).body.meta.total;

    assert.equal(await list(adminToken, isc.id), 3);
    assert.equal(await list(adminToken, cbse.id), 1);
    assert.equal(
      await list(teacherToken, isc.id),
      2,
      'board filter never widens the teacher scope',
    );

    const refused = expectStatus(
      await post(adminToken, mcq({ stem: 'Retired board', boardIds: [retired.id] })),
      400,
    );
    assert.equal(refused.body.error.code, 'UNKNOWN_BOARD');

    const updated = expectStatus(
      await request(app)
        .patch(`${url}/${shared.body.data.id}`)
        .set('authorization', `Bearer ${adminToken}`)
        .send({ boardIds: [cbse.id] }),
      200,
    );
    assert.deepEqual(
      updated.body.data.boardIds.map((item) => item.code),
      ['CBSE'],
    );
  });

  it('tags questions with multiple topics from the same subject', async () => {
    const { user: admin } = await createUser({ role: ROLES.ADMIN });
    const algebra = await Topic.create({
      subjectId: math.id,
      name: 'Algebra',
      createdBy: admin._id,
    });
    const calculus = await Topic.create({
      subjectId: math.id,
      name: 'Calculus',
      createdBy: admin._id,
    });
    const optics = await Topic.create({
      subjectId: physics.id,
      name: 'Optics',
      createdBy: admin._id,
    });

    const created = expectStatus(
      await post(
        teacherToken,
        mcq({ stem: 'Multi-topic', topicIds: [algebra.id, calculus.id] }),
      ),
      201,
    );
    assert.deepEqual(
      created.body.data.topicIds.map((item) => item.name).sort(),
      ['Algebra', 'Calculus'],
    );

    const crossSubject = expectStatus(
      await post(teacherToken, mcq({ stem: 'Wrong subject topic', topicIds: [optics.id] })),
      400,
    );
    assert.equal(crossSubject.body.error.code, 'UNKNOWN_TOPIC');

    const filtered = expectStatus(
      await request(app)
        .get(`${url}?topicId=${algebra.id}`)
        .set('authorization', `Bearer ${teacherToken}`),
      200,
    );
    assert.equal(filtered.body.meta.total, 1);
  });

  it('only sorts by allowed fields, so hidden answer keys cannot be probed', async () => {
    const list = (sort) =>
      request(app).get(`${url}?sort=${sort}`).set('authorization', `Bearer ${moderatorToken}`);

    expectStatus(await list('correctAnswer'), 422);
    expectStatus(await list('-correctAnswer'), 422);
    expectStatus(await list('createdAt%20passwordHash'), 422);
    expectStatus(await list('-updatedAt'), 200);
  });

  it('scopes listing to the teacher subjects and hides answer keys', async () => {
    await post(teacherToken, mcq()).expect(201);
    await post(otherTeacherToken, mcq({ subjectId: physics.id, stem: 'Physics question' })).expect(
      201,
    );

    const mine = expectStatus(
      await request(app).get(url).set('authorization', `Bearer ${teacherToken}`),
      200,
    );

    assert.equal(mine.body.data.length, 1);
    assert.equal(mine.body.meta.total, 1);
    assert.equal(mine.body.data[0].correctAnswer, undefined, 'no keys in list responses');

    const all = expectStatus(
      await request(app).get(url).set('authorization', `Bearer ${moderatorToken}`),
      200,
    );
    assert.equal(all.body.meta.total, 2, 'moderator reads the whole bank');

    const otherSubject = expectStatus(
      await request(app)
        .get(`${url}?subjectId=${physics.id}`)
        .set('authorization', `Bearer ${teacherToken}`),
      403,
    );
    assert.equal(otherSubject.body.error.code, 'FORBIDDEN');
  });

  it('filters by type, difficulty, tag, author and free text', async () => {
    await post(teacherToken, mcq({ difficulty: 'hard', tags: ['Algebra'] })).expect(201);
    await post(
      adminToken,
      mcq({
        type: 'true_false',
        stem: 'Water boils at 100C at sea level.',
        correctAnswer: true,
        options: [
          { key: 'true', text: 'True' },
          { key: 'false', text: 'False' },
        ],
      }),
    ).expect(201);

    const byType = await request(app)
      .get(`${url}?type=true_false`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(byType.body.meta.total, 1);

    const byTag = await request(app)
      .get(`${url}?tag=algebra`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(byTag.body.meta.total, 1);

    const mineOnly = await request(app)
      .get(`${url}?onlyMine=true`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(mineOnly.body.meta.total, 1);

    const bySearch = await request(app)
      .get(`${url}?search=boils`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(bySearch.body.meta.total, 1);
  });

  it('keeps answer keys and explanations private and supports editing and clearing explanations', async () => {
    const media = [{
      url: 'https://ik.imagekit.io/ems-test/exams/questions/610000000000000000000001/explanation.png',
      fileId: 'explanation',
    }];
    const explanation = { text: 'Chlorophyll absorbs light.', media };
    const created = await post(teacherToken, mcq({ explanation })).expect(201);
    const id = created.body.data.id;

    const author = await request(app)
      .get(`${url}/${id}`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(author.body.data.correctAnswer, 'a');
    assert.deepEqual(author.body.data.explanation, explanation);

    const moderator = await request(app)
      .get(`${url}/${id}`)
      .set('authorization', `Bearer ${moderatorToken}`)
      .expect(200);
    assert.equal(moderator.body.data.correctAnswer, undefined);
    assert.equal(moderator.body.data.explanation, undefined);

    const list = await request(app).get(url).set('authorization', `Bearer ${teacherToken}`).expect(200);
    assert.equal(list.body.data[0].explanation, undefined);

    const outsider = await request(app)
      .get(`${url}/${id}`)
      .set('authorization', `Bearer ${otherTeacherToken}`)
      .expect(403);
    assert.equal(outsider.body.error.code, 'FORBIDDEN');

    const change = (value) => request(app)
      .patch(`${url}/${id}`)
      .set('authorization', `Bearer ${teacherToken}`)
      .send({ explanation: value });
    const invalid = await change({ media: [{ url: 'https://foreign.example/image.png', fileId: 'x' }] }).expect(400);
    assert.equal(invalid.body.error.code, 'INVALID_MEDIA_URL');
    const formatted = await change({
      html: '<p><strong>Chlorophyll</strong> absorbs light.</p><script>ignore()</script>',
      media,
    }).expect(200);
    assert.deepEqual(formatted.body.data.explanation, {
      html: '<p><strong>Chlorophyll</strong> absorbs light.</p>',
      text: '',
      media,
    });
    const imageOnly = await change({ media }).expect(200);
    assert.deepEqual(imageOnly.body.data.explanation, { text: '', media });
    const cleared = await change(null).expect(200);
    assert.equal(cleared.body.data.explanation, undefined);
  });

  it('updates a question and revalidates the answer key against the stored type', async () => {
    const created = await post(teacherToken, mcq()).expect(201);
    const id = created.body.data.id;

    const updated = expectStatus(
      await request(app)
        .patch(`${url}/${id}`)
        .set('authorization', `Bearer ${teacherToken}`)
        .send({ difficulty: 'hard', correctAnswer: 'b' }),
      200,
    );

    assert.equal(updated.body.data.difficulty, 'hard');
    assert.equal(updated.body.data.correctAnswer, 'b');

    const badKey = await request(app)
      .patch(`${url}/${id}`)
      .set('authorization', `Bearer ${teacherToken}`)
      .send({ correctAnswer: 'zzz' })
      .expect(422);
    assert.equal(badKey.body.error.code, 'INVALID_ANSWER_KEY');

    // `type` and `subjectId` are not updatable fields.
    const immutable = await request(app)
      .patch(`${url}/${id}`)
      .set('authorization', `Bearer ${teacherToken}`)
      .send({ type: 'fill_blank' })
      .expect(422);
    assert.equal(immutable.body.error.code, 'VALIDATION_ERROR');
  });

  it('blocks a moderator from writing and another teacher from editing', async () => {
    const created = await post(teacherToken, mcq()).expect(201);
    const id = created.body.data.id;

    await request(app)
      .patch(`${url}/${id}`)
      .set('authorization', `Bearer ${moderatorToken}`)
      .send({ difficulty: 'easy' })
      .expect(403);

    await request(app)
      .patch(`${url}/${id}`)
      .set('authorization', `Bearer ${otherTeacherToken}`)
      .send({ difficulty: 'easy' })
      .expect(403);

    await post(moderatorToken, mcq()).expect(403);
  });

  it('deactivates a question idempotently and keeps it filterable', async () => {
    const created = await post(teacherToken, mcq()).expect(201);
    const id = created.body.data.id;

    const deactivate = () =>
      request(app)
        .patch(`${url}/${id}`)
        .set('authorization', `Bearer ${teacherToken}`)
        .send({ isActive: false });

    const first = expectStatus(await deactivate(), 200);
    assert.equal(first.body.data.isActive, false);

    const again = expectStatus(await deactivate(), 200);
    assert.equal(again.body.data.isActive, false);

    const active = await request(app)
      .get(`${url}?isActive=true`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(active.body.meta.total, 0);

    const inactive = await request(app)
      .get(`${url}?isActive=false`)
      .set('authorization', `Bearer ${teacherToken}`)
      .expect(200);
    assert.equal(inactive.body.meta.total, 1);
  });

  it('reports dashboard counts inside the caller scope', async () => {
    await post(teacherToken, mcq({ difficulty: 'easy' })).expect(201);
    await post(teacherToken, mcq({ difficulty: 'hard' })).expect(201);
    await post(otherTeacherToken, mcq({ subjectId: physics.id })).expect(201);

    const teacherStats = expectStatus(
      await request(app).get(`${url}/stats`).set('authorization', `Bearer ${teacherToken}`),
      200,
    );

    assert.equal(teacherStats.body.data.total, 2);
    assert.equal(teacherStats.body.data.active, 2);
    assert.equal(teacherStats.body.data.withImages, 0);
    assert.deepEqual(teacherStats.body.data.byDifficulty, { easy: 1, hard: 1 });
    assert.equal(teacherStats.body.data.bySubject[0].code, 'MATH');

    const adminStats = await request(app)
      .get(`${url}/stats`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    assert.equal(adminStats.body.data.total, 3);
  });

  it('returns 404 for a question that does not exist', async () => {
    const response = await request(app)
      .get(`${url}/64b7f1a2c3d4e5f6a7b8c9d0`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(404);

    assert.equal(response.body.error.code, 'NOT_FOUND');
  });
});
