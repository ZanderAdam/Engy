export type DepRow = { taskId: number; blockerTaskId: number };

export function buildAdjMap(deps: DepRow[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (const dep of deps) {
    const arr = map.get(dep.taskId) ?? [];
    arr.push(dep.blockerTaskId);
    map.set(dep.taskId, arr);
  }
  return map;
}

export function detectCycle(
  taskId: number,
  deps: number[],
  adjMap: Map<number, number[]>,
): boolean {
  const visited = new Set<number>();
  const stack = [...deps];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === taskId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    stack.push(...(adjMap.get(current) ?? []));
  }

  return false;
}

export function tasksThatWouldCreateCycle(
  taskId: number,
  tasks: { id: number; blockedBy: number[] }[],
): Set<number> {
  const adjMap = new Map(tasks.map((t) => [t.id, t.blockedBy]));
  const blocked = new Set<number>();
  for (const { id } of tasks) {
    if (detectCycle(taskId, [id], adjMap)) blocked.add(id);
  }
  blocked.delete(taskId);
  return blocked;
}
