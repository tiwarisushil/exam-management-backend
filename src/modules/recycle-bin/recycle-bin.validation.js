import { z } from 'zod';

import { BIN_TYPE_NAMES } from '#modules/recycle-bin/recycle-bin.service.js';
import { paginationQuerySchema } from '#utils/pagination.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { objectIdSchema } from '#utils/validators.js';

const typeSchema = z.enum(BIN_TYPE_NAMES);

export const binTypeParamSchema = z.object({ type: typeSchema });

export const binItemParamSchema = z.object({ type: typeSchema, id: objectIdSchema });

export const listBinQuerySchema = withDateRange(paginationQuerySchema, DATE_FIELDS.deleted);
