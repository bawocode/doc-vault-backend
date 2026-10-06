import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsObject,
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

export class OidcSignInDto {
  @ApiProperty({ description: 'ID token from the native Google / Apple sign-in' })
  @IsString()
  @MaxLength(8192)
  idToken!: string;

  @ApiProperty({ description: 'The raw nonce the app generated for this sign-in' })
  @IsString()
  @MaxLength(256)
  nonce!: string;

  @ApiProperty({ type: DeviceDto })
  @ValidateNested()
  @Type(() => DeviceDto)
  device!: DeviceDto;
}

export class PasskeyRegisterDto {
  @ApiProperty({ description: 'RegistrationResponseJSON from the platform credential API', type: Object })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiProperty({ required: false, maxLength: 80, example: 'Pixel 8' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;
}

export class PasskeyLoginOptionsDto {
  @ApiProperty({ format: 'uuid' }) challengeId!: string;
  @ApiProperty({ type: Object, description: 'PublicKeyCredentialRequestOptionsJSON' }) options!: Record<
    string,
    unknown
  >;
}

export class PasskeyLoginDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiProperty({ description: 'AuthenticationResponseJSON', type: Object })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiProperty({ type: DeviceDto })
  @ValidateNested()
  @Type(() => DeviceDto)
  device!: DeviceDto;
}

export class PasskeyDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) label!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) lastUsedAt!: string | null;
}

export class PasskeyListDto {
  @ApiProperty({ type: [PasskeyDto] }) items!: PasskeyDto[];
}

export class AuthProvidersDto {
  @ApiProperty({ description: 'Sign-in methods this server has switched on', example: ['email', 'google'] })
  methods!: string[];
}
