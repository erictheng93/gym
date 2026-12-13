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
  branch_id: '分店編號', tenant_id: '租戶編號', max_capacity: '名額', notes: '備註',
  created_at: '建立時間', updated_at: '更新時間', created_by: '建立人員編號',
  token_version: '登入憑證版本', member_code: '會員代碼', normalized_phone: '標準化電話', gender: '性別', id_number: '身分證字號',
  address: '地址', emergency_contact: '緊急聯絡人', emergency_phone: '緊急聯絡電話',
  sales_person_id: '業務人員編號', join_date: '入會日期', tags: '標籤', avatar: '頭像', height: '身高',
  contract_no: '合約號碼', member_id: '會員編號', plan_id: '方案編號', sign_date: '簽約日期',
  start_date: '開始日期', original_end_date: '原訂結束日', remaining_counts: '剩餘堂數',
  total_amount: '合約總額', paid_amount: '已付金額', payment_status: '付款狀態',
  digital_signature: '電子簽名', contract_pdf: '合約 PDF', transferred_from_contract_id: '轉入來源合約編號',
  terms_accepted: '已同意條款', contract_id: '合約編號', payment_method: '付款方式',
  calculated_bonus: '課時獎金試算', calculated_commission: '佣金試算', commission_carry: '佣金待扣餘額',
  bonus: '獎金', commission: '銷售佣金', attendance_method: '點名方式',
  type: '類型', receipt_no: '收據號碼'
}
