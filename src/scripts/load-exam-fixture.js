import { writeFile } from 'node:fs/promises';
import { Types } from 'mongoose';

import { config } from '#config/index.js';
import { QUESTION_TYPES } from '#config/constants.js';
import { initInfrastructure, closeInfrastructure } from '#loaders/index.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { recordUsage } from '#modules/organisations/billing.js';
import { Organisation, Plan } from '#modules/organisations/models.js';
import { Exam } from '#modules/exams/exam.model.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { publishExam } from '#modules/exams/exam-publish.service.js';
import { createSubject } from '#modules/subjects/subject.service.js';
import { User } from '#modules/users/user.model.js';
import { Question } from '#modules/questions/question.model.js';
import { hashPassword } from '#utils/password.js';
import { transaction } from '#utils/transaction.js';

const [slug, countText, path] = process.argv.slice(2);
const count = Number(countText);
const password = process.env.LOAD_STUDENT_PASSWORD;
if (
  config.mongo.uri !== 'mongodb://127.0.0.1:27137/ems_load_test?replicaSet=emsload' ||
  config.redis.url !== 'redis://127.0.0.1:16579' ||
  config.redis.keyPrefix !== 'ems:local-load:' ||
  config.server.port !== 4188 ||
  !/^load-[a-z0-9-]{1,32}$/.test(slug ?? '') ||
  !Number.isInteger(count) ||
  count < 1 ||
  count > 10000 ||
  !path ||
  !password
)
  throw new Error('Use the isolated load-test configuration and a fresh load-* organisation slug');

try {
  await initInfrastructure();
  if (await Organisation.exists({ slug })) throw new Error('Choose a fresh run slug');
  const plan = await Plan.create({
    name: slug,
    tier: 'custom',
    currency: 'INR',
    studentRate: 0,
    examRate: 0,
  });
  const org = await Organisation.create({
    name: slug,
    slug,
    subscription: { planId: plan._id, tier: plan.tier, name: plan.name },
  });
  await withOrganisation(org._id, async () => {
    const passwordHash = await hashPassword(password);
    const admin = await User.create({
      email: 'admin@load.example',
      fullName: 'Load Test Administrator',
      passwordHash,
      role: 'admin',
    });
    const batch = 'LOAD-EXAM';
    for (let offset = 0; offset < count; offset += 1000) {
      const students = Array.from({ length: Math.min(1000, count - offset) }, (_, i) => ({
        email: `student-${offset + i}@load.example`,
        fullName: `Load Student ${offset + i}`,
        passwordHash,
        role: 'student',
        batch,
      }));
      await transaction(async () => {
        await User.insertMany(students);
        await recordUsage(students.length);
      });
    }
    const subject = await createSubject({ code: 'LOAD', name: 'Load Test Mathematics' });
    const questions = await Question.insertMany(
      Array.from({ length: 30 }, (_, i) => ({
        subjectId: subject.id,
        type: QUESTION_TYPES.MCQ_SINGLE,
        stem: `<p>Question ${i + 1}. What is ${i + 10} plus 2?</p>`,
        stemText: `Question ${i + 1}. What is ${i + 10} plus 2?`,
        options: [0, 1, 2, 3].map((n) => ({ key: String(n), text: String(i + 12 + n) })),
        correctAnswer: '0',
        createdBy: admin._id,
      })),
    );
    const sectionId = new Types.ObjectId();
    const scheduleStart = new Date(Date.now() + 15_000);
    const exam = await Exam.create({
      title: 'Isolated 30-question load exam',
      subjectIds: [subject.id],
      scheduleStart,
      scheduleEnd: new Date(Date.now() + 3_600_000),
      durationMinutes: 40,
      sections: [{ _id: sectionId, title: 'Mathematics', marksPerQuestion: 1 }],
      questions: questions.map((q, order) => ({ questionId: q._id, sectionId, order })),
      createdBy: admin._id,
    });
    await ExamAssignment.create({ examId: exam._id, batch, assignedBy: admin._id });
    await publishExam(exam.id, { id: admin.id, role: 'admin' });
    await writeFile(
      path,
      JSON.stringify(
        {
          slug,
          count,
          organisationId: org.id,
          examId: exam.id,
          scheduleStart,
        },
        null,
        2,
      ),
    );
    process.stdout.write(`Prepared ${count} students and exam ${exam.id}` + '\n');
  });
} finally {
  await closeInfrastructure();
}
