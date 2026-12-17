import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { SessionGuard } from '../identity/identity.module';
import { DouyinVideoService } from './service';

@Controller('articles/:articleId/revisions/:revisionId/douyin')
@UseGuards(SessionGuard)
export class DouyinVideoController {
  constructor(private readonly videos: DouyinVideoService) {}

  @Get() async get(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
  ) {
    return { data: await this.videos.get(article, revision) };
  }
  @Post('script') async generate(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Body() body: unknown,
  ) {
    return { data: await this.videos.generate(article, revision, body) };
  }
  @Patch() async save(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Body() body: unknown,
  ) {
    return { data: await this.videos.save(article, revision, body) };
  }
  @Post('render') async render(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Body() body: unknown,
  ) {
    return { data: await this.videos.render(article, revision, body) };
  }
  @Post('scenes/:index/generate') async generateClip(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Param('index', ParseIntPipe) index: number,
    @Body() body: unknown,
  ) {
    return { data: await this.videos.generateClip(article, revision, index, body) };
  }

  @Post('scenes/:index/narration') async generateNarration(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Param('index', ParseIntPipe) index: number,
    @Body() body: unknown,
  ) {
    return { data: await this.videos.generateNarration(article, revision, index, body) };
  }

  @Get('narration/:attemptId') async narration(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Res() response: Response,
  ) {
    this.sendMedia(
      response,
      await this.videos.narrationFile(article, revision, attemptId),
      'audio/wav',
    );
  }

  @Get('clips/:attemptId') async clip(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Res() response: Response,
  ) {
    this.sendMedia(response, await this.videos.clipFile(article, revision, attemptId), 'video/mp4');
  }

  @Get('files/:artifactId') async file(
    @Param('articleId', ParseUUIDPipe) article: string,
    @Param('revisionId', ParseUUIDPipe) revision: string,
    @Param('artifactId', ParseUUIDPipe) artifact: string,
    @Query('download') download: string | undefined,
    @Res() response: Response,
  ) {
    const file = await this.videos.videoFile(article, revision, artifact);
    if (download === '1')
      response.attachment(file.title.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_') + '.mp4');
    this.sendMedia(response, file.path, 'video/mp4');
  }

  private sendMedia(response: Response, path: string, type: string) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'private, no-store');
    response.type(type);
    // Express handles byte ranges, conditional requests and backpressure for HTML video playback.
    response.sendFile(path, { cacheControl: false }, (error) => {
      if (error && !response.headersSent)
        response.status((error as { status?: number }).status ?? 404).end();
      else if (error) response.destroy();
    });
  }
}
