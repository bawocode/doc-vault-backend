import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { DocumentDto } from './document.dto.js';

export class ProcessingStageDto {
  @ApiProperty({ example: 'read' }) stage!: string;
  @ApiProperty({ enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] }) status!: string;
  @ApiProperty() attempt!: number;
  @ApiProperty({ format: 'date-time' }) queuedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) startedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) finishedAt!: string | null;
  @ApiProperty({ nullable: true, type: Number }) durationMs!: number | null;
  @ApiProperty({ nullable: true, type: String }) errorCode!: string | null;
}

export class DocumentDetailDto extends DocumentDto {
  @ApiProperty({ type: [ProcessingStageDto], description: 'Processing detail sheet (SCR-p44)' })
  processing!: ProcessingStageDto[];
}

export class UpdateDocumentDto {
  @ApiProperty({ required: false, minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;
}

export class SetCategoriesDto {
  @ApiProperty({ type: [String], format: 'uuid', maxItems: 20 })
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds!: string[];
}

export class ThumbnailQueryDto {
  @ApiProperty({ enum: ['s', 'm', 'l'], required: false })
  @IsOptional()
  @IsIn(['s', 'm', 'l'])
  size?: 's' | 'm' | 'l';
}
