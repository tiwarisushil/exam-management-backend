import { Schema } from 'mongoose';

/**
 * Reference to an image already stored on ImageKit (planning-and-docs/08).
 * Only the URL and ids live in Mongo; the bytes are served by the CDN.
 */
export const mediaSchema = new Schema(
  {
    url: { type: String, required: true, trim: true },
    fileId: { type: String, required: true, trim: true },
    filePath: { type: String, trim: true },
    width: { type: Number, min: 1 },
    height: { type: Number, min: 1 },
    alt: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false },
);

export const MAX_STEM_IMAGES = 4;
