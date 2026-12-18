'use client';
import type { ClassView, ModerationRow, Page, RankRow, RoomView, SeatView } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Dialog, Field, FormError, Loading, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { list, useSend } from '@/lib/learning';

const fullName = (r: { firstName: string; lastName: string | null }) => [r.firstName, r.lastName].filter(Boolean).join(' ');

/** Every mark of an exam, so the moderator can change one with a note saying why. */
export function ModerationDialog({ examId, name, onClose }: { examId: string; name: string; onClose: () => void }) {
  const t = useTranslations('examExtras');
  const c = useTranslations('common');
  const [editing, setEditing] = useState<ModerationRow | null>(null);
  const marks = useQuery({ queryKey: ['moderation', examId], queryFn: list<ModerationRow>(`/exams/${examId}/marks`) });
  const act = useSend(() => setEditing(null));
  return (
    <Dialog title={t('moderateTitle', { name })} open onClose={onClose}>
      {editing ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const status = String(f.get('status'));
            const value = String(f.get('marks') ?? '');
            act.mutate({ path: `/marks/${editing.id}/moderate`, body: { status, ...(status === 'PRESENT' && value !== '' ? { marks: Number(value) } : {}), note: String(f.get('note')) } });
          }}
        >
          <p className="text-sm">{fullName(editing)}, {editing.subject} {editing.section}</p>
          <Select label={t('status')} name="status" defaultValue={editing.status}>
            {(['PRESENT', 'ABSENT', 'EXEMPT', 'MALPRACTICE'] as const).map((x) => <option key={x} value={x}>{t(x)}</option>)}
          </Select>
          <Field label={t('marksOutOf', { max: editing.maxMarks })} name="marks" type="number" min={0} max={editing.maxMarks} step="0.5" defaultValue={editing.marks ?? ''} />
          <Field label={t('note')} name="note" required minLength={3} />
          <FormError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>{c('cancel')}</Button>
            <Button type="submit" disabled={act.isPending}>{c('save')}</Button>
          </div>
        </form>
      ) : !marks.data ? (
        <Loading />
      ) : (
        <>
          {marks.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noMarks')}</p> : (
            <table className="w-full text-left text-sm">
              <thead><tr><th scope="col" className="py-1">{t('student')}</th><th scope="col">{t('paper')}</th><th scope="col">{t('result')}</th><th scope="col"><span className="sr-only">{t('change')}</span></th></tr></thead>
              <tbody className="divide-y divide-line">
                {marks.data.items.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2">{fullName(r)} <span className="text-ink-soft">{r.section}</span></td>
                    <td>{r.subject}</td>
                    <td>{r.status === 'PRESENT' ? `${r.marks ?? ''}/${r.maxMarks}` : t(r.status)}{r.note && <span className="block text-xs text-ink-soft">{r.note}</span>}</td>
                    <td><Button variant="secondary" onClick={() => { act.reset(); setEditing(r); }}>{t('changeFor', { name: fullName(r) })}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={onClose}>{t('close')}</Button></div>
        </>
      )}
    </Dialog>
  );
}

function ClassPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useTranslations('examExtras');
  const classes = useQuery({ queryKey: ['classes'], queryFn: list<ClassView>('/classes') });
  const items = classes.data?.items ?? [];
  return (
    <Select label={t('class')} value={value || items[0]?.id || ''} onChange={(e) => onChange(e.target.value)}>
      {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </Select>
  );
}

/** A class ranked on the papers it sat; students on the same percentage share a rank. */
export function RanksDialog({ examId, name, onClose }: { examId: string; name: string; onClose: () => void }) {
  const t = useTranslations('examExtras');
  const [classId, setClassId] = useState('');
  const classes = useQuery({ queryKey: ['classes'], queryFn: list<ClassView>('/classes') });
  const chosen = classId || classes.data?.items[0]?.id || '';
  const ranks = useQuery({ queryKey: ['ranks', examId, chosen], enabled: chosen !== '', queryFn: list<RankRow>(`/exams/${examId}/ranks?classId=${chosen}`), retry: false });
  return (
    <Dialog title={t('ranksTitle', { name })} open onClose={onClose}>
      <ClassPick value={chosen} onChange={setClassId} />
      <div className="mt-4">
        {ranks.error ? <p role="alert" className="text-sm text-alarm">{ranks.error.message}</p> : !ranks.data ? <Loading /> : ranks.data.items.length === 0 ? <p className="text-sm text-ink-soft">{t('noRanks')}</p> : (
          <table className="w-full text-left text-sm">
            <thead><tr><th scope="col" className="py-1">{t('rank')}</th><th scope="col">{t('student')}</th><th scope="col">{t('total')}</th><th scope="col">{t('percent')}</th></tr></thead>
            <tbody className="divide-y divide-line">
              {ranks.data.items.map((r) => (
                <tr key={r.enrollmentId}><td className="py-2">{r.rank}</td><td>{fullName(r)} <span className="text-ink-soft">{r.section}</span></td><td>{r.total}/{r.maxTotal}</td><td>{r.percent}%</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={onClose}>{t('close')}</Button></div>
    </Dialog>
  );
}

/** Pick the rooms, seat the students, and print admit cards. */
export function SeatingDialog({ examId, name, canPrint, onClose }: { examId: string; name: string; canPrint: boolean; onClose: () => void }) {
  const t = useTranslations('examExtras');
  const [picked, setPicked] = useState<string[]>([]);
  const [classId, setClassId] = useState('');
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: list<RoomView>('/rooms') });
  const classes = useQuery({ queryKey: ['classes'], queryFn: list<ClassView>('/classes') });
  const seats = useQuery({ queryKey: ['seating', examId], queryFn: () => api<Page<SeatView>>(`/exams/${examId}/seating`) });
  const act = useSend();
  const chosen = classId || classes.data?.items[0]?.id || '';
  const capacity = (rooms.data?.items ?? []).filter((r) => picked.includes(r.id)).reduce((n, r) => n + r.capacity, 0);
  return (
    <Dialog title={t('seatingTitle', { name })} open onClose={onClose}>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-semibold">{t('rooms')}</legend>
        {(rooms.data?.items ?? []).map((r) => (
          <label key={r.id} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />
            {r.code}, {r.name} <span className="text-ink-soft">{t('seats', { n: r.capacity })}</span>
          </label>
        ))}
      </fieldset>
      <p className="mt-2 text-sm text-ink-soft">{t('capacity', { n: capacity })}</p>
      <FormError error={act.error} />
      <div className="mt-3"><Button disabled={picked.length === 0 || act.isPending} onClick={() => act.mutate({ path: `/exams/${examId}/seating`, body: { roomIds: picked } })}>{t('plan')}</Button></div>
      {seats.data && seats.data.items.length > 0 && (
        <table className="mt-4 w-full text-left text-sm">
          <thead><tr><th scope="col" className="py-1">{t('room')}</th><th scope="col">{t('seat')}</th><th scope="col">{t('student')}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {seats.data.items.map((r) => <tr key={r.enrollmentId}><td className="py-1">{r.room}</td><td>{r.seatNo}</td><td>{fullName(r)} <span className="text-ink-soft">{r.class} {r.section}</span></td></tr>)}
          </tbody>
        </table>
      )}
      {canPrint && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <ClassPick value={chosen} onChange={setClassId} />
          <a className="min-h-11 py-2 text-sm text-board underline" href={`/api/v1/exams/${examId}/admit-cards?classId=${chosen}`} download>{t('admitCards')}</a>
        </div>
      )}
      <div className="mt-4 flex justify-end"><Button variant="secondary" onClick={onClose}>{t('close')}</Button></div>
    </Dialog>
  );
}
