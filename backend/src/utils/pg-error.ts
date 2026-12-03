// Postgres invalid_text_representation (e.g. a malformed uuid in a route param): the client's fault, not ours.
// Drizzle wraps the driver error, so the code can sit on the error itself or on its cause.
export function isInvalidInputError(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '22P02' || e?.cause?.code === '22P02';
}
