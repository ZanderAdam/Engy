interface PreviewOption {
  label: string;
  preview?: string;
}

export function previewOptionFor(
  options: readonly PreviewOption[],
  answer: string,
  multiSelect: boolean,
): PreviewOption | undefined {
  if (answer === '') return options.find((option) => option.preview);
  const chosen = multiSelect ? answer.split(', ') : [answer];
  const chosenWithPreview = chosen
    .map((label) => options.find((option) => option.label === label && option.preview))
    .filter((option) => option !== undefined);
  return chosenWithPreview.at(-1);
}

export function hasOptionPreviews(options: readonly PreviewOption[] | null): boolean {
  return options?.some((option) => option.preview) ?? false;
}
