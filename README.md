# opendocs-skill-server

A self-hosted skill marketplace for [OpenDocs](https://github.com/ItayElizur/opendocs), the AI assistant for Word,
Excel, PowerPoint and Outlook. People in your organization publish [skills](https://github.com/ItayElizur/opendocs/blob/main/deploy/skills/README.md)
(written instructions for one kind of task, such as "write the weekly report the way we do it") and install each
other's skills from the add-in's Marketplace screen.

The server stores the skills in Postgres and serves search, upload and download. Each organization runs its own.

> **There is no sign-in in this version.** Anyone who can reach the server can browse, download and publish, and a
> published skill's text steers the assistant of everyone who installs it. Only make the server reachable on a
> network you trust. A skill can't grant anything the user's editing mode and approval settings don't already allow.

## Install

You need Docker and an HTTPS reverse proxy (IIS, nginx, Caddy...): the add-in only talks to an `https://` server.

1. Get `docker-compose.yml` from this repository and edit it:
   - replace `change-me` (twice) with a real database password;
   - set `ADMIN_TOKEN` to a long random string if you want to be able to delete skills;
   - to run the published image instead of building, replace `build: .` with
     `image: ghcr.io/itayelizur/opendocs-skill-server:0.1.0`.
2. Start it, then check it answers:
   ```sh
   docker compose up -d
   curl http://localhost:8080/api/v1/healthz        # {"ok":true}
   ```
3. Put it behind an HTTPS proxy **on the same machine** (for example `https://skills.contoso.local` →
   `http://127.0.0.1:8080`) and set `TRUST_PROXY=true`, so the upload rate limit counts each user, not the proxy.
   Compose publishes the port on `127.0.0.1` only. Keep it that way: if users could reach port 8080 directly, they
   would skip TLS and, with `TRUST_PROXY` on, could fake their address to get around the rate limit. With the
   proxy on another machine, open 8080 only to that machine in the firewall.
4. Point the add-in at it in OpenDocs' `policy.json` (next to the add-ins, see OpenDocs'
   `docs/it-deployment.md`), then restart Office:
   ```json
   "skillServer": { "url": "https://skills.contoso.local", "allowUpload": true }
   ```
   `"allowUpload": false` gives users a browse-and-install-only Marketplace.

## Configuration

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | (required) | Postgres connection string |
| `PORT` | 8080 | |
| `TRUST_PROXY` | false | `true` behind a reverse proxy |
| `CORS_ORIGIN` | `http://appassets.local` | The add-in pane's origin; leave it |
| `ADMIN_TOKEN` | unset | At least 16 characters. Without it, nothing can be deleted. |
| `CATEGORIES_FILE` | `./categories.json` | The fixed category list (see below) |
| `MAX_UPLOAD_MB` | 10 | Largest upload, and largest skill unpacked |
| `UPLOADS_PER_HOUR` | 20 | Per user (per IP address) |

The server refuses to start with a missing or bad value.

### Categories

Every skill has at least one category from a fixed list; uploaders add free-text tags on top. The default list is
`categories.json`. To change it, mount your own file and set `CATEGORIES_FILE`:

```json
[{ "id": "legal", "en": "Legal", "he": "משפטי" }]
```

Don't remove an id that skills already use: they keep it, but the add-in can no longer filter by it.

## Managing skills

A published skill can't be changed, and skill names are unique. To fix one, delete it (which frees its name) and
publish it again:

```sh
curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" https://skills.contoso.local/api/v1/skills/<id>
```

The id is shown on the skill's page in the add-in, and by the API:
`curl "https://skills.contoso.local/api/v1/skills?name=<name>"`.

**Backups:** everything, including the skill files, is in the database:
`docker compose exec db pg_dump -U skills skills > skills.sql`.

## What an upload must be

A zip of one skill folder in the [Agent Skills](https://github.com/ItayElizur/opendocs/blob/main/deploy/skills/README.md)
format: `SKILL.md` at the top of the zip or in its one folder, plus any files it uses. The server refuses anything
the add-in wouldn't load (a bad `name`, no `description`, more than 200 files, a file over 256 KB) and anything
unsafe (paths that leave the folder, links). It drops dot-files and `__MACOSX`, and stores a re-packed copy of what
it checked.

## API

All under `/api/v1`. Errors are `{ "error": "<code>", "message": "..." }`.

| | |
|---|---|
| `GET /skills?q=&name=&app=&category=&tag=&sort=downloads\|newest\|name&offset=&limit=` | Search. `app`, `category` and `tag` repeat. Commas in `q` separate alternatives: `q=pivot, recap` finds either. |
| `GET /skills/:id` | One skill, with its `SKILL.md` body and file list |
| `GET /skills/:id/archive` | The zip, with `X-Skill-Sha256` |
| `POST /skills` | Publish: multipart `archive`, `apps`, `categories`, `tags`, `uploader`. `409 name_taken` if the name exists. |
| `DELETE /skills/:id` | Admin token only |
| `GET /categories` | The category list |
| `GET /healthz` | |

## Develop

```sh
npm ci
docker compose --profile test up -d test-db   # Postgres for the tests, on port 55433
npm test
DATABASE_URL=postgres://... npm run dev
```

### The SKILL.md parser

`src/skill/frontmatter.ts` is a port of the add-in's parser (`SkillCatalog.Parse` in OpenDocs), so a skill this
server accepts is one the add-in loads. `test/fixtures/frontmatter/` is a copy of OpenDocs'
`OfficeAi.Shared.Tests/Fixtures/skill-frontmatter/`, and both repos run it. OpenDocs holds the real copy, because
the add-in decides what loads. To change a parsing rule:

1. change `SkillCatalog.Parse` and the fixtures in OpenDocs, and merge;
2. here, `npm run sync-fixtures` (or `npm run sync-fixtures -- <OpenDocs branch>` before it is merged), then fix
   `frontmatter.ts` until `npm test` passes.

CI's `fixtures-in-sync` job runs the same sync and fails while this copy differs from OpenDocs `main`.

### Releasing

Tag `vX.Y.Z` on `main`; the release workflow pushes `ghcr.io/itayelizur/opendocs-skill-server:X.Y.Z` and `:latest`.

## License

MIT
