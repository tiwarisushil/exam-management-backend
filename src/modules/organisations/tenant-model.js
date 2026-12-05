import { model, Schema } from 'mongoose';
import { organisationId } from './context.js';

function scopePipeline(stages, id, readsCollection = true) {
  if (readsCollection) stages.unshift({ $match: { organisationId: id } });
  for (const stage of stages) {
    if (stage.$lookup) scopePipeline((stage.$lookup.pipeline ??= []), id);
    for (const branch of Object.values(stage.$facet ?? {})) scopePipeline(branch, id, false);
    if (stage.$out || stage.$merge || stage.$unionWith || stage.$graphLookup) {
      throw new Error('Unsupported cross-collection operation');
    }
  }
}

function checkUpdate(update) {
  if (!update) return;
  if (Array.isArray(update)) throw new Error('Unsupported update pipeline');
  for (const [key, value] of Object.entries(update)) {
    const fields = key.startsWith('$') ? Object.keys(value) : [key];
    if (key === '$rename') fields.push(...Object.values(value));
    if (fields.some((field) => field.split('.')[0] === 'organisationId')) {
      throw new Error('Organisation ownership is immutable');
    }
  }
}

// Academic collections always require a server-established organisation.
export function tenantModel(name, schema, collection) {
  schema.add({
    organisationId: { type: Schema.Types.ObjectId, required: true, immutable: true, index: true },
  });
  schema.pre('validate', function () {
    if (this.isNew) this.organisationId = organisationId();
  });
  schema.pre('save', function () {
    const id = organisationId();
    if (this.isNew) this.organisationId = id;
    if (this.organisationId && !id.equals(this.organisationId))
      throw new Error('Organisation mismatch');
    this.$where = { ...this.$where, organisationId: id };
  });
  schema.pre('deleteOne', { document: true, query: false }, function () {
    if (!organisationId().equals(this.organisationId)) throw new Error('Organisation mismatch');
  });
  schema.pre('insertMany', function (next, docs) {
    const id = organisationId();
    for (const doc of docs) doc.organisationId = id;
    next();
  });
  schema.pre(
    [
      'find',
      'findOne',
      'countDocuments',
      'distinct',
      'updateOne',
      'updateMany',
      'findOneAndUpdate',
      'findOneAndDelete',
      'deleteOne',
      'deleteMany',
    ],
    function () {
      checkUpdate(this.getUpdate());
      this.where({ organisationId: organisationId() });
    },
  );
  schema.pre('bulkWrite', function (next, operations) {
    const id = organisationId();
    for (const operation of operations) {
      if (!operation.updateOne) throw new Error('Unsupported tenant bulk operation');
      checkUpdate(operation.updateOne.update);
      operation.updateOne.filter.organisationId = id;
    }
    next();
  });
  schema.pre(['estimatedDocumentCount', 'replaceOne', 'findOneAndReplace'], function () {
    throw new Error('Unsupported tenant operation');
  });
  schema.pre('aggregate', function () {
    scopePipeline(this.pipeline(), organisationId());
  });
  return model(name, schema, collection);
}
