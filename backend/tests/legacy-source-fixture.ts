import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { connectionString } from '../src/db/index.js';
import { formatCsv, parseCsv } from '../src/db/legacy/review.js';
import { legacyTime } from '../src/db/legacy/source.js';

// The old system's columns, without its foreign keys. All rows in tests are fictional.
const TABLES = `
create table "Appointment" (id text primary key, title text not null default '', type text not null default '', "startTime" timestamp(3) not null, "endTime" timestamp(3) not null,
  notes text, status text not null default 'SCHEDULED', "coachId" text not null, "studentId" text not null, "branchId" text, "googleEventId" text,
  "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now(), "seriesId" text, "signatureData" text, "verificationType" text, "verifiedAt" timestamp(3));
create table "Branch" (id text primary key, name text not null unique, address text, "createdAt" timestamp(3) not null default now());
create table "Contract" (id text primary key, title text not null, "contentSnapshot" text not null, "signatureData" text not null, status text not null default 'SIGNED',
  "signedAt" timestamp(3) not null default now(), "customerId" text not null, "coachId" text, "packageId" text unique, "templateId" text,
  "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now());
create table "ContractTemplate" (id text primary key, name text not null, content text not null, "isDefault" boolean not null default false,
  "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now());
create table "CourseDictionary" (id text primary key, name text not null unique, type text not null default 'GROUP', "defaultPrice" double precision, "defaultCoachCut" double precision,
  "isActive" boolean not null default true, "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now());
create table "Customer" (id text primary key, name text not null, age integer not null default 0, gender text not null default '', "phoneNumber" text not null default '',
  "remainingSessions" integer not null default 0, "totalSessions" integer not null default 0, "totalPrice" double precision not null default 0, "chiefComplaint" text,
  "createdAt" timestamp(3) not null default now(), "coachId" text, "doctorId" text, "dateOfBirth" timestamp(3), "emergencyContact" text, "emergencyPhone" text,
  address text, "nationalId" text, email text unique, password text);
create table "Expense" (id text primary key, amount double precision not null, category text not null, description text, date timestamp(3) not null default now(),
  "createdAt" timestamp(3) not null default now(), type text not null default 'EXPENSE', method text not null default 'CASH', status text not null default 'NA', "branchId" text, "creatorId" text);
create table "GroupClass" (id text primary key, title text not null, "coachId" text not null, "branchId" text, "startTime" timestamp(3) not null, "endTime" timestamp(3) not null,
  status text not null default 'SCHEDULED', notes text, "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now(), "courseDictionaryId" text);
create table "GroupClassAttendee" (id text primary key, "groupClassId" text not null, "customerId" text not null, "packageId" text, status text not null default 'BOOKED',
  "realizedValue" double precision not null default 0, "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now());
create table "Membership" (id text primary key, type text not null, "startDate" timestamp(3) not null, "endDate" timestamp(3) not null, price double precision not null,
  "paymentMethod" text, notes text, status text not null default 'ACTIVE', "customerId" text, "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now(),
  "memberName" text not null, "memberPhone" text, "dateOfBirth" timestamp(3), "emergencyContact" text, "emergencyPhone" text, address text, "nationalId" text, "branchId" text, email text unique, password text);
create table "Package" (id text primary key, "totalPrice" double precision not null, "totalSessions" integer not null, "remainingSessions" integer not null,
  "singleSessionValue" double precision not null, "packageType" text not null, status text not null default 'Active', "purchaseDate" timestamp(3) not null default now(),
  "customerId" text not null, "courseDictionaryId" text, "isLegacy" boolean not null default false, "salesCoachId" text);
create table "Payment" (id text primary key, amount double precision not null, "dueDate" timestamp(3), "paidDate" timestamp(3), status text not null default 'PENDING', method text, notes text,
  "packageId" text not null, "customerId" text not null, "createdAt" timestamp(3) not null default now(), "updatedAt" timestamp(3) not null default now());
create table "Purchase" (id text primary key, "sessionCount" integer not null, "purchaseDate" timestamp(3) not null default now(), "customerId" text not null);
create table "SessionNote" (id text primary key, date timestamp(3) not null default now(), exercises text not null default '', "dailyConditions" text not null default '', "doctorComment" text,
  "isDoctorCommentRead" boolean not null default true, "customerId" text not null, "coachId" text not null, "packageId" text, "realizedValue" double precision,
  "revenueRecognized" double precision, "sessionType" text not null default 'Personal Training', "branchId" text, "appointmentId" text unique);
create table "User" (id text primary key, name text, email text unique, password text, role text not null default 'COACH', "createdAt" timestamp(3) not null default now(),
  "googleAccessToken" text, "googleId" text unique, "googleRefreshToken" text, "googleTokenExpiry" timestamp(3), "avatarUrl" text, bio text, certifications text,
  "isActive" boolean not null default true, "phoneNumber" text, specialties text, title text);
create table "_BranchToCustomer" ("A" text not null, "B" text not null, unique ("A", "B"));
create table "_BranchToUser" ("A" text not null, "B" text not null, unique ("A", "B"));`;

/** An empty old database: a separate schema of the test database, reached through search_path. */
export async function createLegacySource() {
  const schema = 'legacy_' + randomUUID().slice(0, 8);
  const url = new URL(connectionString);
  url.searchParams.set('search_path', schema);
  const sql = postgres(url.href, { max: 1, types: { legacyTime }, onnotice: () => {} });
  await sql.unsafe(`create schema ${schema}; ${TABLES}`);
  return {
    url: url.href, schema, sql,
    async insert(table: string, ...rows: Record<string, unknown>[]) {
      for (const row of rows) await sql`insert into ${sql(table)} ${sql(row)}`;
    },
    async clear() {
      const tables = await sql`select tablename from pg_tables where schemaname = ${schema}`;
      await sql.unsafe(`truncate ${tables.map(t => `"${t.tablename}"`).join(', ')}`);
    },
    async drop() {
      await sql.unsafe(`drop schema ${schema} cascade`);
      await sql.end();
    },
  };
}
export type LegacySourceFixture = Awaited<ReturnType<typeof createLegacySource>>;

const readSheet = (dir: string, file: string) => {
  const [header, ...rows] = parseCsv(readFileSync(join(dir, file), 'utf8'));
  return rows.map(row => Object.fromEntries(header!.map((column, i) => [column, row[i]!])));
};
/** The rows of a review sheet by `table:key`. */
export const sheetRows = (dir: string, file: string): Record<string, Record<string, string>> =>
  Object.fromEntries(readSheet(dir, file).map(row => [row.source_table + ':' + row.source_key, row]));

/** Fills in a review sheet as a person would: `{ 'User:u1': { confirmed_role: 'coach' } }`. */
export function fillSheet(dir: string, file: string, answers: Record<string, Record<string, string>>) {
  const rows = readSheet(dir, file);
  for (const [id, cells] of Object.entries(answers)) {
    const row = rows.find(r => r.source_table + ':' + r.source_key === id);
    if (!row) throw new Error(`${file} has no row ${id}`);
    for (const column of Object.keys(cells)) if (!(column in row)) throw new Error(`${file} has no column ${column}`);
    Object.assign(row, cells);
  }
  const header = Object.keys(rows[0]!);
  writeFileSync(join(dir, file), formatCsv([header, ...rows.map(row => header.map(column => row[column]!))]));
}
