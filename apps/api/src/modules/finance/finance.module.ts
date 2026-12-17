import { FilesModule } from '../files/files.module.js';
import { FinanceExtra, FinanceExtraController } from './finance-extra.js';
import { TransportFaresController } from './transport-fares.js';
import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { Reminders, RemindersController } from './reminders.js';
import { ReceiptPdfController, ReceiptPdfs } from './receipt-pdf.js';
import { Reconciliation, ReconciliationController } from './reconciliation.js';
import { Reports, ReportsController } from './reports.js';
import { Approvals, ApprovalsController } from './approvals.js';
import { FeeConfig, FeeConfigController } from './fee-config.js';
import { Books, BooksController } from './books.js';
import { Invoices, InvoicesController } from './invoices.js';
import { OnlinePayments, OnlinePaymentsController, Razorpay } from './online.js';
import { Payments, PaymentsController } from './payments.js';

@Module({
  imports: [FilesModule, IamModule, AttendanceModule, NotificationsModule],
  controllers: [FinanceExtraController, TransportFaresController, ApprovalsController, FeeConfigController, InvoicesController, PaymentsController, BooksController, OnlinePaymentsController, RemindersController, ReportsController, ReceiptPdfController, ReconciliationController],
  providers: [FinanceExtra, Approvals, FeeConfig, Invoices, Payments, Books, Razorpay, OnlinePayments, Reminders, Reports, ReceiptPdfs, Reconciliation],
  exports: [Approvals, Invoices, Payments, Reminders, OnlinePayments],
})
export class FinanceModule {}
