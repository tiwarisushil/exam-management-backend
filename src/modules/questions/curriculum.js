import { Topic } from '#modules/topics/topic.model.js';
import { ApiError } from '#utils/api-error.js';

export function resolvePath(question, catalog) {
  const id = (value) => String(value?._id ?? value);
  const subject = id(question.subjectId);
  const fail = () => {
    throw ApiError.unprocessable(
      'Choose one active primary topic and an optional matching subtopic.',
      {
        code: 'INVALID_CURRICULUM',
        details: [{ field: 'topicIds', message: 'Review the primary curriculum path' }],
      },
    );
  };
  const ids = new Set((question.topicIds ?? []).map(id));
  let root = question.primaryTopicId && id(question.primaryTopicId);
  let child = question.primarySubtopicId && id(question.primarySubtopicId);
  const get = (key) => {
    const row = catalog.get(key);
    if (!row || !row.isActive || id(row.subjectId) !== subject) fail();
    return row;
  };
  if (!root) {
    for (const key of ids) {
      const row = get(key);
      const parent = row.parentId ? id(row.parentId) : key;
      if (root && root !== parent) fail();
      root = parent;
      if (row.parentId) {
        if (child && child !== key) fail();
        child = key;
      }
    }
  }
  if (!root || get(root).parentId || (child && id(get(child).parentId) !== root)) fail();
  ids.add(root);
  if (child) ids.add(child);
  if (ids.size > 30) fail();
  for (const key of ids) get(key);
  return { primaryTopicId: root, primarySubtopicId: child || null, topicIds: [...ids] };
}

export async function curriculumCatalog(questions) {
  const ids = questions
    .flatMap((q) => [...(q.topicIds ?? []), q.primaryTopicId, q.primarySubtopicId])
    .filter(Boolean);
  const rows = await Topic.find({ _id: { $in: ids } })
    .select('subjectId name isActive parentId')
    .lean();
  const map = new Map(rows.map((r) => [String(r._id), r]));
  const parents = rows
    .filter((r) => r.parentId && !map.has(String(r.parentId)))
    .map((r) => r.parentId);
  if (parents.length)
    for (const row of await Topic.find({ _id: { $in: parents } }).lean())
      map.set(String(row._id), row);
  return map;
}
export async function validatedPath(question) {
  return resolvePath(question, await curriculumCatalog([question]));
}
