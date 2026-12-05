/**
 * Normalizes serialized documents: `id` instead of `_id`, no `__v`,
 * and no accidental leaking of fields marked `select: false`.
 */
export function toJsonPlugin(schema, { hide = [] } = {}) {
  schema.set('toJSON', {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret) {
      ret.id = ret._id?.toString();
      delete ret._id;
      // Recycle-bin markers are internal; the bin endpoints report them in their own shape.
      delete ret.deletedAt;
      delete ret.deletedBy;
      for (const field of hide) delete ret[field];
      return ret;
    },
  });
}

/** Common schema options used by every collection in this service. */
export const baseSchemaOptions = Object.freeze({
  timestamps: true,
  minimize: false,
  optimisticConcurrency: false,
});
