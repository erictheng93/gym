import { isIsoDate } from '../../utils/report-dates.js';

// How the old system words things. Everything here works on a normalised copy; what is stored is always the original.
export const normalize = (text: string) => text.normalize('NFKC').trim();

/** People per lesson. undefined means someone has to say: an unknown category must never count as one-to-one. */
export function groupSizeOf(category: string, personal: Set<string>) {
  const name = normalize(category);
  if (!name.includes('一對')) return personal.has(name) ? 1 : undefined;
  const size = '一二三四'.indexOf(/一對(.)/.exec(name)?.[1] ?? '?') + 1;
  return size || undefined;
}

export const MEMBERSHIP_MONTHS = new Map([['1_MONTH', 1], ['3_MONTHS', 3], ['1_YEAR', 12]]);

const DATE = String.raw`(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日`;
const TERM = /專項服務\s*,\s*堂數與期限\s*:([^。]{0,200})/g;
const PERIOD = new RegExp(String.raw`自\s*${DATE}\s*起?\s*至\s*${DATE}`);

/** The sessions and period of the one sentence that sells them; the contract has other 自…至… sentences. `complete` only when nothing is blank or impossible. */
export function readTerm(text: string) {
  const sentences = [...normalize(text).matchAll(TERM)];
  const sentence = sentences.length === 1 ? sentences[0]![1]! : '';
  const count = /^\s*(\d{1,3})\s*堂/.exec(sentence)?.[1];
  const numbers = PERIOD.exec(sentence)?.slice(1) ?? [];
  const day = (parts: string[]) => {
    const date = parts.map(part => part.padStart(2, '0')).join('-');
    return isIsoDate(date) ? date : undefined;
  };
  const start = day(numbers.slice(0, 3)), end = day(numbers.slice(3));
  const sessions = count ? Number(count) : undefined;
  return { sessions, start, end, complete: Boolean(sessions && start && end && start <= end) };
}

/** The session count a title ends with. The rest of it is the member's name and must not go anywhere. */
export const titleSessions = (title: string) => /(\d{1,3})\s*堂$/.exec(normalize(title))?.[1] ?? '';
