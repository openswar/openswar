---

title: Self-host quickstart
description: Run the full OpenSwar stack on one machine with Docker Compose.
sidebar: { order: 1 }
---

You need Docker with Compose v2 and about 8 GB of memory for Docker with the default engines (4 GB is enough with a smaller `SWAR_ENGINES`, see below). The default engines run on CPU; a GPU is optional.

## One command

```sh
curl -fsSL https://raw.githubusercontent.com/openswar/openswar/main/deploy/install.sh | bash
```

The installer puts the stack in `~/swar`, writes generated secrets to `~/swar/.env` (never printed), starts released images and downloads the model weights (a few GB, once), then prints the URL. Read the script first if you like: it is short, and it takes options such as `SWAR_DIR`, `SWAR_VERSION` and `SWAR_WEB_PORT` as environment variables. Running it again upgrades in place and keeps your secrets. Then continue at [step 4](#4-create-an-account-and-an-api-key).

To build from source instead, follow steps 1 to 3.

## 1. Get the code

```sh
git clone https://github.com/openswar/openswar.git
cd swar/deploy/compose
```

## 2. Create a secret

The API signs sessions with a secret that only lives on your machine. Generate it once:

```sh
echo "SWAR_AUTH_SECRET=$(openssl rand -hex 32)" >> .env
```

`.env` is ignored by git. Never commit it.

## 3. Start everything

```sh
docker compose --profile app up -d --build
```

This starts Postgres, Valkey, object storage, Temporal, ClickHouse, the OpenTelemetry collector and Grafana, plus the three OpenSwar services:

| Service | URL                   | What it is                |
| ------- | --------------------- | ------------------------- |
| Web app | http://localhost:3000 | The Create window         |
| API     | http://localhost:8080 | REST API, docs at `/docs` |
| Worker  | internal gRPC         | Runs the speech models    |

The first speech request downloads the default models (about 140 MB for Kokoro, 1.6 GB for Whisper large-v3-turbo) into the `models` volume. To download every enabled model up front instead, run `docker compose --profile app exec worker swar-worker prefetch`.

## 4. Create an account and an API key

```sh
# Sign up (the first workspace is created for you)
curl -c cookies.txt -H 'content-type: application/json' -H 'origin: http://localhost:8080' \
  -d '{"email":"you@example.com","password":"a long passphrase","name":"You"}' \
  http://localhost:8080/api/auth/sign-up/email

# Create a key; the secret is shown once
curl -b cookies.txt -H 'content-type: application/json' \
  -d '{"name":"laptop","scopes":["audio","models:read"]}' \
  http://localhost:8080/v1/api-keys
```

## 5. Make some noise

```sh
export SWAR_API_KEY=swar_sk_...   # from the previous step
curl -H "authorization: Bearer $SWAR_API_KEY" -H 'content-type: application/json' \
  -d '{"model":"tts-1","voice":"alloy","input":"Hello from my own server."}' \
  http://localhost:8080/v1/audio/speech -o hello.mp3
```

Next: [use it from the OpenAI SDKs](/api/openai-compatible/).

## Configuration

| Variable                                    | Default                                                                                                                | Purpose                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SWAR_AUTH_SECRET`                          | none (required)                                                                                                        | Session signing secret, 32+ characters                                                                                                                                                                                                                                                           |
| `SWAR_PUBLIC_URL`                           | `http://localhost:8080`                                                                                                | Public URL of the API, used for auth callbacks                                                                                                                                                                                                                                                   |
| `SWAR_PASSKEY_RP_ID`                        | host of `SWAR_PUBLIC_URL`                                                                                              | Domain passkeys are registered for: the web app's host or a parent domain (for example `example.com` when the web app is `app.example.com`). Changing it invalidates existing passkeys                                                                                                           |
| `SWAR_SIGNUP`                               | `invite`                                                                                                               | Who may create an account. `invite`: the first account (the instance owner), then only people invited to a workspace and members signing in through a workspace's SSO. `open`: anyone who can reach the server                                                                                   |
| `SWAR_PG_PASSWORD`                          | development value                                                                                                      | Postgres password; set your own for anything non-local                                                                                                                                                                                                                                           |
| `SWAR_ENGINES`                              | `kokoro-82m,faster-whisper-large-v3-turbo,faster-whisper-medium,sherpa-diarization,sherpa-audio-events,sherpa-denoise` | Engines the worker serves (each loads on first use; `faster-whisper-medium` serves translations, `sherpa-diarization` speaker labels, `sherpa-audio-events` sound tags, `sherpa-denoise` voice isolation)                                                                                        |
| `SWAR_FASTER_WHISPER_MODEL`                 | from the engine id                                                                                                     | Forces one Whisper model for every Whisper engine (`base`, `tiny.en`) on low-memory hosts; `.en` models cannot translate                                                                                                                                                                         |
| `SWAR_MAX_AUDIO_SECONDS`                    | `14400` (4 hours)                                                                                                      | Longest audio the worker accepts. Longer files are refused instead of filling memory; isolation, masking and watermark detection take at most 1 hour                                                                                                                                             |
| `SWAR_WORKER_AUDIO_MEMORY_MB`               | `2048`                                                                                                                 | Decoded audio the worker holds for all requests at once, about 230 MB per hour at 16 kHz (690 MB at 48 kHz). Past it, new requests are turned away and retried, so a few long files arriving together cannot run the worker out of memory. Plan for the worker to use roughly twice this at peak |
| `SWAR_API_HOST_PORT` / `SWAR_WEB_HOST_PORT` | `8080` / `3000`                                                                                                        | Host ports                                                                                                                                                                                                                                                                                       |
| `SWAR_TRUST_PROXY`                          | `1`                                                                                                                    | Proxies whose `X-Forwarded-For` is believed: a hop count, `true`, or addresses/CIDRs. Must be `2` behind your own reverse proxy                                                                                                                                                                  |
| `SWAR_AUDIT_RETENTION_DAYS`                 | `365`                                                                                                                  | Days audit events are kept (`0` keeps them forever)                                                                                                                                                                                                                                              |
| `SWAR_WEBHOOK_ALLOW_PRIVATE`                | `false`                                                                                                                | Let [webhooks](/api/webhooks/) reach loopback and private-network addresses (off protects the instance's network)                                                                                                                                                                                |

## Putting it on the internet

Every port listens on localhost only. To reach OpenSwar from other machines, put a reverse proxy with TLS in front of it. Caddy, for example:

```
voice.example.com {
	reverse_proxy /v1/audio/transcriptions/stream 127.0.0.1:8090
	reverse_proxy /v1/audio/speech/stream 127.0.0.1:8080
	reverse_proxy 127.0.0.1:3000
}
```

The two WebSocket routes go straight to their services, because the web app does not pass WebSockets through. Speech streams reach the API with only your proxy in front, so there your proxy must replace `X-Forwarded-For` rather than append to it, or a client could choose the address the API logs. Caddy replaces it by default.

Then set these in the `.env` next to `compose.yaml` (`~/swar/.env` if you used the install script, `deploy/compose/.env` in a clone) and run `docker compose --profile app up -d` again:

- `SWAR_WEB_PUBLIC_URL=https://voice.example.com` and `SWAR_PUBLIC_URL=https://voice.example.com`, so sign-in accepts the new origin.
- `SWAR_TRUST_PROXY=2`. This is required behind a proxy, not optional. With the default `1`, every visitor appears to come from the proxy's address, so they all share one sign-in rate limit and a few failed sign-ins can lock everyone out. Your proxy must append to `X-Forwarded-For`; Caddy's default and nginx's `$proxy_add_x_forwarded_for` both do.

Create your own account before the proxy goes live. The first account to sign up owns the instance.

The bundled object storage accepts only the API's keys, and Grafana needs a sign-in (user `admin`, password `SWAR_GRAFANA_PASSWORD`). The install script generates both secrets. In a clone, set `SWAR_S3_SECRET_ACCESS_KEY` and `SWAR_GRAFANA_PASSWORD` in `.env` before the first start; Grafana keeps the password it was first started with.
