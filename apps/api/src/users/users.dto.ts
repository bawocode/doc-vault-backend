import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

export class NotificationSettingsDto {
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() documentReady?: boolean;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() researchFinished?: boolean;
  @ApiProperty({ required: false, description: 'Document titles in notification text (default on)' })
  @IsOptional()
  @IsBoolean()
  showTitles?: boolean;
}

export class SettingsDto {
  @ApiProperty({ type: NotificationSettingsDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationSettingsDto)
  notifications?: NotificationSettingsDto;
}

export class UpdateMeDto {
  @ApiProperty({ required: false, maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  displayName?: string;

  @ApiProperty({ type: SettingsDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => SettingsDto)
  settings?: SettingsDto;
}

export class MeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({ example: 'free' }) plan!: string;
  @ApiProperty() storageUsedBytes!: number;
  @ApiProperty({ nullable: true, type: Number }) storageQuotaBytes!: number | null;
  @ApiProperty({ description: 'Documents table arrives in Stage 2; always 0 until then' })
  documentCount!: number;
  @ApiProperty({ description: 'Research notes arrive in Stage 10; always 0 until then' })
  researchNoteCount!: number;
  @ApiProperty({ type: [String], example: ['email'] }) signInMethods!: string[];
  @ApiProperty({ type: SettingsDto }) settings!: SettingsDto;
}
