import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Account, type Revision } from '@prisma/client';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  zhihuOptionsSchema,
  type DocumentNode,
  type ZhihuAccount,
  type ZhihuPreview,
} from '@tattoo/contracts';
import { AccountsService } from '../accounts/accounts.module';
import { AssetsService } from '../assets/assets.module';
import type { Config } from '../config';
import { inspectDocument } from '../content/document';
import { Database } from '../database';
import { SecretBox } from '../security';
import type { PlatformExecutionGuard } from '../platforms/draft-adapter';
import { PlatformError } from '../platforms/platform-error';
import { ZhihuProvider, type ZhihuImage } from '../platforms/zhihu/provider';
import {
  renderZhihuArticle,
  ZHIHU_RENDER_VERSION,
  zhihuProblems,
} from '../platforms/zhihu/renderer';
import { deliveryTargetInput, parse } from './publishing.dto';

export const ZHIHU_ACTION = 'publish_article';
const displayName = z.string().trim().min(1).max(60);
const credential = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/, '请输入有效的知乎凭证');
const createAccountInput = z
  .object({ name: displayName, appKey: credential, appSecret: credential })
  .strict();
const updateAccountInput = z
  .object({ name: displayName.optional(), appSecret: credential.optional() })
  .strict()
  .refine((input) => input.name || input.appSecret, '请填写名称或新密钥');
const previewInput = deliveryTargetInput.extend({ options: zhihuOptionsSchema.default({}) });
const publishInput = previewInput.extend({
  previewKey: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
});
const approvalSchema = z.object({
  previewKey: z.string().regex(/^[a-f0-9]{64}$/),
  credentialVersion: z.number().int().positive(),
  options: zhihuOptionsSchema,
});
const accountSelect = { id: true, name: true, appId: true, credentialVersion: true };
function publicAccount(
  row: Pick<Account, 'id' | 'name' | 'appId' | 'credentialVersion'>,
): ZhihuAccount {
  return {
    id: row.id,
    name: row.name,
    appKey: row.appId,
    credentialVersion: row.credentialVersion,
  };
}

@Injectable()
export class ZhihuPublishing {
  private readonly secrets: SecretBox;
  constructor(
    private readonly database: Database,
    private readonly accounts: AccountsService,
    private readonly assets: AssetsService,
    private readonly provider: ZhihuProvider,
    @Inject('APP_CONFIG') private readonly config: Config,
  ) {
    this.secrets = new SecretBox(config.APP_ENCRYPTION_KEY);
  }

  async listAccounts() {
    return (
      await this.database.account.findMany({
        where: { platform: 'zhihu' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: accountSelect,
      })
    ).map(publicAccount);
  }

  async createAccount(body: unknown) {
    const input = parse(createAccountInput, body);
    try {
      const row = await this.database.account.create({
        data: {
          platform: 'zhihu',
          name: input.name,
          appId: input.appKey,
          secretEncrypted: this.secrets.encrypt(input.appSecret),
          capabilities: {},
        },
        select: accountSelect,
      });
      return publicAccount(row);
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002')
        throw new ConflictException('该知乎 App Key 已配置');
      throw error;
    }
  }

  async updateAccount(id: string, body: unknown) {
    const input = parse(updateAccountInput, body);
    return this.accounts.withLockedAccount(
      id,
      async (_account, guard) =>
        this.database.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${id}::uuid AND platform = 'zhihu' FOR UPDATE`;
          if (
            input.appSecret &&
            (await tx.delivery.count({
              where: { accountId: id, state: { in: ['QUEUED', 'RUNNING'] } },
            }))
          )
            throw new ConflictException('请在该账号的发布任务结束后更换凭证');
          guard.assertActive();
          return publicAccount(
            await tx.account.update({
              where: { id },
              data: {
                ...(input.name ? { name: input.name } : {}),
                ...(input.appSecret
                  ? {
                      secretEncrypted: this.secrets.encrypt(input.appSecret),
                      credentialVersion: { increment: 1 },
                    }
                  : {}),
              },
              select: accountSelect,
            }),
          );
        }),
      'zhihu',
    );
  }

  preview(body: unknown) {
    return this.buildPreview(parse(previewInput, body), this.database, true);
  }

  private async buildPreview(
    input: z.infer<typeof previewInput>,
    database: Prisma.TransactionClient,
    checkFiles: boolean,
  ): Promise<ZhihuPreview> {
    const key = { revisionId: input.revisionId, accountId: input.accountId, action: ZHIHU_ACTION };
    const [revision, account, existing] = await Promise.all([
      database.revision.findFirst({
        where: { id: input.revisionId, article: { isTest: false } },
      }),
      database.account.findFirst({
        where: { id: input.accountId, platform: 'zhihu' },
        select: accountSelect,
      }),
      database.delivery.findUnique({
        where: { revisionId_accountId_action: key },
        select: { id: true, state: true, updatedAt: true },
      }),
    ]);
    if (!revision) throw new NotFoundException('已保存的文章修订不存在');
    if (!account) throw new NotFoundException('知乎账号不存在');
    const doc = revision.document as unknown as DocumentNode;
    const html = renderZhihuArticle(doc);
    const assetIds = inspectDocument(doc).assetIds;
    const problems = zhihuProblems(revision.title, doc);
    if (!this.config.REMOTE_WRITES_ENABLED)
      problems.push('请在部署配置中启用 REMOTE_WRITES_ENABLED 后重启 API 和 Worker。');
    if (checkFiles)
      for (const id of assetIds) {
        try {
          await this.assets.getFile(id);
        } catch {
          problems.push('正文图片无法读取，请检查保存的素材。');
          break;
        }
      }
    const previewKey = createHmac('sha256', this.config.APP_ENCRYPTION_KEY)
      .update(
        JSON.stringify([
          revision.id,
          revision.contentHash,
          account.id,
          account.name,
          account.credentialVersion,
          ZHIHU_RENDER_VERSION,
          input.options,
          existing?.state === 'FAILED' ? existing.updatedAt.toISOString() : null,
        ]),
      )
      .digest('hex');
    return {
      revisionId: revision.id,
      version: revision.version,
      title: revision.title,
      account: { id: account.id, name: account.name, credentialVersion: account.credentialVersion },
      html,
      options: input.options,
      coverExcluded: Boolean(revision.coverId && !assetIds.includes(revision.coverId)),
      previewKey,
      existingDelivery: existing ? { id: existing.id, state: existing.state } : null,
      problems,
      canSubmit: !problems.length && (!existing || existing.state === 'FAILED'),
    };
  }

  async submit(body: unknown, actor: string): Promise<string> {
    const { confirmed: _confirmed, previewKey, ...input } = parse(publishInput, body);
    const key = { accountId: input.accountId, revisionId: input.revisionId, action: ZHIHU_ACTION };
    return this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${input.accountId}::uuid AND platform = 'zhihu' FOR UPDATE`;
      const previous = await tx.delivery.findUnique({
        where: { revisionId_accountId_action: key },
      });
      const approved = approvalSchema.safeParse(previous?.artifact);
      if (previous && approved.success && approved.data.previewKey === previewKey) {
        if (JSON.stringify(approved.data.options) !== JSON.stringify(input.options))
          throw new ConflictException('发布参数已变化，请重新预览。');
        return previous.id;
      }
      const snapshot = await this.buildPreview(input, tx, false);
      if (snapshot.previewKey !== previewKey)
        throw new ConflictException('发布参数、账号或记录已改变，请重新预览并确认。');
      if (!snapshot.canSubmit) {
        if (previous && previous.state !== 'FAILED') return previous.id;
        throw new BadRequestException(snapshot.problems.join('；') || '不能发布此修订');
      }
      const approval = {
        previewKey,
        options: input.options,
        credentialVersion: snapshot.account.credentialVersion,
      };
      const message =
        '作者已预览并确认将修订 v' +
        snapshot.version +
        ' 公开发布到知乎账号「' +
        snapshot.account.name +
        '」。';
      if (previous) {
        const result = await tx.delivery.updateMany({
          where: { id: previous.id, state: 'FAILED', updatedAt: previous.updatedAt },
          data: {
            state: 'QUEUED',
            stage: '等待执行',
            renderVersion: ZHIHU_RENDER_VERSION,
            artifact: approval,
            submissionStartedAt: null,
            completedAt: null,
            heartbeatAt: null,
            executionId: null,
            error: null,
            resultSource: null,
            remoteId: null,
            platformResult: Prisma.DbNull,
          },
        });
        if (!result.count) throw new ConflictException('任务已变化，请重新预览');
        await tx.deliveryEvent.create({ data: { deliveryId: previous.id, actor, message } });
        return previous.id;
      }
      const delivery = await tx.delivery.create({
        data: {
          ...key,
          platform: 'zhihu',
          renderVersion: ZHIHU_RENDER_VERSION,
          artifact: approval,
          events: { create: { actor, message } },
        },
        select: { id: true },
      });
      return delivery.id;
    });
  }

  async prepare(
    revision: Revision,
    account: Account,
    artifact: Prisma.JsonValue | null,
    guard: PlatformExecutionGuard,
  ) {
    const approval = approvalSchema.parse(artifact);
    if (approval.credentialVersion !== account.credentialVersion)
      throw new PlatformError(
        'CREDENTIAL_CHANGED',
        '知乎凭证已更新，请重新预览并确认发布。',
        false,
      );
    const doc = revision.document as unknown as DocumentNode;
    const problems = zhihuProblems(revision.title, doc);
    if (problems.length) throw new PlatformError('INVALID_ARTICLE', problems.join('；'), false);
    const credentials = {
      appKey: account.appId,
      appSecret: this.secrets.decrypt(account.secretEncrypted),
    };
    const images = new Map<string, ZhihuImage>();
    for (const id of inspectDocument(doc).assetIds) {
      await guard.beforeRequest?.();
      const file = await this.assets.getFile(id);
      const bytes = await readFile(file.path);
      if (createHash('sha256').update(bytes).digest('hex') !== file.asset.sha256)
        throw new PlatformError(
          'IMAGE_CHANGED',
          '正文图片与保存的素材不一致，请检查素材后重试',
          false,
        );
      images.set(id, await this.provider.uploadImage(credentials, bytes, guard));
    }
    return {
      credentials,
      content: {
        title: revision.title,
        html: renderZhihuArticle(doc, images),
        ...approval.options,
      },
    };
  }

  publish(
    prepared: Awaited<ReturnType<ZhihuPublishing['prepare']>>,
    guard: PlatformExecutionGuard,
  ) {
    return this.provider.publishArticle(prepared.credentials, prepared.content, guard);
  }
}
