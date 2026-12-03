// Class categories as the API stores them, with their Traditional Chinese labels (admin + coach)
export const CLASS_CATEGORIES = ['YOGA', 'CARDIO', 'STRENGTH', 'DANCE', 'SPINNING', 'PILATES', 'BOXING', 'SWIMMING', 'OTHER'] as const
export type ClassCategoryCode = typeof CLASS_CATEGORIES[number]

export const CLASS_CATEGORY_LABELS: Record<ClassCategoryCode, string> = {
  YOGA: '瑜珈',
  CARDIO: '有氧',
  STRENGTH: '重訓',
  DANCE: '舞蹈',
  SPINNING: '飛輪',
  PILATES: '皮拉提斯',
  BOXING: '拳擊',
  SWIMMING: '游泳',
  OTHER: '其他'
}
