<template>
  <main class="page--mobile">
    <button type="button" class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>
    <header class="lt rise"><h1>新增教案</h1></header>

    <form class="card card--flush fx rise" style="--i: 1" @submit.prevent="handleSubmit">
      <section class="form-section">
        <h2 class="form-section__title">基本資訊</h2>
        <p class="form-section__desc">標題、時長與難度</p>
        <div class="stack">
          <div class="field">
            <label class="field__label" for="l-t">標題 <span class="req">*</span></label>
            <input id="l-t" v-model="form.title" type="text" required class="input" placeholder="例如：上肢力量訓練" />
          </div>
          <div class="field">
            <span class="field__label">課程時長（分鐘）</span>
            <div class="segmented">
              <button type="button" :aria-pressed="form.duration_minutes === 30" @click="form.duration_minutes = 30">30</button>
              <button type="button" :aria-pressed="form.duration_minutes === 45" @click="form.duration_minutes = 45">45</button>
              <button type="button" :aria-pressed="form.duration_minutes === 60" @click="form.duration_minutes = 60">60</button>
              <button type="button" :aria-pressed="form.duration_minutes === 90" @click="form.duration_minutes = 90">90</button>
            </div>
          </div>
          <div class="field">
            <span class="field__label">難度</span>
            <div class="dif">
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'BEGINNER'" @click="form.difficulty = 'BEGINNER'"><i style="color: var(--color-success)" />初階</button>
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'INTERMEDIATE'" @click="form.difficulty = 'INTERMEDIATE'"><i style="color: var(--color-warning)" />中階</button>
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'ADVANCED'" @click="form.difficulty = 'ADVANCED'"><i style="color: var(--color-error)" />進階</button>
            </div>
          </div>
        </div>
      </section>

      <section class="form-section">
        <h2 class="form-section__title">範本設定</h2>
        <p class="form-section__desc">開啟後其他教練可複製使用</p>
        <div class="row">
          <div><b>儲存為範本</b><span>可被其他教練複製使用</span></div>
          <button type="button" class="switch" role="switch" :aria-checked="form.is_template" aria-label="儲存為範本" @click="form.is_template = !form.is_template" />
        </div>
        <div v-if="form.is_template" class="field tpl-cat">
          <label class="field__label" for="l-c">範本分類</label>
          <input id="l-c" v-model="form.template_category" type="text" class="input" placeholder="例如：力量訓練、有氧、體態" />
        </div>
      </section>

      <section class="form-section">
        <h2 class="form-section__title">訓練目標</h2>
        <p class="form-section__desc">這堂課要達成什麼</p>
        <div v-for="(obj, idx) in form.objectives" :key="idx" class="li">
          <input v-model="form.objectives[idx]" type="text" class="input" :aria-label="`目標 ${idx + 1}`" placeholder="輸入目標" />
          <button type="button" class="del" aria-label="刪除目標" @click="form.objectives.splice(idx, 1)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <button type="button" class="add" @click="form.objectives.push('')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增目標
        </button>
      </section>

      <section class="form-section">
        <h2 class="form-section__title">訓練內容</h2>
        <p class="form-section__desc">依序規劃熱身、主要訓練與收操</p>
        <div class="ph-g">
          <div class="ph-h"><i class="tone-peach"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0011 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 11-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 002.5 2.5z" /></svg></i>熱身動作</div>
          <ExerciseList v-model="form.warmup_exercises" />
        </div>
        <div class="ph-g">
          <div class="ph-h"><i class="tone-sky"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5l11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7" /></svg></i>主要訓練</div>
          <ExerciseList v-model="form.main_exercises" />
        </div>
        <div class="ph-g">
          <div class="ph-h"><i class="tone-mint"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 019.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10zM2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" /></svg></i>收操/伸展</div>
          <ExerciseList v-model="form.cooldown_exercises" />
        </div>
      </section>

      <section class="form-section">
        <h2 class="form-section__title">備註</h2>
        <p class="form-section__desc">其他注意事項</p>
        <div class="field">
          <label class="field__label" for="l-n">備註</label>
          <textarea id="l-n" v-model="form.notes" class="textarea" rows="4" placeholder="其他注意事項..." />
        </div>
      </section>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-xl" :disabled="submitting || !form.title">
          <span v-if="submitting" class="spin" />
          {{ submitting ? '儲存中...' : '儲存教案' }}
        </button>
      </div>
    </form>
  </main>
</template>

<script setup lang="ts">
import type { Exercise } from '~/types/coach'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { success, error: showError } = useToast()
const { createPlan } = useLessonPlans()

const submitting = ref(false)
const form = ref({
  title: '',
  is_template: false,
  template_category: '',
  difficulty: '',
  duration_minutes: 60,
  objectives: [''] as string[],
  warmup_exercises: [] as Exercise[],
  main_exercises: [] as Exercise[],
  cooldown_exercises: [] as Exercise[],
  notes: '',
})

const handleSubmit = async () => {
  submitting.value = true

  const data = {
    title: form.value.title,
    is_template: form.value.is_template,
    template_category: form.value.is_template ? form.value.template_category : undefined,
    difficulty: form.value.difficulty || undefined,
    duration_minutes: form.value.duration_minutes,
    objectives: form.value.objectives.filter(o => o.trim()),
    warmup_exercises: form.value.warmup_exercises,
    main_exercises: form.value.main_exercises,
    cooldown_exercises: form.value.cooldown_exercises,
    notes: form.value.notes || undefined,
  }

  const result = await createPlan(data)

  if (result.success) {
    success('教案已建立')
    router.push('/lessons')
  } else {
    showError(result.message || '建立教案失敗')
  }

  submitting.value = false
}
</script>

<style scoped>
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); cursor: pointer; }
.lt { padding: 4px 0 18px; }
.lt h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.fx .form-section { padding: 22px 20px; }
.fx .input, .fx .textarea { font-size: 16px; }
.stack { display: flex; flex-direction: column; gap: 20px; }
.req { color: var(--color-error-ink); }
.fx .segmented { display: flex; }
.fx .segmented button { flex: 1; height: 44px; font-size: 15px; }
.dif { display: flex; gap: 8px; }
.dif .chip { flex: 1; justify-content: center; height: 44px; padding: 0 8px; background: transparent; box-shadow: inset 0 0 0 1.5px var(--color-border-strong); }
.dif .chip[aria-pressed='true'] { box-shadow: none; background: var(--color-text-primary); color: var(--color-bg-primary); }
.chip i { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 52px; }
.row b { display: block; font-size: 16px; font-weight: 600; }
.row span { font-size: 13px; color: var(--color-text-secondary); }
.tpl-cat { margin-top: 16px; }
.li { display: flex; gap: 8px; margin-bottom: 8px; }
.li .input { flex: 1; }
.del { width: 44px; height: 44px; border: 0; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; background: var(--color-error-light); color: var(--color-error-ink); cursor: pointer; }
.add { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 48px; border: 1.5px dashed var(--color-border-strong); border-radius: var(--radius-full); background: transparent; font: 600 14px/1 var(--font-body); color: var(--color-accent); cursor: pointer; }
.ph-g + .ph-g { margin-top: 22px; }
.ph-h { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; font-size: 15px; font-weight: 700; }
.ph-h i { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; }
.tone-sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tone-mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tone-peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.form-actions { border-radius: 0; justify-content: stretch; }
.form-actions .btn { flex: 1; }
.btn-xl { height: 52px; padding: 0 24px; font-size: 16px; }
</style>
