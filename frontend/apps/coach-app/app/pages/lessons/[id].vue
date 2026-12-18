<template>
  <main class="page--mobile">
    <button type="button" class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>

    <div v-if="loading" class="skel">
      <div class="skeleton" style="height: 40px; width: 70%" />
      <div class="skeleton" style="height: 140px" />
    </div>

    <div v-else-if="detailError" class="empty-state" role="status">
      <p>{{ detailError }}</p>
      <button type="button" class="btn" @click="loadDetails">重新載入</button>
    </div>
    <div v-else-if="!plan" class="empty-state">
      <h3 class="empty-state__title">找不到教案</h3>
    </div>

    <template v-else>
      <header class="lt rise">
        <div><h1>{{ plan.title }}</h1></div>
        <button v-if="!isEditing" type="button" class="edit" aria-label="編輯教案" @click="startEdit">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
        </button>
      </header>
      <div class="meta rise" style="--i: 1">
        <span v-if="plan.difficulty" class="badge" :class="getDifficultyClass(plan.difficulty)">{{ getDifficultyText(plan.difficulty) }}</span>
        <span v-if="plan.duration_minutes" class="badge">{{ plan.duration_minutes }} 分鐘</span>
        <span v-if="plan.is_template" class="badge badge-purple">範本</span>
      </div>

      <template v-if="!isEditing">
        <template v-if="plan.objectives?.length">
          <div class="sec rise"><h2>訓練目標</h2></div>
          <div class="card goals rise">
            <div v-for="(obj, idx) in plan.objectives" :key="idx" class="goal"><i>{{ idx + 1 }}</i><span>{{ obj }}</span></div>
          </div>
        </template>

        <div v-if="plan.warmup_exercises?.length || plan.main_exercises?.length || plan.cooldown_exercises?.length" class="sec rise"><h2>訓練內容</h2></div>
        <section v-if="plan.warmup_exercises?.length" class="card ph rise">
          <div class="ph__h">
            <i class="tone-peach"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0011 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 11-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 002.5 2.5z" /></svg></i>
            <b>熱身動作</b><span>{{ plan.warmup_exercises.length }} 個動作</span>
          </div>
          <div v-for="(ex, idx) in plan.warmup_exercises" :key="idx" class="xr">
            <span class="n">{{ idx + 1 }}</span>
            <div class="m">
              <b>{{ ex.name }}</b>
              <div v-if="ex.weight || ex.rest_seconds" class="chp">
                <span v-if="ex.weight" class="badge badge-accent">{{ ex.weight }}</span>
                <span v-if="ex.rest_seconds" class="badge">休息 {{ ex.rest_seconds }} 秒</span>
              </div>
              <p v-if="ex.notes" class="nt">{{ ex.notes }}</p>
            </div>
            <div v-if="ex.sets || ex.reps" class="sr">{{ ex.sets && ex.reps ? `${ex.sets} × ${ex.reps}` : (ex.sets || ex.reps) }}<small>{{ ex.sets && ex.reps ? '組 × 次' : ex.sets ? '組' : '次' }}</small></div>
          </div>
        </section>
        <section v-if="plan.main_exercises?.length" class="card ph rise">
          <div class="ph__h">
            <i class="tone-sky"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5l11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7" /></svg></i>
            <b>主要訓練</b><span>{{ plan.main_exercises.length }} 個動作</span>
          </div>
          <div v-for="(ex, idx) in plan.main_exercises" :key="idx" class="xr">
            <span class="n">{{ idx + 1 }}</span>
            <div class="m">
              <b>{{ ex.name }}</b>
              <div v-if="ex.weight || ex.rest_seconds" class="chp">
                <span v-if="ex.weight" class="badge badge-accent">{{ ex.weight }}</span>
                <span v-if="ex.rest_seconds" class="badge">休息 {{ ex.rest_seconds }} 秒</span>
              </div>
              <p v-if="ex.notes" class="nt">{{ ex.notes }}</p>
            </div>
            <div v-if="ex.sets || ex.reps" class="sr">{{ ex.sets && ex.reps ? `${ex.sets} × ${ex.reps}` : (ex.sets || ex.reps) }}<small>{{ ex.sets && ex.reps ? '組 × 次' : ex.sets ? '組' : '次' }}</small></div>
          </div>
        </section>
        <section v-if="plan.cooldown_exercises?.length" class="card ph rise">
          <div class="ph__h">
            <i class="tone-mint"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 019.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10zM2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" /></svg></i>
            <b>收操/伸展</b><span>{{ plan.cooldown_exercises.length }} 個動作</span>
          </div>
          <div v-for="(ex, idx) in plan.cooldown_exercises" :key="idx" class="xr">
            <span class="n">{{ idx + 1 }}</span>
            <div class="m">
              <b>{{ ex.name }}</b>
              <div v-if="ex.weight || ex.rest_seconds" class="chp">
                <span v-if="ex.weight" class="badge badge-accent">{{ ex.weight }}</span>
                <span v-if="ex.rest_seconds" class="badge">休息 {{ ex.rest_seconds }} 秒</span>
              </div>
              <p v-if="ex.notes" class="nt">{{ ex.notes }}</p>
            </div>
            <div v-if="ex.sets || ex.reps" class="sr">{{ ex.sets && ex.reps ? `${ex.sets} × ${ex.reps}` : (ex.sets || ex.reps) }}<small>{{ ex.sets && ex.reps ? '組 × 次' : ex.sets ? '組' : '次' }}</small></div>
          </div>
        </section>

        <template v-if="plan.notes">
          <div class="sec rise"><h2>備註</h2></div>
          <div class="card nt-card rise">{{ plan.notes }}</div>
        </template>
      </template>

      <form v-else class="card card--flush fx rise" @submit.prevent="handleUpdate">
        <section class="form-section">
          <div class="stack">
            <div class="field">
              <label class="field__label" for="e-t">標題 <span class="req">*</span></label>
              <input id="e-t" v-model.trim="form.title" type="text" required class="input" />
            </div>
            <div class="row">
              <div><b>儲存為範本</b></div>
              <button type="button" class="switch" role="switch" :aria-checked="form.is_template" aria-label="儲存為範本" @click="form.is_template = !form.is_template" />
            </div>
            <div v-if="form.is_template" class="field">
              <label class="field__label" for="e-c">範本分類</label>
              <input id="e-c" v-model="form.template_category" type="text" class="input" />
            </div>
            <div class="field">
              <label class="field__label" for="e-d">難度</label>
              <select id="e-d" v-model="form.difficulty" class="select">
                <option value="">選擇難度</option>
                <option value="BEGINNER">初階</option>
                <option value="INTERMEDIATE">中階</option>
                <option value="ADVANCED">進階</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label" for="e-m">課程時長（分鐘）</label>
              <input id="e-m" v-model.number="form.duration_minutes" type="number" min="15" max="180" class="input" />
            </div>
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">訓練目標</h2>
          <div v-for="(obj, idx) in form.objectives" :key="idx" class="li">
            <input v-model="form.objectives[idx]" type="text" class="input" :aria-label="`目標 ${idx + 1}`" />
            <button type="button" class="del" aria-label="刪除目標" @click="form.objectives.splice(idx, 1)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <button type="button" class="add" @click="form.objectives.push('')">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增目標
          </button>
        </section>

        <section class="form-section">
          <div class="stack">
            <div class="field">
              <span class="field__label">熱身動作</span>
              <ExerciseList v-model="form.warmup_exercises" />
            </div>
            <div class="field">
              <span class="field__label">主要訓練</span>
              <ExerciseList v-model="form.main_exercises" />
            </div>
            <div class="field">
              <span class="field__label">收操/伸展</span>
              <ExerciseList v-model="form.cooldown_exercises" />
            </div>
            <div class="field">
              <label class="field__label" for="e-n">備註</label>
              <textarea id="e-n" v-model="form.notes" rows="3" class="textarea" />
            </div>
          </div>
        </section>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray btn-xl" @click="cancelEdit">取消</button>
          <button type="submit" class="btn btn-primary btn-xl" :disabled="submitting || !form.title">
            {{ submitting ? '儲存中...' : '儲存變更' }}
          </button>
        </div>
      </form>
    </template>
  </main>
</template>

<script lang="ts">
const DIFFICULTY_CLASSES: Record<string, string> = {
  BEGINNER: 'badge-success badge--dot',
  INTERMEDIATE: 'badge-warning badge--dot',
  ADVANCED: 'badge-error badge--dot',
}

const DIFFICULTY_TEXTS: Record<string, string> = {
  BEGINNER: '初階',
  INTERMEDIATE: '中階',
  ADVANCED: '進階',
}
</script>

<script setup lang="ts">
import type { Exercise, LessonPlan } from '~/types/coach'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const { success, error: showError } = useToast()
const { detailError, getPlan, updatePlan } = useLessonPlans()

const loading = ref(true)
const plan = ref<LessonPlan | null>(null)
const isEditing = ref(false)
const submitting = ref(false)

const form = ref({
  title: '',
  is_template: false,
  template_category: '',
  difficulty: '' as '' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED',
  duration_minutes: 60,
  objectives: [] as string[],
  warmup_exercises: [] as Exercise[],
  main_exercises: [] as Exercise[],
  cooldown_exercises: [] as Exercise[],
  notes: '',
})

const getDifficultyClass = (difficulty: string) => {
  return DIFFICULTY_CLASSES[difficulty] || ''
}

const getDifficultyText = (difficulty: string) => {
  return DIFFICULTY_TEXTS[difficulty] || difficulty
}

const startEdit = () => {
  if (!plan.value) return
  form.value = {
    title: plan.value.title,
    is_template: plan.value.is_template || false,
    template_category: plan.value.template_category || '',
    difficulty: plan.value.difficulty || '',
    duration_minutes: plan.value.duration_minutes || 60,
    objectives: [...(plan.value.objectives || [])],
    warmup_exercises: [...(plan.value.warmup_exercises || [])],
    main_exercises: [...(plan.value.main_exercises || [])],
    cooldown_exercises: [...(plan.value.cooldown_exercises || [])],
    notes: plan.value.notes || '',
  }
  isEditing.value = true
}

const cancelEdit = () => {
  isEditing.value = false
}

const handleUpdate = async () => {
  if (submitting.value) return
  submitting.value = true

  try {
    const data = {
      title: form.value.title,
      is_template: form.value.is_template,
      template_category: form.value.is_template ? form.value.template_category : undefined,
      difficulty: (form.value.difficulty || undefined) as 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | undefined,
      duration_minutes: form.value.duration_minutes,
      objectives: form.value.objectives.filter(o => o.trim()),
      warmup_exercises: form.value.warmup_exercises,
      main_exercises: form.value.main_exercises,
      cooldown_exercises: form.value.cooldown_exercises,
      notes: form.value.notes || undefined,
    }

    const result = await updatePlan(route.params.id as string, data)

    if (result.success) {
      success('教案已更新')
      plan.value = { ...plan.value!, ...data }
      isEditing.value = false
    } else {
      showError(result.message || '更新失敗')
    }
  } finally {
    submitting.value = false
  }
}

async function loadDetails() {
  loading.value = true
  try {
    const result = await getPlan(route.params.id as string)
    if (result) {
      plan.value = result
    }
  } finally {
    loading.value = false
  }
}

onMounted(loadDetails)
</script>

<style scoped>
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); cursor: pointer; }
.skel { display: grid; gap: 16px; padding-top: 12px; }
.lt { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 4px 0 12px; }
.lt h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.edit { width: 48px; height: 48px; flex-shrink: 0; border: 0; border-radius: 50%; display: grid; place-items: center; background: var(--color-accent-light); color: var(--color-accent-ink); cursor: pointer; }
.meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 4px; }
.meta .badge { height: 26px; padding: 0 12px; font-size: 13px; }
.goals { padding: 6px 20px; }
.goal { display: flex; gap: 12px; align-items: flex-start; padding: 14px 0; font-size: 15px; color: var(--color-text-primary); }
.goal + .goal { border-top: 1px solid var(--color-divider); }
.goal i { width: 26px; height: 26px; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; font-style: normal; font-size: 13px; font-weight: 700; background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.ph { padding: 0; overflow: hidden; margin-bottom: 12px; }
.ph__h { display: flex; align-items: center; gap: 12px; padding: 16px 20px 8px; }
.ph__h i { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; }
.ph__h b { font-size: 17px; font-weight: 700; color: var(--color-text-primary); }
.ph__h span { margin-left: auto; font-size: 13px; color: var(--color-text-secondary); }
.xr { display: flex; gap: 14px; padding: 14px 20px; position: relative; }
.xr + .xr::before { content: ''; position: absolute; top: 0; left: 56px; right: 20px; height: 1px; background: var(--color-divider); }
.n { width: 26px; height: 26px; border-radius: 50%; flex-shrink: 0; margin-top: 2px; display: grid; place-items: center; font-size: 13px; font-weight: 700; background: var(--color-accent-light); color: var(--color-accent-ink); }
.m { flex: 1; min-width: 0; }
.m b { display: block; font-size: 17px; font-weight: 600; line-height: 1.3; color: var(--color-text-primary); }
.chp { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.chp .badge { height: 24px; font-size: 12.5px; }
.nt { margin-top: 8px; font-size: 13px; font-style: italic; color: var(--color-text-secondary); }
.sr { font-size: 28px; font-weight: 700; line-height: 1.1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; color: var(--color-text-primary); }
.sr small { display: block; font-size: 12px; font-weight: 500; letter-spacing: 0; color: var(--color-text-secondary); margin-top: 2px; }
.nt-card { padding: 18px 20px; font-size: 15px; line-height: 1.65; white-space: pre-wrap; color: var(--color-text-primary); }
.fx { margin-top: 16px; }
.fx .form-section { padding: 22px 20px; }
.fx .input, .fx .select, .fx .textarea { font-size: 16px; }
.stack { display: flex; flex-direction: column; gap: 20px; }
.req { color: var(--color-error-ink); }
.row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 52px; }
.row b { font-size: 16px; font-weight: 600; }
.li { display: flex; gap: 8px; margin-bottom: 8px; }
.li .input { flex: 1; }
.del { width: 44px; height: 44px; border: 0; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; background: var(--color-error-light); color: var(--color-error-ink); cursor: pointer; }
.add { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 48px; border: 1.5px dashed var(--color-border-strong); border-radius: var(--radius-full); background: transparent; font: 600 14px/1 var(--font-body); color: var(--color-accent); cursor: pointer; }
.form-actions { border-radius: 0; justify-content: stretch; }
.form-actions .btn { flex: 1; }

@media (min-width: 1024px) {
  .page--mobile { max-width: 720px; }
}
</style>
