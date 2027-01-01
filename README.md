# NomyParts open-data MCP server

[![NomyParts open data MCP connector](https://glama.ai/mcp/connectors/com.nomyparts/open-data/badges/score.svg)](https://glama.ai/mcp/connectors/com.nomyparts/open-data)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-aamstuff-nomyparts-mcp-server-7f8752f2/badge.svg)](https://www.tensorblock.co/mcp/servers/github-aamstuff-nomyparts-mcp-server-7f8752f2)


A remote, **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server over the
[NomyParts](https://www.nomyparts.com) catalog of components for professional drones and eVTOL aircraft: products,
manufacturers and specifications, each value with its unit and the page it comes from. It is a Cloudflare Worker with no
database, no secrets and no authentication; it reads the public files the site publishes.

- **Endpoint (Streamable HTTP):** `https://nomyparts-open-data.nomyparts.workers.dev/mcp`
- **Developer page:** <https://www.nomyparts.com/developers/>
- **Dataset (CC BY 4.0):** DOI [10.5281/zenodo.24167633](https://doi.org/10.5281/zenodo.24167633) and
  [Hugging Face](https://huggingface.co/datasets/NomyParts/uav-evtol-components)
- **Registry name:** `com.nomyparts/open-data` ([official MCP registry](https://registry.modelcontextprotocol.io/v0/servers?search=nomyparts))

## Tools

| Tool | What it does |
|---|---|
| `search_components` | Search by text, category, subcategory, manufacturer and specification filters (numeric ranges or text). Returns the number of matches and the first results with id, name, manufacturer, key specifications and profile URL. |
| `get_product` | The full record of one product: manufacturer, category, every specification with its unit and the source page of each value, check dates and the profile URL. |
| `get_company` | One manufacturer: description, country, website, certifications and its products. |
| `list_categories` | Categories and subcategories (ids and names, to use as filters) with the number of products of each. |
| `compare_products` | Two to five products side by side, specification by specification. |

All tools are annotated read-only. Every answer carries the profile URL and the attribution text.

## Connect it

**Claude:** Settings → Connectors → Add custom connector → paste the endpoint above.

**Claude Code:**

```bash
claude mcp add --transport http nomyparts https://nomyparts-open-data.nomyparts.workers.dev/mcp
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`):

```json
{ "mcpServers": { "nomyparts": { "url": "https://nomyparts-open-data.nomyparts.workers.dev/mcp" } } }
```

**VS Code** (`.vscode/mcp.json`):

```json
{ "servers": { "nomyparts": { "type": "http", "url": "https://nomyparts-open-data.nomyparts.workers.dev/mcp" } } }
```

**ChatGPT:** Settings → Connectors → add a custom connector (developer mode) with the endpoint.

## Also a JSON API

The same data is available over plain HTTP, `GET` only: `/api/search?q=&category=&subcategory=&manufacturer=&spec.<id>=<min>..<max>&limit=`,
`/api/products/{id}`, `/api/companies/{id}` and `/api/categories`. Limit: 60 requests a minute per address.

## Run your own copy

The server is one file, `src/worker.js`, configured through variables in `wrangler.toml` (see `wrangler.toml.example`):
the address of the site whose catalog it serves (`SITE_URL`, which must publish `/data/components.json` and
`/companies/<slug>.json`), a name, a description, the attribution text and the licence.

```bash
npm install -g wrangler
wrangler login
cp wrangler.toml.example wrangler.toml   # edit the variables
wrangler deploy
```

## Licence and attribution

- **Code:** [MIT](LICENSE).
- **Data:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Cite the address of the profile you use:
  *Source: NomyParts, \<profile URL\>*.
