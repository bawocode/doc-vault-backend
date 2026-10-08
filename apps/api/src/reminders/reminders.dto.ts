import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

export class SaveReminderDto {
  @ApiProperty({ format: 'uuid', required: false, nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  documentId?: string | null;

  @ApiProperty({
    format: 'uuid',
    required: false,
    nullable: true,
    type: String,
    description: 'The fact it came from, if any',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  factId?: string | null;

  @ApiProperty({ minLength: 1, maxLength: 200, example: 'Car insurance · expires 18 Mar 2027' })
  @IsString()
  @Length(1, 200)
  title!: string;

  @ApiProperty({ format: 'date' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate!: string;

  @ApiProperty({ minimum: 0, maximum: 400 })
  @IsInt()
  @Min(0)
  @Max(400)
  leadDays!: number;

  @ApiProperty({
    format: 'date-time',
    description: 'When the phone shows the notification (its local 09:00)',
  })
  @IsISO8601()
  notifyAt!: string;

  @ApiProperty({ required: false, enum: ['active', 'done', 'cancelled'] })
  @IsOptional()
  @IsIn(['active', 'done', 'cancelled'])
  status?: 'active' | 'done' | 'cancelled';

  @ApiProperty({ required: false, nullable: true, format: 'date-time', type: String })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601()
  snoozedUntil?: string | null;
}

export class ReminderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) documentId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) factId!: string | null;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date' }) dueDate!: string;
  @ApiProperty() leadDays!: number;
  @ApiProperty({ format: 'date-time' }) notifyAt!: string;
  @ApiProperty({ enum: ['active', 'done', 'cancelled'] }) status!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) snoozedUntil!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ReminderListDto {
  @ApiProperty({ type: [ReminderDto] }) items!: ReminderDto[];
}
