export function formatRelativeTime(date: string | number, now = Date.now()): string {
  const diffMs = now - new Date(date).getTime();
  const seconds = Math.floor(diffMs / 1000);

  if (seconds < 60) return 'just now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
