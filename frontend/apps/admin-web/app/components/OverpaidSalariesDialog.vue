<script setup lang="ts">
import AppModal from '@ui/components/feedback/AppModal.vue'
import type { OverpaidSalary } from '~/composables/useEmployees'

defineProps<{ slips: OverpaidSalary[] }>()
defineEmits<{ acknowledge: [] }>()
const money = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 })
</script>

<template>
  <AppModal :model-value="slips.length > 0" :dismissible="false" title="已核准的薪資單不會自動修改" max-width="lg">
    <p>以下月份的薪資單已核准或已發放，離職日變更後底薪多付，請手動追回：</p>
    <p v-for="slip in slips" :key="slip.period">
      {{ slip.period }}（{{ slip.status === 'PAID' ? '已發放' : '已核准' }}）
      <template v-if="slip.baseSalary !== null && slip.expectedBaseSalary !== null">
        &emsp;已付底薪 NT$ {{ money.format(slip.baseSalary) }}
        &emsp;應付 NT$ {{ money.format(slip.expectedBaseSalary) }}
        &emsp;多付 NT$ {{ money.format(slip.baseSalary - slip.expectedBaseSalary) }}
      </template>
    </p>
    <template #footer>
      <button type="button" class="btn btn-primary" @click="$emit('acknowledge')">我知道了</button>
    </template>
  </AppModal>
</template>
