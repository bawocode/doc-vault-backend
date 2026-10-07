import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { HighlightDto, HighlightListDto, SaveHighlightDto } from './highlights.dto.js';
import { HighlightsService } from './highlights.service.js';

@ApiTags('highlights')
@ApiBearerAuth()
@Controller('v1')
export class HighlightsController {
  constructor(private readonly highlights: HighlightsService) {}

  @Get('documents/:id/highlights')
  @ApiOkResponse({ type: HighlightListDto })
  async list(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<HighlightListDto> {
    return { items: await this.highlights.list(user.id, id) };
  }

  /** Create or replace a highlight (colour, note) with a client-generated id. */
  @RateLimit(LIMITS.highlights)
  @Put('highlights/:id')
  @ApiOkResponse({ type: HighlightDto })
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SaveHighlightDto,
  ): Promise<HighlightDto> {
    return this.highlights.save(user.id, id, body);
  }

  @RateLimit(LIMITS.highlights)
  @Delete('highlights/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.highlights.remove(user.id, id);
  }
}
