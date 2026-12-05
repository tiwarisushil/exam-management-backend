import { attemptPaths } from '#docs/paths/attempts.paths.js';
import { batchPaths } from '#docs/paths/batches.paths.js';
import { boardPaths } from '#docs/paths/boards.paths.js';
import { authPaths } from '#docs/paths/auth.paths.js';
import { classPaths } from '#docs/paths/classes.paths.js';
import { examPaths } from '#docs/paths/exams.paths.js';
import { healthPaths } from '#docs/paths/health.paths.js';
import { profilePaths } from '#docs/paths/profile.paths.js';
import { questionPaths } from '#docs/paths/questions.paths.js';
import { recycleBinPaths } from '#docs/paths/recycle-bin.paths.js';
import { adminPaths } from '#docs/paths/admin.paths.js';
import { mediaPaths } from '#docs/paths/media.paths.js';
import { settingPaths } from '#docs/paths/settings.paths.js';
import { subjectPaths } from '#docs/paths/subjects.paths.js';
import { topicPaths } from '#docs/paths/topics.paths.js';
import { userPaths } from '#docs/paths/users.paths.js';

/** One file per module, merged in the order they appear in the sidebar. */
export const paths = {
  ...healthPaths,
  ...authPaths,
  ...profilePaths,
  ...userPaths,
  ...batchPaths,
  ...subjectPaths,
  ...boardPaths,
  ...topicPaths,
  ...classPaths,
  ...questionPaths,
  ...examPaths,
  ...attemptPaths,
  ...mediaPaths,
  ...settingPaths,
  ...adminPaths,
  ...recycleBinPaths,
};
