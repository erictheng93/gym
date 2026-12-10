export const actorLabels: Record<string, string> = {
  staff: '員工', member: '會員', coach: '教練', system: '系統', anonymous: '未登入', direct_db: '資料庫'
}
export const actionLabels: Record<string, string> = {
  create: '新增', update: '修改', delete: '刪除', login: '登入', login_failed: '登入失敗',
  logout: '登出', export: '匯出', password_change: '變更密碼', password_reset: '重設密碼', attendance_review: '堂數需人工核對'
}
export const resourceLabels: Record<string, string> = {
  members: '會員', leads: '名單', membership_plans: '會籍方案', classes: '課程', class_schedules: '課表',
  class_sessions: '課堂', coupons: '優惠券', campaigns: '活動', branches: '分店', shift_schedules: '班別',
  employee_shifts: '排班', revenue_targets: '營收目標', kpi_templates: '績效範本',
  branch_notification_config: '分店通知設定', contracts: '合約', contract_logs: '合約紀錄',
  payments: '付款', bookings: '預約', users: '帳號', employees: '員工', attendances: '出勤'
}
export const fieldLabels: Record<string, string> = {
  id: '編號', full_name: '姓名', phone: '電話', birthday: '生日', birth_date: '生日', email: '電子郵件',
  status: '狀態', name: '名稱', amount: '金額', payment_date: '付款日期', end_date: '結束日',
  branch_id: '分店編號', tenant_id: '租戶編號', max_capacity: '名額', notes: '備註'
}
