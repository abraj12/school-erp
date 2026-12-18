import type { Db } from '../../../common/db.js';
import { PERMISSIONS, type PermissionKey } from '../domain/permissions.js';

interface SystemRole {
  key: string;
  name: string;
  mfa?: boolean;
  grants?: PermissionKey[];
  /** Held only for the sections the person is currently assigned to teach. */
  assigned?: PermissionKey[];
}

const ALL_KEYS = Object.keys(PERMISSIONS) as PermissionKey[];
/** Handling money is the Accountant's job; an administrator does not get it by default (doc 04). */
const NOT_FOR_ADMIN: ReadonlySet<PermissionKey> = new Set([
  'fees.manage', 'scholarships.propose', 'scholarships.revoke', 'invoices.manage', 'payments.collect',
  'cash_closings.verify', 'refunds.manage', 'ledger.read', 'ledger.manage', 'expenses.manage',
  // Marks belong to teachers and the examination office, and results to the Principal.
  'marks.enter', 'marks.moderate', 'report_cards.remarks', 'report_cards.publish', 'certificates.revoke',
  // Salaries are between HR, the Accountant and the Principal.
  'payroll.read', 'payroll.prepare', 'payroll.verify', 'payroll.post',
  'purchases.manage', 'vendors.manage', 'vendors.bank.confirm',
  // Medical records belong to the nurse, and confidential complaints to the Principal.
  'health.manage', 'health.summary.read', 'complaints.confidential', 'hostel_admissions.approve', 'conversations.review',
]);
const staff: PermissionKey[] = ['requisitions.create', 'maintenance.request', 'expenses.submit', 'timetables.read', 'exams.read', 'school_documents.read', 'school.read', 'files.upload', 'academic_years.read', 'sections.read', 'departments.read', 'subjects.read', 'rooms.read', 'facility_bookings.request'];

export const SYSTEM_ROLES: SystemRole[] = [
  { key: 'SCHOOL_ADMIN', name: 'School Administrator', mfa: true, grants: ALL_KEYS.filter((k) => !NOT_FOR_ADMIN.has(k) && k !== 'students.exit.override' && k !== 'applications.approve' && k !== 'applications.seats.override' && k !== 'attendance.mark' && k !== 'attendance.correct') },
  { key: 'PRINCIPAL', name: 'Principal', mfa: true, grants: [...staff, 'student_documents.read', 'users.read', 'roles.read', 'roles.assign', 'audit.read', 'academic_years.manage', 'students.read', 'guardians.read', 'students.status.change', 'students.exit.override', 'report_cards.read', 'report_cards.publish', 'homework.read', 'analytics.academic.read', 'academic_years.rollover', 'payroll.read', 'purchases.read', 'vendors.bank.confirm', 'ai.use', 'conversations.review', 'achievements.approve', 'reports.schedule', 'hostel_admissions.approve', 'gate_passes.request', 'gate_passes.approve', 'incidents.manage', 'emergency.broadcast', 'complaints.handle', 'complaints.confidential', 'events.manage', 'certificates.read', 'certificates.revoke', 'fees.read', 'scholarships.read', 'scholarships.revoke', 'invoices.read', 'payments.read', 'cash_closings.verify', 'ledger.read', 'announcements.manage', 'notification_deliveries.read', 'session_config.manage', 'holidays.manage', 'enquiries.read', 'applications.read', 'applications.approve', 'applications.seats.override', 'admission_cycles.manage', 'employees.read', 'teaching_assignments.read', 'attendance.read', 'student_leave.read', 'settings.read', 'system.health.read'] },
  { key: 'VICE_PRINCIPAL', name: 'Vice Principal', mfa: true, grants: [...staff, 'student_documents.read', 'users.read', 'sections.manage', 'subjects.manage', 'timetables.manage', 'substitutions.manage', 'duties.manage', 'maintenance.manage', 'conversations.review', 'achievements.approve', 'questions.approve', 'reports.schedule', 'hostels.manage', 'hostels.operate', 'gate_passes.request', 'gate_passes.approve', 'incidents.manage', 'emergency.broadcast', 'complaints.handle', 'exams.manage', 'marks.moderate', 'report_cards.read', 'report_cards.manage', 'homework.read', 'analytics.academic.read', 'promotion.manage', 'events.manage', 'certificates.read', 'certificates.prepare', 'school_documents.manage', 'fees.read', 'scholarships.read', 'rooms.manage', 'facility_bookings.decide', 'announcements.manage', 'notification_deliveries.read', 'session_config.manage', 'holidays.manage', 'enquiries.read', 'applications.read', 'applications.approve', 'employees.read', 'teaching_assignments.read', 'teaching_assignments.manage', 'attendance.read', 'attendance.mark', 'attendance.correct', 'student_leave.read', 'student_leave.manage', 'students.read', 'guardians.read', 'enrollments.create', 'enrollments.section_change'] },
  { key: 'ACCOUNTANT', name: 'Accountant', mfa: true, grants: [...staff, 'students.read', 'guardians.read', 'fees.read', 'fees.manage', 'scholarships.read', 'scholarships.propose', 'invoices.read', 'invoices.manage', 'payments.read', 'payments.collect', 'refunds.manage', 'ledger.read', 'ledger.manage', 'expenses.manage', 'reports.schedule', 'reminders.manage', 'employees.read', 'payroll.read', 'payroll.verify', 'payroll.post', 'purchases.read', 'purchases.manage', 'vendors.manage'] },
  { key: 'ADMISSION_OFFICER', name: 'Admission Officer', mfa: true, grants: [...staff, 'students.read', 'students.create', 'students.update', 'student_documents.read', 'student_documents.manage', 'certificates.read', 'certificates.prepare', 'fees.read', 'enquiries.read', 'enquiries.create', 'enquiries.manage', 'applications.read', 'applications.manage', 'applications.register', 'id_cards.manage', 'guardians.read', 'guardians.manage', 'enrollments.create', 'enrollments.section_change'] },
  { key: 'TEACHER', name: 'Teacher', grants: staff, assigned: ['lms.manage', 'health.summary.read', 'attendance.read', 'attendance.mark', 'student_leave.read', 'student_leave.manage', 'marks.enter', 'report_cards.read', 'report_cards.remarks', 'homework.read', 'homework.manage', 'materials.manage', 'analytics.academic.read'] },
  { key: 'STUDENT', name: 'Student', grants: ['school.read'] },
  { key: 'PARENT', name: 'Parent / Guardian', grants: ['school.read', 'files.upload'] },
  { key: 'HR_MANAGER', name: 'HR Manager', mfa: true, grants: [...staff, 'departments.manage', 'employees.read', 'employees.manage', 'staff_attendance.manage', 'staff_leave.manage', 'duties.manage', 'recruitment.manage', 'staff_reviews.manage', 'staff_documents.manage', 'payroll.read', 'payroll.prepare'] },
  { key: 'LIBRARIAN', name: 'Librarian', grants: [...staff, 'library.manage'] },
  { key: 'TRANSPORT_MANAGER', name: 'Transport Manager', grants: [...staff, 'transport.manage'] },
  { key: 'HOSTEL_WARDEN', name: 'Hostel Warden', grants: [...staff, 'hostels.operate'] },
  { key: 'RECEPTIONIST', name: 'Receptionist', grants: [...staff, 'enquiries.read', 'enquiries.create', 'visitors.manage', 'gate_passes.request'] },
  { key: 'SECURITY_STAFF', name: 'Security Staff', grants: ['school.read', 'visitors.manage', 'gate_passes.verify', 'incidents.manage'] },
  { key: 'EMPLOYEE', name: 'Other employee', grants: staff },
  { key: 'NURSE', name: 'School Nurse / Medical Officer', mfa: true, grants: [...staff, 'health.manage'] },
  { key: 'LAB_ASSISTANT', name: 'Lab Assistant', grants: [...staff, 'labs.manage'] },
  { key: 'STORE_KEEPER', name: 'Store Keeper', grants: [...staff, 'purchases.read', 'inventory.manage', 'employees.read'] },
  { key: 'MAINTENANCE_STAFF', name: 'Maintenance Staff', grants: staff },
  { key: 'MESS_MANAGER', name: 'Mess / Canteen Manager', grants: [...staff, 'mess.manage'] },
  { key: 'DRIVER', name: 'Driver', grants: ['school.read', 'trips.operate'] },
  { key: 'BUS_ATTENDANT', name: 'Bus Attendant', grants: ['school.read', 'trips.operate'] },
  { key: 'EXAM_COORDINATOR', name: 'Examination Coordinator', mfa: true, grants: [...staff, 'exams.manage', 'questions.approve', 'marks.moderate', 'report_cards.read', 'report_cards.manage'] },
];

/** What a person can already do with a password alone: the grants of the built-in roles without two-step sign-in. */
const WITHOUT_MFA = new Set(
  SYSTEM_ROLES.filter((r) => !r.mfa).flatMap((r) => [
    ...(r.grants ?? []).map((k) => `${k}:ALL`),
    ...(r.assigned ?? []).map((k) => `${k}:ASSIGNED`),
  ]),
);
export const needsMfa = (grants: { permission: string; scope: string }[]) => grants.some((g) => !WITHOUT_MFA.has(`${g.permission}:${g.scope}`));

/** Idempotent. System roles always match the code; of a custom role, only whether it needs two-step sign-in is derived. */
export async function syncSystemRoles(db: Db): Promise<void> {
  await db.$transaction(async (tx) => {
    for (const [key, description] of Object.entries(PERMISSIONS)) {
      await tx.permission.upsert({ where: { key }, create: { key, description }, update: { description } });
    }
    const ids = new Map((await tx.permission.findMany()).map((p) => [p.key, p.id]));
    for (const r of SYSTEM_ROLES) {
      const data = { name: r.name, description: r.name, isSystem: true, mfaRequired: r.mfa ?? false };
      const role = await tx.role.upsert({ where: { key: r.key }, create: { key: r.key, ...data }, update: data });
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      await tx.rolePermission.createMany({
        data: [
          ...(r.grants ?? []).map((k) => ({ roleId: role.id, permissionId: ids.get(k)!, scope: 'ALL' as const })),
          ...(r.assigned ?? []).map((k) => ({ roleId: role.id, permissionId: ids.get(k)!, scope: 'ASSIGNED' as const })),
        ],
      });
    }
    // Only ever switched on here: roles made before the rule existed must not stay below it.
    const custom = await tx.role.findMany({
      where: { isSystem: false, mfaRequired: false },
      select: { id: true, permissions: { select: { scope: true, permission: { select: { key: true } } } } },
    });
    const below = custom.filter((r) => needsMfa(r.permissions.map((p) => ({ permission: p.permission.key, scope: p.scope })))).map((r) => r.id);
    if (below.length) await tx.role.updateMany({ where: { id: { in: below } }, data: { mfaRequired: true } });
  });
}
