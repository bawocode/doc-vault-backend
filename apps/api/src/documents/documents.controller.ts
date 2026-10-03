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
  DocumentDetailDto,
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
    if (body.title === undefined) return (await this.docs.detail(u.id, id)) as DocumentDto;
    return this.docs.rename(u.id, id, body.title);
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
