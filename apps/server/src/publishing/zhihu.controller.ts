import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SessionGuard } from '../identity/identity.module';
import { PublishingService } from './publishing.service';
import type { ActorRequest } from './publishing.dto';
import { ZhihuPublishing } from './zhihu.service';

@Controller('zhihu')
@UseGuards(SessionGuard)
export class ZhihuController {
  constructor(
    private readonly zhihu: ZhihuPublishing,
    private readonly publishing: PublishingService,
  ) {}

  @Get('accounts') async list() {
    return { data: await this.zhihu.listAccounts() };
  }
  @Post('accounts') async create(@Body() body: unknown) {
    return { data: await this.zhihu.createAccount(body) };
  }
  @Patch('accounts/:id') async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.zhihu.updateAccount(id, body) };
  }
  @Post('preview') async preview(@Body() body: unknown) {
    return { data: await this.zhihu.preview(body) };
  }
  @Post('publish') async publish(@Body() body: unknown, @Req() request: ActorRequest) {
    const id = await this.zhihu.submit(body, request.user.email);
    return { data: await this.publishing.get(id) };
  }
}
