interface PageSkeletonProps {
  label: string;
}

export function PageSkeleton({ label }: PageSkeletonProps) {
  return (
    <div role="status" aria-busy="true" className="mx-auto w-[95%] max-w-4xl space-y-4 py-8">
      <span className="sr-only">{label}</span>
      <div className="h-6 w-1/3 animate-pulse bg-muted" />
      <div className="h-8 w-full animate-pulse bg-muted/60" />
      <div className="h-40 w-full animate-pulse bg-muted/40" />
    </div>
  );
}
