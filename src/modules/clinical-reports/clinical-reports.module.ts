import { Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { RecordingsModule } from '../recordings/recordings.module.js';
import { ClinicalReportsController } from './clinical-reports.controller.js';
import { DoctorAccess } from './doctor-access.js';
import { ClinicalReportsService } from './clinical-reports.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Recording])],
  controllers: [ClinicalReportsController],
  providers: [DoctorAccess, ClinicalReportsService],
})
export class ClinicalReportsModule {
  static local(): DynamicModule {
    return { module: ClinicalReportsModule, imports: [RecordingsModule] };
  }
}
