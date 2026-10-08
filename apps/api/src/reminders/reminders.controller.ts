import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { ReminderDto, ReminderListDto, SaveReminderDto } from './reminders.dto.js';
import { RemindersService } from './reminders.service.js';

@ApiTags('reminders')
@ApiBearerAuth()
@Controller('v1/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  @ApiOkResponse({ type: ReminderListDto })
  async list(@CurrentUser() user: AuthUser): Promise<ReminderListDto> {
    return { items: await this.reminders.list(user.id) };
  }

  /** Create or replace (client id, so an offline retry is idempotent). Done and snooze are updates. */
  @RateLimit(LIMITS.highlights)
  @Put(':id')
  @ApiOkResponse({ type: ReminderDto })
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SaveReminderDto,
  ): Promise<ReminderDto> {
    return this.reminders.save(user.id, id, body);
  }

  @RateLimit(LIMITS.highlights)
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.reminders.remove(user.id, id);
  }
}
