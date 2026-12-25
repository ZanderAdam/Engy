import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveDevEnv, SERVER_CONFIG_VARS } from './dev-env.mjs';

const DEV_FLAGS = ['PORT', 'ENGY_MODS_PORT', 'ENGY_DEBUG', 'ENGY_VOICE_DUMP'];

describe('resolveDevEnv', () => {
  describe('server config', () => {
    it('should cover every turbo dev pass-through var except the dev flags', () => {
      const turbo = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'));
      const passThrough = turbo.tasks.dev.passThroughEnv.filter(
        (name) => !DEV_FLAGS.includes(name),
      );

      assert.deepEqual([...SERVER_CONFIG_VARS].sort(), [...passThrough].sort());
    });

    it('should drop every server config var that only the parent shell sets', () => {
      const shellEnv = Object.fromEntries(SERVER_CONFIG_VARS.map((name) => [name, 'from-shell']));

      const env = resolveDevEnv(shellEnv, {});

      for (const name of SERVER_CONFIG_VARS) assert.equal(env[name], undefined, name);
    });

    it('should take a server config var from .dev.env over the parent shell', () => {
      const env = resolveDevEnv(
        { ENGY_LOGIN_MODE: 'none', AUTH_SECRET: 'prod-secret' },
        { ENGY_LOGIN_MODE: 'password', AUTH_SECRET: 'dev-secret' },
      );

      assert.equal(env.ENGY_LOGIN_MODE, 'password');
      assert.equal(env.AUTH_SECRET, 'dev-secret');
    });
  });

  describe('other vars', () => {
    it('should let the parent shell win over .dev.env', () => {
      const env = resolveDevEnv({ PORT: '4000' }, { PORT: '3000' });

      assert.equal(env.PORT, '4000');
    });

    it('should keep vars from either source', () => {
      const env = resolveDevEnv({ ENGY_DEBUG: '1', PATH: '/bin' }, { ENGY_VOICE_DUMP: '1' });

      assert.equal(env.ENGY_DEBUG, '1');
      assert.equal(env.PATH, '/bin');
      assert.equal(env.ENGY_VOICE_DUMP, '1');
    });
  });

  it('should never pass the GitHub token on', () => {
    const env = resolveDevEnv({ ENGY_GITHUB_TOKEN: 'shell' }, { ENGY_GITHUB_TOKEN: 'file' });

    assert.equal('ENGY_GITHUB_TOKEN' in env, false);
  });
});
