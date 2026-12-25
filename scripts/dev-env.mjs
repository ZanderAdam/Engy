// An Engy agent terminal carries the prod daemon's config, so these come from .dev.env only.
export const SERVER_CONFIG_VARS = [
  'ENGY_DIR',
  'ENGY_SERVER_URL',
  'ENGY_BIND_HOST',
  'ENGY_AUTH_MODE',
  'ENGY_AUTH_TOKEN',
  'ENGY_ALLOWED_ORIGINS',
  'ENGY_MODS_URL',
  'ENGY_LOGIN_MODE',
  'ENGY_LOGIN_USER',
  'ENGY_LOGIN_PASSWORD',
  'AUTH_SECRET',
];

export function resolveDevEnv(shellEnv, devEnvFile) {
  // The daemon spawns agents, so it must not inherit the GitHub token. The web
  // dev script loads ../.dev.env itself (--env-file-if-exists), which is how web gets it.
  const { ENGY_GITHUB_TOKEN: _githubToken, ...env } = { ...devEnvFile, ...shellEnv };
  for (const name of SERVER_CONFIG_VARS) {
    if (name in devEnvFile) env[name] = devEnvFile[name];
    else delete env[name];
  }
  return env;
}
