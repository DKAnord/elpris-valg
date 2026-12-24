# Elpris Valg

Sammenlign **fast** og **variabel** elaftale på dit eget danske elforbrug – baseret på historiske spotpriser, nettariffer, elafgift og fremtidsscenarier.

**Live demo:** [elpris-valg.dkanord.workers.dev](https://elpris-valg.dkanord.workers.dev)

## Funktioner

- **Demo-profiler:** Prøv værktøjet med det samme med realistiske profiler for lejlighed, parcelhus, elbil (nat- eller aftenladning) og varmepumpe.
- **Lokal filupload i browseren:** Indlæs CSV-, TSV-, XLSX- og JSON-filer fra bl.a. Eloverblik, Norlys, Andel Energi, EWII, OK, Watts og Home Assistant. Filerne parses i en lokal Web Worker med fallback til manuel kolonne-kobling samt håndtering af flere målepunkter og kumulative målerstande.
- **Eloverblik-integration (valgfri):** Hent dine egne time- eller kvartersdata samt nettariffer direkte via din personlige read-only adgangsnøgle (*Refresh Token*) fra [eloverblik.dk](https://www.eloverblik.dk).
- **Historisk backtest (1–3 år):** Sammenlign hvad en fast og variabel aftale faktisk ville have kostet på de samme forbrugstimer – som *Ren elpris* eller *Fuld elregning* og *inkl.* eller *ekskl. moms* – inkl. danske 2026 C-tariffer, Energinet-tariffer og elafgift.
- **Bindingsvinduer (lock-in):** Se hvordan fastprisaftaler ville have klaret sig på tværs af overlappende startmåneder og bindingsperioder (bl.a. 6 og 12 måneder).
- **Monte Carlo-prognose og *Hvad hvis?*-scenarier:** Simulér 12 eller 24 måneder frem med P10/P50/P90-usikkerhedsbånd, break-even-fastpris, sandsynlighed for at variabel er billigst samt et historisk 2022-stressscenarie. Test effekten af elbil (nat/aften), varmepumpe, solceller/batteri og antagelsen om elafgift fra 2028+.
- **Aktuelle elaftaler og benchmarks:** Henter elaftaler fra Strømligning API (ekskl. introrabatter i faste sammenligninger og med outlier-filtrering). Kvartalsvise historiske fastpris-benchmarks er tydeligt markeret som estimater.

## Datakilder og kreditering

- **Energi Data Service (Energinet)** – [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)  
  Kilde: Energinet (https://www.energidataservice.dk)  
  Datasæt: `Elspotprices` (t.o.m. 30. sep. 2025), `DayAheadPrices` (fra 1. okt. 2025) og `DatahubPricelist`.  
  *Ændringer i det indlejrede snapshot (`worker/data/spot-snapshot.ts`):* 15-minutters data fra `DayAheadPrices` er midlet til timepriser, og alle priser (DKK/kWh ekskl. moms) er skaleret med `10.000` til heltal for kompakt indlejring. Energinet har ikke godkendt eller sponsoreret projektet.
- **Strømligning API** – [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)  
  Produkt- og elaftaledata leveres af [Strømligning](https://stromligning.dk) og må **kun anvendes ikke-kommercielt**. Kommerciel brug kræver en særskilt licens fra Strømligning.
- **Eloverblik DataHub** – [eloverblik.dk](https://www.eloverblik.dk)  
  Brugerens eget elforbrug og målepunktstariffer hentes udelukkende via en brugerautoriseret read-only adgangsnøgle på brugerens egen forespørgsel.

## Privatliv og sikkerhed

- **Uploadede filer bliver 100 % i browseren:** CSV-, TSV-, XLSX- og JSON-filer behandles lokalt i en Web Worker og sendes aldrig til nogen server.
- **Stateless Eloverblik-relay:** Når du bruger Eloverblik-integrationen, passerer din adgangsnøgle og dine forbrugsdata stateless gennem serverdelen (`worker/`) uden at payloads eller nøgler gemmes eller logges.
- **Ingen tracing:** Workers-tracing er slået fra i konfigurationen (`cloudflare.config.ts`). Serveren logger kun anonyme driftsoplysninger (`method`, `path`, `status`, `durationMs` og fejlkoder).
- **Kortvarig adgang i fanen:** Adgangsnøglen slettes straks fra inputfeltet efter indsendelse. Den kortvarige adgangstoken fra Eloverblik (gyldig i op til ca. 24 timer) lagres kun i den aktive browserfanes `sessionStorage` og kan slettes med det samme.
- **Beskyttelse af API-endpoints:** Relay-endpoints kræver `application/json`, `same-origin` (`Sec-Fetch-Site` / `Origin`) og er begrænset med rate limiting pr. IP.
- **Tip om Eloverblik-nøglen:** En personlig *Refresh Token* er gyldig i op til 1 år og kan til enhver tid tilbagekaldes på [eloverblik.dk](https://www.eloverblik.dk). Eloverblik har egne hastighedsgrænser (bl.a. 2 kald/min. til token-veksling).

## Lokal udvikling

**Krav:** Node.js 22+ og npm.

```bash
npm install
npm run dev
```

Tilgængelige kommandoer:

| Kommando | Beskrivelse |
| --- | --- |
| `npm run dev` | Starter lokal frontend og Cloudflare Worker via `cf dev` |
| `npm test` | Kører tests med Vitest |
| `npm run typecheck` | Typechecker TypeScript-projekter (`tsc -b`) |
| `npm run build` | Typechecker og bygger produktionsbundle (`tsc -b && cf build`) |
| `npm run check` | Kører `typecheck`, `test` og `build` samlet |
| `npm run deploy:dry-run` | Validerer Cloudflare-deployment uden at udgive |
| `npm run deploy` | Udgiver Worker og statiske filer til Cloudflare |

### Opdatering af spotpris-snapshot

Det indlejrede historiske snapshot i `worker/data/spot-snapshot.ts` kan opdateres manuelt fra Energi Data Service (maks. 2 HTTP-kald med `Retry-After`-håndtering):

```bash
node scripts/refresh-spot-snapshot.mjs [YYYY-MM-DD]
```

## Projektstruktur

- `src/` – React 19 + TypeScript + Tailwind CSS v4 frontend, lokale parsers (`src/lib/parsers/`), Web Worker (`src/workers/parse.worker.ts`) og beregningsmotor (`src/lib/engine/`).
- `worker/` – Cloudflare Worker API (`/api/prices`, `/api/products`, `/api/eloverblik/*`, `/api/health`) med edge-caching, sikkerhedstjek og indlejret spotpris-snapshot (`worker/data/spot-snapshot.ts`).
- `scripts/` – Script til opdatering af Energi Data Service-snapshottet.
- `tests/` – Vitest-tests for beregningsmotor, parsers og Worker.

## Forbehold

Alle beregninger, benchmarks og fremtidsscenarier er **scenariebaserede estimater** og udgør **ikke** finansiel, økonomisk eller juridisk rådgivning. Tjek altid aktuelle priser, tillæg, abonnementer og bindingsvilkår (højst 6 mdr. for private forbrugere efter forbrugeraftaleloven § 28) direkte hos elselskabet, før du vælger eller skifter aftale.

## Licens

Kildekoden er udgivet under [MIT-licensen](LICENSE). Tredjepartsdata og -API'er er fortsat underlagt deres egne licenser – herunder Strømligning API (**CC BY-NC 4.0**, ikke-kommerciel brug) og Energi Data Service (**CC BY 4.0**, Energinet).
