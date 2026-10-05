import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const SCOPE_TYPES = ['all', 'category', 'document', 'documents'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export class ScopeDto {
  @ApiProperty({ enum: SCOPE_TYPES })
  @IsIn(SCOPE_TYPES)
  type!: ScopeType;

  @ApiProperty({ type: [String], format: 'uuid', description: 'Category or document ids; empty for "all"' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class CreateConversationDto {
  @ApiProperty({ type: ScopeDto })
  @ValidateNested()
  @Type(() => ScopeDto)
  scope!: ScopeDto;
}

export class ConversationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: ScopeDto }) scope!: ScopeDto;
  @ApiProperty({ nullable: true, type: String, description: 'The first question, shortened' }) title!:
    string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ConversationListDto {
  @ApiProperty({ type: [ConversationDto] }) items!: ConversationDto[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}

export class ConversationListQueryDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class CitationDto {
  @ApiProperty({ minimum: 1 }) index!: number;
  @ApiProperty({ format: 'uuid' }) chunkId!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty({ nullable: true, type: String, description: 'null once the document is deleted (ASK-14)' })
  documentTitle!: string | null;
  @ApiProperty({ nullable: true, type: Number }) page!: number | null;
  @ApiProperty({ nullable: true, type: String, maxLength: 1200 }) quote!: string | null;
  @ApiProperty({ type: [String] }) headingPath!: string[];
  @ApiProperty({ type: [Number], minItems: 2, maxItems: 2, nullable: true }) charRange!:
    [number, number] | null;
  @ApiProperty({ description: 'The cited document was deleted: render a disabled "source deleted" chip' })
  deleted!: boolean;
}

export class SegmentDto {
  @ApiProperty({ enum: ['text', 'cite', 'gap'] }) type!: 'text' | 'cite' | 'gap';
  @ApiProperty({ required: false }) text?: string;
  @ApiProperty({ required: false, minimum: 1 }) index?: number;
}

export class RetrievedDto {
  @ApiProperty({ minimum: 1 }) n!: number;
  @ApiProperty({ format: 'uuid' }) chunkId!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() cited!: boolean;
}

export class BasedOnDto {
  @ApiProperty() passages!: number;
  @ApiProperty() documents!: number;
}

export class CheckedDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
}

export class MessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['user', 'assistant'] }) role!: 'user' | 'assistant';
  @ApiProperty({ enum: ['complete', 'not_found', 'partial', 'error'] })
  status!: 'complete' | 'not_found' | 'partial' | 'error';
  @ApiProperty({ description: 'The question, or the answer as plain text' }) content!: string;
  @ApiProperty({ type: [SegmentDto], description: 'Assistant: text, chip and gap segments in order' })
  segments!: SegmentDto[];
  @ApiProperty({ type: [CitationDto] }) citations!: CitationDto[];
  @ApiProperty({ type: [RetrievedDto] }) retrieved!: RetrievedDto[];
  @ApiProperty({ type: BasedOnDto, nullable: true }) basedOn!: BasedOnDto | null;
  @ApiProperty({ type: [CheckedDocumentDto] }) checkedDocuments!: CheckedDocumentDto[];
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) clientMessageId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ConversationDetailDto extends ConversationDto {
  @ApiProperty({ type: [MessageDto] }) messages!: MessageDto[];
}

export class AskDto {
  @ApiProperty({ minLength: 1, maxLength: 2000 })
  @IsString()
  @Length(1, 2000)
  question!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'Idempotency key: a retry with the same id replays the saved answer',
  })
  @IsUUID()
  clientMessageId!: string;
}

export class FeedbackDto {
  @ApiProperty({ enum: ['up', 'down'] })
  @IsIn(['up', 'down'])
  rating!: 'up' | 'down';

  @ApiProperty({ required: false, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  citationIndex?: number;

  @ApiProperty({ required: false, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AskSuggestionDto {
  @ApiProperty() text!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
}

export class AskSuggestionsDto {
  @ApiProperty({ type: [AskSuggestionDto], maxItems: 3 }) questions!: AskSuggestionDto[];
}
