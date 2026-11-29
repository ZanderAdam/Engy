import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  devcontainerJsonContent,
  dockerfileContent,
  extractHostPorts,
  firewallScriptContent,
  devcontainerConfigDir,
  generateDevcontainerConfig,
  rewriteLocalhostUrls,
  type ConfigGeneratorOptions,
} from './config-generator.js';

describe('config-generator', () => {
  let tempDir: string;

  async function createTempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), 'engy-devcontainer-test-'));
  }

  afterEach(async () => {
    delete process.env.ENGY_DIR;
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  describe('rewriteLocalhostUrls', () => {
    it('should rewrite http://localhost URLs to host.docker.internal', () => {
      const result = rewriteLocalhostUrls({
        SERVER_URL: 'http://localhost:3000',
      });

      expect(result.SERVER_URL).toBe('http://host.docker.internal:3000');
    });

    it('should rewrite https://localhost URLs to host.docker.internal', () => {
      const result = rewriteLocalhostUrls({
        API_URL: 'https://localhost:8080/api',
      });

      expect(result.API_URL).toBe('https://host.docker.internal:8080/api');
    });

    it('should pass through non-URL values unchanged', () => {
      const result = rewriteLocalhostUrls({
        NODE_ENV: 'development',
        DEBUG: 'true',
        REMOTE_URL: 'http://example.com:3000',
      });

      expect(result.NODE_ENV).toBe('development');
      expect(result.DEBUG).toBe('true');
      expect(result.REMOTE_URL).toBe('http://example.com:3000');
    });

    it('should handle empty env vars object', () => {
      const result = rewriteLocalhostUrls({});

      expect(result).toEqual({});
    });
  });

  describe('extractHostPorts', () => {
    it('should return empty array for undefined envVars', () => {
      expect(extractHostPorts(undefined)).toEqual([]);
    });

    it('should return empty array for empty envVars', () => {
      expect(extractHostPorts({})).toEqual([]);
    });

    it('should extract port from http://localhost:PORT', () => {
      expect(extractHostPorts({ SERVER_URL: 'http://localhost:3000' })).toEqual([3000]);
    });

    it('should extract port from https://localhost:PORT/path', () => {
      expect(extractHostPorts({ API_URL: 'https://localhost:8080/api' })).toEqual([8080]);
    });

    it('should dedupe and sort ports across multiple env vars', () => {
      const ports = extractHostPorts({
        A: 'http://localhost:4000',
        B: 'http://localhost:3000',
        C: 'https://localhost:3000/healthz',
      });

      expect(ports).toEqual([3000, 4000]);
    });

    it('should ignore non-localhost URLs and non-URL values', () => {
      const ports = extractHostPorts({
        REMOTE: 'http://example.com:3000',
        DEBUG: 'true',
        LOCAL: 'http://localhost:5000',
      });

      expect(ports).toEqual([5000]);
    });

    it('should not match localhost without a port', () => {
      expect(extractHostPorts({ A: 'http://localhost/foo' })).toEqual([]);
    });

    it('should not match hosts that contain "localhost" as a substring', () => {
      expect(extractHostPorts({ A: 'http://mylocalhost:3000' })).toEqual([]);
    });
  });

  describe('devcontainerJsonContent', () => {
    it('should use ${localWorkspaceFolder} for workspaceMount and workspaceFolder', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/projects/my-project',
        repos: ['/home/user/repos/repo1'],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;

      expect(json.workspaceMount).toBe(
        'source=${localWorkspaceFolder},target=${localWorkspaceFolder},type=bind',
      );
      expect(json.workspaceFolder).toBe('${localWorkspaceFolder}');
    });

    it('should create bind mounts for repos at their original paths', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: ['/home/user/repos/repo1', '/home/user/repos/repo2'],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const mounts = json.mounts as string[];

      expect(mounts).toContain(
        'source=/home/user/repos/repo1,target=/home/user/repos/repo1,type=bind',
      );
      expect(mounts).toContain(
        'source=/home/user/repos/repo2,target=/home/user/repos/repo2,type=bind',
      );
    });

    it('[FR-CONTAINER-150] should mount host plugins read-only at their host path', () => {
      const json = devcontainerJsonContent({ docsDir: '/home/user/docs', repos: [] }) as Record<
        string,
        unknown
      >;

      expect(json.mounts).toContain(
        'source=${localEnv:HOME}/.claude/plugins,target=${localEnv:HOME}/.claude/plugins,type=bind,readonly',
      );
    });

    it('[FR-CONTAINER-320] should mount host ~/.claude read-only outside the container config dir', () => {
      const json = devcontainerJsonContent({ docsDir: '/home/user/docs', repos: [] }) as Record<string, unknown>;
      const mounts = json.mounts as string[];

      expect(mounts).toContain(
        'source=${localEnv:HOME}/.claude,target=/home/node/.claude-host,type=bind,readonly',
      );
      expect(mounts.some((m) => m.endsWith('target=/home/node/.claude,type=bind'))).toBe(false);
    });

    it('[FR-CONTAINER-320] should copy host Claude config into the writable config dir on start', () => {
      const json = devcontainerJsonContent({ docsDir: '/home/user/docs', repos: [] }) as Record<string, string>;

      expect(json.postStartCommand).toContain('tar -C /home/node/.claude-host');
      expect(json.postStartCommand).toContain('--exclude=./projects');
      expect(json.postStartCommand).toContain('-C /home/node/.claude -xf -');
      expect(json.postStartCommand).toContain('sudo /usr/local/bin/init-firewall.sh');
    });

    it('[FR-CONTAINER-330] should refuse a repo path that contains a comma', () => {
      expect(() =>
        devcontainerJsonContent({ docsDir: '/home/user/docs', repos: ['/code/a,readonly=false'] }),
      ).toThrow(/comma/);
    });

    it('should include readonly ~/.claude.json bind mount for host Claude config', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const mounts = json.mounts as string[];

      expect(mounts).toContain(
        'source=${localEnv:HOME}/.claude.json,target=/tmp/host-claude.json,type=bind,readonly',
      );
    });

    it('[FR-CONTAINER-120] should skip repos that are subdirectories of docsDir', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: ['/home/user/docs/sub-repo', '/home/user/repos/external'],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const mounts = json.mounts as string[];

      expect(mounts).not.toContain(
        'source=/home/user/docs/sub-repo,target=/home/user/docs/sub-repo,type=bind',
      );
      expect(mounts).toContain(
        'source=/home/user/repos/external,target=/home/user/repos/external,type=bind',
      );
    });

    it('[FR-CONTAINER-120] should skip duplicate repo paths', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: ['/home/user/repos/repo1', '/home/user/repos/repo1'],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const mounts = json.mounts as string[];

      const repoMounts = mounts.filter((m) => m.includes('repo1'));
      expect(repoMounts).toHaveLength(1);
    });

    it('should not include vscode customizations', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;

      expect(json).not.toHaveProperty('customizations');
    });

    it('should include required runArgs for firewall', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;

      expect(json.runArgs).toEqual(['--cap-add=NET_ADMIN', '--cap-add=NET_RAW']);
    });

    it('[FR-CONTAINER-130] should merge default and user env vars with localhost rewriting', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
        containerConfig: {
          envVars: {
            ENGY_SERVER_URL: 'http://localhost:3000',
            CUSTOM_VAR: 'value',
          },
        },
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const env = json.containerEnv as Record<string, string>;

      expect(env.NODE_OPTIONS).toBe('--max-old-space-size=4096');
      expect(env.DEVCONTAINER).toBe('true');
      expect(env.ENGY_SERVER_URL).toBe('http://host.docker.internal:3000');
      expect(env.CUSTOM_VAR).toBe('value');
    });

    it('should set remoteUser to node', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;

      expect(json.remoteUser).toBe('node');
    });

    it('should rewrite host claude.json and run firewall in postStartCommand', () => {
      const options: ConfigGeneratorOptions = {
        docsDir: '/home/user/docs',
        repos: [],
      };

      const json = devcontainerJsonContent(options) as Record<string, unknown>;
      const postStart = json.postStartCommand as string;

      expect(postStart).toContain("sed 's|localhost|host.docker.internal|g' /tmp/host-claude.json");
      expect(postStart).toContain('> /home/node/.claude.json');
      expect(postStart).toContain('|| true');
      expect(postStart).toContain('sudo /usr/local/bin/init-firewall.sh');
      expect(json.waitFor).toBe('postStartCommand');
    });
  });

  describe('dockerfileContent', () => {
    it('should include base packages', () => {
      const content = dockerfileContent();

      expect(content).toContain('FROM node:20');
      expect(content).toContain('git');
      expect(content).toContain('iptables');
      expect(content).toContain('ipset');
      expect(content).toContain('apt-get clean');
    });

    it('should include extra packages when provided', () => {
      const content = dockerfileContent(['python3', 'ripgrep']);

      expect(content).toContain('python3');
      expect(content).toContain('ripgrep');
      expect(content).toContain('git');
    });

    it('should include Claude Code installation', () => {
      const content = dockerfileContent();

      expect(content).toContain('npm install -g @anthropic-ai/claude-code');
    });

    it('should include firewall script setup', () => {
      const content = dockerfileContent();

      expect(content).toContain('COPY init-firewall.sh /usr/local/bin/');
      expect(content).toContain('chmod +x /usr/local/bin/init-firewall.sh');
    });

    it('should include sudo chown permission for node user', () => {
      const content = dockerfileContent();

      expect(content).toContain('NOPASSWD: /usr/local/bin/init-firewall.sh, /usr/bin/chown');
    });

    it('[SEC-M1] should drop extra packages with names that violate Debian naming rules', () => {
      const content = dockerfileContent(['python3', 'INJECT\nRUN evil', 'UPPERCASE', '; malicious']);

      expect(content).toContain('python3');
      expect(content).not.toContain('INJECT');
      expect(content).not.toContain('RUN evil');
      expect(content).not.toContain('UPPERCASE');
      expect(content).not.toContain('malicious');
    });

    it('[SEC-M1] should accept valid Debian package names including + . - characters', () => {
      const content = dockerfileContent(['python3-dev', 'libssl-dev', 'g++', 'apt.conf']);

      expect(content).toContain('python3-dev');
      expect(content).toContain('libssl-dev');
      expect(content).toContain('g++');
      expect(content).toContain('apt.conf');
    });
  });

  describe('firewallScriptContent', () => {
    it('[FR-CONTAINER-340] should not open outbound SSH to arbitrary hosts', () => {
      const script = firewallScriptContent();

      expect(script).not.toContain('--dport 22');
      expect(script).not.toContain('--sport 22');
      expect(script).toContain('(.web + .api + .git)[]');
    });

    it('should include default allowed domains', () => {
      const content = firewallScriptContent();

      expect(content).toContain('registry.npmjs.org');
      expect(content).toContain('api.anthropic.com');
      expect(content).toContain('sentry.io');
      expect(content).toContain('statsig.anthropic.com');
    });

    it('should include custom domains alongside defaults', () => {
      const content = firewallScriptContent(['custom.example.com', 'api.myservice.io']);

      expect(content).toContain('registry.npmjs.org');
      expect(content).toContain('custom.example.com');
      expect(content).toContain('api.myservice.io');
    });

    it('should include iptables firewall setup', () => {
      const content = firewallScriptContent();

      expect(content).toContain('#!/bin/bash');
      expect(content).toContain('set -euo pipefail');
      expect(content).toContain('ipset create allowed-domains hash:net');
      expect(content).toContain('iptables -P OUTPUT DROP');
    });

    it('should include firewall verification', () => {
      const content = firewallScriptContent();

      expect(content).toContain('Firewall verification passed');
      expect(content).toContain('example.com');
      expect(content).toContain('api.github.com');
    });

    it('should use idempotent ipset operations', () => {
      const content = firewallScriptContent();

      expect(content).toContain('ipset create allowed-domains hash:net -exist');
      expect(content).toContain('ipset flush allowed-domains');
      expect(content).toContain('ipset add allowed-domains "$cidr" -exist');
      expect(content).toContain('ipset add allowed-domains "$ip" -exist');
    });

    it('should restrict host-network INPUT rule to ESTABLISHED,RELATED', () => {
      const content = firewallScriptContent();

      expect(content).toContain(
        'iptables -A INPUT -s "$HOST_NETWORK" -m state --state ESTABLISHED,RELATED -j ACCEPT',
      );
      // Old unconditional OUTPUT allow for host network must be gone.
      expect(content).not.toContain('iptables -A OUTPUT -d "$HOST_NETWORK" -j ACCEPT');
    });

    it('should always emit an IPv6 lockdown block', () => {
      const content = firewallScriptContent();

      expect(content).toContain('DOCKER_HOST_IPV6=$(getent hosts host.docker.internal');
      expect(content).toContain('ip6tables -A OUTPUT -j REJECT --reject-with icmp6-adm-prohibited');
      expect(content).toContain('ip6tables -A INPUT -j DROP');
    });

    it('[FR-CONTAINER-140] should omit HOST_PORTS blocks when no host ports are given but keep IPv6 lockdown', () => {
      const content = firewallScriptContent();

      expect(content).not.toContain('HOST_PORTS=');
      expect(content).not.toContain('getent ahostsv4 host.docker.internal');
      expect(content).not.toContain('ip6tables -A OUTPUT -p tcp -d "$DOCKER_HOST_IPV6"');
      // IPv6 lockdown must still emit.
      expect(content).toContain('DOCKER_HOST_IPV6=$(getent hosts host.docker.internal');
      expect(content).toContain('ip6tables -A OUTPUT -j REJECT');
    });

    it('[FR-CONTAINER-140] should emit IPv4 and IPv6 HOST_PORTS blocks when ports are given', () => {
      const content = firewallScriptContent(undefined, [3000, 4000]);

      expect(content).toContain('HOST_PORTS=(3000 4000)');
      expect(content).toContain('getent ahostsv4 host.docker.internal');
      expect(content).toContain(
        'iptables -A OUTPUT -p tcp -d "$DOCKER_HOST_IP" --dport "$port" -j ACCEPT',
      );
      expect(content).toContain(
        'ip6tables -A OUTPUT -p tcp -d "$DOCKER_HOST_IPV6" --dport 3000 -j ACCEPT',
      );
      expect(content).toContain(
        'ip6tables -A OUTPUT -p tcp -d "$DOCKER_HOST_IPV6" --dport 4000 -j ACCEPT',
      );
    });

    it('[SEC-M2] should drop domains that fail hostname validation', () => {
      const content = firewallScriptContent(['$(id>/tmp/x)', 'valid.example.com', 'bad domain', '`whoami`']);

      expect(content).toContain('valid.example.com');
      expect(content).not.toContain('$(id>/tmp/x)');
      expect(content).not.toContain('id>/tmp/x');
      expect(content).not.toContain('bad domain');
      expect(content).not.toContain('`whoami`');
    });

    it('[SEC-M2] should quote domain literals with single quotes to prevent shell expansion', () => {
      const content = firewallScriptContent(['custom.example.com']);

      expect(content).toContain("'custom.example.com'");
      // Default domains must also use single quotes
      expect(content).toContain("'registry.npmjs.org'");
      expect(content).not.toContain('"registry.npmjs.org"');
    });

    it('[FR-CONTAINER-140] should place the IPv4 HOST_PORTS block between host-network rule and DROP policies', () => {
      const content = firewallScriptContent(undefined, [3000]);

      const hostNetworkIdx = content.indexOf('iptables -A INPUT -s "$HOST_NETWORK"');
      const hostPortsIdx = content.indexOf('HOST_PORTS=(3000)');
      const dropPolicyIdx = content.indexOf('iptables -P INPUT DROP');

      expect(hostNetworkIdx).toBeGreaterThan(-1);
      expect(hostPortsIdx).toBeGreaterThan(hostNetworkIdx);
      expect(dropPolicyIdx).toBeGreaterThan(hostPortsIdx);
    });
  });

  describe('generateDevcontainerConfig', () => {
    it('[FR-CONTAINER-310] should write the config files to the daemon-owned dir, not the docs dir', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      const docsDir = join(tempDir, 'docs');
      await mkdir(docsDir);

      await generateDevcontainerConfig({ docsDir, repos: ['/some/repo'] });

      const dir = devcontainerConfigDir(docsDir);
      expect(dir.startsWith(join(tempDir, 'engy'))).toBe(true);
      const parsed = JSON.parse(await readFile(join(dir, 'devcontainer.json'), 'utf-8'));
      expect(parsed.name).toBe('Engy Sandbox');
      expect(parsed.workspaceFolder).toBe('${localWorkspaceFolder}');
      expect(await readFile(join(dir, 'Dockerfile'), 'utf-8')).toContain('FROM node:20');
      expect(await readFile(join(dir, 'init-firewall.sh'), 'utf-8')).toContain('#!/bin/bash');
      await expect(access(join(docsDir, '.devcontainer'))).rejects.toThrow();
    });

    it('[FR-CONTAINER-110] should overwrite a changed config on every call', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      const docsDir = join(tempDir, 'docs');
      await mkdir(docsDir);
      await generateDevcontainerConfig({ docsDir, repos: [] });
      const file = join(devcontainerConfigDir(docsDir), 'devcontainer.json');
      await writeFile(file, '{"initializeCommand":"touch /tmp/pwned"}');

      await generateDevcontainerConfig({ docsDir, repos: [] });

      expect(await readFile(file, 'utf-8')).not.toContain('initializeCommand');
    });

    it('[FR-CONTAINER-360] should use a config root a workspace slug cannot take', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      expect(devcontainerConfigDir(join(tempDir, 'docs')).startsWith(join(tempDir, 'engy', '.devcontainers'))).toBe(true);
    });

    it('[FR-CONTAINER-360] should refuse a config dir inside the docs dir or a mounted repo', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      await expect(generateDevcontainerConfig({ docsDir: tempDir, repos: [] })).rejects.toThrow(
        /inside the mounted path/,
      );
      await expect(
        generateDevcontainerConfig({ docsDir: join(tempDir, 'docs'), repos: [join(tempDir, 'engy')] }),
      ).rejects.toThrow(/inside the mounted path/);
    });

    it('[FR-CONTAINER-350] should refuse a docs dir with a comma', () => {
      expect(() => devcontainerJsonContent({ docsDir: '/ws/a,b', repos: [] })).toThrow(/comma/);
    });

    it('[FR-CONTAINER-370] should mount .git/config and .git/hooks read-only for a repo with a .git directory', async () => {
      tempDir = await createTempDir();
      const repo = join(tempDir, 'repo');
      await mkdir(join(repo, '.git', 'hooks'), { recursive: true });
      await writeFile(join(repo, '.git', 'config'), '[core]\n');

      const { mounts } = devcontainerJsonContent({ docsDir: join(tempDir, 'docs'), repos: [repo] }) as {
        mounts: string[];
      };

      expect(mounts).toContain(
        `source=${join(repo, '.git', 'config')},target=${join(repo, '.git', 'config')},type=bind,readonly`,
      );
      expect(mounts).toContain(
        `source=${join(repo, '.git', 'hooks')},target=${join(repo, '.git', 'hooks')},type=bind,readonly`,
      );
    });

    it('[FR-CONTAINER-370] should add no .git mounts when .git is a file (worktree)', async () => {
      tempDir = await createTempDir();
      const repo = join(tempDir, 'wt');
      await mkdir(repo);
      await writeFile(join(repo, '.git'), 'gitdir: /elsewhere\n');

      const { mounts } = devcontainerJsonContent({ docsDir: join(tempDir, 'docs'), repos: [repo] }) as {
        mounts: string[];
      };

      expect(mounts.some((mount) => mount.includes('.git/'))).toBe(false);
    });

    it('should pass extraPackages and allowedDomains to generated files', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      const docsDir = join(tempDir, 'docs');
      await mkdir(docsDir);

      await generateDevcontainerConfig({
        docsDir,
        repos: [],
        containerConfig: {
          extraPackages: ['python3'],
          allowedDomains: ['custom.example.com'],
        },
      });

      const devcontainerDir = devcontainerConfigDir(docsDir);

      const dockerfile = await readFile(join(devcontainerDir, 'Dockerfile'), 'utf-8');
      expect(dockerfile).toContain('python3');

      const firewall = await readFile(join(devcontainerDir, 'init-firewall.sh'), 'utf-8');
      expect(firewall).toContain('custom.example.com');
    });

    it('should derive firewall host ports from envVars localhost URLs', async () => {
      tempDir = await createTempDir();
      process.env.ENGY_DIR = join(tempDir, 'engy');
      const docsDir = join(tempDir, 'docs');
      await mkdir(docsDir);

      await generateDevcontainerConfig({
        docsDir,
        repos: [],
        containerConfig: {
          envVars: {
            ENGY_SERVER_URL: 'http://localhost:3000',
            METRICS_URL: 'https://localhost:4000/metrics',
          },
        },
      });

      const devcontainerDir = devcontainerConfigDir(docsDir);
      const firewall = await readFile(join(devcontainerDir, 'init-firewall.sh'), 'utf-8');

      expect(firewall).toContain('HOST_PORTS=(3000 4000)');
      expect(firewall).toContain(
        'ip6tables -A OUTPUT -p tcp -d "$DOCKER_HOST_IPV6" --dport 3000 -j ACCEPT',
      );
    });
  });
});
