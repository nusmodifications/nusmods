import http from 'node:http';
import { handleMcpRequest } from './handler.js';

/**
 * Local development server. Mirrors what the Vercel function does in production,
 * so you can point MCP Inspector / a client at http://localhost:PORT/mcp.
 *
 * Run with `pnpm dev`.
 */
const port = Number(process.env.PORT) || 3000;

// MCP JSON-RPC payloads for these tools are small; cap the dev-server request
// body so a stuck or malicious client cannot buffer unbounded memory.
const MAX_BODY_BYTES = 1_000_000;

const server = http.createServer((req, res) => {
  const url = req.url ?? '';

  if (url === '/' || url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ service: 'nusmods-mcp', status: 'ok' }));
    return;
  }

  if (url !== '/mcp') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  const chunks: Array<Buffer> = [];
  let receivedBytes = 0;
  req.on('data', (chunk) => {
    receivedBytes += (chunk as Buffer).length;
    if (receivedBytes > MAX_BODY_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Request body too large' }));
      req.destroy();
      return;
    }
    chunks.push(chunk as Buffer);
  });
  req.on('error', (error) => {
    // The client disconnected or aborted mid-request. Log and clean up so a
    // stray socket error cannot crash the dev server as an uncaught exception.
    console.error('MCP dev server request failed', error);
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: { code: -32_603, message: 'Internal server error.' },
          id: null,
          jsonrpc: '2.0',
        }),
      );
    }
  });
  req.on('end', () => {
    let body: unknown;
    const raw = Buffer.concat(chunks).toString('utf8');
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { code: -32_700, message: 'Parse error' },
            id: null,
            jsonrpc: '2.0',
          }),
        );
        return;
      }
    }
    void handleMcpRequest(req, res, body);
  });
});

server.listen(port, () => {
  console.log(`NUSMods MCP dev server listening on http://localhost:${port}/mcp`);
});
