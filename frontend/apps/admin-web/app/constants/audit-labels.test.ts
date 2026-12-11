import { expect, it } from 'vitest'
import { fieldLabels } from './audit-labels'

// Columns of members, contracts and payments in backend/src/db/schema.ts
const columns = {
  members: 'id member_code full_name phone normalized_phone email gender birthday id_number address emergency_contact emergency_phone branch_id sales_person_id status join_date tags notes avatar height created_at updated_at tenant_id token_version',
  contracts: 'id contract_no member_id plan_id branch_id sales_person_id status sign_date start_date original_end_date end_date remaining_counts total_amount paid_amount payment_status digital_signature contract_pdf transferred_from_contract_id terms_accepted notes created_by created_at updated_at tenant_id',
  payments: 'id contract_id member_id branch_id amount payment_method payment_date type status receipt_no notes created_by created_at tenant_id'
}
it.each(Object.entries(columns))('labels every %s field', (_table, keys) => {
  for (const k of keys.split(' ')) expect(fieldLabels[k]?.trim(), k).toBeTruthy()
})
