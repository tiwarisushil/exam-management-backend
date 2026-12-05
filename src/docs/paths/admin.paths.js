import {
  arrayResponse,
  commonErrors,
  listResponse,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { queryParams } from '#docs/zod-openapi.js';
import { teacherMetricsQuerySchema } from '#modules/admin/admin.validation.js';

const TAG = 'Admin dashboard';

export const adminPaths = {
  '/admin/overview': {
    get: {
      tags: [TAG],
      summary: 'Platform overview',
      description: [
        'Requires `report:view` (admin). Accounts by role and status, teacher activity,',
        'subject coverage gaps, question-bank totals with an 8-week authoring trend, exams by',
        'status with the next five upcoming, and the five most prolific teachers.',
      ].join(' '),
      responses: {
        200: successResponse('Overview metrics.', ref('AdminOverview')),
        ...commonErrors,
      },
    },
  },

  '/admin/teachers': {
    get: {
      tags: [TAG],
      summary: 'Per-teacher authoring metrics',
      description:
        'One row per teacher: assigned subjects, question counts (total, active, last 30 days, by type), last question and last login.',
      parameters: queryParams(teacherMetricsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: '`name`, `questions` (most first), `recent` (latest question), `lastLogin` or `newest`.',
        search: 'Match on full name or email.',
        status: 'Filter by account status.',
        subjectId: 'Only teachers assigned to this subject.',
      }),
      responses: {
        200: listResponse('Paginated teacher metrics.', ref('TeacherMetrics')),
        ...commonErrors,
      },
    },
  },

  '/admin/subjects': {
    get: {
      tags: [TAG],
      summary: 'Subjects with teacher and question counts',
      description: 'Active subjects first. Includes the assigned teachers for each subject.',
      responses: {
        200: arrayResponse('Subject metrics.', ref('SubjectMetrics')),
        ...commonErrors,
      },
    },
  },
};
