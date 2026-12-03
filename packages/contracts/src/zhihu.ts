import type { DeliveryState } from './index';
import { z } from 'zod';

export const zhihuOptionsSchema = z
  .object({
    creationStatement: z
      .enum(['spoiler', 'medical_advice', 'fictional_creation', 'contain_finance', 'ai_creation'])
      .nullable()
      .default(null),
    commentPermission: z.enum(['all', 'nobody', 'followee', 'censor', 'follower']).default('all'),
    tableOfContentsEnabled: z.boolean().default(false),
  })
  .strict();
export type ZhihuArticleOptions = z.infer<typeof zhihuOptionsSchema>;

export type ZhihuAccount = {
  id: string;
  name: string;
  appKey: string;
  credentialVersion: number;
};

export type ZhihuPreview = {
  revisionId: string;
  version: number;
  title: string;
  account: Pick<ZhihuAccount, 'id' | 'name' | 'credentialVersion'>;
  html: string;
  options: ZhihuArticleOptions;
  coverExcluded: boolean;
  previewKey: string;
  canSubmit: boolean;
  problems: string[];
  existingDelivery: { id: string; state: DeliveryState } | null;
};
