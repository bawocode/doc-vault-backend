import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length, MaxLength, ValidateNested } from 'class-validator';
import { CheckedDocumentDto, CitationDto, ScopeDto, SegmentDto } from '../answers/answers.dto.js';

export class StartResearchDto {
  @ApiProperty({
    required: false,
    minLength: 1,
    maxLength: 1000,
    description: 'Required unless messageId is given',
  })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  question?: string;

  @ApiProperty({ required: false, type: ScopeDto, description: 'Default: all documents' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ScopeDto)
  scope?: ScopeDto;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description:
      '"Go deeper" on an answer: the assistant message. Question and scope come from its conversation.',
  })
  @IsOptional()
  @IsUUID()
  messageId?: string;
}

export class ResearchPartDto {
  @ApiProperty() heading!: string;
  @ApiProperty({ enum: ['complete', 'not_found'] }) status!: 'complete' | 'not_found';
  @ApiProperty({ type: [SegmentDto] }) segments!: SegmentDto[];
  @ApiProperty({ type: [CitationDto] }) citations!: CitationDto[];
}

export class ResearchSourceDto {
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty({ nullable: true, type: String, description: 'null once the document is deleted' })
  title!: string | null;
  @ApiProperty({ description: 'Passages from this document cited in the report' }) passages!: number;
}

export class ResearchReportDto {
  @ApiProperty({ type: ResearchPartDto }) overview!: ResearchPartDto;
  @ApiProperty({ type: [ResearchPartDto] }) sections!: ResearchPartDto[];
  @ApiProperty({ type: [ResearchSourceDto] }) sources!: ResearchSourceDto[];
}

export class ResearchDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() question!: string;
  @ApiProperty({ type: ScopeDto }) scope!: ScopeDto;
  @ApiProperty({
    enum: ['queued', 'decomposing', 'retrieving', 'writing', 'verifying', 'complete', 'failed', 'cancelled'],
  })
  status!:
    'queued' | 'decomposing' | 'retrieving' | 'writing' | 'verifying' | 'complete' | 'failed' | 'cancelled';
  @ApiProperty({
    enum: ['decompose', 'retrieve', 'write', 'verify'],
    description: 'Running now, or where it failed',
  })
  step!: 'decompose' | 'retrieve' | 'write' | 'verify';
  @ApiProperty({ type: [String] }) subQuestions!: string[];
  @ApiProperty({ description: 'Sections written so far' }) sectionsDone!: number;
  @ApiProperty() passagesFound!: number;
  @ApiProperty({ type: [CheckedDocumentDto] }) documentsUsed!: CheckedDocumentDto[];
  @ApiProperty({ nullable: true, type: Number }) etaSeconds!: number | null;
  @ApiProperty({ type: ResearchReportDto, nullable: true }) report!: ResearchReportDto | null;
  @ApiProperty({ nullable: true, type: String }) errorCode!: string | null;
  @ApiProperty({ description: '"Continue in background" was chosen' }) background!: boolean;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) noteId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) completedAt!: string | null;
}

export class ResearchListDto {
  @ApiProperty({ type: [ResearchDto] }) items!: ResearchDto[];
}

export class SaveNoteDto {
  @ApiProperty({ required: false, maxLength: 200, description: 'Default: the question' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string;
}

export class NoteDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) researchId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Opening of the report, or the matching passage in a search',
  })
  snippet!: string | null;
  @ApiProperty({
    type: [CheckedDocumentDto],
    description: 'Source documents (the note is tagged with them, RES-5)',
  })
  sources!: CheckedDocumentDto[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class NoteListDto {
  @ApiProperty({ type: [NoteDto] }) items!: NoteDto[];
}

export class NoteQueryDto {
  @ApiProperty({ required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class SimilarDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ description: 'Cosine similarity, 0–1 (higher is closer)' }) similarity!: number;
}

export class SimilarListDto {
  @ApiProperty({ type: [SimilarDocumentDto] }) items!: SimilarDocumentDto[];
  @ApiProperty({ enum: ['ok', 'not_indexed'], description: 'not_indexed: this document has no vector yet' })
  status!: 'ok' | 'not_indexed';
}
