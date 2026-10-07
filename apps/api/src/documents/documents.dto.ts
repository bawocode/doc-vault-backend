import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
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

export class KeyPointInputDto {
  @ApiProperty({ minLength: 1, maxLength: 200 }) @IsString() @Length(1, 200) text!: string;
  @ApiProperty({ required: false, minimum: 1 }) @IsOptional() @IsInt() @Min(1) page?: number;
}

/** Inline edits from the card or the viewer summary sheet; each set field becomes user-edited (CARD-5). */
export class UpdateDocumentDto {
  @ApiProperty({ required: false, description: 'Mark or unmark as a favourite (Favourites tab)' })
  @IsOptional()
  @IsBoolean()
  favourite?: boolean;

  @ApiProperty({ required: false, minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;

  @ApiProperty({ required: false, maxLength: 400, nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(0, 400)
  summary?: string | null;

  @ApiProperty({ required: false, type: [KeyPointInputDto], maxItems: 5 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => KeyPointInputDto)
  keyPoints?: KeyPointInputDto[];
}

export class AddTagDto {
  @ApiProperty({ minLength: 1, maxLength: 40 }) @IsString() @Length(1, 40) name!: string;
}

/** The categorise sheet (SCR-p21, CAT-7). */
export class SuggestionActionDto {
  @ApiProperty({ enum: ['accept', 'skip', 'change'] }) @IsIn(['accept', 'skip', 'change']) action!:
    'accept' | 'skip' | 'change';

  @ApiProperty({ required: false, type: [String], format: 'uuid', description: 'change: categories to set' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @ApiProperty({
    required: false,
    type: [String],
    format: 'uuid',
    description: 'change: suggested tags to keep (others are removed)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  keepTagIds?: string[];
}

/** Select mode (LIB-8). */
export class BulkActionDto {
  @ApiProperty({ enum: ['delete', 'setCategories', 'addCategory'] })
  @IsIn(['delete', 'setCategories', 'addCategory'])
  action!: 'delete' | 'setCategories' | 'addCategory';

  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  documentIds!: string[];

  @ApiProperty({ required: false, type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds?: string[];
}

export class BulkResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() ok!: boolean;
  @ApiProperty({ required: false, nullable: true, type: String }) error?: string | null;
}

export class BulkResponseDto {
  @ApiProperty({ type: [BulkResultDto] }) results!: BulkResultDto[];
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
