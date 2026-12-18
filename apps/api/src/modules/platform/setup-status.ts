import { Controller, Get, Inject, Injectable } from '@nestjs/common';
import type { SetupStep } from '@erp/contracts';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { list } from '../operations/shared.js';

/** What a new school still has to do before the system is useful, worked out from what is in it. */
@Injectable()
export class SetupStatus {
  constructor(@Inject(DB) private readonly db: Db) {}

  async steps(): Promise<SetupStep[]> {
    const [profile, years, classes, sections, subjects, graded, staff, students, fees] = await Promise.all([
      this.db.schoolProfile.count(),
      this.db.academicYear.count(),
      this.db.schoolClass.count(),
      this.db.section.count(),
      this.db.subject.count(),
      this.db.sessionConfig.count({ where: { gradingSchemeId: { not: null } } }),
      this.db.employee.count(),
      this.db.student.count(),
      this.db.feeStructure.count({ where: { status: 'APPROVED' } }),
    ]);
    return [
      { key: 'PROFILE', done: profile > 0 },
      { key: 'YEAR', done: years > 0 },
      { key: 'CLASSES', done: classes > 0 && sections > 0 },
      { key: 'SUBJECTS', done: subjects > 0 },
      { key: 'GRADING', done: graded > 0 },
      { key: 'STAFF', done: staff > 0 },
      { key: 'STUDENTS', done: students > 0 },
      { key: 'FEES', done: fees > 0 },
    ];
  }
}

@Controller()
export class SetupStatusController {
  constructor(private readonly setup: SetupStatus) {}

  @RequirePermission('school.manage')
  @Get('setup/status')
  async status() {
    return list(await this.setup.steps());
  }
}
