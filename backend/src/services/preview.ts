import { db } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

class PreviewRollback extends Error {
  constructor(readonly result: unknown) {
    super('preview rollback');
  }
}

export async function runPreviewable<T>(preview: boolean, run: (tx: DbTransaction) => Promise<T>): Promise<T> {
  if (!preview) return db.transaction(run);
  try {
    return await db.transaction(async tx => {
      throw new PreviewRollback(await run(tx));
    });
  } catch (error) {
    if (error instanceof PreviewRollback) return error.result as T;
    throw error;
  }
}
