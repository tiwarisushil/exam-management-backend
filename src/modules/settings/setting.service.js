import { QUESTION_TYPE_VALUES, SETTING_KEYS } from '#config/constants.js';
import { Setting } from '#modules/settings/setting.model.js';
import { ApiError } from '#utils/api-error.js';

/**
 * Which question types teachers may create. The set of types itself is fixed,
 * because the grader only knows these four; admins choose which are on.
 * Turning a type off never touches existing questions or published papers.
 */
export async function getQuestionTypeSettings() {
  const setting = await Setting.findOne({ key: SETTING_KEYS.QUESTION_TYPES }).populate(
    'updatedBy',
    'fullName',
  );

  const enabled = sanitize(setting?.value?.enabledTypes) ?? [...QUESTION_TYPE_VALUES];

  return {
    enabledTypes: enabled,
    availableTypes: [...QUESTION_TYPE_VALUES],
    updatedAt: setting?.updatedAt ?? null,
    updatedBy: setting?.updatedBy
      ? { id: setting.updatedBy.id, fullName: setting.updatedBy.fullName }
      : null,
  };
}

export async function updateQuestionTypeSettings({ enabledTypes }, actor) {
  const unique = [...new Set(enabledTypes)];

  if (unique.length === 0) {
    throw ApiError.badRequest('Keep at least one question type enabled', {
      code: 'NO_QUESTION_TYPES',
      details: [{ field: 'enabledTypes', message: 'At least one type is required' }],
    });
  }

  await Setting.findOneAndUpdate(
    { key: SETTING_KEYS.QUESTION_TYPES },
    { $set: { value: { enabledTypes: orderLikeCatalog(unique) }, updatedBy: actor.id } },
    { upsert: true, new: true, runValidators: true },
  );

  return getQuestionTypeSettings();
}

/** Used by question creation; editing existing questions is never blocked. */
export async function assertQuestionTypeEnabled(type) {
  const { enabledTypes } = await getQuestionTypeSettings();

  if (!enabledTypes.includes(type)) {
    throw ApiError.badRequest(`Questions of type "${type}" are turned off by an administrator`, {
      code: 'QUESTION_TYPE_DISABLED',
      details: [{ field: 'type', message: 'This question type is disabled' }],
    });
  }
}

function sanitize(value) {
  if (!Array.isArray(value)) return null;
  const known = value.filter((type) => QUESTION_TYPE_VALUES.includes(type));
  return known.length > 0 ? orderLikeCatalog(known) : null;
}

function orderLikeCatalog(types) {
  return QUESTION_TYPE_VALUES.filter((type) => types.includes(type));
}
