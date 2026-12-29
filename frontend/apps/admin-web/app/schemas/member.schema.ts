/**
 * 會員表單驗證 Schema
 */

import { z } from 'zod'
import { VALIDATION } from '~/constants'
import type { ApiMember, MemberGender, MemberInput } from '~/composables/useMembers'

import { normalizeContactPhone, contactPhonePattern } from '@gym-nexus/shared/utils'

// UUID 驗證正則表達式 (Zod v4 compatible)
const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 會員狀態枚舉（與後端 members.ts 相同）
export const MemberStatusEnum = z.enum(['ACTIVE', 'EXPIRED', 'SUSPENDED', 'BANNED', 'INACTIVE'])

// 性別枚舉
export const GenderEnum = z.enum(['M', 'F', 'O'])

/**
 * 會員基本資料 Schema
 */
export const memberBaseSchema = z.object({
  full_name: z
    .string({ error: VALIDATION.REQUIRED })
    .trim().min(2, VALIDATION.NAME_MIN)
    .max(50, VALIDATION.NAME_MAX),

  id_number: z.string().max(20, VALIDATION.ID_NUMBER_MAX).regex(/^[A-Za-z0-9]*$/, VALIDATION.ID_NUMBER_INVALID),
  address: z.string().max(200, VALIDATION.MEMBER_ADDRESS_MAX),
  notes: z.string().max(2000, VALIDATION.MEMBER_NOTES_MAX),

  phone: z
    .string()
    .trim()
    .transform(normalizeContactPhone)
    .refine(phone => !phone || contactPhonePattern.test(phone), VALIDATION.PHONE_INVALID),

  email: z
    .string()
    .email(VALIDATION.EMAIL_INVALID)
    .nullable()
    .optional()
    .or(z.literal('')),

  gender: GenderEnum.nullable().optional(),

  birthday: z
    .string()
    .refine(
      (val) => {
        if (!val) return true
        const date = new Date(val)
        return date <= new Date()
      },
      { message: VALIDATION.DATE_NOT_FUTURE }
    )
    .nullable()
    .optional(),

  height: z
    .number()
    .min(50, VALIDATION.HEIGHT_MIN)
    .max(300, VALIDATION.HEIGHT_MAX)
    .nullable()
    .optional(),

  branch_id: z
    .string()
    .regex(uuidRegex, VALIDATION.BRANCH_INVALID)
    .nullable()
    .optional()
    .or(z.literal('')),

  emergency_contact: z
    .string()
    .max(50, VALIDATION.EMERGENCY_CONTACT_MAX)
    .nullable()
    .optional(),

  emergency_phone: z
    .string()
    .transform(normalizeContactPhone)
    .pipe(z.string().regex(contactPhonePattern, VALIDATION.PHONE_INVALID))
    .nullable()
    .optional()
    .or(z.literal('')),

  tags: z
    .array(z.string())
    .nullable()
    .optional(),

  sales_person_id: z
    .string()
    .regex(uuidRegex, VALIDATION.UUID_INVALID)
    .nullable()
    .optional(),
})

/**
 * 新增會員 Schema
 */
export const createMemberSchema = memberBaseSchema.extend({
  branch_id: z
    .string({ error: VALIDATION.BRANCH_REQUIRED })
    .regex(uuidRegex, VALIDATION.BRANCH_INVALID),
})

/**
 * 更新會員 Schema
 */
export const updateMemberSchema = memberBaseSchema.extend({
  member_status: MemberStatusEnum.optional(),
})

/**
 * 會員搜尋/篩選 Schema
 */
export const memberFilterSchema = z.object({
  search: z.string().optional(),
  branch_id: z.string().uuid().optional(),
  status: MemberStatusEnum.optional(),
  page: z.number().int().positive().default(1),
  limit: z.number().int().positive().max(100).default(20),
})

// 導出類型
export type MemberBase = z.infer<typeof memberBaseSchema>
export type CreateMemberInput = z.infer<typeof createMemberSchema>
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>
export type MemberFilter = z.infer<typeof memberFilterSchema>

// =============================================================================
// Form <-> API mapping. The form keeps short gender codes (M/F/O) and snake_case keys;
// the API takes and returns camelCase with MALE/FEMALE/OTHER.
// =============================================================================

type FormGender = z.infer<typeof GenderEnum>

const GENDER_TO_API: Record<FormGender, MemberGender> = { M: 'MALE', F: 'FEMALE', O: 'OTHER' }
const GENDER_FROM_API: Record<MemberGender, FormGender> = { MALE: 'M', FEMALE: 'F', OTHER: 'O' }

const orNull = (value: string | null | undefined) => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

// A masked ID is a hint only. A blank field can clear a previously visible ID.
const editableId = (value?: string | null) => value && !value.includes('*') ? value : ''

/**
 * Body for POST/PATCH /api/members. Empty optional fields are sent as null so an edit can
 * clear them (the backend accepts null for every optional field it stores).
 */
export const memberFormToInput = (form: UpdateMemberInput, loadedIdNumber = ''): MemberInput => ({
  fullName: form.full_name.trim(),
  ...(form.id_number !== editableId(loadedIdNumber) ? { idNumber: form.id_number || null } : {}),
  address: form.address || null,
  notes: form.notes || null,
  phone: form.phone.trim(),
  branchId: form.branch_id || '',
  email: orNull(form.email),
  gender: form.gender ? GENDER_TO_API[form.gender] : null,
  birthday: orNull(form.birthday),
  height: form.height || null,
  emergencyContact: orNull(form.emergency_contact),
  emergencyPhone: orNull(form.emergency_phone),
  tags: form.tags || [],
  ...(form.member_status ? { status: form.member_status } : {})
})

/** Edit-form values from a member as GET /api/members/:id returns it */
export const memberToForm = (member: ApiMember): UpdateMemberInput => ({
  full_name: member.fullName || '',
  id_number: editableId(member.idNumber),
  address: member.address ?? '',
  notes: member.notes ?? '',
  phone: member.phone || '',
  email: member.email || '',
  gender: member.gender ? GENDER_FROM_API[member.gender] ?? null : null,
  birthday: member.birthday || '',
  height: member.height ?? null,
  branch_id: member.branchId || null,
  emergency_contact: member.emergencyContact || '',
  emergency_phone: member.emergencyPhone || null,
  tags: member.tags || [],
  member_status: member.status || 'ACTIVE'
})
