import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { HIGHLIGHT_COLORS, type HighlightColor } from '../db/schema/index.js';

export class SaveHighlightDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  documentId!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  page!: number;

  @ApiProperty({ minimum: 0, description: 'Character offset into the page text layout' })
  @IsInt()
  @Min(0)
  startOffset!: number;

  @ApiProperty({ minimum: 1, description: 'Exclusive end offset' })
  @IsInt()
  @Min(1)
  endOffset!: number;

  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'The highlighted text; a note’s title' })
  @IsString()
  @Length(1, 2000)
  text!: string;

  @ApiProperty({ enum: HIGHLIGHT_COLORS })
  @IsIn(HIGHLIGHT_COLORS)
  color!: HighlightColor;

  @ApiProperty({ required: false, nullable: true, type: String, maxLength: 5000 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(5000)
  note?: string | null;
}

export class HighlightDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() page!: number;
  @ApiProperty() startOffset!: number;
  @ApiProperty() endOffset!: number;
  @ApiProperty() text!: string;
  @ApiProperty({ enum: HIGHLIGHT_COLORS }) color!: HighlightColor;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class HighlightListDto {
  @ApiProperty({ type: [HighlightDto] }) items!: HighlightDto[];
}
