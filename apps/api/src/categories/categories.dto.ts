import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';
import { CATEGORY_COLORS, type CategoryColor } from '../db/schema/index.js';

export class CreateCategoryDto {
  @ApiProperty({ minLength: 1, maxLength: 60, example: 'Receipts' })
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiProperty({ enum: CATEGORY_COLORS })
  @IsIn(CATEGORY_COLORS)
  colorKey!: CategoryColor;

  @ApiProperty({ example: 'receipt', pattern: '^[a-z0-9-]{1,32}$' })
  @Matches(/^[a-z0-9-]{1,32}$/)
  iconKey!: string;

  @ApiProperty({ format: 'uuid', required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;
}

export class UpdateCategoryDto {
  @ApiProperty({ required: false, minLength: 1, maxLength: 60 })
  @IsOptional()
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiProperty({ enum: CATEGORY_COLORS, required: false })
  @IsOptional()
  @IsIn(CATEGORY_COLORS)
  colorKey?: CategoryColor;

  @ApiProperty({ required: false })
  @IsOptional()
  @Matches(/^[a-z0-9-]{1,32}$/)
  iconKey?: string;

  @ApiProperty({
    format: 'uuid',
    required: false,
    nullable: true,
    description: 'null moves it to the top level',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  parentId?: string | null;

  @ApiProperty({ required: false, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class CategoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CATEGORY_COLORS }) colorKey!: CategoryColor;
  @ApiProperty() iconKey!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) parentId!: string | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ description: 'Documents arrive in Stage 2; always 0 until then' }) documentCount!: number;
}

export class CategoryListDto {
  @ApiProperty({ type: [CategoryDto] }) items!: CategoryDto[];
}

export class MergeCategoryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() intoCategoryId!: string;
}

/** Full order of one parent's children (or of the top level). */
export class CategoryOrderDto {
  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class TagQueryDto {
  @ApiProperty({ required: false, maxLength: 40 }) @IsOptional() @IsString() @Length(0, 40) query?: string;
}

export class TagDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Documents with this tag' }) documentCount!: number;
}

export class TagListDto {
  @ApiProperty({ type: [TagDto] }) items!: TagDto[];
}
