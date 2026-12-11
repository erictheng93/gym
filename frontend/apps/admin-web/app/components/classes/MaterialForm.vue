<script setup lang="ts">
/**
 * 公用教材表單：新增與編輯共用。清單欄位以逗號（肌群、器材）或換行（步驟、提示、常見錯誤）分隔。
 */
import { MESSAGES } from '~/constants'
import {
  MATERIAL_TYPE_LABELS, DIFFICULTY_LABELS,
  type MaterialType, type TeachingMaterial, type TeachingMaterialInput
} from '~/composables/useTeachingMaterials'

const props = defineProps<{
  initial?: TeachingMaterial | null
  submitLabel: string
  busy: boolean
}>()
const emit = defineEmits<{ submit: [input: TeachingMaterialInput] }>()

const join = (list: string[] | null | undefined, sep: string) => (list ?? []).join(sep)
const split = (text: string, sep: RegExp) => text.split(sep).map(s => s.trim()).filter(Boolean)

const form = reactive({
  type: (props.initial?.type ?? 'EXERCISE') as MaterialType,
  name: props.initial?.name ?? '',
  category: props.initial?.category ?? '',
  difficulty: props.initial?.difficulty ?? '',
  video_url: props.initial?.video_url ?? '',
  description: props.initial?.description ?? '',
  muscle_groups: join(props.initial?.muscle_groups, '、'),
  equipment: join(props.initial?.equipment, '、'),
  instructions: join(props.initial?.instructions, '\n'),
  tips: join(props.initial?.tips, '\n'),
  common_mistakes: join(props.initial?.common_mistakes, '\n')
})

const handleSubmit = () => {
  const list = /[,，、]/
  emit('submit', {
    type: form.type,
    name: form.name.trim(),
    category: form.category.trim(),
    difficulty: form.difficulty || undefined,
    video_url: form.video_url.trim() || undefined,
    description: form.description.trim() || undefined,
    muscle_groups: split(form.muscle_groups, list),
    equipment: split(form.equipment, list),
    instructions: split(form.instructions, /\n/),
    tips: split(form.tips, /\n/),
    common_mistakes: split(form.common_mistakes, /\n/)
  })
}
</script>

<template>
  <form class="card card--flush" @submit.prevent="handleSubmit">
    <section class="form-section">
      <h2 class="form-section__title">基本資訊</h2>
      <p class="form-section__desc">公用教材發布後，所有教練都能在教練端查看，但無法修改或刪除。</p>
      <div class="form-grid">
        <div v-if="!initial" class="field full">
          <span class="field__label">類型</span>
          <div class="segmented type-seg" role="group" aria-label="教材類型">
            <button
              v-for="(label, value) in MATERIAL_TYPE_LABELS"
              :key="value"
              type="button"
              :aria-pressed="form.type === value"
              @click="form.type = value"
            >
              {{ label }}
            </button>
          </div>
        </div>
        <div class="field">
          <label class="field__label" for="m-name">名稱</label>
          <input id="m-name" v-model="form.name" class="input" type="text" maxlength="255" required />
        </div>
        <div class="field">
          <label class="field__label" for="m-category">分類</label>
          <input id="m-category" v-model="form.category" class="input" type="text" maxlength="50" placeholder="例：力量訓練" required />
        </div>
        <div class="field">
          <label class="field__label" for="m-difficulty">難度</label>
          <select id="m-difficulty" v-model="form.difficulty" class="select">
            <option value="">未設定</option>
            <option v-for="(label, value) in DIFFICULTY_LABELS" :key="value" :value="value">{{ label }}</option>
          </select>
        </div>
        <div class="field">
          <label class="field__label" for="m-video">影片網址</label>
          <input id="m-video" v-model="form.video_url" class="input" type="url" placeholder="https://" />
        </div>
        <div class="field full">
          <label class="field__label" for="m-desc">說明</label>
          <textarea id="m-desc" v-model="form.description" class="textarea" />
        </div>
      </div>
    </section>

    <section class="form-section">
      <h2 class="form-section__title">動作內容</h2>
      <p class="form-section__desc">肌群與器材以頓號或逗號分隔；步驟、提示與常見錯誤每行一項。</p>
      <div class="form-grid">
        <div class="field">
          <label class="field__label" for="m-muscles">目標肌群</label>
          <input id="m-muscles" v-model="form.muscle_groups" class="input" type="text" placeholder="例：肩部、三頭肌" />
        </div>
        <div class="field">
          <label class="field__label" for="m-equipment">所需器材</label>
          <input id="m-equipment" v-model="form.equipment" class="input" type="text" placeholder="例：啞鈴" />
        </div>
        <div class="field full">
          <label class="field__label" for="m-steps">動作步驟</label>
          <textarea id="m-steps" v-model="form.instructions" class="textarea" />
        </div>
        <div class="field">
          <label class="field__label" for="m-tips">教學提示</label>
          <textarea id="m-tips" v-model="form.tips" class="textarea" />
        </div>
        <div class="field">
          <label class="field__label" for="m-mistakes">常見錯誤</label>
          <textarea id="m-mistakes" v-model="form.common_mistakes" class="textarea" />
        </div>
      </div>
    </section>

    <div class="form-actions">
      <slot name="actions" />
      <NuxtLink to="/classes/materials" class="btn btn-ghost">{{ MESSAGES.FORM.CANCEL }}</NuxtLink>
      <button type="submit" class="btn btn-primary" :disabled="busy">{{ submitLabel }}</button>
    </div>
  </form>
</template>

<style scoped>
.type-seg { width: 100%; display: flex; }
.type-seg button { flex: 1; height: 38px; }
</style>
