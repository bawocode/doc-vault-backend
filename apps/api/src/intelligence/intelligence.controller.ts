import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import {
  FactDto,
  FactSearchQueryDto,
  FactSearchResponseDto,
  IntelligenceDto,
  IntelligenceQueryDto,
  UpdateFactDto,
} from './intelligence.dto.js';
import { FactSearchService } from './query/fact-search.service.js';
import { IntelligenceReadService } from './intelligence.read.service.js';

@ApiTags('intelligence')
@ApiBearerAuth()
@Controller('v1')
export class IntelligenceController {
  constructor(
    private readonly intel: IntelligenceReadService,
    private readonly facts: FactSearchService,
  ) {}

  /**
   * "Find anything": answers and matches from extracted facts, each with its passage. Fast (rules);
   * `deep=true` lets the model read the query when the rules aren't sure (seconds, on the local model).
   */
  @RateLimit(LIMITS.search)
  @Get('search/facts')
  @ApiOkResponse({ type: FactSearchResponseDto })
  searchFacts(@CurrentUser() user: AuthUser, @Query() q: FactSearchQueryDto): Promise<FactSearchResponseDto> {
    return this.facts.search(user.id, q.q, q.today ?? new Date().toISOString().slice(0, 10), q.deep ?? false);
  }

  /** "What you need to know": the document's facts, each with the passage that states it. */
  @Get('documents/:id/intelligence')
  @ApiOkResponse({ type: IntelligenceDto })
  forDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: IntelligenceQueryDto,
  ): Promise<IntelligenceDto> {
    return this.intel.forDocument(user.id, id, q.includeDismissed ?? false);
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
