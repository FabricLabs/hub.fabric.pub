# Document offers consolidation (plan)

Goal: one definition of peer document offers. Hub's
`functions/documentInventoryMarket.js` becomes the source; GoonCitizen
(`star-citizen-live/functions/documentOffers.js`) becomes a thin adapter or
disappears. No UX change in either app.

## Decision: one storage State, Maki resources

Following Maki's resource-driven design (one resource definition; State
changed by RFC 6902 mutations; the same resource at a canonical plural path
in every app):

- **State:** the `documentoffers` collection in the Fabric State document,
  path **`/collections/documentoffers`**, a map keyed by
  `offerRecordId(documentId, peerKey)` (`<documentId>:<peerKey>`). Hub keeps it
  in `STATE` (`content.collections.documentoffers`); GoonCitizen's `Store`
  already persists the same map at the same Fabric path. Offer functions take
  that **map**, not a store object (`STATE_PATH`, `offerStatePath(id)`).
- **Mutations:** `replacePeerOffers(map, peer, items, { patch })` collects
  `remove` / `add` ops at `/collections/documentoffers/<id>`, so a backend
  that persists by patch (GoonCitizen `fabric.set`, a sidechain) applies the
  same change Hub's `commit()` diffs.
- **Resources (paths per app):**

  | Resource | Hub | GoonCitizen (under `/services/star-citizen`) |
  |---|---|---|
  | all offers (`?documentId=`) | `GET /offers` | `GET /offers` (legacy `…/services/star-citizen/documents/offers` kept) |
  | one document's offers | `GET /documents/:id/offers` | `GET /documents/:id/offers` |
  | RPC | `ListDocumentOffers` | — |

  Both return `ListDocumentOffersResult` `{ offers, documentId, documentMarket }`;
  public reads drop private market fields (`omitPrivateMarketFields`). An
  application keeps its own auth in front (GoonCitizen requires its session
  and `settings.documents.enable`; Hub's routes are public).

**GoonCitizen side: done (staged in star-citizen-live).** `functions/documentOffers.js`
wraps Hub's module (store → map, Hub's patch applied with `put` / `del`);
`LiveRelay#_listDocumentOffers` serves the root routes (claimed by `apiHandler`
like `/sessions`) and the legacy path. Needs a Hub pin that includes this work.

**Hub side: done (staged).** `STATE_PATH`, `offerStatePath`, `opts.patch`,
object-form `offersForDocument({ map, documentId })`, `inventoryItemsFromLocal`,
`remoteDocument`, `replyInventory` in `functions/documentInventoryMarket.js`;
`Hub#_listDocumentOffers` behind the RPC and both routes. Tests in
`tests/documentInventoryMarket.test.js`, `tests/documentMarket.hub.test.js`.

## Where they stood

Both started from the same code: `normalizeDocumentId`, `priceSats`,
`omitPrivateMarketFields` and `requestConnectedInventories` are identical, and
both store rows in the `documentoffers` collection with the same record id
(`offerRecordId(documentId, peerKey)`).

| | Hub `documentInventoryMarket` | GoonCitizen `documentOffers` |
|---|---|---|
| Storage | plain map (`collections.documentoffers`); `listOffers(map)`, `replacePeerOffers(map, …)`, `offersForDocument(map, id, opts)` | store with `all/put/del` (`list(store)`, `replacePeerOffers(store, …)`, `offersForDocument({ store, documentId })`) |
| Offer row | adds `peerId`, document contract fields (`contractId`, `revision`), exchange listing fields (`sealed`, `exchange`, `blobTotal`, `rateSats`) | none of these |
| Catalog | `mergeCatalog` adds `bestPeerPriceSats` (`cheapestRemotePriceSats`) | — |
| Session hygiene | `dropClosedSessionOffers` | — |
| Market policy | `normalizeMarketPolicy`, `markupListPrice`, `republishDecision` | — |
| Outbound | (Hub builds items in `services/hub.js`) | `inventoryItemsFromLocal` (keeps `merkleRootHex`, `blobTotal`, `chunkBytes`, `documentBlobIndex`, `blobs`), `replyInventory` |
| Lookup | — | `remoteDocument(store, id)` (best remote offer as a document) |

GoonCitizen call sites: `services/FabricNetwork.js` (desktop node),
`services/LiveRelay.js` (relay), `android-www/nodejs/app/*` (bundled copy),
plus `tests/unit/documentOffers.test.js`, `documentBlobPack.test.js`,
`tests/relay/documents.test.js`.

## Steps

1. ~~State + helpers in Hub~~ (done).
2. **Hub outbound inventory** in `services/hub.js` switches to
   `inventoryItemsFromLocal` only if its rows match today's (test both).
3. **Port** `star-citizen-live/tests/unit/documentOffers.test.js` into Hub
   against the map.
4. ~~**GoonCitizen switch**~~ (done; ships with the Hub pin bump) (in that repo): `functions/documentOffers.js`
   re-exports `@fabric/hub/functions/documentInventoryMarket`; `list(store)`
   becomes `listOffers(map)` and `replacePeerOffers` gets the map plus
   `{ patch }`, applied with `store.put` / `store.del` (a `Store#map(name)`
   accessor and `Store#applyPatch(ops)` replace private `_col`). Add the
   `/offers` and `/documents/:id/offers` routes; keep `/documents/offers` as
   an alias. Its rows gain `peerId`, contract and exchange
   fields; check `components/DocumentExchange.js` and the relay tests ignore
   or display them correctly. Run its unit and relay tests; regenerate the
   Android bundled copy.
5. **Remove `/documents/offers`** once GoonCitizen's client uses the new paths.

## Risks to check

- **Row shape grows** for GoonCitizen (step 4). Exchange fields
  (`sealed`/`exchange`) may switch its UI from a legacy buy path to the
  exchange path. Confirm GoonCitizen's buyer supports document exchanges
  before shipping, or strip those fields in its adapter for now.
- **`peerKey` differs** (11 lines): Hub also falls back to `peerId`. Record ids
  for peers without a pubkey can change, so stored GoonCitizen offers may
  duplicate once. They are refreshed by the next inventory response;
  `replacePeerOffers` should drop the old key.
- **`localOffer` / `catalogRowFromOffers` differ slightly**: keep Hub's unless
  GoonCitizen tests need otherwise.
- **`/offers` HTML:** `jsonOrShell` serves the SPA shell to browsers, which
  shows the in-app not-found page until there is an offers screen.
- **Install order** (`docs/agents/`): Hub first, then GoonCitizen against the
  new Hub pin; one test run at a time.

Gate: Hub `npm run ci`; GoonCitizen unit + relay tests.
