import { Schema } from 'mongoose';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { QUESTION_TYPE_VALUES, QUESTION_TYPES } from '#config/constants.js';
import { MAX_STEM_IMAGES, mediaSchema } from '#modules/media/media.schema.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';
import { toPlainText } from '#utils/rich-text.js';

/** An option is text, an image (e.g. a structural formula), or both. */
const optionSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 16 },
    text: { type: String, trim: true, maxlength: 1000, default: '' },
    image: { type: mediaSchema, default: undefined },
  },
  { _id: false },
);

export const answerExplanationSchema = new Schema(
  {
    text: { type: String, trim: true, maxlength: 4000, default: '' },
    html: { type: String, maxlength: 20_000 },
    media: { type: [mediaSchema], default: [] },
  },
  { _id: false },
);

/**
 * Marks are deliberately not stored here: the same question can carry
 * different weight in different papers, so marking belongs to the exam
 * paper (section-wise or question-wise), not to the bank.
 */
const questionSchema = new Schema(
  {
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject', required: true },
    type: { type: String, required: true, enum: QUESTION_TYPE_VALUES },

    // Classes / competitive exams this question suits. An exam can use the
    // question only if they share at least one class.
    classIds: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],

    // Examination boards this question suits. Subjects are shared by all boards,
    // so the board lives on the question; it is what the bank is segregated by.
    boardIds: [{ type: Schema.Types.ObjectId, ref: 'Board' }],

    // Curriculum topics within the question's subject. A question may cover several.
    primaryTopicId: { type: Schema.Types.ObjectId, ref: 'Topic' },
    primarySubtopicId: { type: Schema.Types.ObjectId, ref: 'Topic' },
    topicIds: [{ type: Schema.Types.ObjectId, ref: 'Topic' }],

    // Text, diagrams (geometry, biology, chemistry), or both; at least one is required.
    // `stem` is sanitized rich text (utils/rich-text.js); `stemText` is its plain
    // text, kept for search and previews.
    stem: { type: String, trim: true, maxlength: 20_000, default: '' },
    stemText: { type: String, trim: true, maxlength: 4000, default: '' },
    media: { type: [mediaSchema], default: [] },
    optionsInImage: { type: Boolean, default: false },

    // Present for true_false, mcq_single, mcq_multi.
    options: { type: [optionSchema], default: undefined },

    /**
     * Shape depends on `type` (docs/03):
     *  true_false  -> boolean
     *  mcq_single  -> option key
     *  mcq_multi   -> option key[]
     *  fill_blank  -> normalized accepted answer string[]
     * Never projected onto student paper endpoints (docs/05, rule 5).
     */
    correctAnswer: { type: Schema.Types.Mixed, required: true, select: false },
    explanation: { type: answerExplanationSchema, select: false },

    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    tags: [{ type: String, trim: true, lowercase: true }],
    aiGenerated: { type: Boolean, select: false },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    isActive: { type: Boolean, default: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(questionSchema, { hide: ['correctAnswer', 'explanation'] });
questionSchema.plugin(softDeletePlugin);

// Teacher question-bank browsing (docs/03, design rule 4).
questionSchema.index({ organisationId: 1, subjectId: 1, type: 1, isActive: 1 });
questionSchema.index({ organisationId: 1, createdBy: 1, createdAt: -1 });

// The list is sorted newest first, with or without a subject filter. Without these,
// Mongo sorts every matching question in memory, which fails past a size limit.
questionSchema.index({ organisationId: 1, updatedAt: -1 });
questionSchema.index(
  { organisationId: 1, aiGenerated: 1, updatedAt: -1 },
  { partialFilterExpression: { aiGenerated: true } },
);
questionSchema.index({ organisationId: 1, createdAt: -1 });
questionSchema.index({ organisationId: 1, subjectId: 1, updatedAt: -1 });

questionSchema.pre('validate', function validateContent(next) {
  if (!this.stemText?.trim() && !this.stem?.trim() && (this.media?.length ?? 0) === 0) {
    this.invalidate('stem', 'Add question text, an image, or both');
  }
  if ((this.media?.length ?? 0) > MAX_STEM_IMAGES) {
    this.invalidate('media', `Use at most ${MAX_STEM_IMAGES} images`);
  }

  const needsOptions = this.type !== QUESTION_TYPES.FILL_BLANK;
  if (needsOptions && (!this.options || this.options.length < 2)) {
    this.invalidate('options', `Questions of type "${this.type}" need at least two options`);
  }
  if (!needsOptions && this.options?.length) {
    this.invalidate('options', `Questions of type "${this.type}" must not define options`);
  }
  if (this.options?.some((option) => !toPlainText(option.text) && !option.image)) {
    this.invalidate('options', 'Every option needs text, an image, or both');
  }
  next();
});

questionSchema.index({ organisationId: 1, type: 1 });
questionSchema.index({ organisationId: 1, classIds: 1 });
questionSchema.index({ organisationId: 1, boardIds: 1 });
questionSchema.index({ organisationId: 1, topicIds: 1 });
questionSchema.index({ organisationId: 1, primaryTopicId: 1, primarySubtopicId: 1, difficulty: 1 });
questionSchema.index({ organisationId: 1, difficulty: 1 });
questionSchema.index({ organisationId: 1, isActive: 1 });

const platformQuestionSchema = questionSchema.clone();
export const PlatformQuestion = tenantModel(
  'PlatformQuestion',
  platformQuestionSchema,
  'platform_questions',
);
export const Question = tenantModel('Question', questionSchema);

export function questionBankForScope() {
  return inPlatformScope() ? PlatformQuestion : Question;
}
