<script setup lang="ts">
/**
 * Branch Comparison Component
 * 分店比較表格 (HQ Only)
 */

import { formatCurrency } from '@gym-nexus/shared/utils'
import type { DashboardKPIs, RevenueTarget } from '~/composables/useDashboard'

interface Props {
  kpis: DashboardKPIs | null
  targets?: RevenueTarget[]
  loading?: boolean
  /** admin / super_admin 才可設定本月營收目標 */
  canEditTargets?: boolean
  /** branches whose target write is in flight */
  savingTargets?: ReadonlyMap<string, unknown>
  /** the last target the server rejected */
  failedTarget?: { branchId: string; amount: number } | null
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  canEditTargets: false
})

const emit = defineEmits<{
  (e: 'save-target', branchId: string, amount: number): void
}>()

// 目標編輯狀態
const editingBranchId = ref<string | null>(null)
// v-model on type="number" writes a number back once the user types
const editingAmount = ref<string | number>('')

const startEdit = (branchId: string, current: number) => {
  editingBranchId.value = branchId
  editingAmount.value = current > 0 ? String(current) : ''
}

const cancelEdit = () => {
  editingBranchId.value = null
}

watch(() => props.failedTarget, (failed) => {
  // Do not take over an editor the user opened meanwhile
  if (!failed || editingBranchId.value) return
  editingBranchId.value = failed.branchId
  editingAmount.value = String(failed.amount)
})

const submitEdit = (branchId: string) => {
  const amount = Number(editingAmount.value)
  if (String(editingAmount.value).trim() === '' || !Number.isFinite(amount) || amount < 0) return
  emit('save-target', branchId, amount)
  editingBranchId.value = null
}


// 合併分店數據
const branchData = computed(() => {
  if (!props.kpis) return []

  const memberMap = new Map<string, (typeof props.kpis.members.by_branch)[0]>()
  for (const b of props.kpis.members.by_branch) {
    memberMap.set(b.branch_id, b)
  }

  const checkinMap = new Map<string, (typeof props.kpis.operations.by_branch)[0]>()
  for (const b of props.kpis.operations.by_branch) {
    checkinMap.set(b.branch_id, b)
  }

  const targetMap = new Map<string, RevenueTarget>()
  if (props.targets) {
    for (const t of props.targets) {
      targetMap.set(t.branch_id, t)
    }
  }

  // 使用營收數據作為基準 (branch 即為該分店之營收資料)
  return props.kpis.revenue.by_branch.map(branch => {
    const members = memberMap.get(branch.branch_id)
    const checkins = checkinMap.get(branch.branch_id)
    const target = targetMap.get(branch.branch_id)

    const mtdRevenue = parseFloat(branch.revenue as any) || 0
    const targetAmount = target?.target_amount || 0
    // 達成率 = 本月已完成營收 / 本月目標 (由後端計算，不受所選期間影響)
    const achievement = target && target.achievement_percent === undefined ? null : target?.achievement_percent ?? 0

    return {
      branch_id: branch.branch_id,
      branch_name: branch.branch_name,
      revenue: mtdRevenue,
      transactions: branch.transactions || 0,
      members: members?.total || 0,
      active_members: members?.active || 0,
      checkins: checkins?.today_checkins || 0,
      target: targetAmount,
      actual: target?.actual_amount ?? 0,
      achievement: achievement === null ? null : achievement.toFixed(1)
    }
  }).sort((a, b) => b.revenue - a.revenue)
})

// 計算總計 (避免每次累加建立新物件)
const totals = computed(() => {
  const acc = {
    revenue: 0,
    transactions: 0,
    members: 0,
    active_members: 0,
    checkins: 0
  }
  for (const branch of branchData.value) {
    acc.revenue += branch.revenue
    acc.transactions += branch.transactions
    acc.members += branch.members
    acc.active_members += branch.active_members
    acc.checkins += branch.checkins
  }
  return acc
})

const getAchievementClass = (achievement: string) => {
  const value = parseFloat(achievement)
  if (value >= 100) return 'achievement-success'
  if (value >= 80) return 'achievement-warning'
  return 'achievement-low'
}
</script>

<template>
  <div class="branch-comparison-container table-card">
    <div class="table-toolbar">
      <div>
        <h3 class="card__title">分店比較</h3>
        <p class="footnote table-subtitle">各分店績效對比</p>
      </div>
    </div>

    <div v-if="loading" class="table-loading">
      <div class="loading-spinner" />
      <span>載入中...</span>
    </div>

    <div v-else-if="branchData.length === 0" class="table-empty">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 21h18" />
        <path d="M5 21V7l8-4v18" />
        <path d="M19 21V11l-6-4" />
      </svg>
      <span>暫無分店數據</span>
    </div>

    <div v-else class="table-wrapper">
      <table class="table comparison-table">
        <thead>
          <tr>
            <th class="col-branch">分店</th>
            <th class="col-num">營收</th>
            <th class="col-num">會員數</th>
            <th class="col-num">今日入場</th>
            <th class="col-num">本月目標</th>
            <th class="col-num">達成率</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="branch in branchData"
            :key="branch.branch_id"
            class="data-row"
          >
            <td class="col-branch">
              <span class="branch-name">{{ branch.branch_name }}</span>
            </td>
            <td class="col-num">
              <span class="revenue-value">{{ formatCurrency(branch.revenue) }}</span>
            </td>
            <td class="col-num">
              <span class="member-count">{{ branch.members }}</span>
              <span v-if="branch.active_members !== branch.members" class="active-count"> · {{ branch.active_members }} 活躍</span>
            </td>
            <td class="col-num">
              <span class="checkin-count">{{ branch.checkins }}</span>
            </td>
            <td class="col-num">
              <div v-if="editingBranchId === branch.branch_id" class="target-edit">
                <input
                  v-model="editingAmount"
                  class="target-input"
                  type="number"
                  min="0"
                  step="1000"
                  inputmode="numeric"
                  aria-label="本月營收目標"
                  @keyup.enter="submitEdit(branch.branch_id)"
                  @keyup.esc="cancelEdit"
                >
                <button type="button" class="btn btn-small btn-primary target-btn" @click="submitEdit(branch.branch_id)">儲存</button>
                <button type="button" class="btn btn-small btn-tinted-gray target-btn" @click="cancelEdit">取消</button>
              </div>
              <template v-else>
                <span v-if="branch.target > 0" class="target-value">{{ formatCurrency(branch.target) }}</span>
                <span v-else class="target-empty">未設定</span>
                <button
                  v-if="canEditTargets"
                  type="button"
                  class="btn btn-small btn-tinted-gray target-btn"
                  :disabled="savingTargets?.has(branch.branch_id)"
                  @click="startEdit(branch.branch_id, branch.target)"
                >
                  {{ branch.target > 0 ? '修改' : '設定' }}
                </button>
              </template>
            </td>
            <td class="col-num">
              <span v-if="branch.target <= 0 || branch.achievement === null" class="target-empty">—</span>
              <div v-else class="achievement-cell">
                <div class="progress achievement-bar">
                  <span
                    class="achievement-fill"
                    :style="{ width: `${Math.min(parseFloat(branch.achievement), 100)}%` }"
                    :class="getAchievementClass(branch.achievement)"
                  />
                </div>
                <span :class="['achievement-text', getAchievementClass(branch.achievement)]">
                  {{ branch.achievement }}%
                </span>
              </div>
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="total-row">
            <td class="col-branch">
              <span class="total-label">總計</span>
            </td>
            <td class="col-num">
              <span class="revenue-value total">{{ formatCurrency(totals.revenue) }}</span>
            </td>
            <td class="col-num">
              <span class="member-count total">{{ totals.members }}</span>
            </td>
            <td class="col-num">
              <span class="checkin-count total">{{ totals.checkins }}</span>
            </td>
            <td class="col-num">
              <span class="total-label">—</span>
            </td>
            <td class="col-num">
              <span class="total-label">—</span>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  </div>
</template>
<style scoped>
.table-subtitle { margin: 2px 0 0; }
.table-wrapper { overflow-x: auto; }
.table td { white-space: normal; }
.branch-name { font-weight: 600; }
.revenue-value { font-weight: 600; font-variant-numeric: tabular-nums; }
.revenue-value.total { color: var(--color-accent-ink); }
.active-count, .target-empty { color: var(--color-text-secondary); font-size: var(--fs-footnote); }
.target-btn { margin-left: 6px; }
.total-row td { font-weight: 700; background: var(--color-bg-quaternary); height: 52px; }
.achievement-cell { display: flex; align-items: center; justify-content: flex-end; gap: 10px; }
.achievement-bar { width: 80px; }
.achievement-fill { animation: none; }
.achievement-fill.achievement-success { background: var(--color-success); }
.achievement-fill.achievement-warning { background: var(--color-warning); }
.achievement-fill.achievement-low { background: var(--color-error-fill); }
.achievement-text { min-width: 48px; font-weight: 700; font-variant-numeric: tabular-nums; }
.achievement-text.achievement-success { color: var(--color-success-ink); }
.achievement-text.achievement-warning { color: var(--color-warning-ink); }
.achievement-text.achievement-low { color: var(--color-error-ink); }
.target-edit { display: inline-flex; align-items: center; gap: 6px; }
.target-input {
  width: 120px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  font-size: var(--fs-footnote);
}
.target-input:focus-visible { outline: 2px solid var(--color-accent); }
.table-loading, .table-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-md);
  min-height: 160px;
  color: var(--color-text-secondary);
}
.loading-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
</style>
