export const roleOptions = [
  { value: 'admin', label: '總部管理員', description: '管理所有分店' },
  { value: 'manager', label: '店長', description: '管理所屬分店' },
  { value: 'vice_manager', label: '副店長', description: '依職稱授權協助管理分店' },
  { value: 'coach', label: '教練', description: '管理負責的學員與課程' },
  { value: 'staff', label: '行政／櫃檯', description: '處理會員、合約與收款' },
  { value: 'marketing', label: '行銷人員', description: '處理行銷業務' },
  { value: 'hr', label: '人資人員', description: '管理員工、薪資與考核' },
] as const

export type StaffRole = typeof roleOptions[number]['value']
export const roleLabels: Record<string, string> = {
  ...Object.fromEntries(roleOptions.map(role => [role.value, role.label])),
  super_admin: '平台管理員',
}
