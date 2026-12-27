# Connecting a front-end app

How to let a browser app search the `cards` collection on the production
server.

```
Browser ──HTTPS──> Caddy on the server (443) ──> 127.0.0.1:8108 (Typesense)
        search-only key
```

Caddy is the only part exposed to the internet, and it only passes search
requests through. Typesense stays bound to localhost.

**You need:**

- the server running as described in [server-runbook.md](server-runbook.md),
  with cards already imported
- SSH access with `sudo`
- access to the server's network rules in the OCI console
- a domain whose DNS you control

Replace `search.example.com`, `https://app.example.com` and `<server-ip>`
with your own values throughout. To try things on your own machine first, skip
to [Local development](#local-development).

---

## 1. Point a subdomain at the server

At your DNS provider, add an `A` record:

| Name | Type | Value |
|---|---|---|
| `search` | `A` | `<server-ip>` |

Don't add an `AAAA` record unless the server has a working IPv6 address. Check
the result from your laptop before continuing, because Caddy can't get a
certificate until it's right:

```sh
dig +short search.example.com    # should print <server-ip>
```

## 2. Open ports 80 and 443

Port 443 serves the API. Port 80 redirects to HTTPS and can be used to validate
the certificate. Both have to be open in two places.

**In OCI:** add two stateful ingress rules to the instance's security list or
NSG: source `0.0.0.0/0`, protocol TCP, destination ports `80` and `443`. Don't
open 8108 or 3000.

**On the server:** the OS may have its own firewall.

*Oracle Linux (firewalld):*

```sh
sudo firewall-cmd --permanent --add-service=http --add-service=https
sudo firewall-cmd --reload
```

*Ubuntu (iptables):* list the rules and look for a `REJECT` line:

```sh
sudo iptables -L INPUT -n --line-numbers
```

If there's one, insert the new rules at its line number, so they come before
it:

```sh
N=<line number of the REJECT rule>
sudo iptables -I INPUT "$N" -p tcp -m multiport --dports 80,443 -j ACCEPT
```

To keep that after a reboot, add this line to `/etc/iptables/rules.v4`, above
the `INPUT` `REJECT` line:

```
-A INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
```

Don't reload that file with `iptables-restore` while Docker is running: it
would wipe Docker's own rules.

## 3. Install Caddy

Check that nothing else is using the ports. This should print nothing:

```sh
sudo ss -ltnp | grep -E ':(80|443)\s'
```

Then install Caddy from its
[official packages](https://caddyserver.com/docs/install). You need v2.10 or
later for the request size limit below.

*Ubuntu/Debian:*

```sh
sudo apt install --yes debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
sudo chmod o+r /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

*Oracle Linux/RHEL:*

```sh
sudo dnf install dnf-plugins-core
sudo dnf copr enable @caddy/caddy
sudo dnf install caddy
```

Make sure it's running and starts at boot:

```sh
caddy version
sudo systemctl enable --now caddy
```

## 4. Configure Caddy

Replace the contents of `/etc/caddy/Caddyfile`:

```
search.example.com {
	@search path /collections/cards/documents/search /multi_search
	handle @search {
		request_body {
			max_size 100KB
		}
		reverse_proxy 127.0.0.1:8108
	}

	# Optional: for an external uptime monitor. Publicly shows the card count
	# and the last scrape's result.
	handle /healthz {
		reverse_proxy 127.0.0.1:3000
	}

	handle {
		respond 404
	}
}
```

Don't add a route for `/run-scrape`, or any CORS headers: Typesense sends its
own, and browsers reject duplicates.

Apply it:

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy -n 50 --no-pager    # look for "certificate obtained successfully"
```

## 5. Create a search-only key

`TYPESENSE_API_KEY` is the admin key and must never reach a browser. Create a
key that can only search `cards`. On the server:

```sh
ADMIN_KEY=$(sudo grep '^TYPESENSE_API_KEY=' /opt/mtg-scrape/.env | cut -d= -f2-)

curl -s http://127.0.0.1:8108/keys \
  -H "X-TYPESENSE-API-KEY: $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"description":"Frontend search","actions":["documents:search"],"collections":["cards"]}'
```

**Save `value` from the response now.** Typesense never shows the full key
again. Note the `id` too, which you need to delete the key.

This key will be visible to anyone using the app. That's expected.

## 6. Test from your laptop

```sh
SEARCH_KEY=<value from step 5>

# Returns cards
curl -s -H "X-TYPESENSE-API-KEY: $SEARCH_KEY" \
  "https://search.example.com/collections/cards/documents/search?q=lightning&query_by=name&per_page=2"

# 404: Caddy blocks everything except search
curl -s -o /dev/null -w '%{http_code}\n' https://search.example.com/keys

# Times out or is refused: Typesense isn't directly reachable
curl -m 5 http://<server-ip>:8108/health
```

## 7. Restrict which sites can call it (recommended)

`--enable-cors` alone lets any website call the API from a browser. To allow
only yours, change the Typesense `command` in `docker-compose.yml`:

```yaml
command: '--data-dir /data --api-key=${TYPESENSE_API_KEY} --enable-cors --cors-domains=https://app.example.com,http://localhost:5173'
```

Use exact origins, separated by commas, with no trailing slashes. Include your
dev server's origin if it calls production; `5173` is Vite's default port.

Push to `main` to deploy it. Typesense restarts, so search is down briefly.
Then check it:

```sh
curl -s -D- -o /dev/null -H "Origin: https://app.example.com" \
  -H "X-TYPESENSE-API-KEY: $SEARCH_KEY" \
  "https://search.example.com/collections/cards/documents/search?q=sol&query_by=name" \
  | grep -i access-control-allow-origin
```

It should print your origin. With any other `Origin` it should print nothing.

CORS only restricts browsers. Scripts can still use the key, so it doesn't
replace rate limiting.

## 8. Connect the app

Put the settings in the front end's environment. These examples use Vite, where
variables need the `VITE_` prefix (Next.js uses `NEXT_PUBLIC_`, and
`process.env` instead of `import.meta.env`):

```sh
VITE_TYPESENSE_HOST=search.example.com
VITE_TYPESENSE_PORT=443
VITE_TYPESENSE_PROTOCOL=https
VITE_TYPESENSE_SEARCH_KEY=<value from step 5>
```

### Option A: the Typesense client

Best if you're building your own search UI.

```sh
npm install typesense
```

```js
import Typesense from "typesense";

const env = import.meta.env;

const client = new Typesense.Client({
  nodes: [
    {
      host: env.VITE_TYPESENSE_HOST,
      port: Number(env.VITE_TYPESENSE_PORT),
      protocol: env.VITE_TYPESENSE_PROTOCOL,
    },
  ],
  apiKey: env.VITE_TYPESENSE_SEARCH_KEY,
  connectionTimeoutSeconds: 3,
});

export async function searchCards(q, page = 1) {
  const result = await client.collections("cards").documents().search({
    q: q || "*", // "*" matches every card
    query_by: "name,type_line,oracle_text",
    query_by_weights: "3,2,1", // name matches rank highest
    infix: "fallback", // match inside words if nothing else matches
    group_by: "oracle_id", // one result per card, not one per printing
    group_limit: 1,
    group_missing_values: false, // keep cards without an oracle_id separate
    include_fields: "id,name,type_line,oracle_text,mana_cost,image_uris,card_faces",
    per_page: 20, // 250 at most
    page,
  });
  // Grouped results are in grouped_hits, not hits
  const cards = result.grouped_hits.map((group) => group.hits[0].document);
  return { total: result.found, cards };
}
```

The index has one entry per printing, so without `group_by` a search for
"Lightning Bolt" returns it dozens of times. With it, `found` is an approximate
count of cards, so don't rely on it being exact. To list a card's printings, leave
the `group_*` settings out and use `filter_by: "oracle_id:=<id>"`. Grouping needs
`oracle_id` to be indexed; for an existing collection, see
[step 9](#9-add-filters-and-sorting-optional).

`include_fields` matters: full Scryfall cards are large. If you search on every
keystroke, wait about 200 ms after typing stops, and ignore responses that
arrive after a newer search has started.

### Option B: InstantSearch

Best if you want ready-made search box, results, filter and pagination
components. For React:

```sh
npm install typesense typesense-instantsearch-adapter react-instantsearch @babel/runtime
```

```jsx
import { Hits, InstantSearch, Pagination, SearchBox } from "react-instantsearch";
import TypesenseInstantSearchAdapter from "typesense-instantsearch-adapter";

const env = import.meta.env;

const { searchClient } = new TypesenseInstantSearchAdapter({
  server: {
    apiKey: env.VITE_TYPESENSE_SEARCH_KEY,
    nodes: [
      {
        host: env.VITE_TYPESENSE_HOST,
        port: Number(env.VITE_TYPESENSE_PORT),
        protocol: env.VITE_TYPESENSE_PROTOCOL,
      },
    ],
  },
  additionalSearchParameters: {
    query_by: "name,type_line,oracle_text",
    query_by_weights: "3,2,1",
    infix: "fallback",
    group_by: "oracle_id", // one result per card, not one per printing
    group_limit: 1,
    group_missing_values: false,
  },
});

export function CardSearch() {
  return (
    <InstantSearch searchClient={searchClient} indexName="cards">
      <SearchBox />
      <Hits hitComponent={({ hit }) => <p>{hit.name}</p>} />
      <Pagination />
    </InstantSearch>
  );
}
```

### Double-faced cards

About 4,400 entries have no top-level `image_uris`, and about 5,400 have no
top-level `oracle_text`. For those, the values are in `card_faces`:

```js
const image = card.image_uris?.normal ?? card.card_faces?.[0]?.image_uris?.normal;
const text =
  card.oracle_text ?? card.card_faces?.map((f) => f.oracle_text).join("\n//\n");
```

## 9. Add filters and sorting (optional)

Besides the three searchable fields, the scraper's schema indexes these:

| Field | Type | Use it to |
| --- | --- | --- |
| `oracle_id` | string | group printings of a card, filter |
| `layout` | string | filter, facet |
| `cmc` | float | filter, sort, facet |
| `released_at` | string (`YYYY-MM-DD`) | sort, filter by exact date |
| `edhrec_rank` | int32 | filter, sort |
| `color_identity` | string[] | filter, facet |
| `rarity` | string | filter, facet |
| `set_name` | string | filter, facet |

Filtering or sorting by any other field returns an error until you add it.

**Update an existing collection.** The scraper only uses its schema when it
creates the collection, so one created before these fields were added needs this
once. Skip any fields it already has. Take a backup of the data directory first.
On the server, with `ADMIN_KEY` set as in step 5:

```sh
curl -s -X PATCH http://127.0.0.1:8108/collections/cards \
  -H "X-TYPESENSE-API-KEY: $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"fields":[
    {"name":"oracle_id","type":"string","optional":true,"facet":true},
    {"name":"layout","type":"string","optional":true,"facet":true},
    {"name":"cmc","type":"float","optional":true,"facet":true},
    {"name":"released_at","type":"string","optional":true,"sort":true},
    {"name":"edhrec_rank","type":"int32","optional":true},
    {"name":"color_identity","type":"string[]","optional":true,"facet":true},
    {"name":"rarity","type":"string","optional":true,"facet":true},
    {"name":"set_name","type":"string","optional":true,"facet":true}
  ]}'
```

Cards already stored are indexed too, so no new scrape is needed. Searches keep
working meanwhile, but writes wait, so don't run it during a scrape.

**Adding more fields later?** Also add them to `createCardsCollection` in
`utils/scryfallScrape.js`, or a rebuilt index would lose them.

**Use them in a search:**

```js
filter_by: "color_identity:=[R] && cmc:<=4",
sort_by: "edhrec_rank:asc",
facet_by: "rarity,color_identity",
```

`color_identity:=[R]` matches any card whose identity *includes* red, not only
mono-red cards. If filter values come from user input, build them from a fixed
list of allowed values.

**Searching double-faced cards' rules text** can't be added this way. It needs
`enable_nested_fields`, which can only be set when a collection is created, or
an importer change that copies the text of both faces into a top-level field.

---

## Local development

Start the stack as described in the [README](../README.md#running-locally) and
run a scrape to fill it. Create a search key as in step 5, reading the admin key
from your local `.env`:

```sh
ADMIN_KEY=$(grep '^TYPESENSE_API_KEY=' .env | cut -d= -f2-)
```

Then point the front end at it:

```sh
VITE_TYPESENSE_HOST=127.0.0.1
VITE_TYPESENSE_PORT=8108
VITE_TYPESENSE_PROTOCOL=http
VITE_TYPESENSE_SEARCH_KEY=<your local key>
```

Use `127.0.0.1`, not `localhost`: Typesense is published on IPv4 only, and
`localhost` can resolve to IPv6.

To use production data before the proxy exists, stop the local Typesense, open
a tunnel and use a production search key:

```sh
ssh -L 8108:127.0.0.1:8108 <user>@<server-ip>
```

## Maintenance

**Replace the search key:** create a new one (step 5), deploy the front end with
it, then delete the old one:

```sh
curl -s http://127.0.0.1:8108/keys -H "X-TYPESENSE-API-KEY: $ADMIN_KEY"    # list ids
curl -s -X DELETE http://127.0.0.1:8108/keys/<id> -H "X-TYPESENSE-API-KEY: $ADMIN_KEY"
```

Rotating the admin key doesn't affect search keys. They're stored in the
Typesense data directory, so they also survive deploys.

**Rate limiting:** there isn't any. Anyone can send searches with the public
key, and infix searches are comparatively expensive. If that becomes a problem,
put Cloudflare in front or use a Caddy build with a rate-limit plugin.

**Certificates** renew automatically while DNS is right and the ports are open.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| No certificate in Caddy's logs | DNS doesn't point to the server, or port 80/443 is blocked (steps 1 and 2) |
| Connection times out | OCI ingress rule or OS firewall (step 2) |
| `404` with an empty body | Caddy blocked the path. Check the URL and the `@search` line |
| `404` with a JSON message | Typesense has no `cards` collection. Run a scrape to create it |
| "Could not find a field…" or "…filter field…" | The search uses a field that isn't indexed (step 9) |
| `401` | Wrong or deleted key, or the key doesn't cover `cards` |
| `413` | The request body is over 100 KB |
| `502` | Typesense is down. Check `curl http://127.0.0.1:8108/health` on the server |
| CORS error in the browser | The app's exact origin isn't in `--cors-domains`. A `502` or a Caddy `404` also shows up as a CORS error, so test with `curl` first |
| Mixed content error | An HTTPS page is calling an `http://` address. Check the protocol setting |
| No results at all | The index is empty. Check `cardsCount` in `/healthz` and run a scrape |
