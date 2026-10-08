import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class FactDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['date_event', 'amount', 'party', 'identifier', 'term', 'obligation', 'review_item'] })
  kind!: string;
  @ApiProperty({ example: 'expiry' }) type!: string;
  @ApiProperty({ example: 'Expires' }) label!: string;
  @ApiProperty() valueText!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) valueDate!: string | null;
  @ApiProperty({ nullable: true, type: Number }) valueNum!: number | null;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
  @ApiProperty({ nullable: true, type: String }) unit!: string | null;
  @ApiProperty({ description: 'The exact passage that states it' }) quote!: string;
  @ApiProperty() page!: number;
  @ApiProperty({ description: 'Offsets into the page text (the viewer highlights them)' }) charStart!: number;
  @ApiProperty() charEnd!: number;
  @ApiProperty({ minimum: 0, maximum: 1 }) confidence!: number;
  @ApiProperty({ description: 'Shown as "Please confirm"' }) needsReview!: boolean;
  @ApiProperty({ enum: ['suggested', 'confirmed', 'edited', 'dismissed'] }) status!: string;
  @ApiProperty({
    type: [Number],
    nullable: true,
    description: 'Suggested reminder lead times (days before) for dates',
  })
  leadDays!: number[] | null;
}

export class EntityRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['person', 'organisation'] }) kind!: string;
  @ApiProperty({ example: 'landlord' }) role!: string;
}

export class IntelligenceDto {
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty({ enum: ['pending', 'done', 'failed', 'not_applicable'] }) status!: string;
  @ApiProperty({ nullable: true, type: String, example: 'lease' }) docType!: string | null;
  @ApiProperty({ type: [FactDto], description: 'Dismissed facts are left out' }) facts!: FactDto[];
  @ApiProperty({ type: [EntityRefDto] }) entities!: EntityRefDto[];
}

/** Owner's verdict on a fact: confirm, dismiss, or correct its value (which marks it edited). */
export class UpdateFactDto {
  @ApiProperty({ required: false, enum: ['confirmed', 'dismissed'] })
  @IsOptional()
  @IsIn(['confirmed', 'dismissed'])
  status?: 'confirmed' | 'dismissed';

  @ApiProperty({ required: false, format: 'date' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  valueDate?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  valueNum?: number;

  @ApiProperty({ required: false, maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  valueText?: string;
}
