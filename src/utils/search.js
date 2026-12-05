/** Escapes text so it is matched literally inside a Mongo `$regex`. */
export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Conditions for "any of these fields contains the text, ignoring case".
 * Use as `filter.$or = anyFieldContains(['code', 'name'], search)`.
 */
export function anyFieldContains(fields, text) {
  const pattern = escapeRegex(text);
  return fields.map((field) => ({ [field]: { $regex: pattern, $options: 'i' } }));
}
