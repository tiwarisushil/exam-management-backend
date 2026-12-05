import { randomUUID } from 'node:crypto';

const HEADER = 'x-request-id';

/** Assigns/propagates a request id so logs and error responses can be correlated. */
export function requestContext(req, res, next) {
  const incoming = req.get(HEADER);
  req.id = incoming && incoming.length <= 128 ? incoming : randomUUID();
  res.setHeader(HEADER, req.id);
  next();
}
