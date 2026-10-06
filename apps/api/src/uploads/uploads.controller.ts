import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import {
  CompleteUploadResponseDto,
  InitiateUploadDto,
  InitiateUploadResponseDto,
  PartNumbersDto,
  PartsResponseDto,
  UploadStatusDto,
} from './uploads.dto.js';
import { UploadsService } from './uploads.service.js';

@ApiTags('uploads')
@ApiBearerAuth()
@Controller('v1/uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  /** 201 with presigned parts for a new upload; 200 for a duplicate (same bytes already in the library). */
  @RateLimit(LIMITS.uploadInitiate)
  @Post()
  @ApiCreatedResponse({ type: InitiateUploadResponseDto })
  @ApiOkResponse({ type: InitiateUploadResponseDto })
  async initiate(
    @CurrentUser() user: AuthUser,
    @Body() body: InitiateUploadDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<InitiateUploadResponseDto> {
    const r = await this.uploads.initiate(user.id, body);
    res.status(r.status === 'upload' ? 201 : 200);
    return r;
  }

  @Get(':id')
  @ApiOkResponse({ type: UploadStatusDto })
  status(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<UploadStatusDto> {
    return this.uploads.status(user.id, id);
  }

  @Post(':id/parts')
  @HttpCode(200)
  @ApiOkResponse({ type: PartsResponseDto })
  async parts(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PartNumbersDto,
  ): Promise<PartsResponseDto> {
    return { parts: await this.uploads.presignParts(user.id, id, body.partNumbers) };
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ApiOkResponse({ type: CompleteUploadResponseDto })
  async complete(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CompleteUploadResponseDto> {
    return { document: await this.uploads.complete(user.id, id) };
  }

  @Delete(':id')
  @HttpCode(204)
  abort(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    return this.uploads.abort(user.id, id);
  }
}
