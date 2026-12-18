'use client';
import type { AttendanceDeviceView, AttendancePatternRow, DeviceEventView, FeeForecast } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { AiDrafts } from '@/components/ai-drafts';
import { ExamAnalytics } from '@/components/exam-analytics';
import { TablePanel } from '@/components/table';
import { Button, Dialog, Field, FormError, LoadError, Loading, PageTitle, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, list, useCan, useSend } from '@/lib/learning';
import { rupees } from '@/lib/money';
import { useQueryClient } from '@tanstack/react-query';

function Devices() {
  const t = useTranslations('insights');
  const c = useTranslations('common');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<{ id: string; secret: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const act = useSend();
  const devices = useQuery({ queryKey: ['attendance-devices'], queryFn: list<AttendanceDeviceView>('/attendance-devices') });
  const events = useQuery({ queryKey: ['device-events'], queryFn: list<DeviceEventView>('/device-events') });
  if (devices.error) return <LoadError error={devices.error} retry={() => void devices.refetch()} />;
  if (!devices.data || !events.data) return <Loading />;
  return (
    <>
      {issued && (
        <Panel>
          <h2 className="text-lg font-semibold">{t('secretTitle')}</h2>
          <p className="mt-2 text-sm">{t('secretBody')}</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-ink-soft">{t('deviceId')}</dt><dd className="break-all font-mono">{issued.id}</dd>
            <dt className="text-ink-soft">{t('secret')}</dt><dd className="break-all font-mono" data-testid="device-secret">{issued.secret}</dd>
          </dl>
          <Button variant="secondary" className="mt-4" onClick={() => setIssued(null)}>{t('secretSaved')}</Button>
        </Panel>
      )}
      <TablePanel
        title={t('devices')}
        action={<Button variant="secondary" onClick={() => { setError(null); setOpen(true); }}>{t('addDevice')}</Button>}
        head={[t('name'), t('kind'), t('status'), t('actions')]}
        empty={t('noDevices')}
        rows={devices.data.items.map((d) => ({ key: d.id, cells: [d.name, t(d.kind), d.disabled ? t('switchedOff') : t('on'),
          !d.disabled && <Button key="x" variant="secondary" onClick={() => act.mutate({ path: `/attendance-devices/${d.id}/disable` })}>{t('switchOff')}</Button>,
        ] }))}
      />
      {events.data.items.length > 0 && (
        <TablePanel
          title={t('taps')}
          head={[t('when'), t('device'), t('person'), t('card')]}
          empty=""
          rows={events.data.items.map((e) => ({ key: e.id, cells: [dateTime.format(new Date(e.occurredAt)), e.device, e.person ?? t('unknownCard'), e.cardNo] }))}
        />
      )}
      <Dialog title={t('addDevice')} open={open} onClose={() => setOpen(false)}>
        <form className="flex flex-col gap-4" onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          try {
            setIssued(await api<{ id: string; secret: string }>('/attendance-devices', { method: 'POST', body: { name: form.get('name'), kind: form.get('kind') } }));
            setOpen(false);
            await qc.invalidateQueries();
          } catch (err) {
            setError(err);
          }
        }}>
          <Field label={t('name')} name="name" required />
          <Select label={t('kind')} name="kind">
            {(['STAFF_ATTENDANCE', 'GATE'] as const).map((k) => <option key={k} value={k}>{t(k)}</option>)}
          </Select>
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>{c('cancel')}</Button>
            <Button type="submit">{c('save')}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export default function InsightsPage() {
  const t = useTranslations('insights');
  const can = useCan();
  const patterns = useQuery({ queryKey: ['attendance-patterns'], enabled: can('analytics.academic.read'), queryFn: list<AttendancePatternRow>('/insights/attendance-patterns') });
  const forecast = useQuery({ queryKey: ['fee-forecast'], enabled: can('invoices.read'), queryFn: () => api<FeeForecast>('/insights/fee-forecast') });
  const error = patterns.error ?? forecast.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <div className="flex flex-col gap-6">
        {patterns.data && (
          <TablePanel
            title={t('patterns')}
            head={[t('student'), t('class'), t('what')]}
            empty={t('noPatterns')}
            rows={patterns.data.items.map((p) => ({ key: p.studentId, cells: [p.student, `${p.class} ${p.section}`, <ul key="p">{p.patterns.map((x) => <li key={x}>{x}</li>)}</ul>] }))}
          />
        )}
        {forecast.data && (
          <Panel>
            <h2 className="text-lg font-semibold">{t('forecast')}</h2>
            <p className="mt-2 max-w-[70ch] text-sm">
              {forecast.data.monthlyEstimate === null ? t('forecastNotYet', { months: forecast.data.basedOnMonths }) : t('forecastValue', { amount: rupees(forecast.data.monthlyEstimate), months: forecast.data.basedOnMonths })}
            </p>
            <p className="mt-2 text-sm">{t('outstanding', { amount: rupees(forecast.data.outstanding) })}</p>
          </Panel>
        )}
        {(can('analytics.academic.read') && can('exams.read')) && <ExamAnalytics />}
        {can('ai.use') && <AiDrafts />}
        {can('attendance_devices.manage') && <Devices />}
      </div>
    </>
  );
}
