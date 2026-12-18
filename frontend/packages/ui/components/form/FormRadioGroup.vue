<script setup lang="ts">
/**
 * FormRadioGroup - 單選按鈕組組件
 *
 * 提供 pill 風格的單選按鈕組
 *
 * @example
 * <FormRadioGroup
 *   v-model="form.gender"
 *   label="性別"
 *   :options="[
 *     { value: 'M', label: '男' },
 *     { value: 'F', label: '女' },
 *     { value: 'O', label: '其他' }
 *   ]"
 * />
 */

interface RadioOption {
  value: string | number
  label: string
  disabled?: boolean
}

interface Props {
  /** 選中值 (v-model) */
  modelValue?: string | number
  /** 欄位標籤 */
  label?: string
  /** 選項列表 */
  options?: RadioOption[]
  /** 是否必填 */
  required?: boolean
  /** 錯誤訊息 */
  error?: string
  /** 提示文字 */
  hint?: string
  /** 是否禁用整組 */
  disabled?: boolean
  /** 樣式變體 */
  variant?: 'pill' | 'button'
  /** 是否允許取消選擇 */
  allowEmpty?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: '',
  options: () => [],
  variant: 'pill',
  allowEmpty: false
})

const emit = defineEmits<{
  'update:modelValue': [value: string | number]
}>()

const selectOption = (value: string | number) => {
  if (props.disabled) return
  if (props.modelValue === value && props.allowEmpty) {
    emit('update:modelValue', '')
  } else {
    emit('update:modelValue', value)
  }
}

</script>

<template>
  <FormField
    :label="label"
    :required="required"
    :error="error"
    :hint="hint"
    :disabled="disabled"
  >
    <div class="radio-group" :class="[`variant-${variant}`]">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        class="radio-option"
        :class="{
          active: modelValue === option.value,
          disabled: option.disabled || disabled
        }"
        :disabled="option.disabled || disabled"
        @click="selectOption(option.value)"
      >
        <span class="radio-label">{{ option.label }}</span>
      </button>
    </div>
  </FormField>
</template>

<style scoped>
.radio-group {
  display: flex;
  gap: var(--space-sm);
  flex-wrap: wrap;
}

.radio-option {
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 15px;
  font-weight: 500;
  transition: all var(--duration-fast) var(--ease-out);
  user-select: none;
  border: none;
  background: none;
  outline: none;
}

.radio-option.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Pill variant: standalone capsules, 44px target */
.variant-pill .radio-option {
  min-height: 44px;
  padding: 0 20px;
  border-radius: var(--radius-full);
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

.variant-pill .radio-option:hover:not(.disabled) {
  background: var(--color-bg-quaternary);
}

.variant-pill .radio-option.active {
  background: var(--color-accent-fill);
  color: #fff;
}

/* Button variant: segmented control */
.variant-button {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-full);
  background: var(--color-bg-tertiary);
}

.variant-button .radio-option {
  min-height: 38px;
  padding: 0 20px;
  border-radius: var(--radius-full);
  color: var(--color-text-secondary);
}

.variant-button .radio-option:hover:not(.disabled) {
  color: var(--color-text-primary);
}

.variant-button .radio-option.active {
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08), 0 1px 1px rgba(0, 0, 0, 0.04);
}

.radio-option:focus-visible {
  box-shadow: var(--ring-focus);
}
</style>
