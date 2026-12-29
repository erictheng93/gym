<script setup lang="ts">
import type { ApiBranch } from '~/composables/useBranches'

const selected = defineModel<string[]>({ required: true })
const props = defineProps<{ branches: ApiBranch[]; mainBranchId: string }>()
const options = computed(() => props.branches.filter(b =>
  b.id !== props.mainBranchId && (b.status !== 'archived' || selected.value.includes(b.id))
))
</script>

<template>
  <fieldset class="other-branches">
    <legend class="field__label">其他分店</legend>
    <div v-if="options.length" class="options">
      <label v-for="branch in options" :key="branch.id">
        <input v-model="selected" type="checkbox" :value="branch.id">
        {{ branch.name }}{{ branch.status === 'archived' ? '（已封存）' : '' }}
      </label>
    </div>
    <p v-else class="field__hint">沒有其他分店</p>
    <p class="field__hint">只記錄隸屬關係，不會開放該店的會員或收款資料。更換主店時，原主店不會自動保留。</p>
  </fieldset>
</template>

<style scoped>
.other-branches { min-width: 0; margin: var(--space-md) 0 0; padding: 0; border: 0; }
.options { display: flex; flex-wrap: wrap; column-gap: var(--space-lg); }
label { display: flex; align-items: center; gap: var(--space-sm); min-height: 44px; cursor: pointer; overflow-wrap: anywhere; }
</style>
