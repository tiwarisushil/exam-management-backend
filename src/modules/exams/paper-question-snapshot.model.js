import { Schema } from 'mongoose';

import { tenantModel } from '#modules/organisations/tenant-model.js';

const schema = new Schema(
  {
    paperKind: { type: String, enum: ['exam', 'mock_exam'], required: true },
    paperId: { type: Schema.Types.ObjectId, required: true },
    sourceQuestionId: { type: Schema.Types.ObjectId, required: true },
    content: { type: Schema.Types.Mixed, required: true },
    correctAnswer: { type: Schema.Types.Mixed, required: true, select: false },
    explanation: { type: Schema.Types.Mixed, select: false },
  },
  { timestamps: true },
);

schema.index(
  { organisationId: 1, paperKind: 1, paperId: 1, sourceQuestionId: 1 },
  { unique: true },
);

export const PaperQuestionSnapshot = tenantModel(
  'PaperQuestionSnapshot',
  schema,
  'paper_question_snapshots',
);
