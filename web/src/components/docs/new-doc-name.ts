export function withMarkdownExtension(name: string): string {
  return name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
}

export function isPathInside(dir: string, candidate: string): boolean {
  return candidate.startsWith(`${dir}/`);
}
