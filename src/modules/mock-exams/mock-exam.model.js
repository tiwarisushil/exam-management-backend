import { curriculumTargetsField } from '#modules/exams/blueprint.js';
import { printHeaderField } from '#modules/exams/print-header.js';
import { subjectQuestionTargetsField } from '#modules/exams/subject-question-targets.js';
import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { EXAM_STATUS, MARKING_SCHEMES, MAX_SECTION_QUESTIONS } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

export const managedMockFilter = { ownerId: { $exists: false } };

/**
 * Practice / mock papers. Separate collection from scheduled exams, but the
 * same question bank, section/marking rules, and publish/snapshot pattern.
 */
const settingsSchema = new Schema(
  {
    cameraEnabled: { type: Boolean, default: false },
    shuffleQuestions: { type: Boolean, default: true },
    shuffleOptions: { type: Boolean, default: true },
    allowReview: { type: Boolean, default: true },
  },
  { _id: false },
);

const sectionSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  instructions: { type: String, trim: true, maxlength: 1000 },
  questionLimit: { type: Number, min: 1, max: MAX_SECTION_QUESTIONS, validate: Number.isInteger },
  marksPerQuestion: { type: Number, min: 0, max: 100, default: 1 },
  negativeMarksPerQuestion: { type: Number, min: 0, max: 100, default: 0 },
});

const paperQuestionSchema = new Schema(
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

const mockExamSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    excludedStudentIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    thumbnailUrl: { type: String, default: null },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', immutable: true },
    generationRequestId: { type: String, immutable: true, select: false },
    generationSignature: { type: String, immutable: true, select: false },
    generationOrganisationId: { type: Schema.Types.ObjectId, immutable: true },
    bundleOnly: {type:Boolean,default:false},
    planIds: [{ type: Schema.Types.ObjectId, ref: 'Plan' }],
    price: {
      type: new Schema(
        {
          amountMinor: { type: Number, required: true },
          currency: { type: String, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    organisationAudience: {
      batches: [String],
      classIds: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],
    },
    eligibility: {
      classIds: [Schema.Types.ObjectId],
      boardIds: [Schema.Types.ObjectId],
    },
    description: { type: String, trim: true, maxlength: 20000 },
    printHeader: printHeaderField,
    boardIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Board' }], default: undefined },
    boardId: { type: Schema.Types.ObjectId, ref: 'Board', default: null },
    subjectIds: [{ type: Schema.Types.ObjectId, ref: 'Subject' }],
    curriculumTargets: curriculumTargetsField,
    subjectQuestionTargets: subjectQuestionTargetsField,
    classIds: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],

    durationMinutes: { type: Number, required: true, min: 1, max: 600 },

    settings: { type: settingsSchema, default: () => ({}) },
    marksPerQuestion: { type: Number, min: 0, max: 100 },
    negativeMarksPerQuestion: { type: Number, min: 0, max: 100 },
    markingScheme: {
      type: String,
      enum: Object.values(MARKING_SCHEMES),
      default: MARKING_SCHEMES.SECTION,
    },
    sections: { type: [sectionSchema], default: [] },
    questions: { type: [paperQuestionSchema], default: [] },
    totalMarks: { type: Number, min: 0, default: 0 },
    /** Pass mark as a percentage of total marks. Null uses the organisation default. */
    passPercent: { type: Number, min: 0, max: 100, default: null },

    status: {
      type: String,
      enum: Object.values(EXAM_STATUS),
      default: EXAM_STATUS.DRAFT,
    },
    snapshotVersion: { type: Number, default: 0 },
    publishedAt: { type: Date },

    /** When true and published, appears on the public landing page. Admin-controlled. */
    listedOnLanding: { type: Boolean, default: false },
    landingOrder: { type: Number, default: 0 },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  baseSchemaOptions,
);

toJsonPlugin(mockExamSchema, { hide: ['generationOrganisationId'] });
mockExamSchema.get('toJSON').schemaFieldsOnly = true;
mockExamSchema.plugin(softDeletePlugin);

mockExamSchema.index({ organisationId: 1, status: 1, listedOnLanding: 1, landingOrder: 1 });

mockExamSchema.index({ organisationId: 1, subjectIds: 1 });
mockExamSchema.index({ organisationId: 1, classIds: 1 });
mockExamSchema.index({ organisationId: 1, publishedAt: -1 });
mockExamSchema.index({ organisationId: 1, listedOnLanding: 1 });
mockExamSchema.index({ organisationId: 1, createdBy: 1 });

mockExamSchema.index(
  { organisationId: 1, ownerId: 1, generationRequestId: 1 },
  { unique: true, partialFilterExpression: { generationRequestId: { $type: 'string' } } },
);

export const MockExam = tenantModel('MockExam', mockExamSchema, 'mock_exams');
