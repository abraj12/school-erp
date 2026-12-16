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
]);
const staff: PermissionKey[] = ['expenses.submit', 'timetables.read', 'exams.read', 'school_documents.read', 'school.read', 'files.upload', 'academic_years.read', 'sections.read', 'departments.read', 'subjects.read', 'rooms.read', 'facility_bookings.request'];

export const SYSTEM_ROLES: SystemRole[] = [
  { key: 'SCHOOL_ADMIN', name: 'School Administrator', mfa: true, grants: ALL_KEYS.filter((k) => !NOT_FOR_ADMIN.has(k) && k !== 'students.exit.override' && k !== 'applications.approve' && k !== 'applications.seats.override' && k !== 'attendance.mark' && k !== 'attendance.correct') },
  { key: 'PRINCIPAL', name: 'Principal', mfa: true, grants: [...staff, 'users.read', 'roles.read', 'roles.assign', 'audit.read', 'academic_years.manage', 'students.read', 'guardians.read', 'students.status.change', 'students.exit.override', 'report_cards.read', 'report_cards.publish', 'homework.read', 'analytics.academic.read', 'academic_years.rollover', 'events.manage', 'certificates.read', 'certificates.revoke', 'fees.read', 'scholarships.read', 'scholarships.revoke', 'invoices.read', 'payments.read', 'cash_closings.verify', 'ledger.read', 'announcements.manage', 'notification_deliveries.read', 'session_config.manage', 'holidays.manage', 'enquiries.read', 'applications.read', 'applications.approve', 'applications.seats.override', 'admission_cycles.manage', 'employees.read', 'teaching_assignments.read', 'attendance.read', 'student_leave.read', 'settings.read', 'system.health.read'] },
  { key: 'VICE_PRINCIPAL', name: 'Vice Principal', mfa: true, grants: [...staff, 'users.read', 'sections.manage', 'subjects.manage', 'timetables.manage', 'substitutions.manage', 'exams.manage', 'marks.moderate', 'report_cards.read', 'report_cards.manage', 'homework.read', 'analytics.academic.read', 'promotion.manage', 'events.manage', 'certificates.read', 'certificates.prepare', 'school_documents.manage', 'fees.read', 'scholarships.read', 'rooms.manage', 'facility_bookings.decide', 'announcements.manage', 'notification_deliveries.read', 'session_config.manage', 'holidays.manage', 'enquiries.read', 'applications.read', 'applications.approve', 'employees.read', 'teaching_assignments.read', 'teaching_assignments.manage', 'attendance.read', 'attendance.mark', 'attendance.correct', 'student_leave.read', 'student_leave.manage', 'students.read', 'guardians.read', 'enrollments.create', 'enrollments.section_change'] },
  { key: 'ACCOUNTANT', name: 'Accountant', mfa: true, grants: [...staff, 'students.read', 'guardians.read', 'fees.read', 'fees.manage', 'scholarships.read', 'scholarships.propose', 'invoices.read', 'invoices.manage', 'payments.read', 'payments.collect', 'refunds.manage', 'ledger.read', 'ledger.manage', 'expenses.manage', 'reminders.manage'] },
  { key: 'ADMISSION_OFFICER', name: 'Admission Officer', mfa: true, grants: [...staff, 'students.read', 'students.create', 'students.update', 'certificates.read', 'certificates.prepare', 'fees.read', 'enquiries.read', 'enquiries.create', 'enquiries.manage', 'applications.read', 'applications.manage', 'applications.register', 'guardians.read', 'guardians.manage', 'enrollments.create', 'enrollments.section_change'] },
  { key: 'TEACHER', name: 'Teacher', grants: staff, assigned: ['attendance.read', 'attendance.mark', 'student_leave.read', 'student_leave.manage', 'marks.enter', 'report_cards.read', 'report_cards.remarks', 'homework.read', 'homework.manage', 'materials.manage', 'analytics.academic.read'] },
  { key: 'STUDENT', name: 'Student', grants: ['school.read'] },
  { key: 'PARENT', name: 'Parent / Guardian', grants: ['school.read'] },
  { key: 'HR_MANAGER', name: 'HR Manager', mfa: true, grants: [...staff, 'departments.manage', 'employees.read', 'employees.manage'] },
  { key: 'LIBRARIAN', name: 'Librarian', grants: staff },
  { key: 'TRANSPORT_MANAGER', name: 'Transport Manager', grants: staff },
  { key: 'HOSTEL_WARDEN', name: 'Hostel Warden', grants: staff },
  { key: 'RECEPTIONIST', name: 'Receptionist', grants: [...staff, 'enquiries.read', 'enquiries.create'] },
  { key: 'SECURITY_STAFF', name: 'Security Staff', grants: ['school.read'] },
  { key: 'EMPLOYEE', name: 'Other employee', grants: staff },
  { key: 'NURSE', name: 'School Nurse / Medical Officer', mfa: true, grants: staff },
  { key: 'LAB_ASSISTANT', name: 'Lab Assistant', grants: staff },
  { key: 'STORE_KEEPER', name: 'Store Keeper', grants: staff },
  { key: 'MAINTENANCE_STAFF', name: 'Maintenance Staff', grants: staff },
  { key: 'MESS_MANAGER', name: 'Mess / Canteen Manager', grants: staff },
  { key: 'DRIVER', name: 'Driver', grants: ['school.read'] },
  { key: 'BUS_ATTENDANT', name: 'Bus Attendant', grants: ['school.read'] },
  { key: 'EXAM_COORDINATOR', name: 'Examination Coordinator', mfa: true, grants: [...staff, 'exams.manage', 'marks.moderate', 'report_cards.read', 'report_cards.manage'] },
];

/** Idempotent. System roles always match the code; custom roles are never touched. */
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
  });
}
