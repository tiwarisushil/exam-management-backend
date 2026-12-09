import { Organisation } from '#modules/organisations/models.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { transaction } from '#utils/transaction.js';
import { recordUsage } from '#modules/organisations/billing.js';
import crypto from 'node:crypto';
import process from 'node:process';

import { EXAM_STATUS, MARKING_SCHEMES, QUESTION_TYPES, ROLES } from '#config/constants.js';
import { config, env } from '#config/index.js';
import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import * as assignmentService from '#modules/exams/exam-assignment.service.js';
import * as publishService from '#modules/exams/exam-publish.service.js';
import * as examService from '#modules/exams/exam.service.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import * as mockPublishService from '#modules/mock-exams/mock-exam-publish.service.js';
import * as mockExamService from '#modules/mock-exams/mock-exam.service.js';
import { Question } from '#modules/questions/question.model.js';
import * as questionService from '#modules/questions/question.service.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { createSubject } from '#modules/subjects/subject.service.js';
import { Topic } from '#modules/topics/topic.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import {
  BOARDS,
  CLASSES,
  SUBJECTS,
  SUBJECT_TOPICS,
  TOPIC_TAGS,
} from '#scripts/seed-demo-curriculum.js';
import { buildDemoDiagrams, mediaEnabledForSeed } from '#scripts/seed-demo-diagrams.js';
import { BOARD_PLAN, buildQuestionSets } from '#scripts/seed-demo-questions.js';
import { logger } from '#utils/logger.js';
import { hashPassword } from '#utils/password.js';
import { sanitizeRichText } from '#utils/rich-text.js';

/**
 * Fills a development database with boards, classes, subjects, accounts for
 * each role, authentic questions (text / text+image / image-only stems and
 * options), exams, and landing-page mock exams.
 *
 * Safe to re-run: creates only what is missing. New accounts share one password
 * from SEED_DEMO_PASSWORD or a generated value printed once.
 *
 * Usage: npm run seed:demo   (run `npm run seed:admin` first)
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const ORIGINAL_MATH_TOPICS = new Map([
  ['What is half of 20?', 'Fractions and percentages'],
  ['How many sides does a triangle have?', 'Geometry'],
  ['What is 7 + 5?', 'Number systems'],
]);

const TEACHERS = [
  {
    fullName: 'Anita Sharma',
    email: 'anita.sharma@example.com',
    subjects: ['MATH', 'SCI'],
    classes: ['CLASS-8', 'CLASS-9', 'CLASS-10'],
  },
  {
    fullName: 'Rahul Verma',
    email: 'rahul.verma@example.com',
    subjects: ['PHY', 'CHEM'],
    classes: ['CLASS-11', 'CLASS-12', 'JEE-MAIN'],
  },
  {
    fullName: 'Meera Nair',
    email: 'meera.nair@example.com',
    subjects: ['ENG', 'BIO'],
    classes: ['CLASS-9', 'CLASS-10', 'CLASS-11', 'CLASS-12', 'NEET'],
  },
  {
    fullName: 'Vikram Joshi',
    email: 'vikram.joshi@example.com',
    subjects: ['CS', 'MATH'],
    classes: ['CLASS-11', 'CLASS-12', 'JEE-MAIN', 'CUET'],
  },
  {
    fullName: 'Fatima Khan',
    email: 'fatima.khan@example.com',
    subjects: ['HIST', 'GEO'],
    classes: ['CLASS-6', 'CLASS-7', 'CLASS-8', 'CLASS-9', 'CLASS-10', 'CLASS-11'],
  },
  {
    fullName: 'Suresh Iyer',
    email: 'suresh.iyer@example.com',
    subjects: ['PHY', 'MATH'],
    classes: ['CLASS-12', 'JEE-MAIN', 'CUET'],
  },
];

const OTHER_USERS = [
  { fullName: 'Kiran Moderator', email: 'kiran.moderator@example.com', role: ROLES.MODERATOR },
  {
    fullName: 'Priya Desk',
    email: 'priya.moderator@example.com',
    role: ROLES.MODERATOR,
  },
  {
    fullName: 'Aarav Patel',
    email: 'aarav.patel@example.com',
    role: ROLES.STUDENT,
    batch: '12-Sci',
  },
  { fullName: 'Diya Singh', email: 'diya.singh@example.com', role: ROLES.STUDENT, batch: '12-Sci' },
  { fullName: 'Kabir Khan', email: 'kabir.khan@example.com', role: ROLES.STUDENT, batch: '10-A' },
  {
    fullName: 'Ananya Reddy',
    email: 'ananya.reddy@example.com',
    role: ROLES.STUDENT,
    batch: '10-A',
  },
  {
    fullName: 'Rohan Mehta',
    email: 'rohan.mehta@example.com',
    role: ROLES.STUDENT,
    batch: '11-PCM',
  },
  {
    fullName: 'Ishita Bose',
    email: 'ishita.bose@example.com',
    role: ROLES.STUDENT,
    batch: 'NEET-A',
  },
];

// ---------------------------------------------------------------- helpers

const counts = {};
const tally = (kind, created) => {
  counts[kind] ??= { created: 0, existing: 0 };
  counts[kind][created ? 'created' : 'existing'] += 1;
};

/** Finds a record by `key`, creating it from `key` + `data` only when missing. */
async function ensure(kind, Model, key, data = {}) {
  const found = await Model.findOne(key).setOptions({ includeDeleted: true });
  if (found) {
    tally(kind, false);
    return found;
  }
  tally(kind, true);
  return Model.create({ ...key, ...data });
}

async function seedCatalog() {
  const boards = new Map();
  for (const { code, ...data } of BOARDS) {
    boards.set(code, await ensure('boards', Board, { code }, data));
  }

  const classes = new Map();
  for (const { code, ...data } of CLASSES) {
    classes.set(code, await ensure('classes', SchoolClass, { code }, data));
  }

  const subjects = new Map();
  for (const { code, ...data } of SUBJECTS) {
    const existing = await Subject.findOne({ code });
    const subject =
      existing ?? (await Subject.findById((await createSubject({ code, ...data })).id));
    tally('subjects', !existing);
    subjects.set(code, subject);
  }

  return { boards, classes, subjects };
}

async function seedTopics(admin) {
  const subjects = await Subject.find({
    code: { $in: Object.keys(SUBJECT_TOPICS) },
    isActive: true,
  }).select('code');

  for (const subject of subjects) {
    const names = new Set([
      ...SUBJECT_TOPICS[subject.code],
      ...Object.keys(TOPIC_TAGS[subject.code] ?? {}),
    ]);
    for (const name of names) {
      await ensure('topics', Topic, { subjectId: subject._id, name }, { createdBy: admin._id });
    }
  }
}

async function assignSeedQuestionTopics() {
  const subjects = await Subject.find({
    code: { $in: [...Object.keys(TOPIC_TAGS), 'DEMO-MATH'] },
    isActive: true,
  }).select('code');

  for (const subject of subjects) {
    const originalMath = subject.code === 'DEMO-MATH';
    const filter = originalMath
      ? { stemText: { $in: [...ORIGINAL_MATH_TOPICS.keys()] } }
      : { tags: /^seed:/ };
    const [topics, questions] = await Promise.all([
      Topic.find({ subjectId: subject._id, isActive: true }).select('name').lean(),
      Question.find({ subjectId: subject._id, ...filter })
        .select('stemText tags topicIds')
        .lean(),
    ]);
    const topicIdsByName = new Map(topics.map(({ name, _id }) => [name, _id]));

    const updates = [];
    for (const question of questions) {
      const names = originalMath
        ? [ORIGINAL_MATH_TOPICS.get(question.stemText)]
        : Object.entries(TOPIC_TAGS[subject.code])
            .filter(([, tags]) => tags.some((tag) => question.tags.includes(tag)))
            .map(([name]) => name);
      const matchedIds = names.map((name) => topicIdsByName.get(name)).filter(Boolean);
      if (!matchedIds.length) {
        throw new Error(
          `No active topic matched seeded question ${question._id} in ${subject.code}`,
        );
      }
      const existing = new Set(question.topicIds.map(String));
      const missingIds = matchedIds.filter((id) => !existing.has(String(id)));
      tally('question_topics', missingIds.length > 0);
      if (missingIds.length) {
        updates.push({
          updateOne: {
            filter: { _id: question._id, subjectId: subject._id, deletedAt: null },
            update: { $addToSet: { topicIds: { $each: missingIds } } },
            timestamps: false,
          },
        });
      }
    }
    if (updates.length) await Question.bulkWrite(updates);
  }
}

async function seedUsers({ classes, subjects }, password) {
  const passwordHash = await hashPassword(password);
  const users = new Map();

  for (const teacher of TEACHERS) {
    const subjectIds = teacher.subjects.map((code) => subjects.get(code)._id);
    const classIds = teacher.classes.map((code) => classes.get(code)._id);
    const existing = await User.findOne({ email: teacher.email }).setOptions({
      includeDeleted: true,
    });

    if (existing) {
      // Keep assignments in sync so new seed questions never hit CLASS_NOT_ASSIGNED.
      existing.subjects = subjectIds;
      existing.classes = classIds;
      existing.fullName = teacher.fullName;
      existing.role = ROLES.TEACHER;
      existing.status = USER_STATUS.ACTIVE;
      await existing.save();
      tally('teachers', false);
      users.set(teacher.email, existing);
      continue;
    }

    users.set(
      teacher.email,
      await ensure(
        'teachers',
        User,
        { email: teacher.email },
        {
          fullName: teacher.fullName,
          role: ROLES.TEACHER,
          status: USER_STATUS.ACTIVE,
          passwordHash,
          subjects: subjectIds,
          classes: classIds,
        },
      ),
    );
  }

  for (const { email, ...data } of OTHER_USERS) {
    users.set(
      email,
      await ensure(
        data.role === ROLES.STUDENT ? 'students' : 'moderators',
        User,
        { email },
        { ...data, status: USER_STATUS.ACTIVE, passwordHash },
      ),
    );
  }

  return users;
}

/** One shared diagram pack (stored under the first subject folder) reused by all subjects. */
async function seedDiagrams(subjects) {
  if (!mediaEnabledForSeed()) {
    process.stdout.write(
      'Media driver is not local — seeding text-only questions (image variants skipped).\n',
    );
    return new Map();
  }
  const hostSubject = subjects.get('MATH') ?? [...subjects.values()][0];
  const diagrams = await buildDemoDiagrams(hostSubject._id);
  counts.diagrams = { created: diagrams.size, existing: 0 };
  return diagrams;
}

/** Questions go through the real service, so every API rule applies. */
async function seedQuestions({ boards, classes, subjects }, users, diagrams) {
  const questionSets = buildQuestionSets(diagrams);
  const bySubject = new Map();

  for (const [code, set] of Object.entries(questionSets)) {
    const subject = subjects.get(code);
    const teacher = users.get(set.author);
    if (!subject || !teacher) {
      logger.warn(
        { code, author: set.author },
        'Skipping question set — missing subject or teacher',
      );
      continue;
    }

    const author = {
      id: teacher.id,
      role: ROLES.TEACHER,
      subjects: teacher.subjects.map(String),
    };
    const stored = [];

    for (const [index, question] of set.questions.entries()) {
      const plan = BOARD_PLAN[code] ?? { first: ['CBSE'], rest: ['CBSE'] };
      const boardCodes = index < 3 ? plan.first : plan.rest;
      const seedTag = `seed:${question.seedKey}`;
      const { text: stemText } = sanitizeRichText(question.stem ?? '');

      let existing = await Question.findOne({
        subjectId: subject._id,
        tags: seedTag,
      }).setOptions({ includeDeleted: true });

      // Older demo seeds keyed only by stem text — adopt them and stamp the seed tag.
      if (!existing && stemText) {
        existing = await Question.findOne({
          subjectId: subject._id,
          stemText,
        }).setOptions({ includeDeleted: true });
      }

      if (existing) {
        await Question.updateOne(
          { _id: existing._id },
          {
            $addToSet: {
              boardIds: { $each: boardCodes.map((c) => boards.get(c)._id) },
              tags: seedTag,
            },
          },
        );
        tally('questions', false);
        stored.push(existing);
        continue;
      }

      const { seedKey: _seedKey, ...payload } = question;
      const created = await questionService.createQuestion(
        {
          ...payload,
          subjectId: subject.id,
          classIds: set.classes.map((classCode) => classes.get(classCode).id),
          boardIds: boardCodes.map((boardCode) => boards.get(boardCode).id),
        },
        author,
      );
      tally('questions', true);
      stored.push(await Question.findById(created.id));
    }
    bySubject.set(code, stored);
  }

  return bySubject;
}

function idsOf(questions, code, types) {
  return (questions.get(code) ?? [])
    .filter((question) => types.includes(question.type))
    .map((question) => question.id);
}

async function seedExams({ classes, subjects }, users, questions, admin) {
  const start = new Date(Date.now() + 2 * DAY_MS);
  start.setUTCHours(4, 30, 0, 0); // 10:00 IST
  const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
  const choice = [QUESTION_TYPES.MCQ_SINGLE, QUESTION_TYPES.MCQ_MULTI, QUESTION_TYPES.TRUE_FALSE];
  const everything = Object.values(QUESTION_TYPES);

  const published = 'Physics & Chemistry Unit Test (Class 12, ISC)';
  if (await Exam.exists({ title: published })) {
    tally('exams', false);
  } else {
    const exam = await examService.createExam(
      {
        title: published,
        description: 'Unit test covering mechanics, optics, atomic structure and acids and bases.',
        subjectIds: [subjects.get('PHY').id, subjects.get('CHEM').id],
        classIds: [classes.get('CLASS-12').id],
        scheduleStart: start,
        scheduleEnd: end,
        durationMinutes: 90,
        settings: {
          shuffleQuestions: true,
          shuffleOptions: true,
          graceSeconds: 30,
          allowReview: true,
        },
      },
      admin,
    );

    await examService.setPaper(
      exam.id,
      {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'Section A: Objective',
            instructions: 'Choose the correct option(s). Wrong answers carry negative marking.',
            marksPerQuestion: 2,
            negativeMarksPerQuestion: 0.5,
            questions: [
              ...idsOf(questions, 'PHY', choice),
              ...idsOf(questions, 'CHEM', choice),
            ].map((questionId) => ({ questionId })),
          },
          {
            title: 'Section B: Fill in the blanks',
            marksPerQuestion: 3,
            negativeMarksPerQuestion: 0,
            questions: [
              ...idsOf(questions, 'PHY', [QUESTION_TYPES.FILL_BLANK]),
              ...idsOf(questions, 'CHEM', [QUESTION_TYPES.FILL_BLANK]),
            ].map((questionId) => ({ questionId })),
          },
        ],
      },
      admin,
    );
    await assignmentService.setAssignments(exam.id, { studentIds: [], batches: ['12-Sci'] }, admin);
    await publishService.publishExam(exam.id, admin);
    await Exam.findByIdAndUpdate(exam.id, { applicationsOpen: true });
    tally('exams', true);
  }

  await Exam.updateOne(
    { title: published, status: EXAM_STATUS.PUBLISHED },
    { $set: { applicationsOpen: true } },
  );

  const draft = 'Mathematics & Science Quiz (Class 10, CBSE)';
  if (await Exam.exists({ title: draft })) {
    tally('exams', false);
  } else {
    const exam = await examService.createExam(
      {
        title: draft,
        description: 'Short quiz. Still a draft: marks and assignments are not final.',
        subjectIds: [subjects.get('MATH').id, subjects.get('SCI').id],
        classIds: [classes.get('CLASS-10').id],
        scheduleStart: new Date(start.getTime() + 5 * DAY_MS),
        scheduleEnd: new Date(end.getTime() + 5 * DAY_MS),
        durationMinutes: 45,
        settings: {},
      },
      admin,
    );

    const entries = [
      ...idsOf(questions, 'MATH', everything),
      ...idsOf(questions, 'SCI', everything),
    ];
    await examService.setPaper(
      exam.id,
      {
        markingScheme: MARKING_SCHEMES.QUESTION,
        sections: [
          {
            title: 'Quiz',
            questions: entries.map((questionId, index) => ({
              questionId,
              marks: index % 3 === 0 ? 1 : 2,
              negativeMarks: 0,
            })),
          },
        ],
      },
      admin,
    );
    tally('exams', true);
  }

  const histGeo = 'History & Geography Mid-term (Class 10, CBSE)';
  if (await Exam.exists({ title: histGeo })) {
    tally('exams', false);
  } else {
    const exam = await examService.createExam(
      {
        title: histGeo,
        description: 'Modern India, freedom struggle, rivers and physiography.',
        subjectIds: [subjects.get('HIST').id, subjects.get('GEO').id],
        classIds: [classes.get('CLASS-10').id],
        scheduleStart: new Date(start.getTime() + 7 * DAY_MS),
        scheduleEnd: new Date(end.getTime() + 7 * DAY_MS),
        durationMinutes: 60,
        settings: {
          shuffleQuestions: false,
          shuffleOptions: true,
          graceSeconds: 20,
          allowReview: true,
        },
      },
      admin,
    );

    await examService.setPaper(
      exam.id,
      {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'History',
            marksPerQuestion: 2,
            negativeMarksPerQuestion: 0,
            questions: idsOf(questions, 'HIST', everything).map((questionId) => ({ questionId })),
          },
          {
            title: 'Geography',
            marksPerQuestion: 2,
            negativeMarksPerQuestion: 0,
            questions: idsOf(questions, 'GEO', everything).map((questionId) => ({ questionId })),
          },
        ],
      },
      admin,
    );
    await assignmentService.setAssignments(exam.id, { studentIds: [], batches: ['10-A'] }, admin);
    await publishService.publishExam(exam.id, admin);
    await Exam.findByIdAndUpdate(exam.id, { applicationsOpen: true });
    tally('exams', true);
  }

  const csPaper = 'Computer Science Practice Test (Class 12)';
  if (await Exam.exists({ title: csPaper })) {
    tally('exams', false);
  } else {
    const exam = await examService.createExam(
      {
        title: csPaper,
        description: 'Number systems, OOP, algorithms and databases.',
        subjectIds: [subjects.get('CS').id],
        classIds: [classes.get('CLASS-12').id, classes.get('CUET').id],
        scheduleStart: new Date(start.getTime() + 4 * DAY_MS),
        scheduleEnd: new Date(end.getTime() + 4 * DAY_MS),
        durationMinutes: 50,
        settings: {},
      },
      admin,
    );

    await examService.setPaper(
      exam.id,
      {
        markingScheme: MARKING_SCHEMES.QUESTION,
        sections: [
          {
            title: 'CS',
            questions: idsOf(questions, 'CS', everything).map((questionId, index) => ({
              questionId,
              marks: index < 4 ? 2 : 3,
              negativeMarks: 0,
            })),
          },
        ],
      },
      admin,
    );
    await assignmentService.setAssignments(
      exam.id,
      {
        studentIds: [],
        batches: ['12-Sci', '11-PCM'],
      },
      admin,
    );
    await publishService.publishExam(exam.id, admin);
    await Exam.findByIdAndUpdate(exam.id, { applicationsOpen: true });
    tally('exams', true);
  }

  // Keep teacher reference used so lint stays clean when exams don't need users map.
  void users;
}

async function seedMockExams({ classes, subjects }, questions, admin) {
  const choice = [QUESTION_TYPES.MCQ_SINGLE, QUESTION_TYPES.MCQ_MULTI, QUESTION_TYPES.TRUE_FALSE];
  const everything = Object.values(QUESTION_TYPES);

  const mocks = [
    {
      title: 'JEE Main Physics Warm-up Mock',
      description:
        'Timed practice on mechanics, energy and electrostatics. Featured on the landing page.',
      subjectIds: [subjects.get('PHY').id],
      classIds: [classes.get('JEE-MAIN').id, classes.get('CLASS-12').id],
      durationMinutes: 60,
      landingOrder: 10,
      paper: {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'Physics objective',
            instructions: 'Single and multi-correct items with light negative marking.',
            marksPerQuestion: 4,
            negativeMarksPerQuestion: 1,
            questions: idsOf(questions, 'PHY', choice).map((questionId) => ({ questionId })),
          },
          {
            title: 'Numerical fill-ins',
            marksPerQuestion: 4,
            negativeMarksPerQuestion: 0,
            questions: idsOf(questions, 'PHY', [QUESTION_TYPES.FILL_BLANK]).map((questionId) => ({
              questionId,
            })),
          },
        ],
      },
    },
    {
      title: 'Class 10 CBSE Maths & Science Mock',
      description:
        'A short mixed mock for board practice. Listed publicly for students to preview.',
      subjectIds: [subjects.get('MATH').id, subjects.get('SCI').id],
      classIds: [classes.get('CLASS-10').id],
      durationMinutes: 45,
      landingOrder: 20,
      paper: {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'Quiz',
            marksPerQuestion: 2,
            negativeMarksPerQuestion: 0.5,
            questions: [
              ...idsOf(questions, 'MATH', everything),
              ...idsOf(questions, 'SCI', everything),
            ]
              .slice(0, 12)
              .map((questionId) => ({ questionId })),
          },
        ],
      },
    },
    {
      title: 'NEET Biology Practice Mock',
      description: 'Cell, genetics and digestion practice paper advertised on the home page.',
      subjectIds: [subjects.get('BIO').id],
      classIds: [classes.get('NEET').id, classes.get('CLASS-12').id],
      durationMinutes: 50,
      landingOrder: 30,
      paper: {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'Biology',
            marksPerQuestion: 4,
            negativeMarksPerQuestion: 1,
            questions: idsOf(questions, 'BIO', everything).map((questionId) => ({ questionId })),
          },
        ],
      },
    },
    {
      title: 'JEE Chemistry Structures Mock',
      description: 'Organic structures, molecules and acids–bases — includes diagram questions.',
      subjectIds: [subjects.get('CHEM').id],
      classIds: [classes.get('JEE-MAIN').id, classes.get('CLASS-12').id],
      durationMinutes: 40,
      landingOrder: 40,
      paper: {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'Chemistry',
            marksPerQuestion: 4,
            negativeMarksPerQuestion: 1,
            questions: idsOf(questions, 'CHEM', everything).map((questionId) => ({ questionId })),
          },
        ],
      },
    },
    {
      title: 'CUET Computer Science Mock',
      description: 'Algorithms, OOP and databases for CUET aspirants.',
      subjectIds: [subjects.get('CS').id],
      classIds: [classes.get('CUET').id, classes.get('CLASS-12').id],
      durationMinutes: 45,
      landingOrder: 50,
      paper: {
        markingScheme: MARKING_SCHEMES.SECTION,
        sections: [
          {
            title: 'CS',
            marksPerQuestion: 5,
            negativeMarksPerQuestion: 1,
            questions: idsOf(questions, 'CS', everything).map((questionId) => ({ questionId })),
          },
        ],
      },
    },
  ];

  for (const spec of mocks) {
    if (await MockExam.exists({ title: spec.title })) {
      tally('mock_exams', false);
      continue;
    }

    const { paper, landingOrder, ...payload } = spec;
    const mockExam = await mockExamService.createMockExam(
      {
        ...payload,
        settings: {
          shuffleQuestions: true,
          shuffleOptions: true,
          allowReview: true,
        },
      },
      admin,
    );
    await mockExamService.setPaper(mockExam.id, paper, admin);
    await mockPublishService.publishMockExam(mockExam.id, admin);
    await mockExamService.setLandingVisibility(
      mockExam.id,
      { listedOnLanding: true, landingOrder },
      admin,
    );
    tally('mock_exams', true);
  }
}

async function seedDemo() {
  if (config.isProduction) {
    throw new Error('Refusing to seed demo data when NODE_ENV=production');
  }

  await initInfrastructure();

  const org = await Organisation.findOne({ slug: process.env.SEED_ORG_SLUG ?? '' });
  if (!org) throw new Error('Set SEED_ORG_SLUG to an existing organisation');
  return withOrganisation(org._id, async () => {
    const adminEmail = env.SEED_ADMIN_EMAIL?.toLowerCase();
    const admin =
      (adminEmail && (await User.findOne({ email: adminEmail, role: ROLES.ADMIN }))) ||
      (await User.findOne({ role: ROLES.ADMIN }));
    if (!admin) throw new Error('No admin account found. Run `npm run seed:admin` first.');

    const assignTopicsOnly = process.argv.includes('--assign-question-topics');
    if (process.argv.includes('--topics-only') || assignTopicsOnly) {
      await seedTopics(admin);
      const { created = 0, existing = 0 } = counts.topics ?? {};
      process.stdout.write(`\n${org.slug} topics: ${created} new, ${existing} already there\n`);
      if (assignTopicsOnly) {
        await assignSeedQuestionTopics();
        const links = counts.question_topics ?? { created: 0, existing: 0 };
        process.stdout.write(
          `${org.slug} questions: ${links.created} updated, ${links.existing} already matched\n`,
        );
      }
      return;
    }

    const generated = !env.SEED_DEMO_PASSWORD;
    const password = env.SEED_DEMO_PASSWORD ?? `Demo-${crypto.randomBytes(6).toString('hex')}Aa1`;

    const catalog = await seedCatalog();
    await seedTopics(admin);
    const users = await transaction(async () => {
      const before = await User.countDocuments({ role: 'student', status: 'active' });
      const result = await seedUsers(catalog, password);
      const after = await User.countDocuments({ role: 'student', status: 'active' });
      if (after !== before) await recordUsage(after - before);
      return result;
    });
    const diagrams = await seedDiagrams(catalog.subjects);
    const questions = await seedQuestions(catalog, users, diagrams);
    await assignSeedQuestionTopics();
    const actor = { id: admin.id, role: ROLES.ADMIN };
    await seedExams(catalog, users, questions, actor);
    await seedMockExams(catalog, questions, actor);

    const summary = Object.entries(counts)
      .map(([kind, { created, existing }]) => `${kind}: ${created} new, ${existing} already there`)
      .join('\n  ');
    const accountsCreated = ['teachers', 'moderators', 'students'].reduce(
      (sum, kind) => sum + (counts[kind]?.created ?? 0),
      0,
    );

    process.stdout.write(`\nDemo data ready.\n  ${summary}\n`);
    if (accountsCreated > 0) {
      process.stdout.write(
        `\nNew accounts (teachers, moderator, students) use the password: ${password}` +
          (generated
            ? '\nIt was generated for this run; set SEED_DEMO_PASSWORD to choose your own.'
            : '') +
          '\n',
      );
    }
  });
}

seedDemo()
  .then(async () => {
    await closeInfrastructure();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error({ err: error }, 'Demo seed failed');
    console.error(`\nDemo seed failed: ${error.message}`);
    if (error.details) console.error(JSON.stringify(error.details, null, 2));
    await closeInfrastructure();
    process.exit(1);
  });
