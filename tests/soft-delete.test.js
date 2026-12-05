import assert from 'node:assert/strict';
import { after, before, describe, it } from './helpers/tenant.js';

import { Board } from '#modules/boards/board.model.js';
import { moveToBin, takeFromBin } from '#utils/soft-delete.js';
import { createUser } from './helpers/factories.js';
import { setupTestEnv, teardownTestEnv } from './helpers/test-env.js';

describe('soft delete plugin', () => {
  after(teardownTestEnv);

  let actor;
  let kept;
  let binned;

  before(async () => {
    await setupTestEnv();
    actor = (await createUser()).user;
    [kept, binned] = await Board.create([
      { code: 'KEEP', name: 'Kept' },
      { code: 'BIN', name: 'Binned' },
    ]);
    await moveToBin(Board, binned.id, actor);
  });

  it('hides deleted records from every kind of read', async () => {
    assert.deepEqual(
      (await Board.find()).map((item) => item.code),
      ['KEEP'],
    );
    assert.equal(await Board.findById(binned.id), null);
    assert.equal(await Board.findOne({ code: 'BIN' }), null);
    assert.equal(await Board.exists({ _id: binned.id }), null);
    assert.equal(await Board.countDocuments(), 1);
    assert.deepEqual(await Board.distinct('code'), ['KEEP']);

    const grouped = await Board.aggregate([{ $group: { _id: null, total: { $sum: 1 } } }]);
    assert.equal(grouped[0].total, 1, 'aggregations skip deleted records too');
  });

  it('shows deleted records only when asked', async () => {
    const found = await Board.findById(binned.id).setOptions({ includeDeleted: true });
    assert.equal(found.code, 'BIN');
    assert.ok(found.deletedAt instanceof Date);
    assert.equal(String(found.deletedBy), actor.id);

    assert.equal(await Board.countDocuments().setOptions({ includeDeleted: true }), 2);
  });

  it('does not let an update reach a deleted record through findOneAndUpdate', async () => {
    const result = await Board.findByIdAndUpdate(binned.id, { $set: { name: 'Changed' } });
    assert.equal(result, null);
  });

  it('keeps updatedAt when moving to the bin, and restores cleanly', async () => {
    const before = await Board.findById(kept.id);
    await moveToBin(Board, kept.id, actor);
    await takeFromBin(Board, kept.id);

    const after = await Board.findById(kept.id);
    assert.ok(after, 'the record is back');
    assert.equal(after.deletedAt, null);
    assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime());
  });

  it('does not put the markers into JSON responses', async () => {
    const json = (await Board.findById(kept.id)).toJSON();
    assert.equal('deletedAt' in json, false);
    assert.equal('deletedBy' in json, false);
  });
});
