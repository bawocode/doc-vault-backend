import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import {
  AskDto,
  ConversationDetailDto,
  ConversationDto,
  ConversationListDto,
  ConversationListQueryDto,
  CreateConversationDto,
  FeedbackDto,
  AskSuggestionsDto,
} from './answers.dto.js';
import { type AskEvent, AnswersService } from './answers.service.js';

const HEARTBEAT_MS = 15_000;

/** Ask (api-contract §Ask, data-flows §8–10). */
@ApiTags('ask')
@ApiBearerAuth()
@Controller('v1')
export class ConversationsController {
  constructor(private readonly answers: AnswersService) {}

  @Get('ask/suggestions')
  @ApiOkResponse({ type: AskSuggestionsDto })
  suggestions(@CurrentUser() u: AuthUser): Promise<AskSuggestionsDto> {
    return this.answers.suggestions(u.id);
  }

  @Post('conversations')
  @ApiCreatedResponse({ type: ConversationDto })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateConversationDto): Promise<ConversationDto> {
    return this.answers.createConversation(u.id, dto);
  }

  @Get('conversations')
  @ApiOkResponse({ type: ConversationListDto })
  list(@CurrentUser() u: AuthUser, @Query() q: ConversationListQueryDto): Promise<ConversationListDto> {
    return this.answers.listConversations(u.id, q.cursor);
  }

  @Get('conversations/:id')
  @ApiOkResponse({ type: ConversationDetailDto })
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<ConversationDetailDto> {
    return this.answers.getConversation(u.id, id);
  }

  @Delete('conversations/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.answers.deleteConversation(u.id, id);
  }

  /**
   * Streams the answer (ask-stream.schema.json). Validation and "not found" are ordinary HTTP errors,
   * decided before the stream opens; after that, failures arrive as an `error` event. Closing the
   * connection stops generation and saves the partial answer (ASK-8).
   */
  @RateLimit(LIMITS.ask)
  @Post('conversations/:id/messages')
  @ApiProduces('text/event-stream')
  @ApiOkResponse({
    description: 'text/event-stream; events per packages/contracts/schemas/ask-stream.schema.json',
  })
  async ask(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AskDto,
    @Res() res: Response,
  ): Promise<void> {
    const prepared = await this.answers.prepare(u.id, id, dto);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const write = (e: AskEvent) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    if (prepared.kind === 'replay') {
      prepared.events.forEach(write);
      res.end();
      return;
    }
    const ctrl = new AbortController();
    // The response's close (not the request's, which fires once the body is read) means the client left.
    const onClose = () => {
      if (!res.writableFinished) ctrl.abort(new Error('client disconnected'));
    };
    res.on('close', onClose);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    try {
      await this.answers.run(prepared, write, ctrl.signal);
    } finally {
      clearInterval(heartbeat);
      res.off('close', onClose);
      if (!res.writableEnded) res.end();
    }
  }

  @Post('messages/:id/feedback')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  feedback(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FeedbackDto,
  ): Promise<void> {
    return this.answers.feedback(u.id, id, dto);
  }
}
