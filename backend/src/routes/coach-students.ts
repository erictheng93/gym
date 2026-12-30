import { randomUUID } from 'node:crypto';
import { decryptHealthText } from '../services/class-record.js';
import { decryptField, encryptField } from '../services/personal-data.js';
import { reservedClassCountsQuery } from '../services/booking-reservations.js';
import { normalizeMemberPhone, normalizedPhoneColumn } from '../services/member-phone.js';
import { createNoteSchema, updateNoteSchema, type studentRoleSchema } from '../api-contracts/coach-students.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import type { z } from 'zod';
import {
  db,
  members,
  contracts,
  membershipPlans,
  memberGoals,
  bodyMeasurements,
  bookings,
  classSessions,
  coachMemberAssignments,
  coachNotes,
  classRecords,
  ptSessions,
} from '../db/index.js';
import { eq, and, desc, sql, inArray, like, lte, or } from 'drizzle-orm';
import { coachAuthMiddleware, requireCoach } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';

// =============================================================================
// COACH STUDENTS ROUTES
// =============================================================================
// Manage assigned students and their notes

const app = new Hono<{ Variables: CoachVariables }>();

// Apply auth middleware to all routes
app.use('*', coachAuthMiddleware, requireCoach);

const COACH_STUDENT_SELECT = {
  id: members.id,
  memberCode: members.memberCode,
  fullName: members.fullName,
  phone: members.phone,
  email: members.email,
  gender: members.gender,
  birthday: members.birthday,
  status: members.status,
  avatar: members.avatar,
  joinDate: members.joinDate,
  role: coachMemberAssignments.role,
  assignedAt: coachMemberAssignments.assignedAt,
};

const COACH_STUDENT_CONTRACT_SELECT = {
  memberId: contracts.memberId,
  planName: membershipPlans.name,
  endDate: contracts.endDate,
  remainingCounts: contracts.remainingCounts,
  contractStatus: contracts.status,
};

const COACH_STUDENT_DETAIL_SELECT = {
  id: members.id,
  memberCode: members.memberCode,
  fullName: members.fullName,
  phone: members.phone,
  email: members.email,
  gender: members.gender,
  birthday: members.birthday,
  status: members.status,
  avatar: members.avatar,
  joinDate: members.joinDate,
  emergencyContact: members.emergencyContact,
  emergencyPhone: members.emergencyPhone,
  height: members.height,
  role: coachMemberAssignments.role,
  assignedAt: coachMemberAssignments.assignedAt,
};

const ASSIGNMENT_EXISTS_SELECT = {
  id: coachMemberAssignments.id,
};

const COACH_NOTE_SELECT = {
  id: coachNotes.id,
  noteType: coachNotes.noteType,
  content: coachNotes.content,
  isPrivate: coachNotes.isPrivate,
  createdAt: coachNotes.createdAt,
  updatedAt: coachNotes.updatedAt,
};

function formatNote(note: Pick<typeof coachNotes.$inferSelect, keyof typeof COACH_NOTE_SELECT>) {
  return {
    id: note.id,
    note_type: note.noteType,
    content: decryptField('coach_notes.content:' + note.id, note.content),
    is_private: note.isPrivate,
    created_at: note.createdAt,
    updated_at: note.updatedAt,
  };
}

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const COACH_NOTE_CREATE_RETURNING = {
  id: coachNotes.id,
  noteType: coachNotes.noteType,
  isPrivate: coachNotes.isPrivate,
  createdAt: coachNotes.createdAt,
};

const COACH_NOTE_ID_RETURNING = {
  id: coachNotes.id,
};

const STUDENT_DETAIL_CONTRACT_SELECT = {
  id: contracts.id,
  contractNo: contracts.contractNo,
  status: contracts.status,
  startDate: contracts.startDate,
  endDate: contracts.endDate,
  remainingCounts: contracts.remainingCounts,
  reservedCounts: sql<number>`(${reservedClassCountsQuery(db, contracts.id)})`.mapWith(Number),
  planName: membershipPlans.name,
  planType: membershipPlans.planType,
  groupSize: membershipPlans.groupSize,
};

const STUDENT_DETAIL_GOAL_SELECT = {
  id: memberGoals.id,
  goalType: memberGoals.goalType,
  targetValue: memberGoals.targetValue,
  currentValue: memberGoals.currentValue,
  startDate: memberGoals.startDate,
  targetDate: memberGoals.targetDate,
  status: memberGoals.status,
};

const STUDENT_DETAIL_MEASUREMENT_SELECT = {
  id: bodyMeasurements.id,
  date: bodyMeasurements.date,
  weight: bodyMeasurements.weight,
  bodyFat: bodyMeasurements.bodyFat,
  muscleMass: bodyMeasurements.muscleMass,
  bmi: bodyMeasurements.bmi,
  source: bodyMeasurements.source,
};

const STUDENT_DETAIL_CLASS_HISTORY_SELECT = {
  id: bookings.id,
  scheduledAt: sql<string>`${classSessions.sessionDate}::text || 'T' || ${classSessions.startTime}::text`,
  status: bookings.bookingStatus,
  durationMinutes: sql<number>`EXTRACT(EPOCH FROM (${classSessions.endTime}::time - ${classSessions.startTime}::time)) / 60`,
};

const STUDENT_DETAIL_PT_HISTORY_SELECT = {
  id: ptSessions.id,
  scheduledAt: sql<string>`${ptSessions.sessionDate}::text || 'T' || ${ptSessions.startTime}::text`,
  status: ptSessions.status,
  durationMinutes: sql<number>`EXTRACT(EPOCH FROM (${ptSessions.endTime}::time - ${ptSessions.startTime}::time)) / 60`,
};

const STUDENT_DETAIL_CLASS_RECORD_SELECT = {
  id: classRecords.id,
  bookingId: classRecords.bookingId,
  ptSessionId: classRecords.ptSessionId,
  mainContent: classRecords.mainContent,
  coachNotes: classRecords.coachNotes,
  nextPlan: classRecords.nextPlan,
};

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// GET /api/coach/students - List Assigned Students
// -----------------------------------------------------------------------------

app.get('/', async (c) => {
  const coach = c.get('coach')!;
  const { role, search, status, limit = '20', offset = '0' } = c.req.query();

  const limitNum = Math.min(parseInt(limit), 100);
  const offsetNum = parseInt(offset);

  // Build conditions for assignments and members joined
  const conditions = [
    eq(coachMemberAssignments.coachId, coach.id),
    sql`${coachMemberAssignments.unassignedAt} IS NULL`,
  ];

  if (role) {
    conditions.push(eq(coachMemberAssignments.role, role as 'PRIMARY' | 'SECONDARY'));
  }

  if (search) {
    const phone = normalizeMemberPhone(search);
    conditions.push(
      or(
        like(members.fullName, `%${search}%`),
        like(members.memberCode, `%${search}%`),
        /^\+?\d+$/.test(phone) ? like(normalizedPhoneColumn, `%${phone}%`) : undefined
      )!
    );
  }

  if (status) {
    conditions.push(eq(members.status, status as typeof members.status._.data));
  }

  // Get members with assignment details in a single query + count in parallel
  const countQuery = (search || status)
    ? db
        .select(COUNT_SELECT)
        .from(coachMemberAssignments)
        .innerJoin(members, eq(coachMemberAssignments.memberId, members.id))
        .where(and(...conditions))
    : db
        .select(COUNT_SELECT)
        .from(coachMemberAssignments)
        .where(and(...conditions));

  const [membersData, [countResult]] = await Promise.all([
    db
      .select(COACH_STUDENT_SELECT)
      .from(coachMemberAssignments)
      .innerJoin(members, eq(coachMemberAssignments.memberId, members.id))
      .where(and(...conditions))
      .orderBy(members.fullName, members.id)
      .limit(limitNum)
      .offset(offsetNum),
    countQuery,
  ]);

  if (membersData.length === 0) {
    return c.json({
      success: true,
      data: [],
      meta: {
        total: Number(countResult?.count || 0),
        limit: limitNum,
        offset: offsetNum,
      },
    });
  }

  // Get active contracts for each member
  const memberIdsForContracts = membersData.map(m => m.id);
  const activeContracts = await db
    .select(COACH_STUDENT_CONTRACT_SELECT)
    .from(contracts)
    .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
    .where(
      and(
        inArray(contracts.memberId, memberIdsForContracts),
        eq(contracts.status, 'ACTIVE')
      )
    );

  // Group contracts by member using Map for O(1) lookup
  const contractsByMember = new Map<string, Array<{
    plan_name: string;
    end_date: string;
    remaining_counts: number | null;
    status: string;
  }>>();

  for (let i = 0; i < activeContracts.length; i++) {
    const ac = activeContracts[i];
    let memberContracts = contractsByMember.get(ac.memberId);
    if (!memberContracts) {
      memberContracts = [];
      contractsByMember.set(ac.memberId, memberContracts);
    }
    memberContracts.push({
      plan_name: ac.planName,
      end_date: ac.endDate,
      remaining_counts: ac.remainingCounts,
      status: ac.contractStatus,
    });
  }

  // Format response
  const formattedData = membersData.map(member => ({
    id: member.id,
    member_code: member.memberCode,
    full_name: member.fullName,
    phone: member.phone,
    email: member.email,
    gender: member.gender,
    birthday: member.birthday,
    status: member.status,
    avatar: member.avatar,
    join_date: member.joinDate,
    role: member.role || 'PRIMARY',
    assigned_at: member.assignedAt,
    active_contracts: contractsByMember.get(member.id) || [],
  }) satisfies z.input<typeof studentRoleSchema> & Record<string, unknown>);

  return c.json({
    success: true,
    data: formattedData,
    meta: {
      total: Number(countResult?.count || 0),
      limit: limitNum,
      offset: offsetNum,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/students/:id - Get Student Details
// -----------------------------------------------------------------------------

app.get('/:id', async (c) => {
  const coach = c.get('coach')!;
  const { id } = c.req.param();

  // Verify assignment and get member details in a single query
  const [member] = await db
    .select(COACH_STUDENT_DETAIL_SELECT)
    .from(coachMemberAssignments)
    .innerJoin(members, eq(coachMemberAssignments.memberId, members.id))
    .where(
      and(
        eq(coachMemberAssignments.coachId, coach.id),
        eq(coachMemberAssignments.memberId, id),
        sql`${coachMemberAssignments.unassignedAt} IS NULL`
      )
    )
    .limit(1);

  if (!member) {
    return c.json({
      success: false,
      error: '無權查看此學員',
      code: 'FORBIDDEN',
    }, 403);
  }

  // Concurrently fetch contracts, goals, measurements, class history, and notes
  const [
    contractsData,
    goalsData,
    measurementsData,
    groupHistory,
    ptHistory,
    notesData,
  ] = await Promise.all([
    // Get contracts
    db
      .select(STUDENT_DETAIL_CONTRACT_SELECT)
      .from(contracts)
      .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(eq(contracts.memberId, id))
      .orderBy(desc(contracts.startDate)),

    // Get goals
    db
      .select(STUDENT_DETAIL_GOAL_SELECT)
      .from(memberGoals)
      .where(eq(memberGoals.memberId, id))
      .orderBy(desc(memberGoals.createdAt))
      .limit(5),

    // Get measurements
    db
      .select(STUDENT_DETAIL_MEASUREMENT_SELECT)
      .from(bodyMeasurements)
      .where(eq(bodyMeasurements.memberId, id))
      .orderBy(desc(bodyMeasurements.date))
      .limit(10),

    // Get class history with this coach
    db
      .select(STUDENT_DETAIL_CLASS_HISTORY_SELECT)
      .from(bookings)
      .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
      .where(
        and(
          eq(bookings.memberId, id),
          eq(classSessions.instructorId, coach.id)
        )
      )
      .orderBy(desc(classSessions.sessionDate))
      .limit(20),

    // Recurring lessons can be booked far ahead and must not push past ones out of the list.
    db
      .select(STUDENT_DETAIL_PT_HISTORY_SELECT)
      .from(ptSessions)
      .where(
        and(
          eq(ptSessions.memberId, id),
          eq(ptSessions.coachId, coach.id),
          lte(ptSessions.sessionDate, localToday())
        )
      )
      .orderBy(desc(ptSessions.sessionDate), desc(ptSessions.startTime))
      .limit(20),

    // Get notes
    db
      .select(COACH_NOTE_SELECT)
      .from(coachNotes)
      .where(
        and(
          eq(coachNotes.coachId, coach.id),
          eq(coachNotes.memberId, id)
        )
      )
      .orderBy(desc(coachNotes.createdAt))
      .limit(20),
  ]);

  // Get class records for these bookings
  const classHistory = [...groupHistory.map(h => ({ ...h, type: 'GROUP' })), ...ptHistory.map(h => ({ ...h, type: 'PT' }))]
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)).slice(0, 20);
  const historyIds = classHistory.map(h => h.id);
  const recordsMap: Record<string, {
    mainContent: unknown;
    coachNotes: string | null;
    nextPlan: string | null;
  }> = {};

  if (historyIds.length > 0) {
    const records = await db
      .select(STUDENT_DETAIL_CLASS_RECORD_SELECT)
      .from(classRecords)
      .where(or(inArray(classRecords.bookingId, historyIds), inArray(classRecords.ptSessionId, historyIds)));

    for (const r of records) {
      recordsMap[(r.bookingId ?? r.ptSessionId)!] = decryptHealthText(r);
    }
  }

  return c.json({
    success: true,
    data: {
      id: member.id,
      member_code: member.memberCode,
      full_name: member.fullName,
      phone: member.phone,
      email: member.email,
      gender: member.gender,
      birthday: member.birthday,
      status: member.status,
      avatar: member.avatar,
      join_date: member.joinDate,
      emergency_contact: member.emergencyContact,
      emergency_phone: member.emergencyPhone,
      height: member.height,
      role: member.role,
      assigned_at: member.assignedAt,
      contracts: contractsData.map(c => ({
        id: c.id,
        contract_no: c.contractNo,
        status: c.status,
        start_date: c.startDate,
        end_date: c.endDate,
        remaining_counts: c.remainingCounts,
        reserved_counts: c.reservedCounts,
        plan_name: c.planName,
        plan_type: c.planType,
        group_size: c.groupSize,
      })),
      goals: goalsData.map(g => ({
        id: g.id,
        goal_type: g.goalType,
        target_value: g.targetValue,
        current_value: g.currentValue,
        start_date: g.startDate,
        target_date: g.targetDate,
        status: g.status,
      })),
      measurements: measurementsData.map(m => ({
        id: m.id,
        date: m.date,
        weight: m.weight,
        body_fat: m.bodyFat,
        muscle_mass: m.muscleMass,
        bmi: m.bmi,
        source: m.source,
      })),
      class_history: classHistory.map(h => ({
        id: h.id,
        type: h.type,
        scheduled_at: h.scheduledAt,
        status: h.status,
        duration_minutes: Number(h.durationMinutes),
        main_content: recordsMap[h.id]?.mainContent,
        coach_notes: recordsMap[h.id]?.coachNotes,
        next_plan: recordsMap[h.id]?.nextPlan,
      })),
      notes: notesData.map(formatNote),
    } satisfies z.input<typeof studentRoleSchema> & Record<string, unknown>,
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/students/:id/notes - Get Student Notes
// -----------------------------------------------------------------------------

app.get('/:id/notes', async (c) => {
  const coach = c.get('coach')!;
  const { id } = c.req.param();
  const { note_type, limit = '20', offset = '0' } = c.req.query();

  const limitNum = Math.min(parseInt(limit), 100);
  const offsetNum = parseInt(offset);

  // Verify assignment
  const [assignment] = await db
    .select(ASSIGNMENT_EXISTS_SELECT)
    .from(coachMemberAssignments)
    .where(
      and(
        eq(coachMemberAssignments.coachId, coach.id),
        eq(coachMemberAssignments.memberId, id),
        sql`${coachMemberAssignments.unassignedAt} IS NULL`
      )
    )
    .limit(1);

  if (!assignment) {
    return c.json({
      success: false,
      error: '無權查看此學員',
      code: 'FORBIDDEN',
    }, 403);
  }

  // Build conditions
  const conditions = [
    eq(coachNotes.coachId, coach.id),
    eq(coachNotes.memberId, id),
  ];

  if (note_type) {
    conditions.push(eq(coachNotes.noteType, note_type as 'PROGRESS' | 'INJURY' | 'PREFERENCE' | 'GOAL' | 'OTHER'));
  }

  // Concurrently get notes and total count
  const [notesData, [countResult]] = await Promise.all([
    db
      .select(COACH_NOTE_SELECT)
      .from(coachNotes)
      .where(and(...conditions))
      .orderBy(desc(coachNotes.createdAt))
      .limit(limitNum)
      .offset(offsetNum),
    db
      .select(COUNT_SELECT)
      .from(coachNotes)
      .where(and(...conditions)),
  ]);

  return c.json({
    success: true,
    data: notesData.map(formatNote),
    meta: {
      total: Number(countResult?.count || 0),
      limit: limitNum,
      offset: offsetNum,
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/coach/students/:id/notes - Create Student Note
// -----------------------------------------------------------------------------

app.post(
  '/:id/notes',
  zValidator('json', createNoteSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const { id } = c.req.param();
    const { note_type, content, is_private } = c.req.valid('json');

    // Verify assignment
    const [assignment] = await db
      .select(ASSIGNMENT_EXISTS_SELECT)
      .from(coachMemberAssignments)
      .where(
        and(
          eq(coachMemberAssignments.coachId, coach.id),
          eq(coachMemberAssignments.memberId, id),
          sql`${coachMemberAssignments.unassignedAt} IS NULL`
        )
      )
      .limit(1);

    if (!assignment) {
      return c.json({
        success: false,
        error: '無權為此學員建立筆記',
        code: 'FORBIDDEN',
      }, 403);
    }

    const noteId = randomUUID();
    const [note] = await db.transaction(async tx => tx
      .insert(coachNotes)
      .values({
        coachId: coach.id,
        memberId: id,
        noteType: note_type,
        id: noteId,
        content: encryptField('coach_notes.content:' + noteId, content),
        isPrivate: is_private,
        tenantId: coach.tenantId || null,
      })
      .returning(COACH_NOTE_CREATE_RETURNING));

    return c.json({
      success: true,
      message: '筆記已建立',
      data: {
        id: note.id,
        note_type: note.noteType,
        content,
        is_private: note.isPrivate,
        created_at: note.createdAt,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// PATCH /api/coach/students/:id/notes/:noteId - Update Student Note
// -----------------------------------------------------------------------------

app.patch(
  '/:id/notes/:noteId',
  zValidator('json', updateNoteSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const { id, noteId } = c.req.param();
    const updates = c.req.valid('json');

    const updatedNote = await db.transaction(async tx => {
      // PostgreSQL returns a canonical UUID even when the URL used uppercase letters.
      const [existing] = await tx.select(COACH_NOTE_ID_RETURNING).from(coachNotes).where(and(
        eq(coachNotes.id, noteId),
        eq(coachNotes.coachId, coach.id),
        eq(coachNotes.memberId, id)
      )).for('update');
      if (!existing) return;

      const [updated] = await tx.update(coachNotes).set({
        noteType: updates.note_type,
        content: updates.content === undefined ? undefined : encryptField('coach_notes.content:' + existing.id, updates.content),
        isPrivate: updates.is_private,
        updatedAt: new Date(),
      }).where(eq(coachNotes.id, existing.id)).returning(COACH_NOTE_SELECT);
      return formatNote(updated);
    });

    if (!updatedNote) {
      return c.json({
        success: false,
        error: '找不到筆記',
        code: 'NOT_FOUND',
      }, 404);
    }

    return c.json({
      success: true,
      message: '筆記已更新',
      data: updatedNote,
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/coach/students/:id/notes/:noteId - Delete Student Note
// -----------------------------------------------------------------------------

app.delete('/:id/notes/:noteId', async (c) => {
  const coach = c.get('coach')!;
  const { id, noteId } = c.req.param();

  // Atomic delete note scoped to coach and member
  const [deletedNote] = await db.transaction(async tx => tx
    .delete(coachNotes)
    .where(
      and(
        eq(coachNotes.id, noteId),
        eq(coachNotes.coachId, coach.id),
        eq(coachNotes.memberId, id)
      )
    )
    .returning(COACH_NOTE_ID_RETURNING));

  if (!deletedNote) {
    return c.json({
      success: false,
      error: '找不到筆記',
      code: 'NOT_FOUND',
    }, 404);
  }

  return c.json({
    success: true,
    message: '筆記已刪除',
  });
});

export default app;
