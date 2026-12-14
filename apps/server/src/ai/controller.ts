import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  StreamableFile,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SessionGuard } from '../identity/identity.module';
import { AiService } from './service';

@Controller('ai')
@UseGuards(SessionGuard)
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get('models') async models() {
    return { data: await this.ai.listModels() };
  }
  @Put('models/:capability') async saveModel(
    @Param('capability') capability: string,
    @Body() body: unknown,
  ) {
    return { data: await this.ai.saveModel(capability, body) };
  }
  @Delete('models/video') async removeVideoModel() {
    return { data: await this.ai.removeMediaModel('video') };
  }
  @Delete('models/speech') async removeSpeechModel() {
    return { data: await this.ai.removeMediaModel('speech') };
  }
  @Post('models/speech/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async previewSpeech() {
    return new StreamableFile(await this.ai.previewSpeech(), { type: 'audio/mpeg' });
  }
  @Post('jobs') async create(@Body() body: unknown) {
    return { data: await this.ai.createJob(body) };
  }
  @Get('jobs') async list(@Query() query: unknown) {
    return { data: await this.ai.listJobs(query) };
  }
  @Get('jobs/:id') async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.ai.getJob(id) };
  }
}
