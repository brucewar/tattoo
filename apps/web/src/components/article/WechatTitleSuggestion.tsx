import { useEffect, useRef, useState } from 'react';
import { articleInput, type AiGenerationJob } from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest, requestId } from '../../api';
import { generationPending, useGenerationJob } from '../ai/Generation';
import { Alert, Button } from '../ui';

export function WechatTitleSuggestion({
  articleId,
  title,
  maxLength,
  disabled,
  onApply,
}: {
  articleId: string;
  title: string;
  maxLength: number;
  disabled: boolean;
  onApply: (title: string) => void;
}) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const submission = useRef<AbortController | null>(null);
  const pendingKey = useRef<string | null>(null);
  const { job, loading, error: readError, refresh } = useGenerationJob(jobId);
  const currentJob = job?.id === jobId ? job : null;
  const waiting =
    submitting ||
    loading ||
    Boolean(jobId && !readError && (!currentJob || generationPending(currentJob)));
  const result = currentJob?.state === 'SUCCEEDED' ? currentJob.result : undefined;
  const text = result?.type === 'text' ? result.text.trim() : '';
  const candidate =
    text &&
    text.length <= maxLength &&
    !/[\r\n\v\f\u0085\u2028\u2029]/u.test(text) &&
    articleInput.shape.title.safeParse(text).success
      ? text
      : null;
  const problem =
    submitError ||
    readError ||
    currentJob?.error ||
    (currentJob?.state === 'SUCCEEDED' && !candidate
      ? 'AI 未返回符合公众号限制的单行标题，请重新生成。'
      : '');

  useEffect(() => () => submission.current?.abort(), []);

  async function generate() {
    if (disabled || waiting || submission.current) return;
    if (title.length > 80000) {
      setSubmitError('原标题超过文字模型可处理的长度，请先手动缩短。');
      return;
    }
    const controller = new AbortController();
    submission.current = controller;
    const requestKey = pendingKey.current ?? requestId();
    pendingKey.current = requestKey;
    setSubmitting(true);
    setSubmitError('');
    setJobId(null);
    try {
      const next = await api<AiGenerationJob>('/ai/jobs', {
        method: 'POST',
        ...jsonRequest({
          requestKey,
          kind: 'REWRITE',
          articleId,
          sourceText: title,
          prompt: `请精简微信公众号文章标题，保留主题和关键实体。最多 ${maxLength} 个 UTF-16 代码单元，标点和空格也计入。只返回一行标题。`,
        }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      pendingKey.current = null;
      setJobId(next.id);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500)
        pendingKey.current = null;
      setSubmitError(errorMessage(failure));
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return (
    <>
      {problem && <Alert type="error" message={problem} />}
      {candidate && (
        <Alert
          message={candidate}
          action={
            <Button disabled={disabled || waiting} onClick={() => onApply(candidate)}>
              采用标题
            </Button>
          }
        />
      )}
      {readError ? (
        <Button disabled={disabled || waiting} onClick={refresh}>
          重新读取改写结果
        </Button>
      ) : (
        <Button disabled={disabled || waiting} loading={waiting} onClick={() => void generate()}>
          {candidate ? '重新生成标题' : 'AI 缩短标题'}
        </Button>
      )}
    </>
  );
}
