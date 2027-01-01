/**
 * Coach App Types
 */

export interface Coach {
  id: string
  employee_code: string
  full_name: string
  group_classes_enabled?: boolean
  password_min_length?: number
  phone?: string
  email?: string
  branch_id: string
  branch_name?: string
  job_title: string | {
    id: string
    name: string
    code: string
  }
  hire_date?: string
  stats?: {
    student_count: number
    today_class_count: number
  }
}

export interface TokenState {
  accessToken: string | null
  refreshToken: string | null
}

export interface Student {
  id: string
  member_code: string
  full_name: string
  phone?: string
  email?: string
  status: string
  avatar?: string
  gender?: string
  birthday?: string
  join_date?: string
  role: 'PRIMARY' | 'SECONDARY'
  assigned_at: string
  branch_name: string
  completed_classes?: number
  active_contracts?: number | { plan_name: string; end_date: string; remaining_counts: number | null; status: string }[]
  current_goal?: string
}

export const STUDENT_NOTE_TYPES = {
  PROGRESS: { label: '進度', color: 'blue' },
  GOAL: { label: '目標', color: 'green' },
  INJURY: { label: '傷病', color: 'red' },
  PREFERENCE: { label: '偏好', color: 'purple' },
  OTHER: { label: '一般', color: 'gray' },
} as const

export interface StudentNote {
  id: string
  note_type: keyof typeof STUDENT_NOTE_TYPES
  content: string
  is_private: boolean
  created_at: string
  updated_at?: string
}

export interface CoachSession {
  id: string
  class_name: string
  branch_name?: string
  scheduled_at: string
  end_time?: string
  duration_minutes: number
  status: string
  room?: string
  bookings: {
    member_name: string
    member_code: string
    booking_status: string
    attendance_method?: 'QR' | 'MANUAL' | null
  }[]
}

export interface LessonPlan {
  id: string
  title: string
  objectives?: string[]
  warmup_exercises?: Exercise[]
  main_exercises?: Exercise[]
  cooldown_exercises?: Exercise[]
  notes?: string | null
  is_template: boolean
  template_category?: string | null
  difficulty?: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | null
  duration_minutes: number
  coach_id: string
  coach_name?: string
  session_id?: string
  session_time?: string
  member_name?: string
  created_at: string
  updated_at?: string
}

export interface Exercise {
  name: string
  sets?: number
  reps?: number | string
  weight?: number | string
  rest_seconds?: number | string
  notes?: string
}

export interface TeachingMaterial {
  id: string
  type: 'VIDEO' | 'DOCUMENT' | 'EXERCISE'
  category: string
  name: string
  description?: string
  file_id?: string
  video_url?: string
  thumbnail_url?: string
  muscle_groups?: string[]
  equipment?: string[]
  difficulty?: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED'
  instructions?: string[]
  tips?: string[]
  common_mistakes?: string[]
  is_public?: boolean
  template_content?: Record<string, unknown>
  related_materials?: Array<{
    id: string
    name: string
    thumbnail_url?: string
  }>
  created_by?: string
  created_by_name?: string
  created_at: string
  updated_at?: string
}
