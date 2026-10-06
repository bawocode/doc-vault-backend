import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { DocumentDto } from '../documents/document.dto.js';

export class InitiateUploadDto {
  @ApiProperty({ format: 'uuid', description: 'Client-generated UUIDv7; initiate is idempotent on it' })
  @IsUUID()
  documentId!: string;

  @ApiProperty({
    maxLength: 255,
    example: 'Lease Agreement — Flat 4B.pdf',
    description: 'No control characters',
  })
  @IsString()
  @Length(1, 255)
  // Control characters (NUL above all) are never part of a real file name, and Postgres text can't hold NUL.
  // eslint-disable-next-line no-control-regex
  @Matches(/^[^\u0000-\u001f\u007f]+$/, { message: 'filename has control characters' })
  filename!: string;

  @ApiProperty({ example: 'application/pdf' })
  @IsString()
  @Length(1, 127)
  mimeType!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  sizeBytes!: number;

  @ApiProperty({
    pattern: '^[0-9a-f]{64}$',
    description: 'Hex SHA-256 computed on the device (verified by the worker)',
  })
  @Matches(/^[0-9a-f]{64}$/)
  sha256!: string;

  @ApiProperty({
    required: false,
    minimum: 1,
    description: 'From the device for PDFs; the worker sets the real value',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  pageCount?: number;

  @ApiProperty({ required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;

  @ApiProperty({ required: false, type: [String], format: 'uuid', maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds?: string[];
}

export class PresignedPartDto {
  @ApiProperty() partNumber!: number;
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class InitiateUploadResponseDto {
  @ApiProperty({ enum: ['upload', 'duplicate'] }) status!: 'upload' | 'duplicate';
  @ApiProperty({ format: 'uuid', description: 'For duplicates: the existing document' }) documentId!: string;
  @ApiProperty({ format: 'uuid', required: false }) uploadId?: string;
  @ApiProperty({ required: false }) partSize?: number;
  @ApiProperty({ required: false }) partCount?: number;
  @ApiProperty({ type: [PresignedPartDto], required: false }) parts?: PresignedPartDto[];
  @ApiProperty({ type: [String], format: 'uuid', required: false }) linkedCategoryIds?: string[];
}

export class PartNumbersDto {
  @ApiProperty({ type: [Number], maxItems: 50 })
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  partNumbers!: number[];
}

export class PartsResponseDto {
  @ApiProperty({ type: [PresignedPartDto] }) parts!: PresignedPartDto[];
}

export class UploadStatusDto {
  @ApiProperty({ enum: ['active', 'completed', 'aborted', 'expired'] }) status!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() partSize!: number;
  @ApiProperty() partCount!: number;
  @ApiProperty({ type: [Number] }) completedParts!: number[];
}

export class CompleteUploadResponseDto {
  @ApiProperty({ type: DocumentDto }) document!: DocumentDto;
}
