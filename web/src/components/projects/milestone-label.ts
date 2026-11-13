export function milestoneLabel(milestone: { num: number; title: string }): string {
  return `M${milestone.num} ${milestone.title}`;
}
