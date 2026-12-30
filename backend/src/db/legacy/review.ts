import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A leading quote stops Excel from running a cell as a formula; one more is added if the text already had some, so reading can undo it.
const FORMULA = /^'*[=+\-@\t\r]/;
const DEFUSED = /^'+[=+\-@\t\r]/;

export function formatCsv(rows: string[][]): string {
  const cell = (value: string) => {
    const text = FORMULA.test(value) ? "'" + value : value;
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  return '\uFEFF' + rows.map(row => row.map(cell).join(',') + '\r\n').join('');
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const next = /("(?:[^"]|"")*"|[^",\r\n][^,\r\n]*|)(,|\r\n?|\n|$)/y;
  const rows: string[][] = [];
  let row: string[] = [];
  while (next.lastIndex < text.length || row.length) {
    const match = next.exec(text);
    if (!match) throw new Error('Malformed CSV');
    const value = match[1]!.startsWith('"') ? match[1]!.slice(1, -1).replaceAll('""', '"') : match[1]!;
    row.push(DEFUSED.test(value) ? value.slice(1) : value);
    if (match[2] === ',') continue;
    if (row.some(Boolean)) rows.push(row);
    row = [];
  }
  return rows;
}

type Cells = Record<string, string>;
type Sheet = { columns: string[]; rows: Map<string, Cells>; before: Map<string, Cells>; readable: boolean };
export type SheetRow = { table: string; key: string; cells: Cells };
/** What a reviewer entered in `confirmed_<column>`, trimmed; '' when nothing. Suggestions cannot be read back. */
export type Confirmed = (table: string, key: string, column: string) => string;

const KEYS = ['source_table', 'source_key'];
const filled = (cells: Cells) => Object.entries(cells).some(([column, value]) => column.startsWith('confirmed_') && value.trim());

/** The CSV files people fill in between runs. They hold personal data: 0700 directory, 0600 files, outside version control. */
export class ReviewSheets {
  private files = new Map<string, Buffer>();
  private sheets = new Map<string, Sheet>();

  constructor(private dir: string, private refuse: (reason: string) => void, private note: (message: string) => void) {
    if (!existsSync(dir)) return;
    chmodSync(dir, 0o700);
    for (const name of readdirSync(dir).filter(name => name.endsWith('.csv'))) {
      chmodSync(join(dir, name), 0o600);
      this.files.set(name, readFileSync(join(dir, name)));
    }
  }

  /** Adds rows to a sheet. May be called again with the same columns to add rows of another table. */
  sheet(file: string, columns: string[], rows: SheetRow[]): Confirmed {
    let sheet = this.sheets.get(file);
    if (!sheet) this.sheets.set(file, sheet = this.load(file, columns));
    for (const { table, key, cells } of rows) {
      const id = table + ':' + key;
      const before = sheet.before.get(id) ?? {};
      const answers = Object.fromEntries(columns.filter(c => c.startsWith('confirmed_')).map(c => [c, before[c] ?? '']));
      sheet.rows.set(id, { ...before, ...Object.fromEntries(columns.map(c => [c, ''])), ...cells, ...answers, source_table: table, source_key: key });
    }
    const { before } = sheet;
    return (table, key, column) => (before.get(table + ':' + key)?.['confirmed_' + column] ?? '').trim();
  }

  private load(file: string, columns: string[]): Sheet {
    const sheet: Sheet = { columns: [...KEYS, ...columns], rows: new Map(), before: new Map(), readable: true };
    const content = this.files.get(file);
    if (!content) return sheet;
    const unreadable = (why: string) => {
      this.refuse(`${file} ${why}，未讀取也未覆寫`);
      return { ...sheet, before: new Map(), readable: false };
    };
    let rows: string[][];
    try { rows = parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(content)); }
    catch { return unreadable('不是有效的 UTF-8 CSV'); }
    const [header = [], ...body] = rows;
    if (KEYS.some(key => !header.includes(key))) return unreadable('缺少 source_table 或 source_key 欄');
    for (const row of body) {
      const cells = Object.fromEntries(header.map((column, i) => [column, row[i] ?? '']));
      const id = cells.source_table + ':' + cells.source_key;
      if (sheet.before.has(id)) return unreadable('有重複的來源鍵');
      sheet.before.set(id, cells);
    }
    // A column someone added, or one of ours they renamed by accident, is kept.
    sheet.columns.push(...header.filter(column => column && !sheet.columns.includes(column)));
    return sheet;
  }

  save() {
    for (const [file, { columns, rows, before, readable }] of this.sheets) {
      if (!readable) continue;
      const path = join(this.dir, file);
      const expected = this.files.get(file), current = existsSync(path) ? readFileSync(path) : undefined;
      if (current && !expected?.equals(current)) {
        this.refuse(`${file} 在執行期間被修改，請重新執行`);
        continue;
      }
      const orphans = [...before].filter(([id, cells]) => !rows.has(id) && filled(cells)).map(([, cells]) => cells);
      if (orphans.length) this.note(`${file} 有 ${orphans.length} 列已填寫，但來源沒有對應資料`);
      this.write(file, formatCsv([columns, ...[...rows.values(), ...orphans].map(cells => columns.map(column => cells[column] ?? ''))]));
    }
  }

  /** Replaces the file in one step: a crash leaves the old one. */
  write(file: string, content: string) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = join(this.dir, `.${file}.tmp`);
    writeFileSync(temporary, content, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, join(this.dir, file));
  }
}
