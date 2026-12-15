import { applyDuePromotions } from '../services/promotions.js';

export async function runPromotionApply() {
  const applied = await applyDuePromotions();
  if (applied) console.log(`[Promotions] Applied ${applied} promotion records`);
}
