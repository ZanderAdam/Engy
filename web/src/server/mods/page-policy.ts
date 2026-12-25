interface PagePolicyOptions {
  /** The origin of the mod host as the browser sees it. */
  modsOrigin: string;
  modId: string;
  internet: boolean;
  /** Null when there is no session, so Engy's origin is not known. */
  engyOrigin: string | null;
}

/**
 * The policy of every answer under `/m/<mod id>/`. All mods share one origin, so each source
 * carries the path of the mod: a page cannot request an outside site. Reaching another open mod
 * is an accepted limit, through its frame or, with `internet` on an https mod host, `https:`.
 */
export function modPagePolicy({
  modsOrigin,
  modId,
  internet,
  engyOrigin,
}: PagePolicyOptions): string {
  const ownPaths = (origin: string) => [`${origin}/m/${modId}`, `${origin}/m/${modId}/`];
  const own = ownPaths(modsOrigin);
  const local = [...own, 'data:', 'blob:'];
  const outside = internet ? ['https:', 'wss:'] : [];
  const directives = [
    ['default-src', ...local, ...outside],
    [
      'script-src',
      ...local,
      `${modsOrigin}/engy.js`,
      "'unsafe-inline'",
      "'unsafe-eval'",
      ...outside,
    ],
    ['style-src', ...local, "'unsafe-inline'", ...outside],
    ['connect-src', ...local, ...ownPaths(modsOrigin.replace(/^http/, 'ws')), ...outside],
    ['form-action', ...own],
    ['object-src', "'none'"],
  ];
  if (engyOrigin) directives.push(['frame-ancestors', engyOrigin]);
  return directives.map((directive) => directive.join(' ')).join('; ');
}
