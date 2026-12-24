type Loggable = { name?: string; message?: string; stack?: string; code?: unknown; constraint_name?: string; table_name?: string; cause?: unknown };

/**
 * What a log may say about an error. Database errors carry query parameters and row values in their message,
 * and JSON syntax errors quote the request body, so those keep only the code, the constraint and the stack frames.
 */
export function errorForLog(err: unknown) {
  if (!(err instanceof Error)) return { name: typeof err };
  const outer = err as Loggable;
  const root = (err.cause instanceof Error ? err.cause : err) as Loggable;
  const hidden = err.message.startsWith('Failed query') || root.code !== undefined || root instanceof SyntaxError;
  return {
    name: root.name,
    code: root.code,
    constraint: root.constraint_name,
    table: root.table_name,
    message: hidden ? undefined : root.message,
    // Frames only: the first lines of a stack repeat the message
    stack: outer.stack?.split('\n').filter(line => /^\s+at .+:\d+:\d+\)?$/.test(line)).join('\n'),
  };
}
