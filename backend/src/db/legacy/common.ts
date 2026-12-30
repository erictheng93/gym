import { z } from 'zod';
import { isIsoDate } from '../../utils/report-dates.js';
import type { ImportContext } from './types.js';

/** The only errors that leave the importer: driver and unexpected errors carry row values, these do not. */
export class LegacyImportError extends Error {}

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(255));

/** YYYY-MM-DD, also as Excel rewrites it (2025/4/1). */
export function sheetDate(text: string) {
  const [, year, month, day] = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text) ?? [];
  const date = year && `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`;
  return date && isIsoDate(date) ? date : undefined;
}

/** The two join tables have one row per (branch, person). */
export type BranchLink = { A: string; B: string };

/** Old branches as people write them in the sheets: by name, several separated by semicolons. */
export async function oldBranches(ctx: ImportContext) {
  const rows = await ctx.source.rows<{ id: string; name: string }>('Branch', ['id', 'name']);
  const names = new Map(rows.map(row => [row.id, row.name]));
  return {
    names: (ids: string[]) => ids.map(id => names.get(id) ?? id).join(';'),
    find: (text: string) => rows.find(row => row.name.trim() === text.trim())?.id,
    split: (text: string) => text.split(/[;；]/).map(part => part.trim()).filter(Boolean),
  };
}

type Lessons = { branch: string; total: number; recent: number; last: string };

/** Lessons given or taken per branch, only to suggest branches and dates. Not imported here. */
export async function lessonsBy(ctx: ImportContext, person: 'coachId' | 'customerId', recentFrom: string) {
  const { sql } = ctx.source;
  const since = new Date(recentFrom + 'T00:00:00+08:00').toISOString();
  const rows = await sql<(Lessons & { person: string })[]>`
    select n.${sql(person)} as person, coalesce(n."branchId", a."branchId") as branch, count(*)::int as total,
      count(*) filter (where n.date >= ${since}::timestamp)::int as recent, max(n.date) as last
    from "SessionNote" n left join "Appointment" a on a.id = n."appointmentId" group by 1, 2`;
  const byPerson = new Map<string, Lessons[]>();
  for (const { person: id, ...lessons } of rows) byPerson.set(id, [...byPerson.get(id) ?? [], lessons]);
  return byPerson;
}

/** The branch with the most lessons; undefined when there are none or two lead equally. */
export function busiest(lessons: Lessons[], count: 'total' | 'recent') {
  const [first, second] = lessons.filter(l => l.branch && l[count]).sort((a, b) => b[count] - a[count]);
  return first && first[count] !== second?.[count] ? first.branch : undefined;
}

export type ExistingPerson = { id: string; code: string; name: string; emails: (string | null)[]; phone: string | null };
/** `same` carries the existing id. `undecided` already has its reason. */
export type Identity = { state: 'new' | 'different' | 'undecided' } | { state: 'same'; id: string };

/** People whose email or phone the gym already has go into existing.csv; only a reviewer can say who they are. */
export function identify(ctx: ImportContext, table: string, people: { key: string; name: string; email: string | null; phone: string | null }[], existing: ExistingPerson[]) {
  const identities = new Map<string, Identity>();
  const by = (values: (person: ExistingPerson) => (string | null)[]) => {
    const index = new Map<string, ExistingPerson[]>();
    for (const person of existing) for (const value of new Set(values(person))) if (value) index.set(value, [...index.get(value) ?? [], person]);
    return index;
  };
  const byEmail = by(person => person.emails.map(email => email?.trim().toLowerCase() ?? null)), byPhone = by(person => [person.phone]);
  const found = people.map(person => {
    const email = byEmail.get(person.email ?? '') ?? [], phone = byPhone.get(person.phone ?? '') ?? [];
    return { ...person, matches: [...new Set([...email, ...phone])], on: [email.length && 'email', phone.length && 'phone'].filter(Boolean).join(';') };
  });
  const known = found.filter(person => person.matches.length);
  const confirmed = ctx.review.sheet('existing.csv', ['name', 'email', 'phone', 'matched_on', 'existing_codes', 'existing_names', 'confirmed_person'],
    known.map(({ key, name, email, phone, on, matches }) => ({ table, key, cells: { name, email: email ?? '', phone: phone ?? '', matched_on: on,
      existing_codes: matches.map(m => m.code).join(';'), existing_names: matches.map(m => m.name).join(';') } })));
  const chosen = new Map<string, string[]>();
  for (const { key } of found) identities.set(key, { state: 'new' });
  for (const { key, matches } of known) {
    const answer = confirmed(table, key, 'person').toUpperCase();
    const person = matches.find(match => match.code.toUpperCase() === answer);
    identities.set(key, person ? { state: 'same', id: person.id } : { state: answer === 'DIFFERENT' ? 'different' : 'undecided' });
    if (person) chosen.set(person.id, [...chosen.get(person.id) ?? [], `${table}:${key}`]);
    else if (answer !== 'DIFFERENT') ctx.refuse(`existing.csv ${table}:${key} confirmed_person：${answer ? '不是列出的編號或 DIFFERENT' : '未填寫'}`);
  }
  for (const keys of chosen.values()) if (keys.length > 1) ctx.refuse('existing.csv 多個來源指定為同一人：' + keys.join('、'));
  return identities;
}

/** One reason per value that several rows share. */
export function refuseDuplicates(ctx: ImportContext, table: string, rows: { key: string; value: string | null }[], what: string) {
  const groups = new Map<string, string[]>();
  for (const { key, value } of rows) if (value) groups.set(value, [...groups.get(value) ?? [], `${table}:${key}`]);
  const duplicated = new Set<string>();
  for (const keys of groups.values()) {
    if (keys.length < 2) continue;
    ctx.refuse(`${keys.join('、')} 的 ${what} 相同`);
    for (const key of keys) duplicated.add(key.slice(table.length + 1));
  }
  return duplicated;
}
