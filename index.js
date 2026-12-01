'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const DEFAULT_CONFIG_DIR = './config/';
const DEFAULT_PORT = 8080;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function main() {
  try {
    const mapping = loadMappings(process.env.CONFIG || DEFAULT_CONFIG_DIR);
    const port = readPort(process.env.PORT);
    const server = createServer(mapping);

    server.on('error', (error) => {
      console.error(`url-shortener: ${error.message}`);
      process.exitCode = 1;
    });

    server.listen(port, '0.0.0.0', () => {
      console.log(`Loaded ${mapping.size} mappings`);
      console.log(`Listening on ${port}`);
    });

    installShutdownHandlers(server);
  } catch (error) {
    console.error(`url-shortener: ${error.message}`);
    process.exitCode = 1;
  }
}

function readPort(value = DEFAULT_PORT) {
  const port = Number(value);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return port;
}

function loadMappings(configDir = DEFAULT_CONFIG_DIR) {
  const directory = path.resolve(configDir);
  let entries;

  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Unable to read config directory "${directory}": ${error.message}`);
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  const mapping = new Map();

  for (const entry of entries) {
    // Kubernetes ConfigMap volumes expose hidden ..data and timestamp directories.
    if (entry.name.startsWith('.')) {
      continue;
    }

    const filePath = path.join(directory, entry.name);
    let stats;

    try {
      // ConfigMap entries are commonly symlinks, so follow them to the data file.
      stats = fs.statSync(filePath);
    } catch (error) {
      throw new Error(`Unable to inspect config entry "${entry.name}": ${error.message}`);
    }

    if (!stats.isFile()) {
      throw new Error(`Config entry "${entry.name}" must be a file`);
    }

    let value;

    try {
      value = fs.readFileSync(filePath, 'utf8').trim();
    } catch (error) {
      throw new Error(`Unable to read config entry "${entry.name}": ${error.message}`);
    }

    const key = entry.name.toLowerCase();

    if (mapping.has(key)) {
      throw new Error(`Duplicate config key after lowercasing: "${entry.name}"`);
    }

    mapping.set(key, validateDestination(value, entry.name));
  }

  return mapping;
}

function validateDestination(value, key) {
  if (!value) {
    throw new Error(`Config entry "${key}" must contain a destination URL`);
  }

  if (CONTROL_CHARACTERS.test(value) || !/^https?:\/\//i.test(value)) {
    throw new Error(`Config entry "${key}" must be an absolute HTTP(S) URL without control characters`);
  }

  let destination;

  try {
    destination = new URL(value);
  } catch {
    throw new Error(`Config entry "${key}" contains an invalid destination URL`);
  }

  if (destination.protocol !== 'http:' && destination.protocol !== 'https:') {
    throw new Error(`Config entry "${key}" must use HTTP or HTTPS`);
  }

  // URL serialization produces an ASCII-safe Location header value.
  return destination.href;
}

function normalizeKey(key) {
  // Slack can append a semicolon to meeting links.
  return key.toLowerCase().replace(/;$/, '');
}

function createServer(mapping) {
  const server = http.createServer((req, res) => {
    handleRequest(req, res, mapping);
  });

  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  return server;
}

function handleRequest(req, res, mapping) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 404, 'Not found');
    return;
  }

  if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
    sendText(res, 404, 'Not found');
    return;
  }

  const queryIndex = req.url.indexOf('?');
  const pathname = queryIndex === -1 ? req.url : req.url.slice(0, queryIndex);

  if (pathname === '/') {
    sendText(res, 200, 'Hello');
    return;
  }

  const encodedKey = pathname.slice(1);

  if (!encodedKey || encodedKey.includes('/')) {
    sendText(res, 404, 'Not found');
    return;
  }

  let key;

  try {
    key = decodeURIComponent(encodedKey);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }

  if (key.includes('/')) {
    sendText(res, 404, 'Not found');
    return;
  }

  key = normalizeKey(key);

  const destination = mapping.get(key);

  if (!destination) {
    sendText(res, 404, 'Not found');
    return;
  }

  res.writeHead(302, {
    'Cache-Control': 'no-store',
    'Content-Length': '0',
    'Location': destination,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end();
}

function sendText(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function installShutdownHandlers(server) {
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    console.log(`Received ${signal}, shutting down`);

    server.close((error) => {
      if (error) {
        console.error(`url-shortener: ${error.message}`);
        process.exitCode = 1;
      }
    });
    server.closeIdleConnections();

    const forceExit = setTimeout(() => {
      console.error('url-shortener: graceful shutdown timed out');
      process.exit(1);
    }, 10_000);
    forceExit.unref();
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  main();
}

module.exports = {
  createServer,
  loadMappings,
};
