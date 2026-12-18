<script lang="ts">
const formatOptions = [
  { value: 'csv', label: 'CSV', desc: 'Excel 相容，適合進一步處理或匯入其他系統' },
  { value: 'xlsx', label: 'Excel (.xlsx)', desc: '標準試算表，適合列印存檔或簽核' }
] as const
const reportColumns = ['出勤天數', '各假別天數', '加班時數', '底薪', '加班費', '抽成', '獎金', '扣款項目', '實發金額']
</script>

<script setup lang="ts">
/**
 * 薪資匯出頁面
 */
import { usePayroll, useHrAccess } from '~/composables/hr'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const { exportPayroll } = usePayroll()
const { canViewPayroll } = useHrAccess()
const isExporting = ref(false)
const { branches, fetchBranches } = useBranches()

const exportForm = ref({
  period: getCurrentPeriod(),
  branch_id: '',
  format: 'csv' as 'csv' | 'xlsx'
})

// Get current period
function getCurrentPeriod() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Generate period options
const periodOptions = computed(() => {
  const options = []
  const now = new Date()
  for (let i = 0; i < 12; i++) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const label = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
    options.push({ value, label })
  }
  return options
})

const periodLabel = computed(() => periodOptions.value.find(o => o.value === exportForm.value.period)?.label ?? exportForm.value.period)
const formatLabel = computed(() => formatOptions.find(f => f.value === exportForm.value.format)?.label ?? '')

onMounted(fetchBranches)

// Handle export
const handleExport = async () => {
  isExporting.value = true
  try {
    const blob = await exportPayroll({
      period: exportForm.value.period,
      branch_id: exportForm.value.branch_id || undefined,
      format: exportForm.value.format
    })

    // Create download link
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    const ext = exportForm.value.format
    link.download = `payroll_${exportForm.value.period}.${ext}`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)

    toast.success('匯出成功')
  } catch (error) {
    toast.error(apiErrorMessage(error, '匯出失敗'))
  } finally {
    isExporting.value = false
  }
}
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      title="匯出薪資報表"
      description="匯出薪資資料供會計或人資使用"
      back-to="/hr/payroll"
      back-label="薪資管理"
    />

    <EmptyState
      v-if="!canViewPayroll"
      title="無權限"
      description="薪資資料僅限管理員、店長與人資匯出"
      icon="alert-circle"
      action-label="返回列表"
      action-to="/hr/payroll"
    />

    <template v-else>
      <ol class="stepper" aria-label="進度">
        <li class="step is-done">
          <span class="step__dot"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>
          <span><b>薪資期間</b><small>{{ periodLabel }}</small></span>
        </li>
        <li class="step-line is-done" aria-hidden="true" />
        <li class="step is-done">
          <span class="step__dot"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>
          <span><b>分店與格式</b><small>{{ formatLabel }}</small></span>
        </li>
        <li class="step-line is-done" aria-hidden="true" />
        <li class="step is-current" aria-current="step">
          <span class="step__dot">3</span>
          <span><b>匯出報表</b><small>下載檔案</small></span>
        </li>
      </ol>

      <div class="gen">
        <div class="card rise">
          <section class="sec">
            <h2 class="sec__title">薪資期間與分店</h2>
            <p class="sec__desc">選擇要匯出的月份，並可限定單一分店</p>
            <div class="grid2">
              <FormSelect v-model="exportForm.period" label="薪資期間" required>
                <option v-for="opt in periodOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </FormSelect>
              <FormSelect v-model="exportForm.branch_id" label="分店">
                <option value="">全部分店</option>
                <option v-for="branch in branches" :key="branch.id" :value="branch.id">
                  {{ branch.name }}
                </option>
              </FormSelect>
            </div>
          </section>

          <section class="sec">
            <h2 class="sec__title">檔案格式</h2>
            <p class="sec__desc">依後續用途選擇</p>
            <div class="fmt" role="radiogroup" aria-label="檔案格式">
              <button
                v-for="f in formatOptions"
                :key="f.value"
                type="button"
                class="choice"
                role="radio"
                :aria-checked="exportForm.format === f.value"
                @click="exportForm.format = f.value"
              >
                <b>{{ f.label }}</b>
                <span>{{ f.desc }}</span>
              </button>
            </div>
          </section>

          <section class="sec">
            <h2 class="sec__title">報表內容</h2>
            <p class="sec__desc">每位員工一列，固定包含以下欄位</p>
            <div class="cols"><span v-for="c in reportColumns" :key="c">{{ c }}</span></div>
          </section>

          <div class="sec sec--actions">
            <button class="btn btn-primary btn-large" :disabled="isExporting" @click="handleExport">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" x2="12" y1="15" y2="3" />
              </svg>
              {{ isExporting ? '匯出中...' : '匯出報表' }}
            </button>
          </div>
        </div>

        <aside class="card card-pad summary rise">
          <h2 class="card__title">匯出說明</h2>
          <ul class="how">
            <li>
              <b>CSV 格式</b>
              <p>可直接用 Excel 開啟，適合進一步處理或匯入其他系統</p>
            </li>
            <li>
              <b>Excel 格式</b>
              <p>標準試算表，適合列印存檔或簽核</p>
            </li>
            <li>
              <b>報表內容</b>
              <p>包含出勤、請假、加班時數與薪資明細</p>
            </li>
          </ul>
        </aside>
      </div>
    </template>
  </PageContainer>
</template>

<style scoped>
.stepper { display: flex; align-items: center; gap: 14px; list-style: none; margin: 0 auto var(--card-gap); max-width: 1040px; padding: 16px 24px; background: var(--color-bg-primary); border-radius: var(--radius-xl); box-shadow: var(--shadow-md); }
.step { display: flex; align-items: center; gap: 12px; flex: none; }
.step__dot { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; font-size: 14px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.step b { display: block; font-size: var(--fs-callout); font-weight: 600; line-height: 1.25; color: var(--color-text-secondary); }
.step small { display: block; font-size: 12px; color: var(--color-text-secondary); }
.step.is-done .step__dot { background: var(--color-success-light); color: var(--color-success-ink); }
.step.is-done b, .step.is-current b { color: var(--color-text-primary); }
.step.is-current .step__dot { background: var(--color-accent-fill); color: #fff; box-shadow: var(--ring-focus); }
.step-line { flex: 1; height: 2px; border-radius: 2px; background: var(--color-bg-tertiary); min-width: 24px; }
.step-line.is-done { background: var(--color-success); }
.gen { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--card-gap); align-items: start; max-width: 1040px; margin: 0 auto; }
.sec { padding: 24px; }
.sec + .sec { border-top: 1px solid var(--color-divider); }
.sec__title { margin: 0; font-size: var(--fs-title-3); font-weight: 600; }
.sec__desc { margin: 2px 0 16px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.fmt { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.choice { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 16px; border: 0; text-align: left; font: inherit; color: inherit; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); box-shadow: inset 0 0 0 1.5px transparent; cursor: pointer; transition: all var(--duration-normal) var(--ease-out); }
.choice:hover { background: var(--color-bg-tertiary); }
.choice b { font-size: var(--fs-body); font-weight: 600; }
.choice span { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.choice[aria-checked='true'] { background: var(--color-accent-light); box-shadow: inset 0 0 0 1.5px var(--color-accent); }
.cols { display: flex; flex-wrap: wrap; gap: 8px; }
.cols span { display: inline-flex; align-items: center; height: 30px; padding: 0 12px; border-radius: var(--radius-full); background: var(--color-bg-tertiary); font-size: 13px; font-weight: 500; }
.sec--actions { display: flex; justify-content: flex-end; }
.sec--actions .btn { min-width: 200px; gap: 8px; }
.summary { position: sticky; top: 20px; }
.summary .card__title { margin: 0 0 14px; }
.how { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 18px; }
.how b { display: block; font-size: var(--fs-callout); font-weight: 600; }
.how p { margin: 2px 0 0; font-size: 13px; color: var(--color-text-secondary); }

@media (max-width: 900px) {
  .stepper { flex-wrap: wrap; }
  .gen { grid-template-columns: 1fr; }
  .summary { position: static; }
  .grid2, .fmt { grid-template-columns: 1fr; }
}
</style>
