import { EXAM_STATUS } from '#config/constants.js';
import { savePaperThumbnail } from '#modules/media/s3-storage.js';
import { ApiError } from '#utils/api-error.js';

export async function updatePaperThumbnail(Model, paper, user, image) {
  if (paper.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.conflict('Publish the paper before updating its thumbnail');
  }

  const thumbnailUrl = await savePaperThumbnail(image, paper.id);
  const updated = await Model.findOneAndUpdate(
    { _id: paper._id, status: EXAM_STATUS.PUBLISHED, snapshotVersion: paper.snapshotVersion },
    { $set: { thumbnailUrl, updatedBy: user.id } },
    { new: true, runValidators: true },
  ).select('thumbnailUrl');
  if (!updated) throw ApiError.conflict('The paper changed while the thumbnail was uploading');
  return { id: updated.id, thumbnailUrl: updated.thumbnailUrl };
}
