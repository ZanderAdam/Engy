'use client';

import { RiCloseLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { Point } from './viewport';

const WIDTH_PX = 288;

interface MarkInputProps {
  /** Place in the stage, in CSS pixels. Absent on a phone: docked above the keyboard. */
  at?: Point;
  placeholder: string;
  value: string;
  attach: (node: HTMLInputElement | null) => void;
  onChange: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

export function MarkInput({
  at,
  placeholder,
  value,
  attach,
  onChange,
  onCommit,
  onCancel,
}: MarkInputProps) {
  return (
    <div
      className={cn(
        'absolute z-10 flex items-center gap-1 bg-popover p-1 ring-1 ring-foreground/10',
        !at && 'inset-x-0 bottom-0',
      )}
      style={
        at && {
          width: WIDTH_PX,
          maxWidth: '100%',
          left: `clamp(0px, ${at.x}px, calc(100% - ${WIDTH_PX}px))`,
          top: `clamp(0px, ${at.y + 14}px, calc(100% - 3rem))`,
        }
      }
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <Input
        ref={attach}
        autoFocus
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        maxLength={500}
        enterKeyHint="done"
        className="min-w-0 flex-1 text-base select-text md:text-xs pointer-coarse:h-10 pointer-coarse:text-base"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) onCommit();
          if (event.key === 'Escape') {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <Button size="sm" className="pointer-coarse:h-10" disabled={!value.trim()} onClick={onCommit}>
        Save
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="pointer-coarse:size-10"
        aria-label="Cancel"
        onClick={onCancel}
      >
        <RiCloseLine />
      </Button>
    </div>
  );
}
