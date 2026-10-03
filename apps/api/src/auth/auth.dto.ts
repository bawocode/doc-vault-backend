import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class EmailStartDto {
  @ApiProperty({ example: 'bawo@example.com', maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class DeviceDto {
  @ApiProperty({ format: 'uuid', description: 'Client-generated install id' })
  @IsUUID()
  id!: string;

  @ApiProperty({ enum: ['android', 'ios'] })
  @IsIn(['android', 'ios'])
  platform!: 'android' | 'ios';

  @ApiProperty({ required: false, example: '0.0.1' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;
}

export class EmailVerifyDto extends EmailStartDto {
  @ApiProperty({ example: '004213', pattern: '^[0-9]{6}$' })
  @Matches(/^[0-9]{6}$/)
  code!: string;

  @ApiProperty({ type: DeviceDto })
  @ValidateNested()
  @Type(() => DeviceDto)
  device!: DeviceDto;
}

export class RefreshDto {
  @ApiProperty({ description: 'Opaque refresh token from sign-in or the previous refresh' })
  @IsString()
  @Length(20, 200)
  refreshToken!: string;
}

export class UserSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
}

export class SessionDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ format: 'date-time' }) accessTokenExpiresAt!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ type: UserSummaryDto }) user!: UserSummaryDto;
  @ApiProperty() isNewUser!: boolean;
}
