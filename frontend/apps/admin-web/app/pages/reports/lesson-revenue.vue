<script setup lang="ts">
import { formatCurrency, taipeiDate } from '@gym-nexus/shared/utils'
import { MESSAGES } from '~/constants'
import type { LessonRevenueReport } from '~/composables/useReports'

definePageMeta({ middleware: 'auth' })

const { branches, fetchBranches } = useBranches()
const { getLessonRevenueReport, downloadReport } = useReports()
const money = (value: number) => formatCurrency(value, { maximumFractionDigits: 2 })

const today = taipeiDate.format(new Date())
const filters = reactive({ startDate: today.slice(0, 8) + '01', endDate: today, branchId: '', coachId: '' })
const page = ref(1)
const report = ref<LessonRevenueReport | null>(null)
const coaches = ref<LessonRevenueReport['byCoach']>([])
const loading = ref(true)
const exporting = ref(false)
const hasDates = computed(() => !!filters.startDate && !!filters.endDate)

let version = 0
async function load() {
  if (!hasDates.value) return
  const current = ++version
  loading.value = true
  const result = await getLessonRevenueReport({ ...filters, page: page.value })
  if (current !== version) return
  report.value = result
  // Filtering by one coach leaves only that coach in the report, so keep the wider list to choose from.
  if (result && !filters.coachId) coaches.value = result.byCoach.filter(coach => coach.id)
  loading.value = false
}
watch(() => filters.branchId, () => { filters.coachId = '' })
watch(filters, () => { if (page.value === 1) load(); else page.value = 1 })
watch(page, load)
onMounted(() => { fetchBranches(); load() })

async function exportReport() {
  exporting.value = true
  await downloadReport('lesson-revenue', { ...filters })
  exporting.value = false
}
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/reports" class="crumb">‹ 報表中心</NuxtLink>
        <h1 class="page-header__title">課程認列收入</h1>
        <p class="page-header__subtitle">依實際出席認列，與收款金額不同</p>
      </div>
      <div class="page-header__actions">
        <button type="button" class="btn btn-primary" :disabled="exporting || !hasDates || !report?.lessons" @click="exportReport">匯出 Excel</button>
      </div>
    </header>

    <div class="filters">
      <label>開始日期<input v-model="filters.startDate" class="input" type="date" required :max="filters.endDate"></label>
      <label>結束日期<input v-model="filters.endDate" class="input" type="date" required :min="filters.startDate"></label>
      <label>上課分店
        <select v-model="filters.branchId" class="select" name="branch">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
        </select>
      </label>
      <label>教練
        <select v-model="filters.coachId" class="select" name="coach">
          <option value="">全部教練</option>
          <option v-for="coach in coaches" :key="coach.id!" :value="coach.id">{{ coach.name }}</option>
        </select>
      </label>
    </div>

    <p v-if="loading && !report" role="status">{{ MESSAGES.ACTIONS.LOADING }}</p>
    <div v-else-if="!report" class="empty-state card">
      <p class="empty-state__title">無法載入報表資料</p>
      <button type="button" class="btn btn-secondary" @click="load">重新載入</button>
    </div>
    <div v-else-if="!report.lessons" class="empty-state card">
      <p class="empty-state__title">這段期間沒有認列的課程</p>
    </div>

    <div v-else class="bento" :aria-busy="loading">
      <section class="card--ink span-12 hero">
        <span class="eyebrow">認列合計</span>
        <span class="stat__value">{{ money(report.total) }}</span>
        <span class="caption">共 {{ report.lessons.toLocaleString('zh-TW') }} 堂</span>
      </section>

      <section v-for="group in [{ title: '依教練', rows: report.byCoach }, { title: '依上課分店', rows: report.byBranch }]" :key="group.title" class="card card-pad span-6">
        <h2 class="card__title">{{ group.title }}</h2>
        <ul class="sums">
          <li v-for="item in group.rows" :key="item.id ?? ''">
            <span>{{ item.name }}<small class="caption">{{ item.lessons }} 堂</small></span>
            <b>{{ money(item.amount) }}</b>
          </li>
        </ul>
      </section>

      <section class="table-card span-12">
        <div class="table-toolbar"><h2 class="card__title">逐堂明細</h2></div>
        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr><th>上課時間</th><th>會員</th><th>教練</th><th>上課分店</th><th>課別</th><th>合約編號</th><th class="col-num">單價</th><th class="col-num">認列金額</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in report.rows" :key="row.id">
                <td>{{ row.date }} {{ row.startTime }}</td>
                <td data-label="會員">{{ row.memberName }}<small class="caption">{{ row.memberCode }}</small></td>
                <td data-label="教練">{{ row.coachName }}</td>
                <td data-label="上課分店">{{ row.branchName }}</td>
                <td data-label="課別">{{ row.lessonType }}</td>
                <td data-label="合約編號">{{ row.contractNo }}</td>
                <td class="col-num" data-label="單價">{{ money(row.unitPrice) }}</td>
                <td class="col-num amount" data-label="認列金額">{{ money(row.amount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <nav v-if="report.totalPages > 1" class="table-footer" aria-label="逐堂明細分頁">
          <button type="button" class="btn btn-secondary btn-small" :disabled="page <= 1" @click="page--">{{ MESSAGES.ACTIONS.PREV_PAGE }}</button>
          <span>第 {{ page }} / {{ report.totalPages }} 頁</span>
          <button type="button" class="btn btn-secondary btn-small" :disabled="page >= report.totalPages" @click="page++">{{ MESSAGES.ACTIONS.NEXT_PAGE }}</button>
        </nav>
      </section>
    </div>
  </div>
</template>

<style scoped>
.crumb { font-size: var(--fs-footnote); color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-accent); }
.filters { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: var(--card-gap); }
.filters label { display: grid; gap: 4px; flex: 1 1 160px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.hero { display: grid; gap: 6px; }
.sums { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 12px; }
.sums li { display: flex; justify-content: space-between; gap: 12px; }
.sums b, .table td { font-variant-numeric: tabular-nums; }
small { margin-inline-start: 8px; }
.table-scroll { overflow-x: auto; }
.amount { font-weight: 600; }

/* Eight columns: on a tablet the amount, the point of the page, would sit off screen. */
@media (max-width: 1200px) {
  .table, .table tbody { display: block; }
  .table thead { display: none; }
  .table tr { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px 8px; padding: 16px 20px; border-top: 1px solid var(--color-divider); }
  .table td { height: auto; padding: 0; border: 0; white-space: normal; overflow-wrap: anywhere; text-align: start; }
  .table td:first-child { grid-column: 1 / -1; font-weight: 600; }
  .table td[data-label]::before { content: attr(data-label); display: block; font-size: var(--fs-caption); font-weight: 400; color: var(--color-text-secondary); }
}
</style>
