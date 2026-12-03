import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module';
import { AssetsModule } from '../assets/assets.module';
import { IdentityModule } from '../identity/identity.module';
import { WechatModule } from '../platforms/wechat.module';
import { DeliveriesController, TestDraftController } from './publishing.controller';
import { PublishingExecutor } from './publishing.executor';
import { PublishingService } from './publishing.service';

import { ZhihuProvider } from '../platforms/zhihu/provider';
import { ZhihuPublishing } from './zhihu.service';
import { ZhihuController } from './zhihu.controller';

export { PublishingService } from './publishing.service';
export { WORKER_LOCK } from './publishing.constants';

@Module({
  imports: [IdentityModule, AccountsModule, AssetsModule, WechatModule],
  providers: [
    PublishingService,
    PublishingExecutor,
    ZhihuPublishing,
    { provide: ZhihuProvider, useFactory: () => new ZhihuProvider() },
  ],
  controllers: [TestDraftController, DeliveriesController, ZhihuController],
  exports: [PublishingService],
})
export class PublishingModule {}
