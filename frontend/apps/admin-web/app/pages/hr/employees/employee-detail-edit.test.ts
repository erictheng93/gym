import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import EmployeeEdit from './[employeeId]/edit.vue'
import EmployeeDetail from './[employeeId]/index.vue'
import { MESSAGES } from '~/constants'
import { todayTaipei } from '~/utils/resign-date'
import { PERMISSION_MODULES } from '~/constants/permissions'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const EMPLOYEE_ID = 'e0000000-0000-4000-8000-000000000001'
const JOB_TITLE_ID = 'a0000000-0000-4000-8000-000000000001'
const BRANCH_ID = 'b0000000-0000-4000-8000-000000000001'
const LOWER_TITLE_ID = 'a0000000-0000-4000-8000-000000000002'

const mockPush = vi.fn()
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: vi.fn() }))
vi.stubGlobal('useRoute', () => ({ params: { employeeId: EMPLOYEE_ID } }))
vi.stubGlobal('definePageMeta', vi.fn())

const mockUser = ref<{ role: string, employeeId: string | null }>({ role: 'admin', employeeId: 'other-employee' })
vi.stubGlobal('useAuth', () => ({ user: mockUser }))

const mod = PERMISSION_MODULES[0]!
const [act0, act1] = [mod.actions[0]!, mod.actions[1]!]

// Backend GET /api/employees/:id row: camelCase, `status`, decimal salary as a string
const employee = {
  id: EMPLOYEE_ID,
  userId: null,
  branchId: BRANCH_ID,
  jobTitleId: JOB_TITLE_ID,
  employeeCode: 'E00001',
  fullName: '張三',
  phone: '0912345678',
  email: 'zhang@example.com',
  status: 'ACTIVE',
  employmentType: 'PART_TIME',
  hireDate: '2026-01-05',
  resignDate: null,
  basicSalary: '45000.00',
  customPermissions: { [mod.key]: { [act0.key]: true } },
  createdAt: '2026-01-05T02:00:00.000Z',
  updatedAt: '2026-01-05T02:00:00.000Z',
  tenantId: 't0000000-0000-4000-8000-000000000001',
  jobTitle: { id: JOB_TITLE_ID, name: '教練', code: 'COACH' },
  branch: { id: BRANCH_ID, name: '信義店' }
}

const getEmployeeBranches = vi.fn()
const updateEmployeeBranches = vi.fn()
const fetchPendingLessons = vi.fn().mockResolvedValue([])
vi.stubGlobal('useClasses', () => ({ fetchPendingLessons }))
const other = { branchId: 'other', name: '乙店', canTeach: true }
const mockGetEmployee = vi.fn()
const mockUpdateEmployee = vi.fn()
const mockDeleteEmployee = vi.fn()
vi.stubGlobal('useEmployees', () => ({
  getEmployee: mockGetEmployee,
  getEmployeeBranches, updateEmployeeBranches,
  updateEmployee: mockUpdateEmployee,
  deleteEmployee: mockDeleteEmployee
}))
vi.stubGlobal('useBranches', () => ({
  branches: ref([{ id: BRANCH_ID, name: '信義店' }, { id: 'other', name: '乙店' }, { id: 'new', name: '丙店' }]),
  fetchBranches: vi.fn().mockResolvedValue(undefined)
}))
vi.stubGlobal('useJobTitles', () => ({
  jobTitles: ref([{ id: JOB_TITLE_ID, name: '教練' }, { id: LOWER_TITLE_ID, name: '櫃檯' }]),
  fetchJobTitles: vi.fn().mockResolvedValue(undefined),
  getJobTitle: vi.fn().mockResolvedValue({
    id: JOB_TITLE_ID,
    name: '教練',
    code: 'COACH',
    permissionsConfig: { [mod.key]: { [act0.key]: true, [act1.key]: true } }
  })
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)

async function mountPage(component: typeof EmployeeEdit | typeof EmployeeDetail) {
  const wrapper = mount(component, { global: { stubs: { NuxtLink: { template: '<a><slot /></a>' }, Teleport: true } } })
  await flushPromises()
  return wrapper
}

async function submit(w: VueWrapper) {
  await w.find('form').trigger('submit')
  await flushPromises()
}

describe('hr/employees/[employeeId]/edit.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUser.value = { role: 'admin', employeeId: 'other-employee' }
    mockGetEmployee.mockResolvedValue(employee)
    getEmployeeBranches.mockResolvedValue({ mainBranch: employee.branch, branches: [other] })
    updateEmployeeBranches.mockResolvedValue({ branches: [] })
    mockUpdateEmployee.mockResolvedValue(employee)
  })

  it('uses the displayed teaching flags when retaining the former main branch', async () => {
    const page = await mountPage(EmployeeEdit)
    await page.get('#emp-branch').setValue('other')
    await page.get(`input[value="${BRANCH_ID}"]`).setValue(true)
    await submit(page)
    expect(getEmployeeBranches).toHaveBeenCalledTimes(1)
    expect(updateEmployeeBranches).toHaveBeenCalledWith(EMPLOYEE_ID, [{ branchId: BRANCH_ID, canTeach: false }])
  })

  it('saves a teaching-only change and keeps the two checkboxes consistent', async () => {
    const page = await mountPage(EmployeeEdit)
    await page.get('[aria-label="乙店可授課"]').setValue(false)
    await page.get('[aria-label="丙店可授課"]').setValue(true)
    expect(page.get<HTMLInputElement>('input[value="new"]').element.checked).toBe(true)
    await page.get('input[value="new"]').setValue(false)
    expect(page.get<HTMLInputElement>('[aria-label="丙店可授課"]').element.checked).toBe(false)
    await submit(page)
    expect(updateEmployeeBranches).toHaveBeenCalledWith(EMPLOYEE_ID, [{ branchId: 'other', canTeach: false }])
  })

  it('shows the one-time salary warning after a failed PUT and stays to retry', async () => {
    mockUpdateEmployee.mockResolvedValueOnce({ ...employee, overpaidSalaries: [
      { period: '2026-10', status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: 12000 }
    ] })
    const pending = Promise.withResolvers<null>()
    updateEmployeeBranches.mockReturnValueOnce(pending.promise)
    const page = await mountPage(EmployeeEdit)
    await page.get('input[value="new"]').setValue(true)
    await submit(page)
    expect(updateEmployeeBranches).toHaveBeenCalled()
    expect(page.find('[role="dialog"]').exists()).toBe(false)
    pending.resolve(null)
    await flushPromises()
    await page.get('[role="dialog"] button').trigger('click')
    expect(mockPush).not.toHaveBeenCalled()
    expect(page.text()).toContain('基本資料已儲存，但其他分店未更新，請再試一次')
    await submit(page)
    expect(mockPush).toHaveBeenCalledWith(`/hr/employees/${EMPLOYEE_ID}`)
  })

  it('updates memberships only after PATCH, preserving canTeach', async () => {
    const page = await mountPage(EmployeeEdit)
    await page.get('input[value="new"]').setValue(true)
    await submit(page)
    expect(mockUpdateEmployee).toHaveBeenCalledBefore(updateEmployeeBranches)
    expect(updateEmployeeBranches).toHaveBeenCalledWith(EMPLOYEE_ID, [
      { branchId: 'other', canTeach: true }, { branchId: 'new', canTeach: false }
    ])
  })

  it('skips unchanged memberships', async () => {
    await submit(await mountPage(EmployeeEdit))
    expect(updateEmployeeBranches).not.toHaveBeenCalled()
  })

  it('removes the new main branch from the PUT', async () => {
    const page = await mountPage(EmployeeEdit)
    await page.get('#emp-branch').setValue('other')
    await submit(page)
    expect(updateEmployeeBranches).toHaveBeenCalledWith(EMPLOYEE_ID, [])
  })

  it.each(['failed read', 'manager'])('protects other branches on %s', async (scenario) => {
    if (scenario === 'manager') mockUser.value.role = 'manager'
    else getEmployeeBranches.mockResolvedValue(null)
    const page = await mountPage(EmployeeEdit)
    expect(page.find('input[value="other"]').exists()).toBe(false)
    await submit(page)
    expect(mockUpdateEmployee).toHaveBeenCalled()
    expect(updateEmployeeBranches).not.toHaveBeenCalled()
  })

  it('keeps edits on partial failure and skips PUT on PATCH failure', async () => {
    mockUpdateEmployee.mockResolvedValueOnce(null)
    updateEmployeeBranches.mockResolvedValue(null)
    const page = await mountPage(EmployeeEdit)
    await page.get('input[value="new"]').setValue(true)
    await submit(page)
    expect(updateEmployeeBranches).not.toHaveBeenCalled()
    await submit(page)
    expect(page.text()).toContain('基本資料已儲存，但其他分店未更新，請再試一次')
    expect(mockPush).not.toHaveBeenCalled()
  })

  it.each(['admin', 'manager', 'hr'])('limits branch detail for %s', async (role) => {
    mockUser.value.role = role
    const page = await mountPage(EmployeeDetail)
    expect(fetchPendingLessons).toHaveBeenCalledTimes(role === 'admin' ? 1 : 0)
    if (role === 'admin') expect(fetchPendingLessons).toHaveBeenCalledWith(EMPLOYEE_ID)
    expect(page.text()).toContain('主店')
    expect(getEmployeeBranches).toHaveBeenCalledTimes(role === 'hr' ? 0 : 1)
    expect(page.text().includes('其他分店乙店')).toBe(role !== 'hr')
    page.unmount()
  })

  it('waits for acknowledgement of the overpaid amounts before leaving', async () => {
    mockUpdateEmployee.mockResolvedValue({ ...employee, overpaidSalaries: [
      { period: '2026-10', status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: 12000 }
    ] })
    const wrapper = await mountPage(EmployeeEdit)
    await wrapper.get('input[value="new"]').setValue(true)
    await submit(wrapper)
    expect(updateEmployeeBranches).toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.text()).toContain('2026-10（已核准）')
    expect(dialog.text()).toContain('多付 NT$ 18,000')
    await dialog.get('button').trigger('click')
    expect(mockPush).toHaveBeenCalledWith(`/hr/employees/${EMPLOYEE_ID}`)
  })

  it('reads the camelCase employee (fullName, employeeCode, status, string salary) into the form', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    const inputs = wrapper.findAll('input.input').map(i => (i.element as HTMLInputElement).value)

    expect(inputs).toContain('張三')
    expect(inputs).toContain('E00001')
    expect(inputs).toContain('45,000')
  })

  it('PATCHes updateEmployeeSchema fields but omits unchanged salary / job title / permissions', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    await submit(wrapper)

    expect(mockUpdateEmployee).toHaveBeenCalledTimes(1)
    const [id, body] = mockUpdateEmployee.mock.calls[0]!
    expect(id).toBe(EMPLOYEE_ID)
    expect(body).toMatchObject({
      fullName: '張三',
      phone: '0912345678',
      email: 'zhang@example.com',
      status: 'ACTIVE',
      employmentType: 'PART_TIME',
      branchId: BRANCH_ID,
      hireDate: '2026-01-05'
    })
    expect(body).not.toHaveProperty('customPermissions')
    expect(body).not.toHaveProperty('basicSalary')
    expect(body).not.toHaveProperty('jobTitleId')
    expect(body).not.toHaveProperty('supervisorId')
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.EMPLOYEE_UPDATED)
    expect(mockPush).toHaveBeenCalledWith(`/hr/employees/${EMPLOYEE_ID}`)
  })

  it('setting resigned asks for the resignation date (default today), validates it and sends it', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    expect(wrapper.find('#emp-resign').exists()).toBe(false)
    await wrapper.findAll('.segmented')[0]!.findAll('button')[1]!.trigger('click')
    const input = wrapper.get('#emp-resign')
    expect((input.element as HTMLInputElement).value).toBe(todayTaipei())

    await input.setValue('')
    await submit(wrapper)
    expect(mockUpdateEmployee).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('請填寫離職日')

    await input.setValue('2099-01-01')
    await submit(wrapper)
    expect(mockUpdateEmployee).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('31 天')

    await input.setValue('2026-02-01')
    await submit(wrapper)
    expect(mockUpdateEmployee.mock.calls[0]![1]).toMatchObject({ status: 'RESIGNED', resignDate: '2026-02-01' })
  })

  it('does not send a resignation date for an active employee', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    await submit(wrapper)
    expect(mockUpdateEmployee.mock.calls[0]![1]).not.toHaveProperty('resignDate')
  })

  it('shows the resignation date on the detail page of a resigned employee', async () => {
    mockGetEmployee.mockResolvedValue({ ...employee, status: 'RESIGNED', resignDate: '2026-03-15' })
    const wrapper = await mountPage(EmployeeDetail)
    expect(wrapper.text()).toContain('2026年3月15日 離職')
  })

  it('sends salary and customPermissions when they changed', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    await wrapper.find('#emp-salary').setValue('50,000')
    await wrapper.find('.perm__pill:not(.is-on)').trigger('click')
    await submit(wrapper)

    const body = mockUpdateEmployee.mock.calls[0]![1]
    expect(body.basicSalary).toBe(50000)
    expect(body.customPermissions[mod.key][act0.key]).toBe(true)
    expect(body.customPermissions[mod.key][act1.key]).toBe(true)
    expect(body).not.toHaveProperty('jobTitleId')
  })

  it('lets managers edit the salary of another employee', async () => {
    mockUser.value = { role: 'manager', employeeId: 'other-employee' }
    const wrapper = await mountPage(EmployeeEdit)
    await wrapper.get('#emp-salary').setValue('42,000')
    await submit(wrapper)
    expect(mockUpdateEmployee.mock.calls[0]![1].basicSalary).toBe(42000)
  })

  it('a manager can edit contact details: permission controls are disabled and not sent', async () => {
    mockUser.value = { role: 'manager', employeeId: 'other-employee' }
    const wrapper = await mountPage(EmployeeEdit)
    expect(wrapper.find('[role="switch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('僅管理員可調整權限')
    await wrapper.find('#emp-phone').setValue('0999000111')
    await submit(wrapper)

    const body = mockUpdateEmployee.mock.calls[0]![1]
    expect(body.phone).toBe('0999000111')
    expect(body).not.toHaveProperty('customPermissions')
    expect(body).not.toHaveProperty('basicSalary')
    expect(body).not.toHaveProperty('jobTitleId')
  })

  it('a manager can reassign another employee\'s job title (decision 43)', async () => {
    mockUser.value = { role: 'manager', employeeId: 'other-employee' }
    const wrapper = await mountPage(EmployeeEdit)
    expect(wrapper.find('#emp-job').attributes('disabled')).toBeUndefined()
    await wrapper.get('#emp-job').setValue(LOWER_TITLE_ID)
    await submit(wrapper)
    const body = mockUpdateEmployee.mock.calls[0]![1]
    expect(body.jobTitleId).toBe(LOWER_TITLE_ID)
    expect(body).not.toHaveProperty('customPermissions')
  })

  it('a deputy manager cannot reassign job titles', async () => {
    mockUser.value = { role: 'vice_manager', employeeId: 'other-employee' }
    const wrapper = await mountPage(EmployeeEdit)
    expect(wrapper.find('#emp-job').attributes('disabled')).toBeDefined()
  })

  it.each(['admin', 'manager'])('editing yourself as %s locks salary, job title and permissions', async (role) => {
    mockUser.value = { role, employeeId: EMPLOYEE_ID }
    const wrapper = await mountPage(EmployeeEdit)
    expect(wrapper.find('#emp-salary').attributes('disabled')).toBeDefined()
    expect(wrapper.find('#emp-job').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[role="switch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('不可修改自己的薪資、職稱或權限')
    await submit(wrapper)

    const body = mockUpdateEmployee.mock.calls[0]![1]
    expect(body).not.toHaveProperty('customPermissions')
    expect(body).not.toHaveProperty('basicSalary')
    expect(body).not.toHaveProperty('jobTitleId')
  })

  it('turning custom permissions off sends customPermissions: null so the override is cleared', async () => {
    const wrapper = await mountPage(EmployeeEdit)
    await wrapper.find('[role="switch"]').trigger('click')
    await submit(wrapper)

    expect(mockUpdateEmployee.mock.calls[0]![1].customPermissions).toBeNull()
  })

  it('shows no success toast and does not redirect when the update fails', async () => {
    mockUpdateEmployee.mockResolvedValue(null)
    const wrapper = await mountPage(EmployeeEdit)
    await submit(wrapper)

    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('更新員工失敗')
  })
})

describe('hr/employees/[employeeId]/index.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUser.value = { role: 'admin', employeeId: 'other-employee' }
    mockGetEmployee.mockResolvedValue(employee)
    getEmployeeBranches.mockResolvedValue({ branches: [other] })
    updateEmployeeBranches.mockResolvedValue({ branches: [] })
  })

  it('offers no delete button to a manager', async () => {
    mockUser.value = { role: 'manager', employeeId: 'other-employee' }
    const wrapper = await mountPage(EmployeeDetail)
    expect(wrapper.text()).toContain('張三')
    expect(wrapper.find('.page-header__actions .btn-danger').exists()).toBe(false)
  })

  const confirmDelete = async (w: VueWrapper) => {
    await w.find('.page-header__actions .btn-danger').trigger('click')
    await w.find('[role="dialog"] .btn-solid-danger').trigger('click')
    await flushPromises()
  }

  it('does not toast success or redirect when the delete is refused (deleteEmployee resolves null)', async () => {
    mockDeleteEmployee.mockResolvedValue(null)
    const wrapper = await mountPage(EmployeeDetail)
    await confirmDelete(wrapper)

    expect(mockDeleteEmployee).toHaveBeenCalledWith(EMPLOYEE_ID)
    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('waits on archive and omits hidden amounts', async () => {
    mockDeleteEmployee.mockResolvedValue([{ period: '2026-11', status: 'PAID', baseSalary: null, expectedBaseSalary: null }])
    const wrapper = await mountPage(EmployeeDetail)
    await confirmDelete(wrapper)
    expect(mockPush).not.toHaveBeenCalled()
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.text()).toContain('2026-11（已發放）')
    expect(dialog.text()).not.toContain('NT$')
    await dialog.get('button').trigger('click')
    expect(mockPush).toHaveBeenCalledWith('/hr/employees')
  })

  it('toasts success and redirects after the backend archived the employee', async () => {
    mockDeleteEmployee.mockResolvedValue([])
    const wrapper = await mountPage(EmployeeDetail)
    await confirmDelete(wrapper)

    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.EMPLOYEE_DELETED)
    expect(mockPush).toHaveBeenCalledWith('/hr/employees')
  })
})
