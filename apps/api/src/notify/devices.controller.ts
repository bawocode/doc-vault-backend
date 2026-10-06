import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { devices } from '../db/schema/index.js';

export class UpdateDeviceDto {
  @ApiProperty({ enum: ['android', 'ios'] })
  @IsIn(['android', 'ios'])
  platform!: 'android' | 'ios';

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'FCM/APNs token; null when notifications are off',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4096)
  pushToken?: string | null;

  @ApiProperty({ required: false, example: '0.9.0' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;
}

/** This phone's push token and app version (Stage 9). The id is the app's install id. */
@ApiTags('account')
@ApiBearerAuth()
@Controller('v1/devices')
export class DevicesController {
  constructor(private readonly db: DbService) {}

  @RateLimit(LIMITS.devices)
  @Put(':installId')
  @HttpCode(204)
  @ApiNoContentResponse()
  async put(
    @CurrentUser() user: AuthUser,
    @Param('installId', new ParseUUIDPipe()) installId: string,
    @Body() body: UpdateDeviceDto,
  ): Promise<void> {
    const changes = {
      platform: body.platform,
      lastSeenAt: new Date(),
      ...(body.pushToken !== undefined ? { pushToken: body.pushToken } : {}),
      ...(body.appVersion !== undefined ? { appVersion: body.appVersion } : {}),
    };
    await this.db.withUserTx(user.id, (tx) =>
      tx
        .insert(devices)
        .values({ id: newId(), installId, userId: user.id, ...changes })
        .onConflictDoUpdate({ target: [devices.userId, devices.installId], set: changes }),
    );
  }
}
