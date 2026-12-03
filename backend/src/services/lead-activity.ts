export interface LeadActivityDraft {
  type: 'STATUS_CHANGE' | 'ASSIGNMENT' | 'NOTE' | 'CALL' | 'EMAIL' | 'VISIT' | 'TRIAL' | 'FOLLOW_UP' | 'OTHER';
  content?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}

interface LeadSnapshot {
  status: string | null;
  assignedToId: string | null;
  notes: string | null;
}

// Timeline entries for a lead PATCH: pipeline status change, assignment change, note change.
export function diffLeadChanges(before: LeadSnapshot, after: LeadSnapshot, employeeNames: Map<string, string>): LeadActivityDraft[] {
  const out: LeadActivityDraft[] = [];
  if (before.status !== after.status) {
    out.push({ type: 'STATUS_CHANGE', oldValue: before.status, newValue: after.status });
  }
  if (before.assignedToId !== after.assignedToId) {
    const name = (id: string | null) => (id ? (employeeNames.get(id) ?? null) : null);
    out.push({ type: 'ASSIGNMENT', oldValue: name(before.assignedToId), newValue: name(after.assignedToId) });
  }
  if ((before.notes ?? '') !== (after.notes ?? '') && after.notes) {
    out.push({ type: 'NOTE', content: after.notes });
  }
  return out;
}
