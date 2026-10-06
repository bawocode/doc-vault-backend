import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsIn, IsString, Length, Matches } from 'class-validator';

export class CreateShareLinkDto {
  @ApiProperty({ enum: [1, 7, 30], default: 7, description: 'Days until the link stops working' })
  @IsIn([1, 7, 30])
  expiresInDays!: 1 | 7 | 30;
}

export class ShareLinkDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) documentId!: string;
  @ApiProperty() documentTitle!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ description: 'Not expired and not revoked' }) active!: boolean;
  @ApiProperty() useCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CreatedShareLinkDto extends ShareLinkDto {
  @ApiProperty({ description: 'The link to send. Shown once: only a hash of its token is stored.' })
  url!: string;
}

export class ShareLinkListDto {
  @ApiProperty({ type: [ShareLinkDto] }) items!: ShareLinkDto[];
}

export class ExportProgressDto {
  @ApiProperty({ enum: ['queued', 'collecting', 'packaging', 'finishing', 'done'] }) phase!: string;
  @ApiProperty() filesDone!: number;
  @ApiProperty() filesTotal!: number;
  @ApiProperty() bytesDone!: number;
  @ApiProperty() bytesTotal!: number;
}

export class ExportDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['queued', 'running', 'ready', 'failed', 'cancelled', 'expired'] }) status!: string;
  @ApiProperty({ type: ExportProgressDto }) progress!: ExportProgressDto;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Present while ready: the ZIP, valid until expiresAt',
  })
  downloadUrl!: string | null;
  @ApiProperty({ nullable: true, type: Number }) sizeBytes!: number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) errorCode!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ExportListDto {
  @ApiProperty({ type: [ExportDto] }) items!: ExportDto[];
}

export class ReauthVerifyDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/)
  code!: string;
}

export class ReauthTokenDto {
  @ApiProperty({ description: 'Proof of a fresh sign-in, for destructive actions. Single use.' })
  reauthToken!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class DeleteAccountDto {
  @ApiProperty()
  @IsString()
  @Length(20, 200)
  reauthToken!: string;

  @ApiProperty({ example: 'DELETE', description: 'The word the user typed (SCR-p40)' })
  @Equals('DELETE')
  confirm!: 'DELETE';
}

export class DeletionReceiptDto {
  @ApiProperty({
    example: 'DV-7F3K-2026',
    description: 'Reference shown on the completion screen and in the receipt email',
  })
  reference!: string;
}
