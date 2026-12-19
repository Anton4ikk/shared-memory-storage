# Run SMS locally

Choose **Docker Compose** or **Python 3.12** with SQLite FTS5. Run commands from the repository root.

## Docker Compose

```sh
cp .env.example .env
chmod 600 .env
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Generate a token (use any trusted password generator if Python isn't installed on the Docker host). Set it as `SMS_WRITE_TOKEN` in `.env`. To enable read-only clients, generate a different token for `SMS_READ_TOKEN`.

```sh
docker compose up --build -d
docker compose logs --tail=50 sms
```

The Compose file binds port 8000 to host loopback only. Data persists in the named `sms-data` volume. Don't use `docker compose down -v` if you want to keep it.

## Python without Docker

```sh
python3.12 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

Set `SMS_WRITE_TOKEN` in the process environment using your secret manager or shell. Set an optional, distinct `SMS_READ_TOKEN` the same way. Then run:

```sh
python sms.py
```

The default database is `data/sms.sqlite3`, relative to the working directory. Use an absolute `SMS_DB` path for a service that might start from a different directory.

## Connect and verify

- Transport: Streamable HTTP.
- URL: `http://127.0.0.1:8000/mcp`.
- Header: `Authorization: Bearer <token>`, configured through the client's secret settings.

List tools, save a test note with the write token, then search and retrieve it from a second client. With the optional read token, search and get should succeed, while put should fail. See the [tool reference](tools.md).

## Run the Python tests

After installing the requirements:

```sh
python -m unittest -v
```

The tests cover independent MCP clients, token permissions, persistence, and byte-exact retrieval.
