import { describe, it, expect, afterEach } from 'vitest';
import { deriveMcpOrigin, sessionAgentUrls, terminalLink } from './terminal-link';

describe('terminal link', () => {
  const originalPort = process.env.PORT;

  afterEach(() => {
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
  });

  describe('deriveMcpOrigin', () => {
    it('should reuse the origin of the MCP URL in the caller command', () => {
      const command = `claude --mcp-config '{"url":"https://engy.example.com:8443/mcp/abc"}'`;
      expect(deriveMcpOrigin(command)).toBe('https://engy.example.com:8443');
    });

    it('should fall back to the local port when the command has no MCP URL', () => {
      process.env.PORT = '4123';
      expect(deriveMcpOrigin('bash')).toBe('http://localhost:4123');
      expect(deriveMcpOrigin(undefined)).toBe('http://localhost:4123');
    });
  });

  describe('sessionAgentUrls', () => {
    it('[FR-TERMINAL-1980] should build session MCP and hook URLs from the command origin', () => {
      const command = `ENGY_MCP_URL='https://engy.example.com:8443/mcp/abc' claude`;
      expect(sessionAgentUrls('abc', command)).toEqual({
        mcpUrl: 'https://engy.example.com:8443/mcp/abc',
        hookUrl: 'https://engy.example.com:8443/hooks/abc',
      });
    });

    it('[FR-TERMINAL-1980] should fall back to the local port for a plain shell', () => {
      process.env.PORT = '4123';
      expect(sessionAgentUrls('abc', undefined).mcpUrl).toBe('http://localhost:4123/mcp/abc');
    });
  });

  describe('terminalLink', () => {
    it('should build an absolute short link from the session id', () => {
      expect(terminalLink('http://localhost:3000', 'sess-1')).toBe(
        'http://localhost:3000/t/sess-1',
      );
    });
  });
});
