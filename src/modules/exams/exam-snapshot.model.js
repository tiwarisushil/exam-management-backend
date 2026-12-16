import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { MARKING_SCHEMES } from '#config/constants.js';
import { mediaSchema } from '#modules/media/media.schema.js';
import { answerExplanationSchema } from '#modules/questions/question.model.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Immutable record of what was published (docs/03, "Exam snapshots").
 * Redis serves the live copy on exam day; this is the durable source it can be
 * rebuilt from, and what grading reads the answer key from.
 *
 * Marks are already resolved per question, so neither the exam UI nor the
 * grader needs to know whether the paper used section-wise or question-wise
 * marking.
 */
const snapshotSectionSchema = new Schema(
  {
    sectionId: { type: Schema.Types.ObjectId, required: true },
    order: { type: Number, required: true },
    title: { type: String, required: true },
    instructions: { type: String },
    questionCount: { type: Number, required: true },
  },
  { _id: false },
);

const snapshotOptionSchema = new Schema(
  { key: String, text: String, image: { type: mediaSchema, default: undefined } },
  { _id: false },
);

const snapshotQuestionSchema = new Schema(
  {
    questionId: { type: Schema.Types.ObjectId, ref: 'Question', required: true },
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject' },
    topicId: Schema.Types.ObjectId,
    topicName: String,
    subtopicId: Schema.Types.ObjectId,
    subtopicName: String,
    sourceQuestionId: Schema.Types.ObjectId,
    curriculumSource: String,
    difficulty: String,
    subjectName: { type: String },
    subjectCode: { type: String },
    sectionId: { type: Schema.Types.ObjectId, required: true },
    order: { type: Number, required: true },
    type: { type: String, required: true },
    stem: { type: String, default: '' },
    media: { type: [mediaSchema], default: [] },
    optionsInImage: Boolean,
    options: { type: [snapshotOptionSchema], default: undefined },
    marks: { type: Number, required: true },
    negativeMarks: { type: Number, default: 0 },
  },
  { _id: false },
);

const answerKeyEntrySchema = new Schema(
  {
    questionId: { type: Schema.Types.ObjectId, required: true },
    correctAnswer: { type: Schema.Types.Mixed, required: true },
    explanation: { type: answerExplanationSchema },
  },
  { _id: false },
);

const examSnapshotSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true },
    version: { type: Number, required: true },
    markingScheme: { type: String, enum: Object.values(MARKING_SCHEMES), required: true },
    sections: { type: [snapshotSectionSchema], required: true },
    paper: { type: [snapshotQuestionSchema], required: true },
    answerKey: { type: [answerKeyEntrySchema], required: true, select: false },
    totalMarks: { type: Number, required: true },
    durationMinutes: { type: Number, required: true },
    scheduleStart: { type: Date, required: true },
    scheduleEnd: { type: Date, required: true },
    settings: { type: Schema.Types.Mixed, default: {} },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(examSnapshotSchema, { hide: ['answerKey'] });

examSnapshotSchema.index({ organisationId: 1, examId: 1, version: 1 }, { unique: true });

export const ExamSnapshot = tenantModel('ExamSnapshot', examSnapshotSchema);
