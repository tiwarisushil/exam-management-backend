import { Schema } from 'mongoose';

/**
 * Recycle bin support. A "deleted" record is not removed: it gets a `deletedAt` time and is
 * hidden from every normal read. Nothing that points at it is touched, so restoring it is
 * just clearing the marker.
 *
 * Add it to a model with `schema.plugin(softDeletePlugin)`. After that:
 *  - `find`, `findOne`, `findById`, `exists`, `countDocuments`, `distinct` and the
 *    `findOneAnd...` updates skip deleted records without any change at the call site;
 *  - `aggregate` skips them too (a `$match` is added as the first stage);
 *  - to see deleted records on purpose, add `.setOptions({ includeDeleted: true })`.
 *
 * Not covered, because they never go through these hooks:
 *  - `$lookup` stages inside an aggregation read other collections directly, so filter
 *    deleted records there by hand (match `deletedAt: null`);
 *  - `updateOne` / `updateMany` still reach deleted records, which is what cleanup wants.
 */
export function softDeletePlugin(schema, { platform = false } = {}) {
  schema.add({
    deletedAt: { type: Date, default: null },
    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: platform ? 'PlatformAdmin' : 'User',
      default: null,
    },
  });

  schema.index(platform ? { deletedAt: 1 } : { organisationId: 1, deletedAt: 1 });

  function hideDeleted() {
    if (!this.getOptions().includeDeleted) this.where({ deletedAt: null });
  }

  for (const operation of [
    'find',
    'findOne',
    'findOneAndUpdate',
    'findOneAndDelete',
    'countDocuments',
    'distinct',
  ]) {
    schema.pre(operation, hideDeleted);
  }

  schema.pre('aggregate', function hideDeletedInAggregate() {
    this.pipeline().unshift({ $match: { deletedAt: null } });
  });
}

/**
 * Moves one record to the recycle bin. `timestamps: false` keeps its `updatedAt`, so it
 * lands back in the same place in lists if it is restored.
 */
export function moveToBin(Model, id, actor) {
  return Model.updateOne(
    { _id: id },
    { $set: { deletedAt: new Date(), deletedBy: actor.id } },
    { timestamps: false },
  );
}

/** Takes one record out of the recycle bin. */
export function takeFromBin(Model, id) {
  return Model.updateOne(
    { _id: id },
    { $set: { deletedAt: null, deletedBy: null } },
    { timestamps: false },
  );
}
