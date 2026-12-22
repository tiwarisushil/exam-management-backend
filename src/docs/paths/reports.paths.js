import { z } from 'zod';
import { learningFilters } from '#modules/learning/learning.routes.js';
import { period, listQuery } from '#modules/insights/insights.routes.js';
import { objectIdSchema } from '#utils/validators.js';
import { jsonBody, queryParams, schemaFrom } from '#docs/zod-openapi.js';
import { commonErrors, successResponse } from '#docs/components/responses.js';

const reports = [
  [
    'me/learning',
    'Review my published results by topic and difficulty',
    'Use coverage to distinguish untested topics from topics with enough evidence.',
  ],
  [
    'students/{id}/learning',
    'Read one student’s learning report',
    'Use the student ID to load curriculum performance and answer history.',
  ],
  [
    'students/{id}/progress',
    'Inspect a student’s progress',
    'Use history and the date window to compare recent answers.',
  ],
  [
    'students/{id}/weaknesses',
    'Identify weak topics for a student',
    'Use curriculum classifications and targets to plan revision.',
  ],
  [
    'batches/{id}/learning',
    'Compare learning outcomes for one batch',
    'Select a batch from scopes. The path ID overrides batchId.',
  ],
  [
    'classes/{id}/learning',
    'Review class learning outcomes',
    'Use a class ID to restrict the report to attempts recorded for that class.',
  ],
  [
    'heatmap',
    'Compare performance across topics',
    'Group the curriculum rows by subject and use comparison for batch differences.',
  ],
  [
    'scopes',
    'List batches with matching attempts',
    'Use batches[].id as batchId in report filters.',
  ],
  [
    'questions/{id}/quality',
    'Inspect answer choices and question quality',
    'Use the source question ID. Inspect choices, discrimination and review before editing the question.',
  ],
  [
    'curriculum-coverage',
    'Compare the question bank with assessed topics',
    'Check coverage for available and assessed counts, including untested topics.',
  ],
  [
    'recommended-blueprint',
    'Recommend question allocations',
    'Set count to the desired paper size. Review targets before creating the paper. Requires release 3 or later.',
  ],
  [
    'review',
    'Review flagged learning outcomes',
    'Returns the learning report and runs the review process. Requires release 3 or later.',
  ],
  [
    'advice',
    'Request AI advice for priority topics',
    'Requires release 4 and configured AI. Returns up to 12 topic recommendations.',
  ],
];
const insights = [
  [
    'me',
    'Review my performance',
    'Use summary, papers, trend, strengths and weaknesses for the learner dashboard.',
    period,
  ],
  [
    'students',
    'Find students for a report',
    'Use items[].id to open a report. The total is in data.total.',
    listQuery,
  ],
  [
    'students/{id}',
    'Read a student’s assessment history',
    'Use summary, trend and papers to compare scores. Check hasQuestionData before displaying topic results.',
    period,
  ],
  [
    'groups',
    'List available batches and classes',
    'Use batches or classes with the matching group type and ID.',
  ],
  [
    'groups/{type}/{id}',
    'Compare students in a batch or class',
    'Use summary, students, trend and heatmap to identify learners who need help.',
    period,
  ],
  [
    'papers',
    'Find published or archived papers',
    'Use items and total for paging. Keep the paper kind with the ID for drill-down.',
    listQuery.extend({ kind: z.enum(['exam', 'mock']).default('exam') }),
  ],
  [
    'papers/{kind}/{id}',
    'Inspect a paper’s results',
    'Use summary, funnel, distribution and questions for the report. Show pass mark controls only when canEditPassMark is true.',
    z.object({
      batchId: objectIdSchema.optional(),
      attempt: z.enum(['first', 'latest', 'best', 'all']).optional(),
    }),
  ],
  [
    'settings',
    'Read the default pass percentage',
    'Use defaultPassPercent for papers without an override.',
  ],
];
const settings = z.strictObject({ defaultPassPercent: z.number().min(0).max(100) });
const mark = z.strictObject({ passPercent: z.number().min(0).max(100).nullable() });

export function addReports(paths) {
  function add(path, method, tag, summary, description, query, body, data) {
    const rows = { type: 'array', items: { type: 'object' } };
    const object = { type: 'object' };
    const fields = path.endsWith('/scopes')
      ? { batches: rows }
      : path.endsWith('/quality')
        ? { choices: rows, students: { type: 'integer' }, review: { type: 'boolean' } }
        : path.endsWith('/curriculum-coverage')
          ? { coverage: rows }
          : path.endsWith('/recommended-blueprint')
            ? { targets: rows }
            : tag === 'Learning'
              ? {
                  curriculum: rows,
                  comparison: rows,
                  targets: rows,
                  history: rows,
                  release: { type: 'integer' },
                }
              : path.endsWith('/groups')
                ? { batches: rows, classes: rows }
                : /\/(students|papers)$/.test(path)
                  ? { items: rows, total: { type: 'integer' } }
                  : path.includes('/groups/')
                    ? {
                        group: object,
                        summary: object,
                        students: rows,
                        trend: rows,
                        heatmap: object,
                      }
                    : path.includes('/papers/')
                      ? {
                          paper: object,
                          summary: object,
                          funnel: object,
                          questions: rows,
                          students: rows,
                          canEditPassMark: { type: 'boolean' },
                        }
                      : {
                          student: object,
                          summary: object,
                          papers: rows,
                          trend: rows,
                          subjects: rows,
                          topics: rows,
                          hasQuestionData: { type: 'boolean' },
                        };
    data ??= { type: 'object', properties: fields };
    const methods = (paths[path] ??= {});
    const parameters = query
      ? queryParams(query, { days: 'Lookback in days. Use 0 for all dates.' })
      : [];
    for (const [name, values] of Object.entries({
      kind: ['exam', 'mock'],
      type: ['batch', 'class'],
    })) {
      if (path.includes('{' + name + '}'))
        parameters.push({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', enum: values },
        });
    }
    methods[method] = {
      summary,
      description,
      tags: [tag],
      parameters,
      ...(body && { requestBody: jsonBody(body, { required: method === 'patch' }) }),
      responses: {
        200: successResponse(description, data),
        ...commonErrors,
        400: { $ref: '#/components/responses/BadRequest' },
      },
    };
  }
  for (const [key, title, details] of reports) {
    const post = ['recommended-blueprint', 'review', 'advice'].includes(key);
    for (const prefix of ['', '/individual']) {
      const self = key === 'me/learning';
      const unavailable = prefix && !self;
      const access = unavailable
        ? 'Unavailable to individual accounts. Use GET /individual/analytics/me/learning instead.'
        : self
          ? 'Learners only.'
          : 'Admins and teachers only. Teacher reports are restricted to assigned subjects and batches.';
      const path = prefix + '/analytics/' + key;
      const filters = learningFilters.extend({ sourceQuestionId: objectIdSchema.optional() });
      add(
        path,
        post ? 'post' : 'get',
        'Learning',
        title,
        access +
          ' ' +
          details +
          ' Requires learning release 2 or higher. Use days=0 for all dates.',
        post ? null : filters,
        post ? filters : null,
        key === 'advice' ? { type: 'array', items: { type: 'object' } } : undefined,
      );
      if (unavailable) {
        const op = paths[path][post ? 'post' : 'get'];
        op.summary = 'Restricted to organisation staff • ' + title;
        delete op.responses[200];
        op.responses[403] = { description: access };
      }
    }
  }
  for (const [key, title, details, query] of insights) {
    add(
      '/insights/' + key,
      'get',
      'Insights',
      title,
      details,
      query,
      null,
      key === 'settings' ? schemaFrom(settings) : undefined,
    );
    if (key === 'me') add('/individual/insights/me', 'get', 'Insights', title, details, query);
  }
  add(
    '/insights/settings',
    'patch',
    'Insights',
    'Set the organisation pass percentage',
    'Administrators can change the default for papers without an override.',
    null,
    settings,
    schemaFrom(settings),
  );
  add(
    '/insights/papers/{kind}/{id}/pass-mark',
    'patch',
    'Insights',
    'Override a paper’s pass percentage',
    'Administrators can pass null to restore the organisation default.',
    null,
    mark,
    schemaFrom(mark),
  );
}
