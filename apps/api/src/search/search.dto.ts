import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

const csv = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : value;

export const SEARCH_TYPES = ['pdf', 'docx', 'scanned'] as const;

/** Filters shared by lexical and (Stage 5) semantic search; applied inside the SQL (SRCH-3). */
export class SearchQueryDto {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @Length(1, 200)
  q!: string;

  @ApiProperty({ required: false, type: String, description: 'Comma-separated category ids (any of)' })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @ApiProperty({ required: false, type: String, description: 'Comma-separated tag ids (any of)' })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  tagIds?: string[];

  @ApiProperty({ required: false, type: String, description: 'Comma-separated: pdf, docx, scanned (any of)' })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @IsIn(SEARCH_TYPES, { each: true })
  types?: (typeof SEARCH_TYPES)[number][];

  @ApiProperty({ required: false, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  addedFrom?: string;

  @ApiProperty({ required: false, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  addedTo?: string;

  @ApiProperty({ required: false, enum: ['documents', 'notes', 'all'], default: 'all' })
  @IsOptional()
  @IsIn(['documents', 'notes', 'all'])
  scope?: 'documents' | 'notes' | 'all';

  @ApiProperty({ required: false, minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class SearchMatchDto {
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ type: [String] }) headingPath!: string[];
  @ApiProperty() snippet!: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
    description: '[start, end) offsets into snippet',
  })
  highlights!: [number, number][];
  @ApiProperty({ format: 'uuid' }) chunkId!: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'integer' },
    minItems: 2,
    maxItems: 2,
    description: '[start, end) offsets into the page text (viewer highlight, ADR-0003)',
  })
  charRange!: [number, number];
}

export class SearchHitDto {
  @ApiProperty({ enum: ['document', 'research_note'] }) kind!: 'document' | 'research_note';
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() score!: number;
  @ApiProperty({ type: SearchMatchDto, nullable: true, description: 'Null when only the title matched' })
  match!: SearchMatchDto | null;
  @ApiProperty({ nullable: true, type: String, description: 'Semantic results only (Stage 5)' })
  relatedLabel!: string | null;
}

export class SearchResponseDto {
  @ApiProperty({ type: [SearchHitDto] }) items!: SearchHitDto[];
  @ApiProperty({ description: 'Matching documents before the limit' }) total!: number;
}

export class SemanticQueryDto extends SearchQueryDto {
  @ApiProperty({
    required: false,
    type: String,
    description: 'Comma-separated document ids already shown (Mode A tail)',
  })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  exclude?: string[];
}

export class SemanticResponseDto {
  @ApiProperty({ type: [SearchHitDto] }) items!: SearchHitDto[];
  @ApiProperty({ description: 'True when the embedding service is unavailable (keyword results still work)' })
  degraded!: boolean;
}
