'use client';
import type { BookTitleView, FeeHeadView, LibraryPolicyView, LoanView, Page } from '@erp/contracts';
import { api } from '@/lib/api';
import { rupees } from '@/lib/money';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { TablePanel } from '@/components/table';
import { Button, LoadError, Loading, PageTitle } from '@/components/ui';
import { list, useCan } from '@/lib/learning';
import { useForms, opts, paiseOf } from '@/components/ops';

type Forms = ReturnType<typeof useForms>;

function Desk({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const loans = useQuery({ queryKey: ['library-loans'], queryFn: list<LoanView>('/library/loans') });
  const titles = useQuery({ queryKey: ['library-titles'], queryFn: list<BookTitleView>('/library/titles') });
  const rules = useQuery({ queryKey: ['library-policies'], queryFn: list<LibraryPolicyView>('/library/policies') });
  const error = loans.error ?? titles.error ?? rules.error;
  if (error) return <LoadError error={error} retry={() => window.location.reload()} />;
  if (!loans.data || !titles.data || !rules.data) return <Loading />;
  return (
    <>
      <TablePanel
        title={t('booksOut')}
        action={
          <span className="flex flex-wrap gap-2">
            <Button onClick={() => f.show({
              title: t('lendBook'), path: '/library/loans', submit: t('lend'),
              fields: [{ name: 'copy', label: t('accessionNumber') }, { name: 'student', label: t('admissionNumber'), optional: true }, { name: 'staff', label: t('staffCode'), optional: true }, { name: 'override', label: t('overrideReason'), optional: true }],
              body: (v) => ({ accessionNo: v.copy, ...(v.student ? { admissionNo: v.student } : {}), ...(v.staff ? { employeeCode: v.staff } : {}), ...(v.override ? { overrideReason: v.override } : {}) }),
            })}>{t('lendBook')}</Button>
            <Button variant="secondary" onClick={() => f.show({
              title: t('takeBookBack'), path: '/library/returns',
              fields: [{ name: 'copy', label: t('accessionNumber') }, { name: 'condition', label: t('condition'), options: (['OK', 'DAMAGED', 'LOST'] as const).map((k) => ({ value: k, label: t(k) })) }],
              body: (v) => ({ accessionNo: v.copy, condition: v.condition }),
            })}>{t('takeBookBack')}</Button>
          </span>
        }
        head={[t('accessionNumber'), t('bookTitle'), t('borrower'), t('due'), t('actions')]}
        empty={t('noBooksOut')}
        rows={loans.data.items.map((l) => ({ key: l.id, cells: [l.accessionNo, l.title, l.borrower, l.overdue ? t('dueOverdue', { date: l.dueOn }) : l.dueOn,
          !l.overdue && <Button key="r" variant="secondary" onClick={() => f.act(`/library/loans/${l.id}/renew`)}>{t('renew')}</Button>,
        ] }))}
      />
      <TablePanel
        title={t('catalogue')}
        action={<Button variant="secondary" onClick={() => f.show({
          title: t('addTitle'), path: '/library/titles',
          fields: [{ name: 'title', label: t('bookTitle') }, { name: 'authors', label: t('authors') }, { name: 'category', label: t('category') }],
          body: (v) => ({ title: v.title, authors: v.authors, category: v.category }),
        })}>{t('addTitle')}</Button>}
        head={[t('bookTitle'), t('authors'), t('onShelf'), t('actions')]}
        empty={t('noTitles')}
        rows={titles.data.items.map((b) => ({ key: b.id, cells: [b.title, b.authors, t('availableOf', { available: b.available, copies: b.copies }),
          <Button key="c" variant="secondary" onClick={() => f.show({ title: t('addCopyOf', { title: b.title }), path: `/library/titles/${b.id}/copies`, fields: [{ name: 'no', label: t('accessionNumber') }], body: (v) => ({ accessionNo: v.no }) })}>{t('addCopy')}</Button>,
        ] }))}
      />
      <TablePanel
        title={t('lendingRules')}
        action={<Button variant="secondary" onClick={() => f.show({
          title: t('setRules'), path: '/library/policies', method: 'PUT',
          fields: [{ name: 'who', label: t('forWhom'), options: (['STUDENT', 'EMPLOYEE'] as const).map((k) => ({ value: k, label: t(k) })) }, { name: 'max', label: t('maxBooks'), type: 'number' }, { name: 'days', label: t('loanDays'), type: 'number' }, { name: 'renewals', label: t('maxRenewals'), type: 'number' }],
          body: (v) => ({ memberKind: v.who, maxLoans: Number(v.max), loanDays: Number(v.days), maxRenewals: Number(v.renewals) }),
        })}>{t('setRules')}</Button>}
        head={[t('forWhom'), t('maxBooks'), t('loanDays'), t('maxRenewals'), t('fine')]}
        empty={t('noRules')}
        rows={rules.data.items.map((p) => ({ key: p.memberKind, cells: [t(p.memberKind), p.maxLoans, p.loanDays, p.maxRenewals, p.finePerDay > 0 ? t('finePerDayValue', { amount: rupees(p.finePerDay) }) : t('noFine')] }))}
      />
    </>
  );
}

function Fines({ f }: { f: Forms }) {
  const t = useTranslations('ops');
  const heads = useQuery({ queryKey: ['fee-heads'], queryFn: () => api<Page<FeeHeadView>>('/fee-heads') });
  if (heads.error) return <LoadError error={heads.error} retry={() => void heads.refetch()} />;
  if (!heads.data) return <Loading />;
  return (
    <div>
      <Button variant="secondary" disabled={heads.data.items.length === 0} onClick={() => f.show({
        title: t('setFines'), path: '/library/fines', method: 'PUT',
        fields: [{ name: 'perDay', label: t('finePerDayRupees'), type: 'number' }, { name: 'cap', label: t('fineCapRupees'), type: 'number' }, { name: 'head', label: t('feeHead'), options: opts(heads.data!.items) }],
        body: (v) => ({ finePerDay: paiseOf(v.perDay!), fineCap: paiseOf(v.cap!), feeHeadId: v.head }),
      })}>{t('setFines')}</Button>
    </div>
  );
}

export default function LibraryPage() {
  const t = useTranslations('ops');
  const can = useCan();
  const f = useForms();
  return (
    <>
      <PageTitle help={t('libraryHelp')}>{t('library')}</PageTitle>
      <div className="flex flex-col gap-6">
        {can('library.manage') && <Desk f={f} />}
        {can('fees.manage') && <Fines f={f} />}
      </div>
      {f.ui}
    </>
  );
}
