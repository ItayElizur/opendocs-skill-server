# opendocs-skill-server

A self-hosted skill marketplace for [OpenDocs](https://github.com/ItayElizur/opendocs): it stores
[Agent Skills](https://github.com/ItayElizur/opendocs/blob/main/deploy/skills/README.md) in Postgres and serves
search, upload and download to the OpenDocs Office add-in.

Each organization runs its own. **There is no sign-in in v1**: anyone who can reach the server can browse, download
and upload. Only run it on a network you trust.

## Run it

```sh
docker compose up -d
curl http://localhost:8080/api/v1/healthz
```

Change `POSTGRES_PASSWORD` in `docker-compose.yml` first.

## Configuration

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | (required) | Postgres connection string |
| `PORT` | 8080 | |
| `CORS_ORIGIN` | `https://appassets.local` | The add-in pane's origin |
| `ADMIN_TOKEN` | unset | At least 16 characters. Enables deleting skills. |
| `CATEGORIES_FILE` | `./categories.json` | The fixed category list |
| `MAX_UPLOAD_MB` | 10 | |
| `UPLOADS_PER_HOUR` | 20 | Per IP address |

## Develop

```sh
npm ci
docker compose --profile test up -d test-db   # Postgres for the tests, on port 55433
npm test
npm run dev                                   # needs DATABASE_URL
```

## License

MIT

## The SKILL.md parser

`src/skill/frontmatter.ts` is a port of the add-in's parser (`SkillCatalog.Parse` in OpenDocs), so a skill this
server accepts is one the add-in loads. `test/fixtures/frontmatter/` is a copy of OpenDocs'
`OfficeAi.Shared.Tests/Fixtures/skill-frontmatter/`, and both repos run it. OpenDocs holds the real copy, because
the add-in decides what loads. To change a parsing rule:

1. change `SkillCatalog.Parse` and the fixtures in OpenDocs, and merge;
2. here, `npm run sync-fixtures` (or `npm run sync-fixtures -- <OpenDocs branch>` before it is merged), then fix
   `frontmatter.ts` until `npm test` passes.

CI's `fixtures-in-sync` job runs the same sync and fails while this copy differs from OpenDocs `main`.
