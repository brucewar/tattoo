import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AssetsModule } from '../assets/assets.module';
import { IdentityModule } from '../identity/identity.module';
import { DouyinVideoController } from './controller';
import { DouyinVideoService } from './service';

@Module({
  imports: [AiModule, AssetsModule, IdentityModule],
  providers: [DouyinVideoService],
  controllers: [DouyinVideoController],
  exports: [DouyinVideoService],
})
export class DouyinVideoModule {}
