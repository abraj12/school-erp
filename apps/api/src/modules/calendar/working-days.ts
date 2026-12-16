import type { Db, Tx } from '../../common/db.js';
import type { ClassStage } from '../../generated/prisma/client.js';

const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
export const istDate = (at: Date) => ist.format(at);
export const istStart = (date: string) => new Date(`${date}T00:00:00+05:30`);
export const istEnd = (date: string) => new Date(`${date}T23:59:59.999+05:30`);

export const day = (d: Date) => d.toISOString().slice(0, 10);
const nextDay = (date: string) => day(new Date(Date.parse(date) + 86_400_000));

export function stagesOf(audience: unknown): ClassStage[] | null {
  const stages = (audience as { stages?: ClassStage[] } | null)?.stages;
  return stages?.length ? stages : null;
}

/**
 * The one working-day calculation (M072). Returns the school days between `from` and `to`, inclusive,
 * for a class of the given stage. A published holiday beats a compensatory working day, which beats
 * the weekly off. Dates outside the academic year are never working days.
 */
export async function workingDates(
  db: Db | Tx,
  q: { academicYearId: string; stage: ClassStage; from: string; to: string },
): Promise<string[]> {
  const year = await db.academicYear.findUniqueOrThrow({
    where: { id: q.academicYearId },
    include: { sessionConfig: true },
  });
  const from = q.from > day(year.startsOn) ? q.from : day(year.startsOn);
  const to = q.to < day(year.endsOn) ? q.to : day(year.endsOn);
  if (from > to) return [];

  const events = await db.calendarEvent.findMany({
    where: {
      academicYearId: q.academicYearId,
      status: 'PUBLISHED',
      kind: { in: ['HOLIDAY', 'WORKING_DAY'] },
      startsAt: { lte: istEnd(to) },
      endsAt: { gte: istStart(from) },
    },
  });
  const relevant = events
    .filter((e) => stagesOf(e.audience)?.includes(q.stage) ?? true)
    .map((e) => ({ kind: e.kind, from: istDate(e.startsAt), to: istDate(e.endsAt) }));
  const weeklyOff = new Set(year.sessionConfig?.weeklyOff ?? [0]);

  const out: string[] = [];
  for (let d = from; d <= to; d = nextDay(d)) {
    const kinds = new Set(relevant.filter((e) => e.from <= d && d <= e.to).map((e) => e.kind));
    if (kinds.has('HOLIDAY')) continue;
    if (kinds.has('WORKING_DAY') || !weeklyOff.has(new Date(d).getUTCDay())) out.push(d);
  }
  return out;
}
