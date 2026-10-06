import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { LexicalIndex } from './lexical-index.js';
import { SearchQueryDto, SearchResponseDto, SemanticQueryDto, SemanticResponseDto } from './search.dto.js';
import { VectorIndex } from './vector-index.js';

@ApiTags('search')
@ApiBearerAuth()
@Controller('v1/search')
export class SearchController {
  constructor(
    private readonly lexical: LexicalIndex,
    private readonly vectors: VectorIndex,
  ) {}

  /** Search Mode A, server keyword part (ADR-0002): called on every keystroke, previous call cancelled. */
  @RateLimit(LIMITS.search)
  @Get('lexical')
  @ApiOkResponse({ type: SearchResponseDto })
  lexicalSearch(@CurrentUser() u: AuthUser, @Query() q: SearchQueryDto): Promise<SearchResponseDto> {
    return this.lexical.search(u.id, q);
  }

  /** Search Mode A, "Related by meaning" tail (ADR-0002): called after a 250 ms pause, excluding rows shown. */
  @RateLimit(LIMITS.semantic)
  @Get('semantic')
  @ApiOkResponse({ type: SemanticResponseDto })
  semanticSearch(@CurrentUser() u: AuthUser, @Query() q: SemanticQueryDto): Promise<SemanticResponseDto> {
    return this.vectors.search(u.id, q, q.exclude ?? []);
  }
}
