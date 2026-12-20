'use client';

import { useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { MarkdownView } from '@/components/review/markdown-view';
import { hasOptionPreviews, previewOptionFor } from '@/components/questions/question-preview';
import { cn } from '@/lib/utils';

interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

interface QuestionCardProps {
  question: {
    id: number;
    header: string;
    question: string;
    options: QuestionOption[] | null;
    multiSelect: boolean | null;
  };
  answer: string;
  onAnswer: (value: string) => void;
  showHeader?: boolean;
}

function OptionText({ inputId, option }: { inputId: string; option: QuestionOption }) {
  return (
    <div className="flex flex-col gap-0.5">
      <Label htmlFor={inputId} className="text-xs font-medium">
        {option.label}
      </Label>
      <span className="text-xs text-muted-foreground">{option.description}</span>
    </div>
  );
}

export function QuestionCard({ question, answer, onAnswer, showHeader = true }: QuestionCardProps) {
  const options = question.options ?? [];
  const isMultiSelect = question.multiSelect ?? false;
  const [otherText, setOtherText] = useState('');
  const showPreviewColumn = hasOptionPreviews(options);
  const previewOption = previewOptionFor(options, answer, isMultiSelect);

  function handleMultiToggle(label: string, checked: boolean) {
    const current = answer ? answer.split(', ') : [];
    const next = checked ? [...current, label] : current.filter((v) => v !== label);
    onAnswer(next.join(', '));
  }

  function handleOther(text: string) {
    setOtherText(text);
    onAnswer(text);
  }

  const idPrefix = `q${question.id}`;

  return (
    <div className="flex flex-col gap-4 rounded border border-border p-3 sm:flex-row">
      <div
        className={cn(
          'flex min-w-0 flex-col',
          showPreviewColumn ? 'sm:w-80 sm:shrink-0' : 'flex-1',
        )}
      >
        {showHeader && (
          <Badge variant="outline" className="mb-2 text-[10px]">
            {question.header}
          </Badge>
        )}
        <p className="mb-3 text-sm">{question.question}</p>

        {options.length > 0 && !isMultiSelect && (
          <RadioGroup value={answer} onValueChange={onAnswer} className="mb-3">
            {options.map((opt) => (
              <div key={opt.label} className="flex items-start gap-2">
                <RadioGroupItem value={opt.label} id={`${idPrefix}-${opt.label}`} />
                <OptionText inputId={`${idPrefix}-${opt.label}`} option={opt} />
              </div>
            ))}
          </RadioGroup>
        )}

        {options.length > 0 && isMultiSelect && (
          <div className="mb-3 flex flex-col gap-3">
            {options.map((opt) => {
              const selected = answer.split(', ').includes(opt.label);
              return (
                <div key={opt.label} className="flex items-start gap-2">
                  <Checkbox
                    id={`${idPrefix}-${opt.label}`}
                    checked={selected}
                    onCheckedChange={(checked) => handleMultiToggle(opt.label, !!checked)}
                  />
                  <OptionText inputId={`${idPrefix}-${opt.label}`} option={opt} />
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label className="text-xs">Other</Label>
          <Input
            placeholder="Type a custom answer..."
            value={otherText}
            onChange={(e) => handleOther(e.target.value)}
            className="text-xs"
          />
        </div>
      </div>

      {showPreviewColumn && (
        <div className="flex min-w-0 flex-col rounded border border-border bg-muted/50 p-3 sm:min-w-64 sm:flex-1">
          <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {previewOption ? `Preview: ${previewOption.label}` : 'Preview'}
          </p>
          {previewOption?.preview ? (
            <MarkdownView
              markdown={previewOption.preview}
              className="[&_.bn-inline-content]:max-w-[36rem]"
            />
          ) : (
            <p className="text-xs text-muted-foreground">No preview for this answer.</p>
          )}
        </div>
      )}
    </div>
  );
}
