import { Schema } from 'mongoose';
import { z } from 'zod';

import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { tenantModel } from '#modules/organisations/tenant-model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { ApiError } from '#utils/api-error.js';
import { objectIdSchema } from '#utils/validators.js';

const optionSchema = new Schema(
  {
    kind: { type: String, enum: ['batch', 'course'], required: true },
    name: { type: String, required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
optionSchema.index({ organisationId: 1, kind: 1, name: 1 }, { unique: true });
export const IndividualAcademicOption = tenantModel('IndividualAcademicOption', optionSchema);

const dimensions = {
  batch: [IndividualAcademicOption, { kind: 'batch' }],
  course: [IndividualAcademicOption, { kind: 'course' }],
  class: [SchoolClass, {}],
  board: [Board, {}],
};

export const academicProfileFields = Object.fromEntries(
  Object.keys(dimensions).map((dimension) => [dimension + 'Id', objectIdSchema.nullish()]),
);
export const academicTargetFields = Object.fromEntries(
  Object.keys(dimensions).map((dimension) => [
    dimension + 'Ids',
    z.array(objectIdSchema).max(100).optional(),
  ]),
);

async function assertOptions(Model, filter, ids, field) {
  const unique = [...new Set(ids)];
  const count = await Model.countDocuments({ ...filter, isActive: true, _id: { $in: unique } });
  if (count !== unique.length) {
    throw ApiError.badRequest('Choose active platform curriculum options', {
      details: [{ field, message: 'Contains an unavailable option' }],
    });
  }
}

export async function validateAcademicOptions(values, plural = false) {
  await Promise.all(
    Object.entries(dimensions).map(async ([dimension, [Model, filter]]) => {
      const field = dimension + (plural ? 'Ids' : 'Id');
      const value = values[field];
      if (value) await assertOptions(Model, filter, plural ? value : [value], field);
    }),
  );
}

function list(Model, filter = {}, fields = 'name code') {
  return Model.find({ ...filter, isActive: true })
    .select(fields)
    .sort('name')
    .lean();
}

export async function getPlatformCurriculum() {
  const [batches, courses, classes, boards, subjects, topics] = await Promise.all([
    list(IndividualAcademicOption, { kind: 'batch' }),
    list(IndividualAcademicOption, { kind: 'course' }),
    list(SchoolClass),
    list(Board),
    list(Subject),
    list(Topic, {}, 'name subjectId'),
  ]);
  const activeSubjects = new Set(subjects.map(({ _id }) => String(_id)));
  return {
    batches,
    courses,
    classes,
    boards,
    subjects,
    topics: topics.filter((topic) => activeSubjects.has(String(topic.subjectId))),
  };
}

export async function validatePracticeTopics(ids) {
  const topics = await Topic.find({ _id: { $in: ids }, isActive: true })
    .select('subjectId')
    .lean();
  const subjects = [...new Set(topics.map(({ subjectId }) => String(subjectId)))];
  const active = await Subject.countDocuments({ _id: { $in: subjects }, isActive: true });
  if (topics.length !== ids.length || active !== subjects.length) {
    throw ApiError.badRequest('Choose active Global topics');
  }
}
