import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { IamModule } from '../iam/iam.module.js';
import { StudentDocuments, StudentDocumentsController } from './student-documents.js';
import { StudentPhotos, StudentPhotosController } from './student-photos.js';
import { StudentsController } from './students.controller.js';
import { StudentsService } from './students.service.js';

@Module({ imports: [IamModule, FilesModule], controllers: [StudentsController, StudentDocumentsController, StudentPhotosController], providers: [StudentsService, StudentDocuments, StudentPhotos] })
export class StudentsModule {}
