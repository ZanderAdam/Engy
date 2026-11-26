export function MenuItemLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <span className="flex flex-col">
      {label}
      {hint && <span className="text-[10px] text-muted-foreground">{hint}</span>}
    </span>
  );
}
