# url-shortener

Serves redirects from a mounted Kubernetes ConfigMap. The application is read-only, has no database, and has no third-party runtime dependencies.

## Runtime

- Node.js 26 LTS
- Port `8080` by default; override with `PORT`
- Configuration directory `./config` by default; override with `CONFIG`

## Configuration

Each visible file in the configuration directory is one short link. The filename is the case-insensitive key, and the trimmed file contents must be an absolute HTTP(S) URL.

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: url-shortener
data:
  docs: https://example.com/docs
  meeting: https://example.com/meeting
```

Mount the ConfigMap at `/src/config`, or set `CONFIG` to another directory.

Configuration is loaded once at startup. Hidden Kubernetes ConfigMap entries such as `..data` are ignored. Visible directories, empty destinations, invalid URLs, control characters, and case-insensitive duplicate keys prevent startup. Restart the pod after changing mappings.

## HTTP behavior

- `GET /` returns `Hello` and can be used for liveness/readiness probes.
- `GET /<key>` and `HEAD /<key>` return `302` with the configured destination.
- Keys are case-insensitive, and one trailing semicolon is ignored for Slack meeting links.
- Query strings on short links are ignored.
- Unknown keys and unsupported methods return `404 Not found`.
- Responses use `Cache-Control: no-store`; redirects also use `Referrer-Policy: no-referrer`.

TLS, rate limiting, and access logging should be handled by the ingress. The application logs only its loaded mapping count, startup, shutdown, and failures.

## Development

No dependency installation is required.

```sh
npm test
npm start
```

The production image uses a digest-pinned distroless Node.js 26 image, runs as non-root, and contains only the application source and Node.js runtime. It is designed to run with a read-only root filesystem.

## License

Copyright (c) 2019 [Rancher Labs, Inc.](http://rancher.com)

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

[http://www.apache.org/licenses/LICENSE-2.0](http://www.apache.org/licenses/LICENSE-2.0)

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
