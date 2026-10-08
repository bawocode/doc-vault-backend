import { ApiProperty } from '@nestjs/swagger';
import { DOCUMENT_STAGES, DOCUMENT_STATUSES } from '../db/schema/index.js';

export class KeyPointDto {
  @ApiProperty() text!: string;
  @ApiProperty({ required: false, minimum: 1 }) page?: number;
}

export class DocumentTagDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['ai', 'user'] }) source!: 'ai' | 'user';
  @ApiProperty() confirmed!: boolean;
}

export class DocumentFailureDto {
  @ApiProperty({ enum: ['upload', 'read'] }) stage!: 'upload' | 'read';
  @ApiProperty({ example: 'PDF_ENCRYPTED', description: 'App owns the copy for each code (api-contract §2)' })
  code!: string;
}

export class SuggestionDto {
  @ApiProperty({ enum: ['none', 'pending', 'accepted', 'skipped'] }) state!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) categoryId!: string | null;
  @ApiProperty({ nullable: true, type: String }) categoryName!: string | null;
}

export class UserEditedDto {
  @ApiProperty() title!: boolean;
  @ApiProperty() summary!: boolean;
  @ApiProperty() keyPoints!: boolean;
}

/** The card payload (api-contract §2 "Document"), also used by /v1/sync. */
export class DocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: ['filename', 'ai', 'user'] }) titleSource!: string;
  @ApiProperty() originalFilename!: string;
  @ApiProperty({ enum: ['pdf', 'docx', 'other'] }) fileType!: string;
  @ApiProperty() mimeType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty({ description: 'Hex SHA-256 of the file; lets the app spot duplicates before uploading' })
  sha256!: string;
  @ApiProperty({ nullable: true, type: Number }) pageCount!: number | null;
  @ApiProperty({ nullable: true, type: String }) language!: string | null;
  @ApiProperty({ enum: DOCUMENT_STATUSES }) status!: string;
  @ApiProperty({ enum: DOCUMENT_STAGES }) stage!: string;
  @ApiProperty({ type: DocumentFailureDto, nullable: true }) failure!: DocumentFailureDto | null;
  @ApiProperty() ocr!: boolean;
  @ApiProperty({ nullable: true, type: String }) summary!: string | null;
  @ApiProperty({ type: [KeyPointDto] }) keyPoints!: KeyPointDto[];
  @ApiProperty({ nullable: true, type: String }) docType!: string | null;
  @ApiProperty({ enum: ['pending', 'done', 'failed_retrying', 'not_applicable'] }) summaryStatus!: string;
  @ApiProperty({ enum: ['pending', 'lexical', 'done', 'lexical_degraded', 'not_applicable'] })
  indexStatus!: string;
  @ApiProperty({ type: [String], format: 'uuid' }) categoryIds!: string[];
  @ApiProperty({ type: [DocumentTagDto] }) tags!: DocumentTagDto[];
  @ApiProperty({ type: SuggestionDto }) suggestion!: SuggestionDto;
  @ApiProperty({ type: UserEditedDto }) userEdited!: UserEditedDto;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Bumps when thumbnails change; null until generated',
  })
  thumbnailVersion!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) readyAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) lastOpenedAt!: string | null;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Set when marked as a favourite',
  })
  favouritedAt!: string | null;
  @ApiProperty({
    type: () => NextEventDto,
    nullable: true,
    description: 'The soonest upcoming date found in the document',
  })
  nextEvent!: NextEventDto | null;
}

export class NextEventDto {
  @ApiProperty({ example: 'expiry' }) type!: string;
  @ApiProperty({ example: 'Expires' }) label!: string;
  @ApiProperty({ format: 'date' }) date!: string;
}
