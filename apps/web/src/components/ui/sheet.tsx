import type { ComponentProps } from 'react';
import { XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';
import './sheet.css';

export const SheetRoot = DialogPrimitive.Root;
export const SheetTitle = DialogPrimitive.Title;
export const SheetDescription = DialogPrimitive.Description;

export function SheetContent({
  children,
  className,
  side = 'right',
  showCloseButton = true,
  overlayZIndex,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  side?: 'left' | 'right';
  showCloseButton?: boolean;
  overlayZIndex?: number;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="sheet-overlay"
        className="sheet-overlay"
        style={overlayZIndex === undefined ? undefined : { zIndex: overlayZIndex }}
      />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn('workspace-sheet', className)}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="sheet-close" className="sheet-close">
            <XIcon size={18} aria-hidden />
            <span className="sr-only">关闭面板</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
