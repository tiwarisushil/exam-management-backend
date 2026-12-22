import {
  ATTEMPT_STATUS,
  EXAM_STATUS,
  QUESTION_TYPE_VALUES,
  ROLE_VALUES,
} from '#config/constants.js';
import { PERMISSIONS } from '#config/permissions.js';

const objectId = {
  type: 'string',
  pattern: '^[a-f\\d]{24}$',
  example: '64b7f1a2c3d4e5f6a7b8c9d0',
};

const timestamp = { type: 'string', format: 'date-time' };
const teacherPhoto = {
  type: 'string',
  maxLength: 65536,
  description: 'Teacher photo as a JPEG data URL up to 192 × 192 pixels.',
};

/**
 * Response-side schemas. Request-side schemas are generated from the Zod
 * validation schemas (see ../zod-openapi.js), so only outputs are declared here.
 */
export const schemas = {
  ObjectId: objectId,

  ErrorEnvelope: {
    type: 'object',
    description: 'Every failed request uses this shape.',
    required: ['success', 'error'],
    properties: {
      success: {
        type: 'boolean',
        enum: [false],
        description: 'False when the request failed.',
        example: false,
      },
      error: {
        type: 'object',
        description: 'Use the code to determine the next action and details to highlight inputs.',
        required: ['code', 'message'],
        properties: {
          code: {
            type: 'string',
            description: 'Stable machine-readable code; safe to branch on.',
            example: 'VALIDATION_ERROR',
          },
          message: {
            type: 'string',
            description: 'Short explanation of the failure.',
            example: 'Request validation failed',
          },
          details: {
            description: 'Field-level issues, or context for the failure.',
            oneOf: [
              {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    field: {
                      type: 'string',
                      description: 'Input location and field path, including array indexes.',
                      example: 'body.email',
                    },
                    message: {
                      type: 'string',
                      description: 'Validation feedback for this input.',
                      example: 'Invalid email address',
                    },
                    code: {
                      type: 'string',
                      description: 'Validation rule that failed.',
                      example: 'invalid_format',
                    },
                  },
                },
              },
              {
                type: 'object',
                description: 'Operation-specific context, such as a delay before retrying.',
                example: { retryAfterSeconds: 60 },
                additionalProperties: true,
              },
            ],
          },
        },
      },
      requestId: {
        type: 'string',
        description: 'Echoed in the `x-request-id` header; quote it in bug reports.',
        example: '2f1c2e2e-9a3d-4f0a-9f0b-6d7a1f5c8b21',
      },
    },
  },

  PaginationMeta: {
    type: 'object',
    properties: {
      page: { type: 'integer', example: 1 },
      limit: { type: 'integer', example: 20 },
      total: { type: 'integer', example: 137 },
      totalPages: { type: 'integer', example: 7 },
    },
  },

  Permission: {
    type: 'string',
    enum: Object.values(PERMISSIONS),
    description: 'Capability granted by the caller role.',
  },

  User: {
    type: 'object',
    properties: {
      id: objectId,
      fullName: { type: 'string', example: 'Asha Rao' },
      email: { type: 'string', format: 'email', example: 'asha.rao@exam.local' },
      phone: { type: 'string', maxLength: 30 },
      qualifications: { type: 'string', maxLength: 300, example: 'M.Sc. Mathematics, B.Ed.' },
      designation: { type: 'string', maxLength: 100, example: 'Senior teacher' },
      experienceYears: { type: 'number', minimum: 0, maximum: 100, example: 4.5 },
      photo: teacherPhoto,
      role: { type: 'string', enum: ROLE_VALUES },
      status: { type: 'string', enum: ['active', 'disabled'] },
      isActive: { type: 'boolean' },
      subjects: {
        type: 'array',
        description: 'Teachers only: subjects this teacher may author questions for.',
        items: {
          oneOf: [objectId, { $ref: '#/components/schemas/SubjectRef' }],
        },
      },
      batch: {
        type: 'string',
        nullable: true,
        description: 'Students only: used for batch-level exam assignment.',
        example: 'BATCH-A',
      },
      classes: {
        type: 'array',
        description: 'Student class memberships or teacher authoring classes.',
        items: { oneOf: [objectId, { $ref: '#/components/schemas/SchoolClass' }] },
      },
      lastLoginAt: { ...timestamp, nullable: true },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  AuthUser: {
    allOf: [
      { $ref: '#/components/schemas/User' },
      {
        type: 'object',
        properties: {
          permissions: {
            type: 'array',
            items: { $ref: '#/components/schemas/Permission' },
          },
        },
      },
    ],
  },

  SubjectRef: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'MATH' },
      name: { type: 'string', example: 'Mathematics' },
    },
  },

  BoardRef: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'CBSE' },
      name: { type: 'string', example: 'CBSE' },
    },
  },

  Board: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'CBSE' },
      name: { type: 'string', example: 'Central Board of Secondary Education' },
      description: { type: 'string', nullable: true },
      order: { type: 'integer', example: 10 },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  TopicRef: {
    type: 'object',
    properties: {
      id: objectId,
      name: { type: 'string', example: 'Quadratic equations' },
    },
  },

  Topic: {
    type: 'object',
    description:
      'Chapter / curriculum topic within a subject. No separate code — identified by name under its subject.',
    properties: {
      subtopicCount: {
        type: 'integer',
        minimum: 0,
        description: 'Direct child count returned for top-level topics with question counts.',
      },
      id: objectId,
      parentId: {
        oneOf: [
          objectId,
          { type: 'object', properties: { id: objectId, name: { type: 'string' } } },
        ],
      },
      subjectId: {
        oneOf: [objectId, { $ref: '#/components/schemas/SubjectRef' }],
      },
      name: { type: 'string', example: 'Quadratic equations' },
      questionCount: {
        type: 'integer',
        minimum: 0,
        description:
          'Tagged questions outside the recycle bin. Returned when requested or used for sorting on the topics list.',
      },
      description: { type: 'string', nullable: true },
      isActive: { type: 'boolean' },
      createdBy: objectId,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  SchoolClass: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'JEE-MAIN' },
      name: { type: 'string', example: 'JEE Main' },
      description: { type: 'string', nullable: true },
      order: { type: 'integer', example: 20 },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  RecycleBinItem: {
    type: 'object',
    properties: {
      id: objectId,
      type: {
        type: 'string',
        enum: [
          'question',
          'exam',
          'mock_exam',
          'organisation',
          'subject',
          'board',
          'topic',
          'class',
        ],
      },
      title: { type: 'string', example: 'MATH · Mathematics' },
      subtitle: { type: 'string', example: 'Subject' },
      deletedAt: timestamp,
      deletedBy: {
        type: 'object',
        nullable: true,
        properties: { id: objectId, fullName: { type: 'string' } },
      },
    },
  },

  RecycleBinRestored: {
    type: 'object',
    properties: {
      id: objectId,
      type: { type: 'string' },
      title: { type: 'string' },
    },
  },

  RecycleBinSummary: {
    type: 'object',
    description: 'Number of items in the bin, by type.',
    properties: {
      question: { type: 'integer' },
      exam: { type: 'integer' },
      mock_exam: { type: 'integer' },
      organisation: { type: 'integer' },
      subject: { type: 'integer' },
      board: { type: 'integer' },
      class: { type: 'integer' },
    },
  },

  BoardMetrics: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'CBSE' },
      name: { type: 'string', example: 'Central Board of Secondary Education' },
      description: { type: 'string', nullable: true },
      order: { type: 'integer' },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      subjectCount: { type: 'integer', example: 5 },
      activeQuestionCount: { type: 'integer', example: 120 },
    },
  },

  ClassMetrics: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'CLASS-10' },
      name: { type: 'string', example: 'Class 10' },
      description: { type: 'string', nullable: true },
      order: { type: 'integer' },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      teacherCount: { type: 'integer', example: 4 },
      activeQuestionCount: { type: 'integer', example: 230 },
      examCount: { type: 'integer', example: 6 },
    },
  },

  Subject: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'MATH' },
      name: { type: 'string', example: 'Mathematics' },
      description: { type: 'string', nullable: true },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  Media: {
    type: 'object',
    description:
      'An image stored in S3 and delivered through a signed URL (diagrams, structural formulas).',
    required: ['url', 'fileId'],
    properties: {
      url: {
        type: 'string',
        format: 'uri',
        example: 'https://api.example.com/api/v1/media/files/64b7.../cell.png',
      },
      fileId: { type: 'string', example: '6650f1c2e3a9b1d2c3e4f5a6' },
      filePath: { type: 'string', example: '/exams/questions/64b7.../cell.png' },
      width: { type: 'integer', example: 1200 },
      height: { type: 'integer', example: 800 },
      alt: {
        type: 'string',
        description: 'Read to screen-reader users.',
        example: 'Labelled diagram of a plant cell',
      },
    },
  },

  QuestionOption: {
    type: 'object',
    description: 'Text, an image, or both.',
    properties: {
      key: { type: 'string', example: 'a' },
      text: { type: 'string', example: 'Chlorophyll' },
      image: { allOf: [{ $ref: '#/components/schemas/Media' }], nullable: true },
    },
  },

  Question: {
    type: 'object',
    description:
      'Text, images, or both. Marks are not part of a bank question; they are set per exam paper. `correctAnswer` is never returned by list endpoints.',
    properties: {
      id: objectId,
      subjectId: objectId,
      boardIds: {
        type: 'array',
        description: 'Examination boards the question suits. Subjects are shared by all boards.',
        items: { $ref: '#/components/schemas/BoardRef' },
      },
      topicIds: {
        type: 'array',
        description: 'Curriculum topics within the question subject. A question may cover several.',
        items: { $ref: '#/components/schemas/TopicRef' },
      },
      type: { type: 'string', enum: QUESTION_TYPE_VALUES },
      stem: { type: 'string', example: 'Identify the organelle marked X.' },
      media: { type: 'array', items: { $ref: '#/components/schemas/Media' } },
      options: { type: 'array', items: { $ref: '#/components/schemas/QuestionOption' } },
      difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
      aiGenerated: { type: 'boolean', description: 'Set on questions created with AI generation.' },
      tags: { type: 'array', items: { type: 'string' } },
      createdBy: objectId,
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },
  QuestionWithKey: {
    allOf: [
      { $ref: '#/components/schemas/Question' },
      {
        type: 'object',
        properties: {
          correctAnswer: {
            description:
              'Present only for a caller who may edit the question. Shape follows `type`: boolean, one option key, option keys, or accepted strings.',
            oneOf: [
              { type: 'boolean' },
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
            ],
          },
        },
      },
    ],
  },

  QuestionStats: {
    type: 'object',
    properties: {
      total: { type: 'integer', example: 128 },
      active: { type: 'integer', example: 120 },
      inactive: { type: 'integer', example: 8 },
      withImages: {
        type: 'integer',
        description: 'Questions with at least one image.',
        example: 31,
      },
      bySubject: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            subjectId: objectId,
            code: { type: 'string', example: 'MATH' },
            name: { type: 'string', example: 'Mathematics' },
            count: { type: 'integer', example: 64 },
          },
        },
      },
      byType: {
        type: 'object',
        additionalProperties: { type: 'integer' },
        example: { mcq_single: 80, mcq_multi: 20, true_false: 18, fill_blank: 10 },
      },
      byDifficulty: {
        type: 'object',
        additionalProperties: { type: 'integer' },
        example: { easy: 40, medium: 60, hard: 28 },
      },
    },
  },

  ExamSettings: {
    type: 'object',
    properties: {
      cameraEnabled: { type: 'boolean', default: false },
      shuffleQuestions: { type: 'boolean' },
      shuffleOptions: { type: 'boolean' },
      graceSeconds: { type: 'integer', example: 60 },
      allowReview: { type: 'boolean' },
    },
  },

  Exam: {
    type: 'object',
    properties: {
      id: objectId,
      title: { type: 'string', example: 'Term 1 Biology' },
      description: { type: 'string', nullable: true },
      subjectIds: { type: 'array', items: objectId },
      scheduleStart: timestamp,
      scheduleEnd: timestamp,
      durationMinutes: { type: 'integer', example: 90 },
      settings: { $ref: '#/components/schemas/ExamSettings' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionId: objectId,
            order: { type: 'integer' },
            marks: { type: 'number', nullable: true },
          },
        },
      },
      marksPerQuestion: { type: 'number', minimum: 0, maximum: 100 },
      negativeMarksPerQuestion: { type: 'number', minimum: 0, maximum: 100 },
      markingScheme: {
        type: 'string',
        enum: ['paper', 'section', 'question'],
        description: "Exactly one rule decides every question's marks in this paper.",
      },
      totalMarks: { type: 'number', example: 100 },
      status: { type: 'string', enum: Object.values(EXAM_STATUS) },
      snapshotVersion: {
        type: 'integer',
        description: 'Bumped on every publish; attempts are bound to one version.',
        example: 2,
      },
      publishedAt: { ...timestamp, nullable: true },
      resultsPublishedAt: { ...timestamp, nullable: true },
      createdBy: objectId,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  ExamSummary: {
    allOf: [
      { $ref: '#/components/schemas/ExamBase' },
      {
        type: 'object',
        properties: {
          questionCount: { type: 'integer', example: 40 },
          assignmentCount: {
            type: 'integer',
            description: 'Assignment entries (students plus batches), not distinct students.',
            example: 2,
          },
        },
      },
    ],
  },

  ExamBase: {
    type: 'object',
    properties: {
      id: objectId,
      title: { type: 'string', example: 'Term 1 Mathematics' },
      description: { type: 'string', nullable: true },
      subjectIds: { type: 'array', items: { $ref: '#/components/schemas/SubjectRef' } },
      scheduleStart: timestamp,
      scheduleEnd: timestamp,
      durationMinutes: { type: 'integer', example: 90 },
      settings: { $ref: '#/components/schemas/ExamSettings' },
      marksPerQuestion: { type: 'number', minimum: 0, maximum: 100 },
      negativeMarksPerQuestion: { type: 'number', minimum: 0, maximum: 100 },
      markingScheme: {
        type: 'string',
        enum: ['paper', 'section', 'question'],
        description: "Exactly one rule decides every question's marks in this paper.",
      },
      totalMarks: { type: 'number', example: 100 },
      status: { type: 'string', enum: Object.values(EXAM_STATUS) },
      snapshotVersion: { type: 'integer', example: 1 },
      publishedAt: { ...timestamp, nullable: true },
      createdBy: {
        type: 'object',
        properties: { id: objectId, fullName: { type: 'string' } },
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  },

  ExamSection: {
    type: 'object',
    properties: {
      id: objectId,
      title: { type: 'string', example: 'Section B: Diagrams' },
      instructions: { type: 'string', example: 'Answer all questions.' },
      marksPerQuestion: {
        type: 'number',
        description: 'Used under section-wise marking.',
        example: 4,
      },
      negativeMarksPerQuestion: {
        type: 'number',
        description: 'Used under section-wise marking.',
        example: 1,
      },
      questionCount: { type: 'integer', example: 10 },
      sectionMarks: { type: 'number', example: 40 },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionId: objectId,
            order: { type: 'integer' },
            marks: {
              type: 'number',
              nullable: true,
              description: 'Stored value; used under question-wise marking.',
            },
            negativeMarks: {
              type: 'number',
              nullable: true,
              description: 'Stored value; used under question-wise marking.',
            },
            effectiveMarks: {
              type: 'number',
              description: 'What this question is worth under the active scheme.',
            },
            effectiveNegativeMarks: { type: 'number' },
            question: {
              description: 'The bank question without its answer key; null if it was removed.',
              allOf: [{ $ref: '#/components/schemas/Question' }],
              nullable: true,
            },
          },
        },
      },
    },
  },

  ExamDetail: {
    allOf: [
      { $ref: '#/components/schemas/ExamBase' },
      {
        type: 'object',
        properties: {
          questionCount: { type: 'integer', example: 40 },
          sections: { type: 'array', items: { $ref: '#/components/schemas/ExamSection' } },
          paperSummary: {
            type: 'object',
            properties: {
              byType: { type: 'object', additionalProperties: { type: 'integer' } },
              byDifficulty: { type: 'object', additionalProperties: { type: 'integer' } },
              withImages: { type: 'integer' },
              totalMarks: { type: 'number' },
            },
          },
          readiness: { $ref: '#/components/schemas/PublishReadiness' },
        },
      },
    ],
  },
  PublishReadiness: {
    type: 'object',
    properties: {
      ready: { type: 'boolean' },
      reachableStudents: { type: 'integer', example: 120 },
      checks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            code: {
              type: 'string',
              enum: [
                'HAS_QUESTIONS',
                'QUESTIONS_AVAILABLE',
                'HAS_STUDENTS',
                'STARTS_IN_FUTURE',
                'DURATION_FITS',
              ],
            },
            label: { type: 'string' },
            passed: { type: 'boolean' },
          },
        },
      },
    },
  },

  ExamDashboard: {
    type: 'object',
    properties: {
      counts: {
        type: 'object',
        description: 'Exams at each stage.',
        properties: {
          draft: { type: 'integer' },
          published: { type: 'integer' },
          archived: { type: 'integer' },
        },
      },
      upcoming: {
        type: 'array',
        description: 'The next published exams that have not ended yet.',
        items: {
          type: 'object',
          properties: {
            id: objectId,
            title: { type: 'string' },
            scheduleStart: timestamp,
            scheduleEnd: timestamp,
            durationMinutes: { type: 'integer' },
            questionCount: { type: 'integer' },
            assignmentCount: { type: 'integer', description: 'Students and batches assigned.' },
          },
        },
      },
    },
  },

  BatchCount: {
    type: 'object',
    properties: {
      batch: { type: 'string', example: 'BATCH-A' },
      studentCount: { type: 'integer', example: 60 },
    },
  },

  ExamAssignments: {
    type: 'object',
    properties: {
      students: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: objectId,
            fullName: { type: 'string' },
            email: { type: 'string', format: 'email' },
            batch: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['active', 'disabled'] },
          },
        },
      },
      batches: { type: 'array', items: { $ref: '#/components/schemas/BatchCount' } },
      reachableStudents: {
        type: 'integer',
        description: 'Distinct active students reached through students and batches.',
        example: 121,
      },
    },
  },

  QuestionTypeSettings: {
    type: 'object',
    properties: {
      enabledTypes: { type: 'array', items: { type: 'string', enum: QUESTION_TYPE_VALUES } },
      availableTypes: { type: 'array', items: { type: 'string', enum: QUESTION_TYPE_VALUES } },
      updatedAt: { ...timestamp, nullable: true },
      updatedBy: {
        type: 'object',
        nullable: true,
        properties: { id: objectId, fullName: { type: 'string' } },
      },
    },
  },

  SubjectTeachersResult: {
    type: 'object',
    properties: {
      added: { type: 'integer', example: 1 },
      removed: { type: 'integer', example: 0 },
      teachers: { type: 'array', items: { $ref: '#/components/schemas/User' } },
    },
  },

  SubjectMetrics: {
    type: 'object',
    properties: {
      id: objectId,
      code: { type: 'string', example: 'MATH' },
      name: { type: 'string', example: 'Mathematics' },
      description: { type: 'string', nullable: true },
      isActive: { type: 'boolean' },
      createdAt: timestamp,
      teacherCount: { type: 'integer', example: 3 },
      teachers: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: objectId, fullName: { type: 'string' }, status: { type: 'string' } },
        },
      },
      questionCount: { type: 'integer', example: 120 },
      activeQuestionCount: { type: 'integer', example: 112 },
    },
  },

  TeacherMetrics: {
    type: 'object',
    properties: {
      id: objectId,
      fullName: { type: 'string' },
      photo: teacherPhoto,
      email: { type: 'string', format: 'email' },
      status: { type: 'string', enum: ['active', 'disabled'] },
      lastLoginAt: { ...timestamp, nullable: true },
      createdAt: timestamp,
      subjects: { type: 'array', items: { $ref: '#/components/schemas/SubjectRef' } },
      questions: {
        type: 'object',
        properties: {
          total: { type: 'integer', example: 64 },
          active: { type: 'integer', example: 60 },
          last30Days: { type: 'integer', example: 12 },
          lastCreatedAt: { ...timestamp, nullable: true },
          byType: { type: 'object', additionalProperties: { type: 'integer' } },
        },
      },
    },
  },

  AdminOverview: {
    type: 'object',
    properties: {
      generatedAt: timestamp,
      users: {
        type: 'object',
        description: 'Per role: `{ active, disabled }`.',
        additionalProperties: {
          type: 'object',
          properties: { active: { type: 'integer' }, disabled: { type: 'integer' } },
        },
      },
      teachers: {
        type: 'object',
        properties: {
          total: { type: 'integer' },
          active: { type: 'integer' },
          withoutSubjects: { type: 'integer' },
          notLoggedIn30Days: { type: 'integer' },
          authoredLast30Days: { type: 'integer' },
        },
      },
      subjects: {
        type: 'object',
        properties: {
          total: { type: 'integer' },
          active: { type: 'integer' },
          archived: { type: 'integer' },
          withoutTeachers: { type: 'array', items: { $ref: '#/components/schemas/SubjectRef' } },
          withoutQuestions: { type: 'array', items: { $ref: '#/components/schemas/SubjectRef' } },
        },
      },
      questions: {
        type: 'object',
        properties: {
          total: { type: 'integer' },
          active: { type: 'integer' },
          inactive: { type: 'integer' },
          last30Days: { type: 'integer' },
          byType: { type: 'object', additionalProperties: { type: 'integer' } },
          byDifficulty: { type: 'object', additionalProperties: { type: 'integer' } },
          weeklyTrend: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                weekStart: { type: 'string', format: 'date', example: '2026-11-23' },
                count: { type: 'integer' },
              },
            },
          },
        },
      },
      exams: {
        type: 'object',
        properties: {
          byStatus: { type: 'object', additionalProperties: { type: 'integer' } },
          openNow: {
            type: 'array',
            description: 'Published exams currently open, up to five ordered by closing time.',
            items: {
              type: 'object',
              properties: { id: objectId, title: { type: 'string' }, scheduleEnd: timestamp },
            },
          },
          upcoming: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: objectId,
                title: { type: 'string' },
                scheduleStart: timestamp,
                scheduleEnd: timestamp,
                durationMinutes: { type: 'integer' },
                totalMarks: { type: 'number' },
                questionCount: { type: 'integer' },
              },
            },
          },
        },
      },
      topTeachers: { type: 'array', items: { $ref: '#/components/schemas/TeacherMetrics' } },
    },
  },

  MediaUploadAuth: {
    type: 'object',
    description: 'Authenticated organisation upload endpoint.',
    properties: {
      uploadUrl: { type: 'string' },
      driver: { type: 'string' },
      maxFileBytes: { type: 'integer', example: 5242880 },
      allowedTypes: { type: 'array', items: { type: 'string' } },
    },
  },

  MediaStatus: {
    type: 'object',
    properties: {
      enabled: {
        type: 'boolean',
        description: 'False until the S3 bucket and region are configured.',
      },
      maxFileBytes: { type: 'integer' },
      allowedTypes: { type: 'array', items: { type: 'string' } },
    },
  },

  AttemptMineList: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: objectId,
            title: { type: 'string' },
            description: { type: 'string' },
            scheduleStart: timestamp,
            scheduleEnd: timestamp,
            durationMinutes: { type: 'integer' },
            totalMarks: { type: 'number' },
            resultsPublishedAt: { ...timestamp, nullable: true },
            attempt: {
              type: 'object',
              nullable: true,
              properties: {
                attemptId: objectId,
                status: { type: 'string', enum: Object.values(ATTEMPT_STATUS) },
                startAt: timestamp,
                serverEndAt: timestamp,
                submittedAt: { ...timestamp, nullable: true },
                gradedAt: { ...timestamp, nullable: true },
              },
            },
          },
        },
      },
    },
  },

  AttemptStart: {
    type: 'object',
    properties: {
      id: objectId,
      examId: objectId,
      status: { type: 'string', enum: Object.values(ATTEMPT_STATUS) },
      startAt: timestamp,
      serverEndAt: {
        ...timestamp,
        description: 'Server-authoritative deadline; clients must not trust local clocks.',
      },
      snapshotVersion: { type: 'integer', example: 2 },
      durationMinutes: { type: 'integer', example: 90 },
      title: { type: 'string' },
      totalMarks: { type: 'number' },
    },
  },

  AttemptPaper: {
    type: 'object',
    description: 'Served from the published Redis snapshot, without answer keys.',
    properties: {
      attemptId: objectId,
      examId: objectId,
      snapshotVersion: { type: 'integer' },
      serverEndAt: timestamp,
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionId: objectId,
            order: { type: 'integer' },
            type: { type: 'string', enum: QUESTION_TYPE_VALUES },
            stem: { type: 'string' },
            marks: { type: 'number' },
            options: { type: 'array', items: { $ref: '#/components/schemas/QuestionOption' } },
          },
        },
      },
      savedAnswers: {
        type: 'array',
        description: 'Answers already buffered for this attempt, for resume after reload.',
        items: { $ref: '#/components/schemas/AttemptAnswer' },
      },
      integrityWarningCount: { type: 'integer', minimum: 0 },
      integrityWarningLimit: { type: 'integer', example: 3 },
    },
  },

  AttemptIntegrityWarning: {
    type: 'object',
    description: 'Response after recording a lockdown integrity strike.',
    properties: {
      attemptId: objectId,
      warningCount: { type: 'integer', minimum: 0 },
      warningLimit: { type: 'integer', example: 3 },
      shouldSubmit: { type: 'boolean' },
      submitted: { type: 'boolean' },
      status: { type: 'string', enum: Object.values(ATTEMPT_STATUS) },
      logs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', example: 'fullscreen_exit' },
            warningNumber: { type: 'integer' },
            at: timestamp,
            detail: { type: 'string', nullable: true },
          },
        },
      },
    },
  },

  AttemptAnswer: {
    type: 'object',
    properties: {
      questionId: objectId,
      value: {
        description:
          'Shape depends on question type: boolean, option key, option key array, or text.',
        oneOf: [
          { type: 'boolean' },
          { type: 'string' },
          { type: 'array', items: { type: 'string' } },
          { type: 'object', nullable: true },
        ],
      },
      savedAt: timestamp,
    },
  },

  AttemptSaveAck: {
    type: 'object',
    description: 'Accepted into Redis; the durable write happens on a queue.',
    properties: {
      accepted: { type: 'integer', example: 3 },
      savedAt: timestamp,
      serverEndAt: timestamp,
    },
  },

  AttemptSubmit: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['submitted'] },
      grading: { type: 'string', enum: ['in_progress', 'completed'] },
      submittedAt: timestamp,
    },
  },

  AttemptStatus: {
    type: 'object',
    properties: {
      attemptId: objectId,
      status: { type: 'string', enum: Object.values(ATTEMPT_STATUS) },
      serverEndAt: timestamp,
      submittedAt: { ...timestamp, nullable: true },
      integrityWarningCount: { type: 'integer', minimum: 0 },
      integrityWarningLimit: { type: 'integer', example: 3 },
      score: {
        type: 'number',
        nullable: true,
        description: 'Present only once results are published.',
      },
    },
  },

  Result: {
    type: 'object',
    properties: {
      id: objectId,
      examId: objectId,
      studentId: objectId,
      attemptId: objectId,
      score: { type: 'number', example: 72 },
      maxScore: { type: 'number', example: 100 },
      correctCount: { type: 'integer', example: 36 },
      wrongCount: { type: 'integer', example: 12 },
      unansweredCount: { type: 'integer', example: 2 },
      isPublished: { type: 'boolean' },
      publishedAt: { ...timestamp, nullable: true },
      gradedAt: timestamp,
    },
  },

  Session: {
    type: 'object',
    description: 'Active refresh session stored in Redis.',
    properties: {
      sessionId: { type: 'string', format: 'uuid' },
      createdAt: timestamp,
      ip: { type: 'string', example: '203.0.113.9' },
      userAgent: { type: 'string', example: 'Mozilla/5.0' },
      role: { type: 'string', enum: ROLE_VALUES },
    },
  },

  LoginResult: {
    type: 'object',
    properties: {
      user: { $ref: '#/components/schemas/AuthUser' },
      accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
      expiresIn: {
        type: 'string',
        description: 'Access token lifetime, as configured.',
        example: '15m',
      },
    },
  },

  RevokeResult: {
    type: 'object',
    properties: { revoked: { type: 'integer', description: 'Sessions removed.', example: 2 } },
  },

  HealthLive: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['ok'] },
      uptimeSeconds: { type: 'integer', example: 3_600 },
    },
  },

  HealthReady: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['ready', 'degraded'] },
      dependencies: {
        type: 'object',
        properties: { mongo: { type: 'boolean' }, redis: { type: 'boolean' } },
      },
    },
  },

  HealthInfo: {
    type: 'object',
    properties: {
      service: { type: 'string', example: 'exam-management-api' },
      env: { type: 'string', example: 'development' },
      apiPrefix: { type: 'string', example: '/api/v1' },
    },
  },
};
