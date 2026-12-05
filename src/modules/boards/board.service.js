import { Board } from '#modules/boards/board.model.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

export async function listBoards({ page, limit, sort, isActive, search }) {
  const filter = {};
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) filter.$or = anyFieldContains(['code', 'name'], search);

  const { skip } = toMongoPagination({ page, limit });
  const [items, total] = await Promise.all([
    Board.find(filter)
      .sort(sort ?? 'order code')
      .skip(skip)
      .limit(limit),
    Board.countDocuments(filter),
  ]);

  return { items: items.map((item) => item.toJSON()), total };
}

export async function getBoard(id) {
  const item = await Board.findById(id);
  if (!item) throw ApiError.notFound('Board not found');
  return item.toJSON();
}

export async function createBoard(payload) {
  return (await Board.create(payload)).toJSON();
}

export async function updateBoard(id, payload) {
  const item = await Board.findByIdAndUpdate(
    id,
    { $set: payload },
    { new: true, runValidators: true },
  );
  if (!item) throw ApiError.notFound('Board not found');
  return item.toJSON();
}

/**
 * Moves a board to the recycle bin. Questions keep their tag, so restoring the board
 * brings the tag back with it.
 */
export async function deleteBoard(id, actor) {
  const board = await Board.findById(id);
  if (!board) throw ApiError.notFound('Board not found');

  await moveToBin(Board, board._id, actor);
}

/**
 * Removes a board for good. Only the recycle bin calls this. A board is just a tag on
 * questions, so the tag is taken off every question (including ones in the bin) first.
 */
export async function purgeBoard(board) {
  // timestamps: false keeps each question's "updatedAt" (and so its place in the bank) as it was.
  await questionBankForScope().updateMany(
    { boardIds: board._id },
    { $pull: { boardIds: board._id } },
    { timestamps: false },
  );
  await board.deleteOne();
}

/** Rejects unknown or archived board ids and returns the unique ids. */
export async function assertBoardsUsable(boardIds, field = 'boardIds') {
  const unique = [...new Set((boardIds ?? []).map(String))];
  if (unique.length === 0) return unique;

  const count = await Board.countDocuments({ _id: { $in: unique }, isActive: true });
  if (count !== unique.length) {
    throw ApiError.badRequest('One or more boards do not exist or are archived', {
      code: 'UNKNOWN_BOARD',
      details: [{ field, message: 'Choose active boards only' }],
    });
  }
  return unique;
}
