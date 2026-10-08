import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { FactDto, IntelligenceDto, UpdateFactDto } from './intelligence.dto.js';
import { IntelligenceReadService } from './intelligence.read.service.js';

@ApiTags('intelligence')
@ApiBearerAuth()
@Controller('v1')
export class IntelligenceController {
  constructor(private readonly intel: IntelligenceReadService) {}

  /** "What you need to know": the document's facts, each with the passage that states it. */
  @Get('documents/:id/intelligence')
  @ApiOkResponse({ type: IntelligenceDto })
  forDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<IntelligenceDto> {
    return this.intel.forDocument(user.id, id);
  }

  /** Confirm, dismiss or correct a fact. The owner's verdict survives re-extraction. */
  @Patch('facts/:id')
  @ApiOkResponse({ type: FactDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateFactDto,
  ): Promise<FactDto> {
    return this.intel.update(user.id, id, body);
  }
}
