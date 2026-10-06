import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import {
  NoteDto,
  NoteListDto,
  NoteQueryDto,
  ResearchDto,
  ResearchListDto,
  SaveNoteDto,
  SimilarListDto,
  StartResearchDto,
} from './research.dto.js';
import { ResearchService } from './research.service.js';

@ApiTags('research')
@ApiBearerAuth()
@Controller('v1')
export class ResearchController {
  constructor(private readonly research: ResearchService) {}

  /** Starts a report (RES-1). One at a time per user; a daily limit applies. */
  @RateLimit(LIMITS.researchStart)
  @Post('research')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: ResearchDto })
  start(@CurrentUser() user: AuthUser, @Body() body: StartResearchDto): Promise<ResearchDto> {
    return this.research.start(user.id, body);
  }

  @Get('research')
  @ApiOkResponse({ type: ResearchListDto })
  async list(@CurrentUser() user: AuthUser): Promise<ResearchListDto> {
    return { items: await this.research.list(user.id) };
  }

  @Get('research/:id')
  @ApiOkResponse({ type: ResearchDto })
  get(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ResearchDto> {
    return this.research.get(user.id, id);
  }

  @Post('research/:id/cancel')
  @HttpCode(200)
  @ApiOkResponse({ type: ResearchDto })
  cancel(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ResearchDto> {
    return this.research.cancel(user.id, id);
  }

  @Post('research/:id/retry')
  @HttpCode(200)
  @ApiOkResponse({ type: ResearchDto })
  retry(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ResearchDto> {
    return this.research.retry(user.id, id);
  }

  @Post('research/:id/background')
  @HttpCode(200)
  @ApiOkResponse({ type: ResearchDto })
  background(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ResearchDto> {
    return this.research.background(user.id, id);
  }

  @Post('research/:id/note')
  @HttpCode(201)
  @ApiOkResponse({ type: NoteDto })
  saveNote(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SaveNoteDto,
  ): Promise<NoteDto> {
    return this.research.saveNote(user.id, id, body.title);
  }

  /** RES-6: the finished report as a PDF (no original documents attached). */
  @RateLimit(LIMITS.pdf)
  @Get('research/:id/pdf')
  @ApiProduces('application/pdf')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, body } = await this.research.pdf(user.id, id);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader(
      'content-disposition',
      `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('cache-control', 'private, no-store');
    res.send(body);
  }

  @Get('research-notes')
  @ApiOkResponse({ type: NoteListDto })
  async notes(@CurrentUser() user: AuthUser, @Query() query: NoteQueryDto): Promise<NoteListDto> {
    return { items: await this.research.notes(user.id, query.q) };
  }

  @Delete('research-notes/:id')
  @HttpCode(204)
  async deleteNote(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.research.deleteNote(user.id, id);
  }

  /** SRCH-12: "Similar documents" from the viewer summary sheet (OQ-20). */
  @RateLimit(LIMITS.similar)
  @Get('documents/:id/similar')
  @ApiOkResponse({ type: SimilarListDto })
  similar(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SimilarListDto> {
    return this.research.similar(user.id, id);
  }
}
