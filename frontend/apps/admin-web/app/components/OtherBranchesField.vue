<script setup lang="ts">
import type { ApiBranch } from '~/composables/useBranches'

const selected = defineModel<string[]>({ required: true })
const teachable = defineModel<string[]>('teachable')
function toggle(branchId: string, teaching: boolean, checked: boolean) {
  if (teaching && checked && !selected.value.includes(branchId)) selected.value = [...selected.value, branchId]
  if (!teaching) selected.value = checked ? [...selected.value, branchId] : selected.value.filter(id => id !== branchId)
  if (teachable.value && (teaching || !checked)) {
    teachable.value = checked ? [...teachable.value, branchId] : teachable.value.filter(id => id !== branchId)
  }
}
const props = defineProps<{ branches: ApiBranch[]; mainBranchId: string }>()
const options = computed(() => props.branches.filter(b =>
  b.id !== props.mainBranchId && (b.status !== 'archived' || selected.value.includes(b.id))
))
</script>

<template>
  <fieldset class="other-branches">
    <legend class="field__label">其他分店</legend>
    <div v-if="options.length" class="options">
      <div v-for="branch in options" :key="branch.id" class="branch">
        <label>
          <input
            type="checkbox" :value="branch.id" :checked="selected.includes(branch.id)"
            @change="toggle(branch.id, false, ($event.target as HTMLInputElement).checked)"
          >
          {{ branch.name }}{{ branch.status === 'archived' ? '（已封存）' : '' }}{{ teachable ? '隸屬' : '' }}
        </label>
        <label v-if="teachable">
          <input
            type="checkbox" :aria-label="branch.name + '可授課'" :checked="teachable.includes(branch.id)"
            @change="toggle(branch.id, true, ($event.target as HTMLInputElement).checked)"
          >
          可授課
        </label>
      </div>
    </div>
    <p v-else class="field__hint">沒有其他分店</p>
    <p v-if="teachable" class="field__hint">不會開放該店的會員或收款資料。勾選「可授課」後，教練可以在該店排課。更換主店時，原主店不會自動保留。</p>
    <p v-else class="field__hint">只記錄隸屬關係，不會開放該店的會員或收款資料。更換主店時，原主店不會自動保留。</p>
  </fieldset>
</template>

<style scoped>
.other-branches { min-width: 0; margin: var(--space-md) 0 0; padding: 0; border: 0; }
.options { display: flex; flex-wrap: wrap; column-gap: var(--space-lg); }
.options:has(.branch label + label) { display: grid; }
.branch { display: flex; align-items: center; justify-content: space-between; gap: var(--space-md); }
label + label { flex-shrink: 0; }
label { display: flex; align-items: center; gap: var(--space-sm); min-height: 44px; cursor: pointer; overflow-wrap: anywhere; }
</style>
