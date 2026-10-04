import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiFoundResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { DocumentDto } from './document.dto.js';
import {
  AddTagDto,
  BulkActionDto,
  BulkResponseDto,
  DocumentDetailDto,
  SuggestionActionDto,
  DocumentFileDto,
  SetCategoriesDto,
  ThumbnailQueryDto,
  UpdateDocumentDto,
} from './documents.dto.js';
import { DocumentsService } from './documents.service.js';

@ApiTags('documents')
@ApiBearerAuth()
@Controller('v1/documents')
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Post('bulk')
  @HttpCode(200)
  @ApiOkResponse({ type: BulkResponseDto })
  async bulk(@CurrentUser() u: AuthUser, @Body() body: BulkActionDto): Promise<BulkResponseDto> {
    return { results: await this.docs.bulk(u.id, body) };
  }

  @Get(':id')
  @ApiOkResponse({ type: DocumentDetailDto })
  detail(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<DocumentDetailDto> {
    return this.docs.detail(u.id, id);
  }

  @Patch(':id')
  @ApiOkResponse({ type: DocumentDto })
  async update(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateDocumentDto,
  ): Promise<DocumentDto> {
    return this.docs.update(u.id, id, body);
  }

  @Put(':id/categories')
  @ApiOkResponse({ type: DocumentDto })
  setCategories(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SetCategoriesDto,
  ): Promise<DocumentDto> {
    return this.docs.setCategories(u.id, id, body.categoryIds);
  }

  @Post(':id/retry')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: DocumentDto })
  retry(@CurrentUser() u: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<DocumentDto> {
    return this.docs.retry(u.id, id);
  }

  @Post(':id/keep-file-only')
  @HttpCode(200)
  @ApiOkResponse({ type: DocumentDto })
  keepFileOnly(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<DocumentDto> {
    return this.docs.keepFileOnly(u.id, id);
  }

  @Delete(':id')
  @HttpCode(202)
  @ApiAcceptedResponse({
    description: 'Deletion queued; the card disappears via sync when the purge finishes',
  })
  async remove(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<Record<string, never>> {
    await this.docs.delete(u.id, id);
    return {};
  }

  @Post(':id/tags')
  @ApiOkResponse({ type: DocumentDto })
  addTag(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: AddTagDto,
  ): Promise<DocumentDto> {
    return this.docs.addTag(u.id, id, body.name);
  }

  @Delete(':id/tags/:tagId')
  @ApiOkResponse({ type: DocumentDto })
  removeTag(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('tagId', new ParseUUIDPipe()) tagId: string,
  ): Promise<DocumentDto> {
    return this.docs.removeTag(u.id, id, tagId);
  }

  @Post(':id/suggestion')
  @HttpCode(200)
  @ApiOkResponse({ type: DocumentDto })
  suggestion(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SuggestionActionDto,
  ): Promise<DocumentDto> {
    return this.docs.resolveSuggestion(u.id, id, body);
  }

  @Get(':id/file')
  @ApiOkResponse({ type: DocumentFileDto })
  file(@CurrentUser() u: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<DocumentFileDto> {
    return this.docs.fileUrls(u.id, id);
  }

  @Post(':id/opened')
  @HttpCode(204)
  @ApiNoContentResponse()
  async opened(@CurrentUser() u: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.docs.markOpened(u.id, id);
  }

  @Get(':id/thumbnail')
  @ApiFoundResponse({ description: 'Redirects to a short-lived signed image URL' })
  async thumbnail(
    @CurrentUser() u: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: ThumbnailQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(302, await this.docs.thumbnailUrl(u.id, id, q.size ?? 'm'));
  }
}
