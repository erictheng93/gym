<script setup lang="ts">
/**
 * FormField - 表單欄位基礎包裝組件
 *
 * 提供統一的標籤、錯誤訊息、必填標記樣式
 *
 * @example
 * <FormField label="姓名" :required="true" :error="errors.name">
 *   <input v-model="form.name" class="input" />
 * </FormField>
 */

interface Props {
  /** 欄位標籤 */
  label?: string
  /** 是否必填 */
  required?: boolean
  /** 錯誤訊息 */
  error?: string
  /** 提示文字 */
  hint?: string
  /** 是否禁用 */
  disabled?: boolean
}

defineProps<Props>()
</script>

<template>
  <div class="form-field" :class="{ 'is-error': error, 'is-disabled': disabled }">
    <label v-if="label" class="form-field-label" :class="{ required }">
      {{ label }}
    </label>
    <div class="form-field-control">
      <slot />
    </div>
    <p v-if="error" class="form-field-error">{{ error }}</p>
    <p v-else-if="hint" class="form-field-hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-field-label {
  font-size: var(--fs-footnote, 13px);
  font-weight: 600;
  color: var(--color-text-primary);
}

.form-field-label.required::after {
  content: ' *';
  color: var(--color-error-ink);
}

.form-field-control {
  position: relative;
}

.form-field-error {
  font-size: var(--fs-caption, 12px);
  color: var(--color-error-ink);
  margin: 0;
}

.form-field-hint {
  font-size: var(--fs-caption, 12px);
  color: var(--color-text-secondary);
  margin: 0;
}

.form-field.is-disabled {
  opacity: 0.6;
  pointer-events: none;
}

/* Error: red inset frame on white (matches .input--invalid) */
.form-field.is-error :deep(.input),
.form-field.is-error :deep(input),
.form-field.is-error :deep(select),
.form-field.is-error :deep(textarea) {
  background: var(--color-bg-primary);
  box-shadow: inset 0 0 0 1.5px var(--color-error);
}

.form-field.is-error :deep(.input:focus),
.form-field.is-error :deep(input:focus),
.form-field.is-error :deep(select:focus),
.form-field.is-error :deep(textarea:focus) {
  box-shadow: inset 0 0 0 1.5px var(--color-error), 0 0 0 4px rgba(255, 59, 48, 0.15);
}
</style>
