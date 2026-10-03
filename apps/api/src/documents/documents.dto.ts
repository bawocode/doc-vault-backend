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

/** `GET /v1/documents/{id}/file`: short-lived signed URLs for the viewer (ADR-0003, api-contract §4). */
export class DocumentFileDto {
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'PDF to render: the rendition for DOCX, the original for PDF; null for unsupported types',
  })
  viewUrl!: string | null;
  @ApiProperty({ description: 'The file as uploaded ("Open in another app")' }) originalUrl!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'layout.v1.json.gz (served with Content-Encoding: gzip)',
  })
  layoutUrl!: string | null;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ nullable: true, type: Number }) viewSizeBytes!: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Layout artefact version; null when there is none',
  })
  layoutVersion!: number | null;
}
