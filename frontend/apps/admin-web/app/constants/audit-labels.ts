import { LABELS, STATUS } from '~/constants'

export const actorLabels: Record<string, string> = {
  staff: '員工', member: '會員', coach: '教練', system: '系統', anonymous: '未登入', direct_db: '資料庫'
}
export const actionLabels: Record<string, string> = {
  create: '新增', read: '查閱', update: '修改', delete: '刪除', login: '登入', login_failed: '登入失敗',
  logout: '登出', export: '匯出', password_change: '變更密碼', password_reset: '重設密碼', attendance_review: '堂數需人工核對', import: '匯入'
}
export const resourceLabels: Record<string, string> = {
  members: '會員', leads: '名單', lead_activities: '跟進紀錄', membership_plans: '會籍方案', classes: '課程', class_schedules: '課表',
  class_sessions: '課堂', class_records: '上課紀錄', class_reviews: '課程評價', coupons: '優惠券', coupon_usages: '優惠券使用', campaigns: '活動',
  branches: '分店', shift_schedules: '班別', employee_shifts: '排班', revenue_targets: '營收目標', kpi_templates: '績效範本',
  legacy_contract_documents: '歷史合約',
  legacy_records: '舊系統資料',
  branch_notification_config: '分店通知設定', contracts: '合約', contract_templates: '合約範本', contract_logs: '合約紀錄', payments: '付款', ledger_entries: '收支', contract_receivables: '分期應收', lesson_revenue: '課程認列收入', bookings: '預約',
  check_ins: '入場', pt_sessions: '教練課', pt_session_signatures: '教練課簽名', users: '帳號', employees: '員工', job_titles: '職位', attendances: '出勤',
  employee_branches: '員工其他分店', member_branches: '會員其他分店',
  leave_requests: '請假', leave_balances: '假別餘額', leave_approval_logs: '請假簽核', makeup_requests: '補打卡', makeup_approval_logs: '補打卡簽核',
  salary_records: '薪資單', promotion_records: '升遷', performance_reviews: '績效考核', issue_reports: '問題回報', issue_status_logs: '問題處理歷程',
  member_credentials: '會員登入資料', member_social_accounts: '會員社群帳號', member_goals: '會員目標', member_weekly_targets: '每週目標',
  workout_logs: '運動紀錄', body_measurements: '體態量測', coach_availability: '教練可授課時段', coach_time_off: '教練休假',
  coach_member_assignments: '教練指派', coach_notes: '教練筆記', lesson_plans: '教案', teaching_materials: '公用教材', files: '檔案',
  tenants: '場館', subscriptions: '系統訂閱', invoices: '系統帳單'
}
export const fieldLabels: Record<string, string> = {
  id: '編號', full_name: '姓名', phone: '電話', birthday: '生日', birth_date: '生日', email: '電子郵件',
  status: '狀態', name: '名稱', amount: '金額', payment_date: '付款日期', end_date: '結束日',
  branch_id: '分店編號', tenant_id: '租戶編號', max_capacity: '名額', notes: '備註',
  other_branch_id: '其他分店編號', can_teach: '可授課', teaching_branch_id: '授課分店編號',
  created_at: '建立時間', updated_at: '更新時間', created_by: '建立人員編號',
  token_version: '登入憑證版本', member_code: '會員代碼', normalized_phone: '標準化電話', gender: '性別', id_number: '身分證字號',
  address: '地址', emergency_contact: '緊急聯絡人', emergency_phone: '緊急聯絡電話',
  sales_person_id: '業務人員編號', join_date: '入會日期', tags: '標籤', avatar: '頭像', height: '身高',
  template_id: '合約範本編號', version: '版本', body: '條款內容',
  coach_employee_id: '簽約教練編號', signed_at: '簽署時間', signature: '簽名筆跡', link_reason: '連結或解除理由',
  guardian_name: '法定代理人姓名', guardian_phone: '法定代理人電話', guardian_signature: '法定代理人簽名',
  contract_no: '合約號碼', member_id: '會員編號', plan_id: '方案編號', sign_date: '簽約日期', review_delivered_on: '交付審閱日',
  start_date: '開始日期', original_end_date: '原訂結束日', sold_counts: '售出堂數', remaining_counts: '剩餘堂數',
  total_amount: '合約總額', paid_amount: '已付金額', payment_status: '付款狀態',
  digital_signature: '電子簽名', contract_pdf: '合約 PDF', transferred_from_contract_id: '轉入來源合約編號',
  terms_accepted: '已同意條款', contract_id: '合約編號', payment_method: '付款方式',
  calculated_bonus: '課時獎金試算', calculated_commission: '佣金試算', commission_carry: '佣金待扣餘額',
  source: '來源', source_detail: '來源說明', assigned_to_id: '負責人編號', lead_status: '名單狀態', interests: '興趣', expected_budget: '預算',
  converted_member_id: '轉入會員編號', converted_at: '轉換時間', campaign_id: '活動編號', lead_id: '名單編號', activity_type: '跟進方式',
  old_value: '原值', new_value: '新值', content: '內容',
  code: '代碼', description: '說明', is_active: '啟用', settings: '設定', tax_id: '統一編號', sort: '排序', price: '價格',
  group_size: '上課人數', group_id: '小班課編號',
  duration_months: '月數', class_counts: '堂數', days_per_count: '每堂可退費天數', includes_group_classes: '包含團課', allow_pause: '可暫停', max_pause_days: '暫停天數上限', allow_transfer: '可轉讓',
  category: '分類', difficulty_level: '難度', image_url: '圖片', duration_minutes: '時長（分鐘）', instructor_id: '教練編號',
  requires_count: '需扣堂', count_deduction: '扣堂數', non_cancellable: '報名後不可取消', class_id: '課程編號', day_of_week: '星期', start_time: '開始時間', end_time: '結束時間',
  room: '教室', is_recurring: '每週重複', valid_from: '生效日', valid_until: '截止日',
  campaign_type: '活動類型', target_audience: '目標對象', budget: '預算', actual_cost: '實際花費', terms: '條款', created_by_id: '建立人員編號',
  discount_type: '折扣類型', discount_value: '折扣值', min_purchase: '最低消費', max_discount: '折扣上限', usage_limit: '使用次數上限',
  notification_preferences: '通知偏好', usage_limit_per_member: '每人使用上限', applicable_plans: '適用方案', coupon_id: '優惠券編號', discount_amount: '折扣金額', used_at: '使用時間',
  break_start: '休息開始', break_end: '休息結束', grace_period_minutes: '遲到寬限（分鐘）', early_leave_minutes: '早退寬限（分鐘）',
  overtime_start_after: '加班起算（分鐘）', applicable_days: '適用星期', is_default: '預設', employee_id: '員工編號', shift_schedule_id: '班別編號',
  effective_date: '生效日期', month: '月份', target_amount: '目標金額', job_title_id: '職位編號', review_type: '考核類型', kpis: '績效指標',
  sms_enabled: '啟用簡訊', mitake_username: '三竹帳號', mitake_api_url: '三竹 API 網址', sms_cost_per_message: '每則簡訊費用',
  mitake_password: '三竹密碼',
  session_id: '課堂編號', booking_id: '預約編號', pt_session_id: '教練課編號', booking_status: '預約狀態', waitlist_position: '候補順位', booked_at: '預約時間', booked_by: '預約人員編號',
  cancelled_at: '取消時間', cancel_reason: '取消原因', cancelled_reason: '取消原因', cancelled_by: '取消人員編號', cancelled_by_type: '取消人身分',
  attended_at: '出席時間', attendance_corrected_at: '點名更正時間', count_deducted: '已扣堂', deducted_counts: '扣除堂數', recognized_amount: '認列金額', attendance_correction_reason: '點名更正原因',
  override_reason: '例外原因', override_by: '例外核准人編號', schedule_id: '課表編號', session_date: '上課日期', session_status: '課堂狀態',
  current_count: '預約人數', waitlist_count: '候補人數', coach_id: '教練編號', off_date: '休假日期',
  date_created: '建立時間', date_updated: '更新時間', check_in_time: '入場時間', check_in_type: '入場類型', check_in_method: '入場方式',
  processed_by_id: '處理人員編號', location_ip: 'IP 位址', location_gps: 'GPS 位置', location_device: '裝置',
  log_type: '紀錄類型', days_affected: '影響天數', reason: '原因', created_by_employee: '建立員工編號', original_member_id: '原會員編號', target_member_id: '受讓會員編號',
  commission_employee_id: '佣金歸屬員工編號', commission_period: '佣金月份', commission_clawback: '佣金追回明細',
  check_in: '上班時間', check_out: '下班時間', work_hours: '工時', checkout_ip: '下班 IP 位址', checkout_gps: '下班 GPS 位置', date: '日期',
  leave_request_id: '請假編號', leave_type: '假別', leave_status: '請假狀態', year: '年度', total_days: '總天數', used_days: '已用天數',
  pending_days: '審核中天數', carried_over_days: '遞延天數', balance_allocations: '餘額分配', days_requested: '請假天數', is_half_day: '半天假', half_day_type: '半天時段',
  approver_id: '簽核人編號', submitted_at: '送出時間', approved_at: '核准時間', approval_notes: '簽核備註', action: '簽核動作', action_by: '簽核人編號',
  previous_status: '原狀態', new_status: '新狀態', makeup_request_id: '補打卡編號', makeup_type: '補打卡類型', target_date: '目標日期',
  requested_check_in: '申請上班時間', requested_check_out: '申請下班時間', request_status: '申請狀態',
  user_id: '帳號編號', employee_code: '員工代碼', employment_type: '聘僱類型', hire_date: '到職日', resign_date: '離職日', basic_salary: '底薪',
  custom_permissions: '自訂權限', permissions_config: '權限設定', level: '職級', role: '角色', email_verified: '電子郵件已驗證', last_login_at: '最近登入時間',
  password_hash: '密碼', failed_attempts: '登入失敗次數', locked_until: '鎖定至', password_reset_token_hash: '重設密碼憑證',
  password_reset_expires_at: '重設密碼期限', last_password_change_at: '最近變更密碼時間', provider: '登入平台', provider_user_id: '平台帳號編號',
  display_name: '顯示名稱', avatar_url: '頭像網址',
  period: '月份', base_salary: '底薪', overtime_hours: '加班時數', overtime_pay: '加班費', commission_percent: '佣金比例',
  commission_start_date: '佣金起算日', manual_fields: '手動調整欄位', deductions: '扣款', net_salary: '實發薪資', hourly_rate: '時薪', work_days: '出勤天數',
  personal_leave_deduction: '事假扣款', leave_days: '請假天數', approved_by: '核准人編號', approved_by_user_id: '核准帳號編號', paid_at: '付款時間',
  paid_by: '發放人編號', paid_by_user_id: '發放帳號編號', from_job_title_id: '原職位編號', to_job_title_id: '新職位編號', from_branch_id: '原分店編號',
  to_branch_id: '新分店編號', new_base_salary: '新底薪', applied_at: '套用時間', creator_user_id: '建立帳號編號', creator_employee_id: '建立員工編號',
  reviewer_id: '考核人編號', review_period: '考核期間', kpi_data: '績效資料', scores: '評分', overall_score: '總分',
  improvement_plan: '改善計畫', reviewer_comments: '考核評語', reviewed_at: '考核時間',
  title: '標題', attachments: '附件', assigned_to: '負責人編號', resolution: '處理結果', resolved_at: '解決時間', issue_id: '問題編號',
  from_status: '原狀態', to_status: '新狀態', note: '說明', changed_by: '變更人員編號',
  assigned_at: '指派時間', unassigned_at: '解除指派時間', note_type: '筆記類型', is_private: '僅自己可見',
  objectives: '課程目標', warmup_exercises: '暖身動作', main_exercises: '主要動作', cooldown_exercises: '緩和動作', is_template: '範本', template_category: '範本分類',
  difficulty: '難度', class_date: '上課日期', warmup_content: '暖身內容', main_content: '主要內容', cooldown_content: '緩和內容', member_condition: '會員狀況',
  coach_notes: '教練備註', next_plan: '下次計畫', rating: '評分', comment: '評論', is_anonymous: '匿名', is_public: '公開',
  staff_response: '店家回覆', staff_response_at: '回覆時間',
  file_id: '檔案編號', video_url: '影片', thumbnail_url: '縮圖', muscle_groups: '肌群', equipment: '器材', instructions: '動作說明', tips: '技巧提示', common_mistakes: '常見錯誤',
  uploaded_by: '上傳人編號', filename: '檔名', original_filename: '原始檔名', mime_type: '檔案格式', size: '檔案大小', storage_key: '儲存位置', local_content: '檔案內容',
  folder: '資料夾', width: '寬度', metadata: '附加資料',
  weight: '體重', body_fat: '體脂率', muscle_mass: '肌肉量', bmi: 'BMI', raw_data: '原始資料', goal_type: '目標類型', target_value: '目標值', current_value: '目前值',
  target_days: '目標天數', target_minutes: '目標分鐘', duration: '時長', calories: '熱量', exercises: '運動項目',
  subscription_id: '訂閱編號', invoice_number: '帳單號碼', amount_subtotal: '小計', amount_tax: '稅額', amount_total: '總計', currency: '幣別', due_date: '到期日',
  period_start: '期間開始', period_end: '期間結束', payment_transaction_id: '交易編號', line_items: '明細', plan_type: '方案類型', billing_cycle: '計費週期',
  current_period_start: '本期開始', current_period_end: '本期結束', monthly_price: '月費', yearly_price: '年費',
  slug: '網址代稱', tenant_status: '場館狀態',
  trial_ends_at: '試用到期', next_billing_date: '下次計費日',
  bonus: '獎金', commission: '銷售佣金', attendance_method: '點名方式',
  type: '類型', receipt_no: '收據號碼',
  direction: '收支方向', entry_date: '收支日期', void_reason: '作廢原因',
  written_off_amount: '沖銷金額', written_off_reason: '沖銷原因', written_off_at: '沖銷時間', written_off_by: '沖銷人員編號'
}

const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium' })
const statusLabels: Record<string, Record<string, string>> = { members: STATUS.MEMBER, contracts: STATUS.CONTRACT, payments: STATUS.PAYMENT_RECORD, ledger_entries: STATUS.LEDGER }
const valueLabels: Record<string, Record<string, string>> = {
  plan_type: LABELS.CONTRACT_TYPE, gender: LABELS.GENDER, payment_method: LABELS.PAYMENT_METHOD, payment_status: STATUS.PAYMENT
}
/** Readable form of one recorded value; anything without a label is shown as stored. */
export function auditValue(resourceType: string, field: string, value: unknown): string {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') return JSON.stringify(value)
  const text = String(value)
  if (field === 'link_reason') return text
  if (/^v\d+\.[\w-]{39,}$/.test(text)) return '已加密'
  if (/^\d{4}-\d\d-\d\dT\d\d:/.test(text)) return time.format(new Date(text))
  const labels: Record<string, string> | undefined = field === 'status' ? statusLabels[resourceType]
    : field === 'type' && resourceType === 'payments' ? LABELS.PAYMENT_TYPE
      : resourceType === 'ledger_entries' && field === 'direction' ? LABELS.LEDGER_DIRECTION
        : resourceType === 'ledger_entries' && field === 'category' ? LABELS.LEDGER_CATEGORY : valueLabels[field]
  return labels?.[text] ?? text
}
