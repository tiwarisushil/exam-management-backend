import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

import { config } from '#config/index.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import { Organisation } from '#modules/organisations/models.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { PlatformQuestion, Question } from '#modules/questions/question.model.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('jobs:local-media-cleanup');
const DAY_MS = 24 * 60 * 60_000;
const OBJECT_ID = /^[a-f\d]{24}$/i;
const IMAGE_NAME = /^([a-f\d]{24})-[a-z0-9-]{1,40}\.(jpg|png|gif|webp)$/;

async function directories(directory) {
  try {
    return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function cleanOrphanedQuestionImages(directory = config.media.localDir) {
  const cutoff = Date.now() - 7 * DAY_MS;
  let removed = 0;
  for (const org of await directories(directory)) {
    if (!OBJECT_ID.test(org.name)) continue;
    const orgDirectory = path.join(directory, org.name);
    const candidates = new Map();
    for (const subject of await directories(orgDirectory)) {
      if (subject.name !== 'unsorted' && !OBJECT_ID.test(subject.name)) continue;
      const folder = path.join(orgDirectory, subject.name);
      for (const file of await readdir(folder, { withFileTypes: true })) {
        const match = IMAGE_NAME.exec(file.name);
        if (!file.isFile() || !match) continue;
        const filePath = path.join(folder, file.name);
        const stat = await lstat(filePath).catch(ignoreMissingFile);
        if (stat?.isFile() && stat.mtimeMs < cutoff) candidates.set(match[1], filePath);
      }
    }
    if (!candidates.size) continue;

    function preserve(item) {
      for (const image of item.media ?? []) candidates.delete(image.fileId);
      for (const option of item.options ?? []) candidates.delete(option.image?.fileId);
      for (const image of item.explanation?.media ?? []) candidates.delete(image.fileId);
    }

    async function preserveSnapshots() {
      for (const Model of [ExamSnapshot, MockExamSnapshot]) {
        if (!candidates.size) break;
        const snapshots = Model.find().select('paper +answerKey').lean().cursor();
        for await (const snapshot of snapshots) {
          for (const item of snapshot.paper) preserve(item);
          for (const item of snapshot.answerKey) preserve(item);
          if (!candidates.size) break;
        }
      }
    }

    const global = org.name === PLATFORM_LEARNER_SCOPE;
    await withOrganisation(org.name, async () => {
      const Model = global ? PlatformQuestion : Question;
      const questions = Model.find().setOptions({ includeDeleted: true })
        .select('media options +explanation').lean().cursor();
      for await (const question of questions) {
        preserve(question);
        if (!candidates.size) break;
      }
      await preserveSnapshots();
    });

    if (global && candidates.size) {
      for await (const tenant of Organisation.find().select('_id').lean().cursor()) {
        await withOrganisation(tenant._id, async () => {
          const copies = PaperQuestionSnapshot.find().select('content +explanation').lean().cursor();
          for await (const copy of copies) {
            preserve({ ...copy.content, explanation: copy.explanation });
            if (!candidates.size) break;
          }
          await preserveSnapshots();
        });
        if (!candidates.size) break;
      }
    }

    for (const filePath of candidates.values()) {
      const stat = await lstat(filePath).catch(ignoreMissingFile);
      if (stat?.isFile() && stat.mtimeMs < cutoff) {
        await unlink(filePath).catch(ignoreMissingFile);
        removed += 1;
      }
    }
  }
  return removed;
}

function ignoreMissingFile(error) {
  if (error.code !== 'ENOENT') throw error;
}

export function startLocalMediaCleanup() {
  if (config.media.driver !== 'local') return () => {};

  let running;
  function run() {
    running ??= cleanOrphanedQuestionImages()
      .then((removed) => { if (removed) log.info({ removed }, 'Removed unused local question images'); })
      .catch((err) => log.error({ err }, 'Could not clean local question images'))
      .finally(() => { running = null; });
  }

  run();
  const timer = setInterval(run, DAY_MS);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
