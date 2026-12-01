'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { createServer, loadMappings } = require('./index');

function tempConfig(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'url-shortener-'));

  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  return directory;
}

async function startServer(t, mapping) {
  const server = createServer(mapping);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  t.after(() => new Promise((resolve) => server.close(resolve)));

  return server.address().port;
}

function request(port, pathname, options = {}) {
  return fetch(`http://127.0.0.1:${port}${pathname}`, {
    redirect: 'manual',
    ...options,
  });
}

function rawRequest(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
    }, (res) => {
      let body = '';

      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });

    req.on('error', reject);
    req.end();
  });
}

test('loads flat ConfigMap files, follows symlinks, and ignores hidden entries', (t) => {
  const directory = tempConfig(t);
  const dataDirectory = path.join(directory, '..data');

  fs.mkdirSync(dataDirectory);
  fs.writeFileSync(path.join(dataDirectory, 'Docs'), '  https://example.com/docs?version=1\n');
  fs.symlinkSync(path.join('..data', 'Docs'), path.join(directory, 'Docs'));
  fs.writeFileSync(path.join(directory, 'Status'), 'https://example.com/status');
  fs.writeFileSync(path.join(dataDirectory, 'Ignored'), 'https://example.com/ignored');

  const mapping = loadMappings(directory);

  assert.equal(mapping.size, 2);
  assert.equal(mapping.get('docs'), 'https://example.com/docs?version=1');
  assert.equal(mapping.get('status'), 'https://example.com/status');
  assert.equal(mapping.has('ignored'), false);
});

test('normalizes destination URLs into header-safe values', (t) => {
  const directory = tempConfig(t);
  fs.writeFileSync(path.join(directory, 'docs'), 'https://example.com/a b');

  assert.equal(loadMappings(directory).get('docs'), 'https://example.com/a%20b');
});

test('rejects case-insensitive duplicate keys', (t) => {
  const directory = tempConfig(t);
  const realReaddirSync = fs.readdirSync;
  const realStatSync = fs.statSync;
  const realReadFileSync = fs.readFileSync;
  const duplicatePaths = [
    path.join(directory, 'Docs'),
    path.join(directory, 'docs'),
  ].map((filePath) => path.resolve(filePath));

  // Mock the directory entries so this also runs on case-insensitive filesystems.
  t.mock.method(fs, 'readdirSync', (dir, options) => {
    if (path.resolve(dir) === directory) {
      return [{ name: 'Docs' }, { name: 'docs' }];
    }

    return realReaddirSync(dir, options);
  });
  t.mock.method(fs, 'statSync', (filePath) => {
    if (duplicatePaths.includes(path.resolve(filePath))) {
      return { isFile: () => true };
    }

    return realStatSync(filePath);
  });
  t.mock.method(fs, 'readFileSync', (filePath, encoding) => {
    if (duplicatePaths.includes(path.resolve(filePath))) {
      return 'https://example.com';
    }

    return realReadFileSync(filePath, encoding);
  });

  assert.throws(() => loadMappings(directory), /duplicate config key/i);
});

test('rejects invalid destinations', (t) => {
  const cases = [
    ['', /must contain a destination/i],
    ['not-a-url', /absolute HTTP\(S\)/i],
    ['javascript:alert(1)', /absolute HTTP\(S\)/i],
    ['https://example.com/\r\nLocation: https://example.com/injected', /control characters/i],
    ['https://', /invalid destination/i],
  ];

  for (const [value, expected] of cases) {
    const directory = tempConfig(t);
    fs.writeFileSync(path.join(directory, 'docs'), value);
    assert.throws(() => loadMappings(directory), expected);
  }
});

test('rejects visible directories and missing config directories', (t) => {
  const directory = tempConfig(t);
  fs.mkdirSync(path.join(directory, 'nested'));

  assert.throws(() => loadMappings(directory), /must be a file/i);
  assert.throws(() => loadMappings(path.join(directory, 'missing')), /unable to read config directory/i);
});

test('preserves redirect behavior and hardens lookups', async (t) => {
  const mapping = new Map([
    ['docs', 'https://example.com/docs?version=1'],
    ['meeting', 'https://example.com/meeting'],
  ]);
  const port = await startServer(t, mapping);

  const root = await request(port, '/');
  assert.equal(root.status, 200);
  assert.equal(await root.text(), 'Hello');
  assert.equal(root.headers.get('cache-control'), 'no-store');

  const redirect = await request(port, '/DoCs;?ignored=yes');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://example.com/docs?version=1');
  assert.equal(redirect.headers.get('cache-control'), 'no-store');
  assert.equal(redirect.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await redirect.text(), '');

  const encoded = await request(port, '/D%6Fcs');
  assert.equal(encoded.status, 302);
  await encoded.text();

  const head = await request(port, '/meeting', { method: 'HEAD' });
  assert.equal(head.status, 302);
  assert.equal(head.headers.get('location'), 'https://example.com/meeting');
  assert.equal(await head.text(), '');

  for (const pathname of ['/missing', '/constructor', '/__proto__', '/docs/install', '//docs', '/%E0%A4%A']) {
    const response = await request(port, pathname);
    assert.equal(response.status, 404, pathname);
    assert.equal(await response.text(), 'Not found', pathname);
  }

  const unsupportedMethod = await request(port, '/docs', { method: 'POST' });
  assert.equal(unsupportedMethod.status, 404);
  assert.equal(await unsupportedMethod.text(), 'Not found');
});

test('rejects dot segments and encoded slashes without normalizing the request path', async (t) => {
  const mapping = new Map([
    ['docs', 'https://example.com/docs'],
    ['meeting', 'https://example.com/meeting'],
    ['docs/meeting', 'https://example.com/nested'],
  ]);
  const port = await startServer(t, mapping);

  for (const pathname of [
    '/docs/../meeting',
    '/%2e%2e/meeting',
    '/docs/%2e%2e/meeting',
    '/docs/..',
    '/%2e%2e',
    '/docs%2Fmeeting',
  ]) {
    const response = await rawRequest(port, pathname);
    assert.equal(response.status, 404, pathname);
    assert.equal(response.body, 'Not found', pathname);
  }
});
