import console from 'node:console';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
// Run from backend/ with the deployed backend dependencies and .env.
// node seed-smarttest.mjs [--apply]  (no flag = read-only preview)
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import process from 'node:process';
import { env } from '#config/env.js';
import {
  withPlatformScope,
  PLATFORM_LEARNER_SCOPE,
} from '#modules/organisations/platform-scope.js';
import { PlatformAdmin } from '#modules/organisations/models.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { PlatformQuestion } from '#modules/questions/question.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { MockTestBundle, ExamCategory } from '#modules/individuals/bundle.models.js';

const target = 'mongodb://127.0.0.1:27017/smarttest?replicaSet=rs0';
const exams = ['SSC CGL', 'IBPS PO', 'RRB NTPC', 'SBI Clerk', 'SSC CHSL'];
const topics = ['Arithmetic and percentages', 'Algebra and measurement'];
const scope = new mongoose.Types.ObjectId(PLATFORM_LEARNER_SCOPE);
const id = (key) =>
  new mongoose.Types.ObjectId(
    createHash('sha256')
      .update('smarttest-quant-v1/' + key)
      .digest('hex')
      .slice(0, 24),
  );
const apply = process.argv[2] === '--apply';

// Each paper uses a different parameter set. All answers are exact integers.
function items(unit, n) {
  const a = n + 7,
    b = n + 3,
    c = 2 * n + 5,
    d = n + 12;
  return unit === 0
    ? [
        [
          `A store discounts a ₹${50 * a} bag by 12%. What is the sale price in rupees?`,
          44 * a,
          `Pay 88% of ${50 * a}, or 44 × ${a}.`,
        ],
        [
          `Two teams share ₹${7 * 35 * b} in the ratio 3:4. How many rupees does the larger team receive?`,
          140 * b,
          'The larger share is four sevenths of the total.',
        ],
        [
          `A train travels ${3 * (50 + n)} km in 3 hours. At the same speed, how many km will it cover in 5 hours?`,
          5 * (50 + n),
          'Divide the distance by 3 and multiply by 5.',
        ],
        [
          `Find the simple interest in rupees on ₹${250 * c} at 8% per year for 3 years.`,
          60 * c,
          'Simple interest equals principal × 8 × 3 ÷ 100.',
        ],
        [
          `A trader buys a chair for ₹${80 * d} and sells it for ₹${92 * d}. What is the profit in rupees?`,
          12 * d,
          'Subtract the purchase price from the selling price.',
        ],
        [
          `The average of 6 scores is ${40 + n}. Five of them total ${190 + 4 * n}. What is the sixth score?`,
          50 + 2 * n,
          'Multiply the average by six and subtract the known total.',
        ],
        [
          `A pump fills a tank in ${3 * a} minutes. How many minutes would three identical pumps together take at constant rates?`,
          a,
          'Three pumps triple the rate, so divide the time by three.',
        ],
        [
          `A price rises from ₹${100 * b} to ₹${b * (105 + n)}. What is the percentage increase?`,
          5 + n,
          'Divide the increase by the original price and multiply by 100.',
        ],
        [
          `A ${5 * d} litre mixture contains milk and water in the ratio 3:2. How many litres of milk are there?`,
          3 * d,
          'Milk forms three fifths of the mixture.',
        ],
        [
          `A shop sells ${a} notebooks for ₹${a * c}. What do ${d} notebooks cost in rupees at the same rate?`,
          c * d,
          'Divide by the original quantity to find the unit cost, then multiply by the new quantity.',
        ],
      ]
    : [
        [
          `Solve for x if 4x + ${b} = ${4 * d + b}.`,
          d,
          'Subtract the constant and divide both sides by four.',
        ],
        [
          `A rectangle has perimeter ${2 * (a + c)} cm and width ${b} cm. What is its length in cm?`,
          a + c - b,
          'Half the perimeter is the sum of length and width.',
        ],
        [
          `What is the area in cm² of a triangle with base ${2 * a} cm and height ${d} cm?`,
          a * d,
          'Multiply base by height and divide by two.',
        ],
        [
          `Find the sum of the first ${2 * b} positive odd numbers.`,
          4 * b * b,
          'The first k positive odd numbers add up to k squared.',
        ],
        [
          `If x + y = ${a + c} and x − y = ${c - a}, find x.`,
          c,
          'Adding the two equations gives twice x.',
        ],
        [
          `What is the volume in cm³ of a box measuring ${a} cm by ${b} cm by 5 cm?`,
          5 * a * b,
          'Multiply length, width and height.',
        ],
        [
          `Two angles of a triangle measure ${40 + n}° and ${50 + 2 * n}°. Find the third angle in degrees.`,
          90 - 3 * n,
          'Subtract both given angles from 180 degrees.',
        ],
        [
          `A square has area ${d * d} m². Find its perimeter in metres.`,
          4 * d,
          'Take the positive square root of the area and multiply by four.',
        ],
        [
          `An arithmetic progression starts at ${b} with common difference ${a}. What is its ninth term?`,
          b + 8 * a,
          'Add eight common differences to the first term.',
        ],
        [
          `The sum of three consecutive integers is ${3 * c}. What is the greatest integer?`,
          c + 1,
          'Divide by three to get the middle integer, then add one.',
        ],
      ];
}

const covers = new Map();
function cover(i, unit, slot) {
  const key = [i, unit, slot].join('-');
  if (!covers.has(key)) {
    const Body = readFileSync(new URL('./smarttest-covers/' + key + '.png', import.meta.url));
    assert(
      Body.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
        Body.readUInt32BE(16) === 960 &&
        Body.readUInt32BE(20) === 540,
      'Invalid cover ' + key,
    );
    const file = 's3-' + createHash('sha256').update(Body).digest('hex') + '.png';
    const path = 'thumbnails/' + scope + '/' + file;
    covers.set(key, {
      Body,
      Key: 'exam-media/' + path,
      url: 'https://apismarttest.iiae.in/api/v1/media/' + path,
    });
  }
  return covers.get(key).url;
}
async function upload(urls) {
  assert(
    env.S3_MEDIA_BUCKET && env.AWS_REGION,
    'Configure S3_MEDIA_BUCKET and AWS_REGION on the VPS.',
  );
  const client = new S3Client({ region: env.AWS_REGION });
  try {
    for (const { Body, Key, url } of covers.values()) {
      if (!urls.includes(url)) continue;
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: env.S3_MEDIA_BUCKET,
            Key,
            Body,
            ContentType: 'image/png',
            IfNoneMatch: '*',
          }),
        );
      } catch (e) {
        if (e.$metadata?.httpStatusCode !== 412) throw e;
      }
      const response = await globalThis.fetch(url, {
        signal: globalThis.AbortSignal.timeout(15000),
      });
      assert(
        response.ok && Body.equals(Buffer.from(await response.arrayBuffer())),
        'Cover unavailable through the production API. Check S3 and the media route.',
      );
    }
  } finally {
    client.destroy();
  }
}
async function seed(session, verified) {
  const now = new Date();
  const plan = new Map();
  const read = (Model, filter) =>
    Model.collection
      .find(
        { organisationId: scope, ...filter },
        { session, collation: { locale: 'en', strength: 2 } },
      )
      .limit(2)
      .toArray();
  const email = process.env.SMARTTEST_AUTHOR_EMAIL?.trim().toLowerCase();
  const admins = await PlatformAdmin.collection
    .find(email ? { email } : {}, { session, projection: { _id: 1 } })
    .limit(2)
    .toArray();
  assert(admins.length === 1, 'Select one existing Super Admin with SMARTTEST_AUTHOR_EMAIL.');
  const createdBy = admins[0]._id;
  async function stage(Model, key, data) {
    const doc = new Model({
      ...data,
      _id: id(key),
      organisationId: scope,
      createdAt: now,
      updatedAt: now,
    });
    await doc.validate();
    assert(doc.organisationId.equals(scope));
    if (!plan.has(Model)) plan.set(Model, []);
    plan.get(Model).push(doc.toObject());
    return doc;
  }
  async function catalog(Model, data) {
    const { name, code, subjectId } = data;
    const rows = await read(
      Model,
      code ? { $or: [{ name }, { code }] } : { name, ...(subjectId ? { subjectId } : {}) },
    );
    if (!rows.length) return stage(Model, 'catalog/' + Model.modelName + '/' + name, data);
    const row = rows[0];
    assert(
      rows.length === 1 &&
        row.name.toLowerCase() === name.toLowerCase() &&
        !row.deletedAt &&
        !row.parentId &&
        row.isActive !== false &&
        row.active !== false,
      'Conflicting or inactive catalog entry: ' + name,
    );
    return row;
  }
  const subject = await catalog(Subject, {
    code: 'QUANT',
    name: 'Quantitative Aptitude',
    nameKey: 'quantitative aptitude',
  });
  const board = await catalog(Board, { code: 'COMP-EXAMS', name: 'Competitive Exams' });
  const topicRows = [];
  for (const name of topics)
    topicRows.push(await catalog(Topic, { name, subjectId: subject._id, createdBy }));
  const stems = new Set();
  for (const [i, exam] of exams.entries()) {
    const category = await catalog(ExamCategory, { name: exam, position: 100 + i });
    const course = await catalog(SchoolClass, { name: exam, code: exam.replaceAll(' ', '-') });
    for (const [unit, topic] of topicRows.entries()) {
      const name = exam + ' · ' + topic.name;
      const tests = [];
      for (let j = 0; j < 2; j++) {
        const n = 2 * i + j + 1;
        const key = unit + '/' + n;
        const questions = [];
        const paths = new Map([['local:' + subject._id, subject]]);
        for (const [k, [stem, answer, why]] of items(unit, n).entries()) {
          assert(!stems.has(stem) && Number.isSafeInteger(answer) && answer > 0);
          stems.add(stem);
          const gap = Math.max(1, Math.floor(answer / 10));
          const correct = id(key + '/' + k).id[0] % 4;
          const options = Array.from('abcd', (letter, index) => ({
            key: letter,
            text: String(answer + (index - correct) * gap),
          }));
          const q = await stage(PlatformQuestion, 'q/' + key + '/' + k, {
            subjectId: subject._id,
            classIds: [course._id],
            boardIds: [board._id],
            topicIds: [topic._id],
            primaryTopicId: topic._id,
            createdBy,
            stem,
            stemText: stem,
            type: 'mcq_single',
            options,
            correctAnswer: options[correct].key,
            explanation: { text: why + ' Answer: ' + answer + '.' },
            difficulty: k % 3 === 0 ? 'medium' : 'easy',
            tags: ['smarttest-quant-v1', exam.toLowerCase()],
          });
          questions.push(q);
          paths.set('path:' + q.id, {
            sourceQuestionId: q._id,
            curriculumSource: 'global',
            topicId: topic._id,
            topicName: topic.name,
            difficulty: q.difficulty,
          });
        }
        const sectionId = id('section/' + key);
        const mock = await stage(MockExam, 'mock/' + key, {
          thumbnailUrl: cover(i, unit, j + 1),
          title: name + ' · Set ' + (j + 1),
          description:
            'Quantitative aptitude mini mock. One mark per question. No negative marking.',
          createdBy,
          updatedBy: createdBy,
          bundleOnly: true,
          status: 'published',
          publishedAt: now,
          snapshotVersion: 1,
          durationMinutes: 12,
          totalMarks: 10,
          subjectIds: [subject._id],
          classIds: [course._id],
          boardIds: [board._id],
          subjectQuestionTargets: [{ subjectId: subject._id, count: 10 }],
          sections: [{ _id: sectionId, title: topic.name, marksPerQuestion: 1 }],
          questions: questions.map((q, order) => ({ questionId: q._id, order, sectionId })),
        });
        const snapshot = buildMockSnapshot(mock, questions, paths);
        assert(snapshot.totalMarks === 10 && snapshot.answerKey.length === 10);
        await stage(MockExamSnapshot, 'snapshot/' + key, {
          ...snapshot,
          mockExamId: mock._id,
          version: 1,
          publishedBy: createdBy,
          durationMinutes: 12,
          settings: mock.settings.toObject(),
          markingScheme: mock.markingScheme,
        });
        tests.push({ mockId: mock._id, trial: j === 0 });
      }
      await stage(MockTestBundle, 'bundle/' + unit + '/' + i, {
        thumbnailUrl: cover(i, unit, 0),
        name,
        description: 'Two 12-minute quantitative aptitude practice sets with 10 questions each.',
        categoryIds: [category._id],
        amountMinor: 0,
        status: 'draft',
        tests,
      });
    }
  }
  // Never reconstruct part of an existing installation or overwrite local edits.
  let found = 0,
    total = 0;
  for (const [Model, rows] of plan) {
    const ids = rows.map((row) => row._id);
    const count = await Model.collection.countDocuments(
      { organisationId: scope, _id: { $in: ids } },
      { session },
    );
    found += count;
    total += rows.length;
    console.log(Model.modelName, rows.length, 'planned,', count, 'already present');
  }
  if (found === total) {
    const missing = [];
    for (const [Model, field] of [
      [MockExam, 'title'],
      [MockTestBundle, 'name'],
    ]) {
      for (const row of plan.get(Model)) {
        const filter = {
          organisationId: scope,
          _id: row._id,
          [field]: row[field],
          deletedAt: null,
          thumbnailUrl: { $in: [null, ''] },
        };
        if (await Model.collection.findOne(filter, { session, projection: { _id: 1 } })) {
          missing.push(row.thumbnailUrl);
          if (verified) {
            assert(verified.includes(row.thumbnailUrl), 'Cover list changed. Rerun preview.');
            const result = await Model.collection.updateOne(
              filter,
              { $set: { thumbnailUrl: row.thumbnailUrl } },
              { session },
            );
            assert.equal(result.modifiedCount, 1);
          }
        }
      }
    }
    console.log('Already installed. Missing covers on matching seed records:', missing.length);
    return missing;
  }
  assert(found === 0, 'Partial seed detected. Stopping without changes.');
  for (const [Model, field] of [
    [PlatformQuestion, 'stemText'],
    [MockExam, 'title'],
    [MockTestBundle, 'name'],
  ]) {
    const match = { $in: plan.get(Model).map((row) => row[field]) };
    const filter =
      field === 'stemText'
        ? { $or: [{ stemText: match }, { stem: match }, { tags: 'smarttest-quant-v1' }] }
        : { [field]: match };
    assert(
      !(await read(Model, filter)).length,
      'Existing ' + Model.modelName + ' conflicts with seed content. No changes.',
    );
  }
  const urls = Array.from(covers.values(), (item) => item.url);
  assert.equal(urls.length, 30);
  if (!verified) return urls;
  assert(
    urls.every((url) => verified.includes(url)),
    'Seed state changed. Run preview again.',
  );
  for (const [Model, rows] of plan) {
    const result = await Model.collection.insertMany(rows, { ordered: true, session });
    assert.equal(result.insertedCount, rows.length);
  }
}
try {
  assert(process.argv.length === (apply ? 3 : 2), 'Usage: node seed-smarttest.mjs [--apply]');
  assert(
    env.MONGO_URI === target,
    'Expected the smarttest rs0 URI. Check backend/.env before running.',
  );
  assert(
    env.BUNDLE_SHARED_DATABASE !== 'smarttest',
    'Shared collection mode requires a separate migration review.',
  );
  await mongoose.connect(target, {
    autoCreate: false,
    autoIndex: false,
    serverSelectionTimeoutMS: 7000,
  });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  assert(
    hello.setName === 'rs0' && hello.isWritablePrimary && mongoose.connection.name === 'smarttest',
    'Expected writable smarttest replica set rs0.',
  );
  console.log(apply ? 'APPLY' : 'PREVIEW', target);
  const run = (verified) =>
    withPlatformScope(() =>
      mongoose.connection.transaction((session) => seed(session, verified), {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      }),
    );
  const urls = await run();
  console.log('Covers to attach:', urls.length);
  if (!apply) console.log('Preview only. No uploads or database writes.');
  else if (urls.length) {
    await upload(urls);
    await run(urls);
    console.log('Database changes committed.');
  } else console.log('No changes needed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
