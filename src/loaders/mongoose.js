import mongoose from 'mongoose';

import { config } from '#config/index.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('mongo');

mongoose.set('strictQuery', true);

/**
 * `sanitizeFilter` is deliberately not enabled globally: it rewrites legitimate
 * operator objects such as `{ _id: { $in: [...] } }`. Query injection is handled
 * at the edge instead, where every request payload is parsed by a Zod schema
 * before it reaches a service (see middlewares/validate.js).
 */

export async function connectMongo() {
  mongoose.connection.on('connected', () => log.info('MongoDB connected'));
  mongoose.connection.on('disconnected', () => log.warn('MongoDB disconnected'));
  mongoose.connection.on('error', (error) => log.error({ err: error }, 'MongoDB error'));

  await mongoose.connect(config.mongo.uri, config.mongo.options);
  return mongoose.connection;
}

export async function disconnectMongo() {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  log.info('MongoDB connection closed');
}

export function isMongoHealthy() {
  return mongoose.connection.readyState === 1;
}

export { mongoose };
