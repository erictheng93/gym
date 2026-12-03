/** 課程類別對應的粉彩色調（共用 .cat--* 樣式見各頁 scoped style） */
export type CategoryTone = 'lavender' | 'peach' | 'mint' | 'sky'

const TONES: Record<string, CategoryTone> = {
  YOGA: 'lavender',
  PILATES: 'lavender',
  CARDIO: 'peach',
  DANCE: 'peach',
  BOXING: 'peach',
  STRENGTH: 'mint',
  OTHER: 'mint',
  SPINNING: 'sky',
  SWIMMING: 'sky'
}

export const categoryTone = (category: string | null | undefined): CategoryTone =>
  (category && TONES[category]) || 'sky'
