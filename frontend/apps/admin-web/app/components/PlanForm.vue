<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
/**
 * PlanForm - shared create/edit plan form with live preview card (plans/new, plans/[planId]/edit)
 */
import { LABELS, MESSAGES, PAGES, STATUS } from '~/constants'
import { countTermSchema, type PlanFormValues } from '~/schemas/plan.schema'

defineProps<{
  errors: Record<string, string | undefined>
  isSubmitting: boolean
  submitLabel: string
}>()

defineEmits<{ submit: [], cancel: [] }>()

const form = defineModel<PlanFormValues>('form', { required: true })

const term = computed(() => {
  const result = countTermSchema.safeParse(form.value)
  if (result.success) return { days: result.data.class_counts * result.data.days_per_count }
  return { error: result.error.issues.find(issue => issue.path[0] === 'days_per_count')?.message }
})
</script>

<template>
  <form class="plan-layout" @submit.prevent="$emit('submit')">
    <div class="card card--flush">
      <section class="form-section">
        <h2 class="form-section__title">{{ PAGES.PLANS.BASIC_INFO }}</h2>
        <p class="form-section__desc">方案名稱、類型與定價</p>

        <div class="form-grid">
          <div class="field">
            <label class="field__label req" for="plan-name">{{ PAGES.PLANS.PLAN_NAME }}</label>
            <input id="plan-name" v-model="form.name" type="text" class="input" :class="{ 'input--invalid': errors.name }" :placeholder="PAGES.PLANS.PLAN_NAME_PLACEHOLDER">
            <span v-if="errors.name" class="field__error">{{ errors.name }}</span>
          </div>

          <div class="field">
            <label class="field__label req" for="plan-code">{{ PAGES.PLANS.PLAN_CODE }}</label>
            <input id="plan-code" v-model="form.code" type="text" class="input code" :class="{ 'input--invalid': errors.code }" :placeholder="PAGES.PLANS.PLAN_CODE_PLACEHOLDER" maxlength="20">
            <span v-if="errors.code" class="field__error">{{ errors.code }}</span>
            <span v-else class="field__hint">最多 20 字元</span>
          </div>

          <div class="field">
            <span class="field__label req">{{ PAGES.PLANS.PLAN_TYPE }}</span>
            <div class="segmented" role="group" :aria-label="PAGES.PLANS.PLAN_TYPE">
              <button type="button" :aria-pressed="form.plan_type === 'TIME_BASED'" @click="form.plan_type = 'TIME_BASED'">{{ LABELS.CONTRACT_TYPE.TIME_BASED }}</button>
              <button type="button" :aria-pressed="form.plan_type === 'COUNT_BASED'" @click="form.plan_type = 'COUNT_BASED'">{{ LABELS.CONTRACT_TYPE.COUNT_BASED }}</button>
            </div>
            <span v-if="errors.plan_type" class="field__error">{{ errors.plan_type }}</span>
          </div>

          <div class="field">
            <span class="field__label">{{ PAGES.PLANS.STATUS }}</span>
            <div class="segmented" role="group" :aria-label="PAGES.PLANS.STATUS">
              <button type="button" :aria-pressed="form.status === 'active'" @click="form.status = 'active'">{{ STATUS.ENABLED }}</button>
              <button type="button" :aria-pressed="form.status === 'archived'" @click="form.status = 'archived'">{{ STATUS.DISABLED }}</button>
            </div>
          </div>

          <div class="field">
            <label class="field__label req" for="plan-price">{{ PAGES.PLANS.PRICE }}</label>
            <div class="affix">
              <span class="pre">NT$</span>
              <input id="plan-price" v-model.number="form.price" type="number" class="input" :class="{ 'input--invalid': errors.price }" :placeholder="PAGES.PLANS.PRICE_PLACEHOLDER" min="0" step="0.01" max="99999999.99">
            </div>
            <span v-if="errors.price" class="field__error">{{ errors.price }}</span>
          </div>

          <div v-if="form.plan_type === 'TIME_BASED'" class="field">
            <label class="field__label req" for="plan-duration">{{ PAGES.PLANS.DURATION_MONTHS }}</label>
            <div class="affix affix--suf">
              <input id="plan-duration" v-model.number="form.duration_months" type="number" class="input" :class="{ 'input--invalid': errors.duration_months }" :placeholder="PAGES.PLANS.DURATION_PLACEHOLDER" min="1">
              <span class="suf-t">{{ PAGES.PLANS.MONTHS }}</span>
            </div>
            <span v-if="errors.duration_months" class="field__error">{{ errors.duration_months }}</span>
          </div>

          <div v-else class="field">
            <label class="field__label req" for="plan-classes">{{ PAGES.PLANS.CLASS_COUNTS }}</label>
            <div class="affix affix--suf">
              <input id="plan-classes" v-model.number="form.class_counts" type="number" class="input" :class="{ 'input--invalid': errors.class_counts }" :placeholder="PAGES.PLANS.CLASS_COUNTS_PLACEHOLDER" min="1">
              <span class="suf-t">{{ PAGES.PLANS.CLASSES }}</span>
            </div>
            <span v-if="errors.class_counts" class="field__error">{{ errors.class_counts }}</span>
          </div>

          <div v-if="form.plan_type === 'COUNT_BASED'" class="field">
            <label class="field__label req" for="plan-days-per-count">{{ PAGES.PLANS.DAYS_PER_COUNT }}</label>
            <div class="affix affix--suf">
              <input
                id="plan-days-per-count" v-model.number="form.days_per_count" type="number"
                class="input" :class="{ 'input--invalid': term.error }"
                min="1" max="365" step="1" aria-required="true" :aria-invalid="!!term.error"
                aria-describedby="plan-validity"
              >
              <span class="suf-t">天</span>
            </div>
            <div id="plan-validity" aria-live="polite">
              <span v-if="term.error" class="field__error">{{ term.error }}</span>
              <span v-else-if="term.days" class="field__hint">{{ form.class_counts }} 堂，{{ term.days }} 天內可退費</span>
            </div>
          </div>

          <div v-if="form.plan_type === 'COUNT_BASED'" class="field">
            <label class="field__label req" for="plan-group-size">上課人數</label>
            <select id="plan-group-size" v-model.number="form.group_size" class="select" aria-describedby="plan-group-size-hint">
              <option v-for="(label, i) in LABELS.PT_GROUP_SIZE" :key="label" :value="i + 1">{{ label }}</option>
            </select>
            <span id="plan-group-size-hint" class="field__hint">簽訂合約後就無法變更上課人數。</span>
            <span v-if="errors.group_size" class="field__error">{{ errors.group_size }}</span>
          </div>
        </div>
      </section>

      <section class="form-section">
        <h2 class="form-section__title">{{ PAGES.PLANS.RULES_SETTINGS }}</h2>
        <div v-if="form.plan_type === 'TIME_BASED'" class="rule">
          <div>
            <b>包含團課</b>
            <span>{{ form.includes_group_classes ? '團課免扣堂' : '上團課須以計次合約扣一堂' }}</span>
          </div>
          <button type="button" class="switch" role="switch" :aria-checked="form.includes_group_classes" aria-label="包含團課" @click="form.includes_group_classes = !form.includes_group_classes" />
        </div>

        <div class="rule">
          <div>
            <b>{{ PAGES.PLANS.ALLOW_TRANSFER }}</b>
            <span>{{ form.allow_transfer ? LABELS.TRANSFERABLE : LABELS.NON_TRANSFERABLE }}</span>
          </div>
          <button type="button" class="switch" role="switch" :aria-checked="form.allow_transfer" :aria-label="PAGES.PLANS.ALLOW_TRANSFER" @click="form.allow_transfer = !form.allow_transfer" />
        </div>
        <div class="rule">
          <div>
            <b>{{ PAGES.PLANS.ALLOW_PAUSE }}</b>
            <span>{{ form.allow_pause ? LABELS.PAUSABLE : LABELS.NON_PAUSABLE }}</span>
          </div>
          <button type="button" class="switch" role="switch" :aria-checked="form.allow_pause" :aria-label="PAGES.PLANS.ALLOW_PAUSE" @click="form.allow_pause = !form.allow_pause" />
        </div>

        <div class="field desc">
          <label class="field__label" for="plan-desc">{{ PAGES.PLANS.PLAN_DESCRIPTION }}</label>
          <textarea id="plan-desc" v-model="form.description" class="textarea" :placeholder="PAGES.PLANS.PLAN_DESCRIPTION_PLACEHOLDER" rows="3" />
        </div>
      </section>

      <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">{{ errors.submit }}</div>

      <div class="form-actions">
        <button type="button" class="btn btn-tinted-gray" @click="$emit('cancel')">{{ MESSAGES.FORM.CANCEL }}</button>
        <button type="submit" class="btn btn-primary" :disabled="isSubmitting">{{ submitLabel }}</button>
      </div>
    </div>

    <aside class="preview" aria-label="預覽">
      <article class="plan card" :class="{ 'plan--count': form.plan_type === 'COUNT_BASED', 'plan--off': form.status === 'archived' }">
        <div class="plan__head">
          <div class="plan__row">
            <span class="plan__tag">{{ form.plan_type === 'TIME_BASED' ? LABELS.CONTRACT_TYPE.TIME_BASED : LABELS.CONTRACT_TYPE.COUNT_BASED }}</span>
          </div>
          <h3 class="plan__name">{{ form.name || '方案名稱' }}</h3>
          <div class="plan__price">
            <b>{{ formatCurrency(form.price || 0) }}</b>
            <span>/ {{ form.plan_type === 'TIME_BASED' ? `${form.duration_months} ${PAGES.PLANS.MONTHS}` : `${form.class_counts} ${PAGES.PLANS.CLASSES}` }}</span>
          </div>
        </div>
        <div class="plan__body">
          <ul class="feat">
            <li v-if="form.plan_type === 'COUNT_BASED'">{{ LABELS.PT_GROUP_SIZE[form.group_size - 1] }}套票</li>
            <li v-if="form.plan_type === 'COUNT_BASED' && term.days">{{ term.days }} 天內可退費</li>
            <li>{{ form.plan_type === 'COUNT_BASED' ? '團課每次扣一堂' : form.includes_group_classes ? '團課免扣堂' : '團課須以計次合約扣一堂' }}</li>
            <li :class="{ off: !form.allow_transfer }">
              <span :class="form.allow_transfer ? 'ok' : 'no'"><template v-if="form.allow_transfer"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></template><template v-else><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></template></span>
              {{ form.allow_transfer ? LABELS.TRANSFERABLE : LABELS.NON_TRANSFERABLE }}
            </li>
            <li :class="{ off: !form.allow_pause }">
              <span :class="form.allow_pause ? 'ok' : 'no'"><template v-if="form.allow_pause"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></template><template v-else><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></template></span>
              {{ form.allow_pause ? LABELS.PAUSABLE : LABELS.NON_PAUSABLE }}
            </li>
          </ul>
          <p class="plan__desc">{{ form.description }}</p>
        </div>
      </article>
    </aside>
  </form>
</template>

<style scoped>
.plan-layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 20px; align-items: start; }
.preview { position: sticky; top: 24px; }
.req::after { content: ' *'; color: var(--color-error-ink); }
.code { font-family: var(--font-mono); }
.affix { position: relative; }
.affix .pre, .affix .suf-t { position: absolute; top: 50%; transform: translateY(-50%); font-size: 14px; font-weight: 600; color: var(--color-text-secondary); pointer-events: none; }
.affix .pre { left: 14px; }
.affix .suf-t { right: 16px; }
.affix .pre + .input { padding-left: 52px; }
.affix--suf .input { padding-right: 52px; }
.rule { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 16px; margin-bottom: 10px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); }
.rule b { display: block; font-weight: 600; }
.rule span { font-size: 13px; color: var(--color-text-secondary); }
.desc { margin-top: 20px; }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }
.plan { display: flex; flex-direction: column; padding: 0; overflow: hidden; }
.plan__head { padding: 18px 20px 20px; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.plan--count .plan__head { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.plan__row { margin-bottom: 14px; }
.plan__tag { font-size: 12px; font-weight: 700; letter-spacing: 0.02em; }
.plan__name { font-size: 19px; font-weight: 700; color: var(--color-text-primary); margin-bottom: 10px; }
.plan__price { display: flex; align-items: baseline; gap: 8px; color: var(--color-text-primary); }
.plan__price b { font-family: var(--font-display); font-size: 34px; line-height: 1; font-weight: 700; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.plan__price span { font-size: 14px; font-weight: 600; color: var(--color-text-secondary); }
.plan__body { padding: 16px 20px 20px; display: flex; flex-direction: column; gap: 14px; }
.feat { list-style: none; margin: 0; padding: 0; display: grid; gap: 9px; }
.feat li { display: flex; align-items: center; gap: 10px; font-size: 14px; }
.feat .ok, .feat .no { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; }
.feat .ok { background: var(--color-success-light); color: var(--color-success-ink); }
.feat .no { background: var(--color-bg-tertiary); color: var(--color-text-tertiary); }
.feat li.off { color: var(--color-text-secondary); }
.plan__desc { margin: 0; font-size: 13px; color: var(--color-text-secondary); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.plan--off .plan__head { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.plan--off .plan__price b, .plan--off .plan__name { color: var(--color-text-secondary); }
@media (max-width: 1024px) { .plan-layout { grid-template-columns: 1fr; } .preview { position: static; order: -1; } }
@media (max-width: 520px) { .form-grid { grid-template-columns: 1fr; } }
</style>
