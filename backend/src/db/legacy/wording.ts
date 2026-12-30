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
