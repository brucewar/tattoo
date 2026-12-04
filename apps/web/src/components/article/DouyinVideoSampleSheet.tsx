import { lazy, Suspense, type RefObject } from 'react';
import { Sheet } from '../ui';

const DemoSample =
  import.meta.env.MODE === 'demo' ? lazy(() => import('../../demo/DouyinVideoSample')) : null;

export function DouyinVideoSampleSheet({
  opener,
  onClose,
}: {
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  return (
    DemoSample && (
      <Sheet open title="制作抖音视频" returnFocusRef={opener} footer={null} onCancel={onClose}>
        <Suspense fallback={<p role="status">正在加载样片…</p>}>
          <DemoSample />
        </Suspense>
      </Sheet>
    )
  );
}
