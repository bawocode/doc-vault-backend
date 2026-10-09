import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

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
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Fixed sentence for items to review and obligations ("Potentially important: …")',
  })
  note!: string | null;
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
  @ApiProperty({
    required: false,
    enum: ['confirmed', 'dismissed', 'suggested'],
    description: 'suggested = undo a dismissal',
  })
  @IsOptional()
  @IsIn(['confirmed', 'dismissed', 'suggested'])
  status?: 'confirmed' | 'dismissed' | 'suggested';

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

export class FactSearchQueryDto {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @Length(1, 200)
  q!: string;

  @ApiProperty({ required: false, format: 'date', description: "The phone's today, for relative dates" })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  today?: string;

  @ApiProperty({
    required: false,
    description: 'Also ask the model for a query plan when the rules are not confident (slower)',
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  deep?: boolean;
}

export class PlanAmountDto {
  @ApiProperty({ enum: ['eq', 'approx', 'gt', 'lt'] }) op!: string;
  @ApiProperty() value!: number;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
  @ApiProperty() percent!: boolean;
}

export class PlanDateRangeDto {
  @ApiProperty({ nullable: true, type: String, format: 'date' }) from!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) to!: string | null;
}

export class QueryPlanDto {
  @ApiProperty({ enum: ['find', 'answer', 'list'] }) intent!: string;
  @ApiProperty({ type: [String] }) docTypes!: string[];
  @ApiProperty({ type: [String] }) factTypes!: string[];
  @ApiProperty({ type: [String] }) kinds!: string[];
  @ApiProperty({ type: PlanAmountDto, nullable: true }) amount!: PlanAmountDto | null;
  @ApiProperty({ type: PlanDateRangeDto, nullable: true }) dateRange!: PlanDateRangeDto | null;
  @ApiProperty({ type: [String], description: 'Parties matched by name' }) entities!: string[];
  @ApiProperty() text!: string;
  @ApiProperty({ type: [String], example: ['Insurance', 'Expiry dates'] }) understood!: string[];
  @ApiProperty() confident!: boolean;
  @ApiProperty({ enum: ['rules', 'model'] }) source!: string;
}

export class FactHitDto {
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() documentTitle!: string;
  @ApiProperty({ nullable: true, type: String }) docType!: string | null;
  @ApiProperty({ type: FactDto }) fact!: FactDto;
}

export class FactSearchResponseDto {
  @ApiProperty({ type: QueryPlanDto }) plan!: QueryPlanDto;
  @ApiProperty({
    type: [FactHitDto],
    description: 'Best first; empty when the query names nothing structured',
  })
  items!: FactHitDto[];
  @ApiProperty({ description: 'Distinct documents among the items (several = list them, never pick one)' })
  documentCount!: number;
}

export class IntelligenceQueryDto {
  @ApiProperty({ required: false, description: 'Also return dismissed items (to restore them)' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeDismissed?: boolean;
}

export class ContactDto {
  @ApiProperty({ enum: ['email', 'phone', 'address'] }) kind!: string;
  @ApiProperty({ example: 'lettings@brightway.example' }) value!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() documentTitle!: string;
  @ApiProperty() page!: number;
  @ApiProperty() charStart!: number;
  @ApiProperty() charEnd!: number;
  @ApiProperty({ description: 'The text around it' }) quote!: string;
}

export class ContactListDto {
  @ApiProperty() entityName!: string;
  @ApiProperty({ type: [ContactDto], description: 'Closest to the name first' }) items!: ContactDto[];
}

export class CompareRowDto {
  @ApiProperty() type!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ type: FactDto, nullable: true }) before!: FactDto | null;
  @ApiProperty({ type: FactDto, nullable: true }) after!: FactDto | null;
  @ApiProperty() changed!: boolean;
}

export class DocumentRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CompareDto {
  @ApiProperty({ type: DocumentRefDto }) document!: DocumentRefDto;
  @ApiProperty({
    type: DocumentRefDto,
    nullable: true,
    description: 'Same type, same counterparty, older; null when there is none',
  })
  previous!: DocumentRefDto | null;
  @ApiProperty({ type: [CompareRowDto] }) rows!: CompareRowDto[];
}

export const DRAFT_PURPOSES = ['renewal', 'notice', 'question'] as const;

export class DraftEmailRequestDto {
  @ApiProperty({
    enum: DRAFT_PURPOSES,
    description: 'renewal: ask to renew; notice: give notice to end; question: ask about the document',
  })
  @IsIn(DRAFT_PURPOSES)
  purpose!: (typeof DRAFT_PURPOSES)[number];
}

export class DraftEmailDto {
  @ApiProperty() subject!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ nullable: true, type: String, description: "The counterparty's email, if one was found" })
  to!: string | null;
  @ApiProperty({ nullable: true, type: String }) recipientName!: string | null;
  @ApiProperty({ description: 'Always true: shown as "AI draft · check before sending"' }) aiDraft!: boolean;
}
