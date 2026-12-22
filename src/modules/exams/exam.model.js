import { curriculumTargetsField } from '#modules/exams/blueprint.js';
import { printHeaderField } from '#modules/exams/print-header.js';
import { subjectQuestionTargetsField } from '#modules/exams/subject-question-targets.js';
import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { EXAM_STATUS, MARKING_SCHEMES, MAX_SECTION_QUESTIONS } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

const examSettingsSchema = new Schema(
  {
    cameraEnabled: { type: Boolean, default: false },
    shuffleQuestions: { type: Boolean, default: true },
    shuffleOptions: { type: Boolean, default: true },
    graceSeconds: { type: Number, min: 0, max: 600, default: 60 },
    allowReview: { type: Boolean, default: true },
  },
  { _id: false },
);

/**
 * A paper is split into sections (e.g. "A: Single choice", "B: Diagrams").
 * `marksPerQuestion` / `negativeMarksPerQuestion` apply only under the
 * section-wise marking scheme.
 */
const examSectionSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  instructions: { type: String, trim: true, maxlength: 1000 },
  questionLimit: { type: Number, min: 1, max: MAX_SECTION_QUESTIONS, validate: Number.isInteger },
  marksPerQuestion: { type: Number, min: 0, max: 100, default: 1 },
  negativeMarksPerQuestion: { type: Number, min: 0, max: 100, default: 0 },
});

/**
 * One entry per question in the paper. `marks` / `negativeMarks` apply only
 * under the question-wise marking scheme.
 */
const examQuestionSchema = new Schema(
  {
    questionId: { type: Schema.Types.ObjectId, required: true },
    globalQuestionId: { type: Schema.Types.ObjectId },
    sectionId: { type: Schema.Types.ObjectId, required: true },
    order: { type: Number, required: true, min: 0 },
    marks: { type: Number, min: 0, max: 100 },
    negativeMarks: { type: Number, min: 0, max: 100 },
  },
  { _id: false },
);

const examSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    accessMode: { type: String, enum: ['platform', 'direct_link'], default: 'platform' },
    directLinkTokenHash: { type: String, select: false },
    directLinkTokenCiphertext: { type: String, select: false },
    excludedStudentIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    thumbnailUrl: { type: String, default: null },
    description: { type: String, trim: true, maxlength: 20000 },
    printHeader: printHeaderField,
    subjectIds: [{ type: Schema.Types.ObjectId, ref: 'Subject' }],
    curriculumTargets: curriculumTargetsField,
    subjectQuestionTargets: subjectQuestionTargetsField,
    // Target classes. When set, every paper question must share at least one.
    boardIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Board' }], default: undefined },
    boardId: { type: Schema.Types.ObjectId, ref: 'Board', default: null },
    classIds: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],

    scheduleStart: { type: Date, required: true },
    scheduleEnd: { type: Date, required: true },
    durationMinutes: { type: Number, required: true, min: 1, max: 600 },

    settings: { type: examSettingsSchema, default: () => ({}) },

    // Exactly one scheme decides every question's marks in this paper.
    marksPerQuestion: { type: Number, min: 0, max: 100 },
    negativeMarksPerQuestion: { type: Number, min: 0, max: 100 },
    markingScheme: {
      type: String,
      enum: Object.values(MARKING_SCHEMES),
      default: MARKING_SCHEMES.SECTION,
    },
    sections: { type: [examSectionSchema], default: [] },
    questions: { type: [examQuestionSchema], default: [] },
    totalMarks: { type: Number, min: 0, default: 0 },
    /** Pass mark as a percentage of total marks. Null uses the organisation default. */
    passPercent: { type: Number, min: 0, max: 100, default: null },

    status: {
      type: String,
      enum: Object.values(EXAM_STATUS),
      default: EXAM_STATUS.DRAFT,
    },
    snapshotVersion: { type: Number, default: 0 }, // bumped on each publish
    firstPublishedAt: { type: Date },
    publishedAt: { type: Date },
    resultsPublishedAt: { type: Date },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  baseSchemaOptions,
);

toJsonPlugin(examSchema, { hide: ['directLinkTokenHash', 'directLinkTokenCiphertext'] });
examSchema.plugin(softDeletePlugin);

examSchema.index({ organisationId: 1, status: 1, scheduleStart: 1 });

examSchema.pre('validate', function validateWindow(next) {
  if (this.scheduleEnd <= this.scheduleStart) {
    this.invalidate('scheduleEnd', 'scheduleEnd must be after scheduleStart');
  }
  next();
});

examSchema.index({ organisationId: 1, subjectIds: 1 });
examSchema.index({ organisationId: 1, classIds: 1 });
examSchema.index({ organisationId: 1, scheduleStart: 1 });
examSchema.index({ organisationId: 1, createdBy: 1 });

export const Exam = tenantModel('Exam', examSchema);
