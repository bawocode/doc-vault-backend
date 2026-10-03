import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { LexicalIndex } from './lexical-index.js';
import { SearchQueryDto, SearchResponseDto } from './search.dto.js';

@ApiTags('search')
@ApiBearerAuth()
@Controller('v1/search')
export class SearchController {
  constructor(private readonly lexical: LexicalIndex) {}

  /** Search Mode A, server keyword part (ADR-0002): called on every keystroke, previous call cancelled. */
  @Get('lexical')
  @ApiOkResponse({ type: SearchResponseDto })
  lexicalSearch(@CurrentUser() u: AuthUser, @Query() q: SearchQueryDto): Promise<SearchResponseDto> {
    return this.lexical.search(u.id, q);
  }
}
