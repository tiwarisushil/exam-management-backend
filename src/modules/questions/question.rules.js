import { QUESTION_TYPES } from '#config/constants.js';
import { ApiError } from '#utils/api-error.js';
import { sanitizeRichText, toPlainText } from '#utils/rich-text.js';

/**
 * Cross-field rules the Zod schemas cannot express on their own: the answer key
 * has to reference options that actually exist, and an update has to be checked
 * against the type already stored on the question.
 */

const invalid = (message, field = 'correctAnswer') =>
  ApiError.unprocessable(message, {
    code: 'INVALID_ANSWER_KEY',
    details: [{ field, message }],
  });

export function assertOptionsUsable(type, options = []) {
  if (type === QUESTION_TYPES.FILL_BLANK) return;

  const keys = options.map((option) => option.key.trim().toLowerCase());
  if (new Set(keys).size !== keys.length) {
    throw invalid('Option keys must be unique within a question', 'options');
  }
}

const STEM_TEXT_LIMIT = 4000;
const OPTION_TEXT_LIMIT = 1000;

/**
 * Sanitizes the editor's rich text in place of what the client sent: block
 * formatting for the stem, inline only (bold, italic, sub/superscript) for
 * options. Limits apply to the visible text, not to the markup around it.
 */
export function sanitizeContent(payload) {
  const result = { ...payload };

  if (payload.stem !== undefined) {
    const { html, text } = sanitizeRichText(payload.stem);
    if (text.length > STEM_TEXT_LIMIT) {
      throw ApiError.unprocessable(`Keep the question under ${STEM_TEXT_LIMIT} characters`, {
        details: [{ field: 'stem', message: `At most ${STEM_TEXT_LIMIT} characters of text` }],
      });
    }
    result.stem = html;
    result.stemText = text;
  }

  if (payload.options !== undefined) {
    result.options = payload.options.map((option, index) => {
      const { html, text } = sanitizeRichText(option.text, { inline: true });
      if (text.length > OPTION_TEXT_LIMIT) {
        throw ApiError.unprocessable(`Keep each option under ${OPTION_TEXT_LIMIT} characters`, {
          details: [
            { field: `options.${index}`, message: `At most ${OPTION_TEXT_LIMIT} characters` },
          ],
        });
      }
      return { ...option, text: html };
    });
  }

  if (payload.explanation?.html !== undefined) {
    const { html, text } = sanitizeRichText(payload.explanation.html);
    if (text.length > STEM_TEXT_LIMIT || html.length > 20_000) {
      throw ApiError.unprocessable(
        'Keep the answer explanation under 4000 characters and simplify its formatting',
        {
          details: [{ field: 'explanation', message: 'The answer explanation is too long' }],
        },
      );
    }
    result.explanation = { media: payload.explanation.media, html: text ? html : undefined };
  }

  return result;
}

/** A question, and each of its options, is text, an image, or both; never empty. */
export function assertContent({ type, stem, media = [], options, optionsInImage }) {
  if (optionsInImage) {
    if (type !== QUESTION_TYPES.MCQ_SINGLE || media.length !== 1) {
      throw invalid('Single choice with options in the image requires one image', 'media');
    }
    if (
      options?.some((option, index) => {
        const letter = String.fromCharCode(65 + index);
        return (
          option.key !== letter.toLowerCase() || option.text !== `Option ${letter}` || option.image
        );
      })
    ) {
      throw invalid('Use consecutive option letters starting at A', 'options');
    }
  }
  if (!toPlainText(stem) && media.length === 0) {
    throw ApiError.unprocessable('Add question text, an image, or both', {
      code: 'EMPTY_QUESTION',
      details: [{ field: 'stem', message: 'Text or an image is required' }],
    });
  }

  const emptyIndex = (options ?? []).findIndex(
    (option) => !toPlainText(option.text) && !option.image,
  );
  if (emptyIndex !== -1) {
    throw ApiError.unprocessable('Every option needs text, an image, or both', {
      code: 'EMPTY_OPTION',
      details: [{ field: `options.${emptyIndex}`, message: 'Text or an image is required' }],
    });
  }
}

/** Every image referenced by a question, including its explanation. */
export function collectMedia({ media = [], options = [], explanation }) {
  return [
    ...media,
    ...(options ?? []).map((option) => option.image).filter(Boolean),
    ...(explanation?.media ?? []),
  ];
}

/**
 * Validates the answer key against the question type and returns it in the
 * form that gets stored. Fill-in-the-blank keys are normalized so grading can
 * compare them without per-attempt string juggling.
 */
export function normalizeAnswerKey({ type, options = [], correctAnswer }) {
  const optionKeys = new Set(options.map((option) => option.key));

  switch (type) {
    case QUESTION_TYPES.TRUE_FALSE: {
      if (typeof correctAnswer !== 'boolean') {
        throw invalid('True/false questions need a boolean answer key');
      }
      return correctAnswer;
    }

    case QUESTION_TYPES.MCQ_SINGLE: {
      if (typeof correctAnswer !== 'string' || !optionKeys.has(correctAnswer)) {
        throw invalid(`Answer key must be one of the option keys: ${[...optionKeys].join(', ')}`);
      }
      return correctAnswer;
    }

    case QUESTION_TYPES.MCQ_MULTI: {
      if (!Array.isArray(correctAnswer) || correctAnswer.length === 0) {
        throw invalid('Multi-correct questions need at least one correct option key');
      }

      const unique = [...new Set(correctAnswer)];
      if (unique.length !== correctAnswer.length) {
        throw invalid('Answer key contains duplicate option keys');
      }

      const unknown = unique.filter((key) => !optionKeys.has(key));
      if (unknown.length > 0) {
        throw invalid(`Answer key references unknown option keys: ${unknown.join(', ')}`);
      }
      if (unique.length === optionKeys.size) {
        throw invalid('Marking every option correct makes the question meaningless');
      }
      return unique;
    }

    case QUESTION_TYPES.FILL_BLANK: {
      if (!Array.isArray(correctAnswer) || correctAnswer.length === 0) {
        throw invalid('Fill-in-the-blank questions need at least one accepted answer');
      }

      const normalized = [
        ...new Set(correctAnswer.map((value) => String(value).trim().toLowerCase())),
      ].filter(Boolean);

      if (normalized.length === 0) {
        throw invalid('Accepted answers cannot be blank');
      }
      return normalized;
    }

    default:
      throw invalid(`Unsupported question type: ${type}`, 'type');
  }
}

/** Options only exist for choice-based types; fill-in-the-blank must not carry any. */
export function assertOptionsMatchType(type, options) {
  const needsOptions = type !== QUESTION_TYPES.FILL_BLANK;

  if (needsOptions && (!options || options.length < 2)) {
    throw ApiError.unprocessable(`Questions of type "${type}" need at least two options`, {
      details: [{ field: 'options', message: 'At least two options required' }],
    });
  }
  if (!needsOptions && options?.length) {
    throw ApiError.unprocessable(`Questions of type "${type}" must not define options`, {
      details: [{ field: 'options', message: 'Not allowed for this type' }],
    });
  }
}
