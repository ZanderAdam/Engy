import { z } from 'zod';

const head = { engy: z.literal(1), id: z.union([z.string(), z.number()]) };
const noParams = z.object({}).optional();
const pathParams = z.object({ path: z.string() });

const requestSchema = z.discriminatedUnion('method', [
  z.object({ ...head, method: z.literal('context'), params: noParams }),
  z.object({ ...head, method: z.literal('terminal.target'), params: noParams }),
  z.object({
    ...head,
    method: z.literal('terminal.send'),
    params: z.object({ text: z.string().min(1), submit: z.boolean().default(false) }),
  }),
  z.object({ ...head, method: z.literal('files.list'), params: pathParams }),
  z.object({ ...head, method: z.literal('files.read'), params: pathParams }),
  z.object({
    ...head,
    method: z.literal('files.write'),
    params: pathParams.extend({ base64: z.string() }),
  }),
  z.object({
    ...head,
    method: z.literal('tasks.create'),
    params: z.object({ title: z.string().min(1), description: z.string().optional() }),
  }),
]);

type BridgeRequest = z.infer<typeof requestSchema>;

export type BridgeMethods = {
  [M in BridgeRequest['method']]: (
    params: Extract<BridgeRequest, { method: M }>['params'],
  ) => unknown;
};

interface BridgeOptions {
  frame: () => Window | null;
  origin: string;
  methods: BridgeMethods;
}

function isCall(data: unknown): data is { id: string | number } {
  if (typeof data !== 'object' || data === null) return false;
  const { engy, id } = data as { engy?: unknown; id?: unknown };
  return engy === 1 && (typeof id === 'string' || typeof id === 'number');
}

export function createBridgeListener({ frame, origin, methods }: BridgeOptions) {
  return async (event: MessageEvent): Promise<void> => {
    const target = frame();
    if (!target || event.source !== target || event.origin !== origin) return;
    if (!isCall(event.data)) return;
    const { id } = event.data;
    const respond = (body: { ok: true; result: unknown } | { ok: false; error: string }) =>
      target.postMessage({ engy: 1, id, ...body }, origin);

    const parsed = requestSchema.safeParse(event.data);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ');
      respond({ ok: false, error: `Bad engy call (${issues}). Use the functions of /engy.js.` });
      return;
    }

    const { method, params } = parsed.data;
    const run = methods[method] as (params: unknown) => unknown;
    try {
      respond({ ok: true, result: (await run(params)) ?? null });
    } catch (err) {
      respond({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function postTarget(
  frame: Window | null | undefined,
  origin: string,
  target: unknown,
): void {
  frame?.postMessage({ engy: 1, event: 'target', data: target }, origin);
}
