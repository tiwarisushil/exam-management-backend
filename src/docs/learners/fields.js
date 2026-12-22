// Stable fictitious IDs connect examples across catalogue, enrolment and attempts.
export const ids = Object.fromEntries(
  [
    'class',
    'board',
    'subject',
    'topic',
    'subtopic',
    'exam',
    'mock',
    'attempt',
    'question',
    'section',
    'bundle',
    'category',
    'student',
    'notification',
    'plan',
    'result',
    'batch',
  ].map((name, i) => [name, '64b7f1a2c3d4e5f6a7b8c9' + (i + 1).toString(16).padStart(2, '0')]),
);
export const job = '3a84b6da-6711-470a-b070-836a6876e453';
export const challenge = 'b8d134ce825e4047b5f3d6e87f50321a'.repeat(2);
export const start = '2026-09-12T09:00:00.000Z';
export const end = '2026-09-12T09:30:00.000Z';
export const submitted = '2026-09-12T09:24:00.000Z';
export const saved = '2026-09-12T09:03:00.000Z';
export const email = 'asha@example.com';
export const title = 'Algebra practice';
export const token = 'example-access-token';
export const field = (description, example) => ({ type: typeof example, description, example });
export const number = (description, example = 0) => ({ type: 'number', description, example });
export const date = (description, example = start) => ({
  ...field(description, example),
  format: 'date-time',
});
export const id = (key, description) => ({
  ...field(description, ids[key]),
  pattern: '^[a-fA-F0-9]{24}$',
});
export const object = (description, properties) => ({ type: 'object', description, properties });
export const list = (description, items) => ({ type: 'array', description, items });
export const nullable = (schema) => ({ ...schema, nullable: true });
export const percent = (description, example = 80) =>
  nullable(
    number(
      description + ' Percentage from 0 to 100 unless penalties apply. Null when unavailable.',
      example,
    ),
  );
export const attemptId = id(
  'attempt',
  'Attempt ID returned as data.id by start. Use this for saving, submission and result lookup.',
);
export const subjectId = id('subject', 'Subject associated with this curriculum entry.');
export const topicId = id('topic', 'Parent topic in the subject curriculum.');
export const subtopicId = id('subtopic', 'Child topic within the selected topic.');
export const questionId = id(
  'question',
  'Question ID from the paper. Keep this ID when options are shuffled.',
);
export const bundleId = id('bundle', 'Test series ID returned by the bundle list.');
export const mockExamId = id('mock', 'Mock paper ID for enrolment and start.');
export const amountMinor = number(
  'Price in minor currency units. For INR, 14900 paise equals ₹149.',
  14900,
);
export const thumbnailUrl = nullable(
  field(
    'Cover image URL. Show a placeholder if absent or empty.',
    'https://example.com/algebra.png',
  ),
);
export const paperTitle = field('Title shown to the learner.', title);
export const durationMinutes = number('Time allowed in minutes.', 30);
export const totalMarks = number('Maximum marks available on the paper.', 10);
export const status = field(
  'Attempt lifecycle state. Poll after submission until graded.',
  'in_progress',
);
export const startAt = date('Server time when the attempt started.');
export const serverEndAt = date('Authoritative deadline for the countdown.', end);
export const submittedAt = nullable(date('Submission time. Null while in progress.', submitted));
export const gradedAt = nullable(
  date('Time grading finished. Null before grading.', '2026-09-12T09:25:00.000Z'),
);
export const difficulty = field('Question difficulty level.', 'medium');
export const userAgent = field('Browser or app identifier for this device.', 'Mozilla/5.0');
export const profile = {
  classId: nullable(id('class', 'Selected class from data.classes[]._id.')),
  boardId: nullable(id('board', 'Examination board from data.boards[]._id.')),
};

// Keep explicit response examples in sync with the field definitions.
export function sample(schema) {
  if (schema.example !== undefined) return schema.example;
  if (schema.type === 'array') return [sample(schema.items)];
  if (schema.properties)
    return Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, sample(value)]),
    );
  if (schema.oneOf) return sample(schema.oneOf[0]);
  throw new Error('Missing learner example for ' + schema.description);
}
