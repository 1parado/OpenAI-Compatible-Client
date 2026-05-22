const http = require('http');
const crypto = require('crypto');
const { OpenAICompatibleClient } = require('./ai');

const MAX_BODY_SIZE = 1 * 1024 * 1024; // 1 MB

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

function sendError(res, statusCode, message, type) {
  if (res.headersSent) return;
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type } }));
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        reject(new Error('body_too_large'));
        return;
      }
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function parseBody(body) {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function startServer(config) {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST') {
        sendError(res, 405, 'Method Not Allowed', 'invalid_request_error');
        return;
      }

      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/v1/chat/completions') {
        sendError(res, 404, 'Not Found', 'invalid_request_error');
        return;
      }

      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        if (err.message === 'body_too_large') {
          sendError(res, 413, 'Request body too large', 'invalid_request_error');
        } else {
          sendError(res, 400, 'Failed to read request body', 'invalid_request_error');
        }
        return;
      }

      const parsed = parseBody(body);
      if (!parsed) {
        sendError(res, 400, 'Invalid JSON body', 'invalid_request_error');
        return;
      }

      const { messages, stream, model, temperature, max_tokens } = parsed;
      if (!messages || !Array.isArray(messages)) {
        sendError(res, 400, 'messages is required and must be an array', 'invalid_request_error');
        return;
      }

      const client = new OpenAICompatibleClient({
        baseURL: config.baseURL,
        apiKey: config.apiKey,
        model: config.model
      });

      const options = {};
      if (model !== undefined) options.model = model;
      if (temperature !== undefined) options.temperature = temperature;
      if (max_tokens !== undefined) options.maxTokens = max_tokens;

      if (stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });

        try {
          await client.streamChat(messages, {
            ...options,
            onDelta: (delta) => {
              const sseChunk = {
                id: 'chatcmpl-' + randomId(),
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: options.model || config.model,
                choices: [{ index: 0, delta: { content: delta }, finish_reason: null }]
              };
              res.write(`data: ${JSON.stringify(sseChunk)}\n\n`);
            },
            onComplete: () => {
              res.write('data: [DONE]\n\n');
              res.end();
            }
          });
        } catch (err) {
          if (res.headersSent) {
            res.write(`data: ${JSON.stringify({ error: { message: err.message } })}\n\n`);
            res.end();
          } else {
            sendError(res, 502, err.message, 'upstream_error');
          }
        }
      } else {
        try {
          const reply = await client.chat(messages, options);

          const responseBody = {
            id: 'chatcmpl-' + randomId(),
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: options.model || config.model,
            choices: [{
              index: 0,
              message: { role: 'assistant', content: reply },
              finish_reason: 'stop'
            }],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
          };

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(responseBody));
        } catch (err) {
          sendError(res, 502, err.message, 'upstream_error');
        }
      }
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 500, 'Internal Server Error', 'server_error');
      } else {
        res.end();
      }
    }
  });

  server.listen(config.port, () => {
    console.log(`API gateway listening on http://localhost:${config.port}`);
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { startServer };
