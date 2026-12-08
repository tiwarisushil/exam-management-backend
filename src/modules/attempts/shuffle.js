/**
 * Deterministic shuffle from a seed so the same attempt always sees the same order.
 */

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function seedToInt(seed) {
  let hash = 0;
  const text = String(seed);
  for (let i = 0; i < text.length; i += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0;
  }
  return hash >>> 0;
}

export function shuffleCopy(items, seed) {
  const list = [...items];
  const random = mulberry32(seedToInt(seed));
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/** Keep the published section order while preserving the question order within each section. */
export function orderQuestionsBySection(questions, sections) {
  if (!sections?.length) return questions;

  const grouped = new Map(
    sections.map((section) => [String(section.sectionId ?? section._id ?? section.id), []]),
  );
  const ungrouped = [];
  for (const question of questions) {
    const group = grouped.get(String(question.sectionId)) ?? ungrouped;
    group.push(question);
  }
  return [...grouped.values(), ungrouped].flat();
}
