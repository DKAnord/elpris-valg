import { describe, expect, it, vi } from "vitest";
import { fetchProductsCatalog, parseStromligningCompanies } from "../../worker/catalog.ts";
import { parseBindingMonths } from "../../worker/catalog-normalize.ts";

const SAMPLE_COMPANIES = [
  {
    name: "NRGi",
    verified: true,
    link: "https://nrgi.dk/",
    products: [
      {
        id: "nrgi_time",
        name: "NRGi Time",
        productType: "variable",
        custom: false,
        bindingPeriod: null,
        updated: "2026-10-21T12:00:00.000Z",
        prices: [
          { name: "Spotpris", amount: null, variable: true, enabled: true },
          {
            name: "Tillæg til spotpris",
            amount: 0.04,
            toDate: "2026-01-31T23:00:00.000Z",
            enabled: true,
          },
          {
            name: "Handelsomkostning",
            amount: 0.00232,
            toDate: "2026-01-31T23:00:00.000Z",
            enabled: true,
          },
          {
            name: "Disabled skjult tillæg",
            amount: 1.0,
            enabled: false,
          },
          {
            name: "Tillæg til spotpris",
            amount: 0.072,
            fromDate: "2026-01-31T23:00:00.000Z",
            enabled: true,
          },
        ],
        fees: [
          {
            name: "Abonnement",
            amount: 69.6,
            feeType: "subscription",
            paymentsPerYear: 4,
            frequency: "quarterly",
          },
          {
            name: "Betalingsservice",
            amount: 6.4,
            feeType: "payment",
            frequency: "monthly",
          },
        ],
      },
      {
        id: "nrgi_kvartal",
        name: "NRGi Kvartal",
        productType: "fixed",
        custom: false,
        bindingPeriod: "6 mdr. binding",
        prices: [
          {
            name: "Fast pris",
            amount: 0.896,
            region: "DK1",
            fromDate: "2026-06-30T22:00:00.000Z",
            toDate: "2026-09-30T22:00:00.000Z",
            enabled: true,
          },
          {
            name: "Fast pris",
            amount: 1.30592,
            region: "DK1",
            fromDate: "2026-09-30T22:00:00.000Z",
            enabled: true,
          },
          {
            name: "Fast pris",
            amount: 0.92,
            region: "DK2",
            fromDate: "2026-06-30T22:00:00.000Z",
            toDate: "2026-09-30T22:00:00.000Z",
            enabled: true,
          },
          {
            name: "Fast pris",
            amount: 1.31408,
            region: "DK2",
            fromDate: "2026-09-30T22:00:00.000Z",
            enabled: true,
          },
        ],
        fees: [
          {
            name: "Abonnement",
            amount: 23.2,
            feeType: "subscription",
            paymentsPerYear: 12,
            frequency: "monthly",
          },
        ],
      },
    ],
  },
];

describe("worker/catalog", () => {
  it("preserves Strømligning ex-moms amounts, sums overlapping surcharges, normalizes subscriptions, and ignores disabled entries", () => {
    const parsed = parseStromligningCompanies(SAMPLE_COMPANIES);
    expect(parsed.companyCount).toBe(1);
    expect(parsed.products).toHaveLength(2);

    const variable = parsed.products.find((p) => p.productType === "variable");
    expect(variable).toBeDefined();
    // 69.6 * 4 / 12 = 23.2 (NOT divided by 1.25!)
    expect(variable?.subscriptionMonthlyDkkExMoms).toBe(23.2);
    expect(variable?.surchargePeriods).toEqual([
      {
        amountDkkExMoms: 0.04232,
        region: undefined,
        fromUtcMs: undefined,
        toUtcMs: Date.parse("2026-01-31T23:00:00.000Z"),
        label: "Tillæg til spotpris + Handelsomkostning",
      },
      {
        amountDkkExMoms: 0.072,
        region: undefined,
        fromUtcMs: Date.parse("2026-01-31T23:00:00.000Z"),
        toUtcMs: undefined,
        label: "Tillæg til spotpris",
      },
    ]);

    const fixed = parsed.products.find((p) => p.productType === "fixed");
    expect(fixed).toBeDefined();
    expect(fixed?.bindingMonths).toBe(6);
    expect(fixed?.subscriptionMonthlyDkkExMoms).toBe(23.2);
    expect(fixed?.fixedPricePeriods).toHaveLength(4);
    expect(fixed?.fixedPricePeriods[0]).toMatchObject({
      amountDkkExMoms: 0.896,
      region: "DK1",
      fromUtcMs: Date.parse("2026-06-30T22:00:00.000Z"),
      toUtcMs: Date.parse("2026-09-30T22:00:00.000Z"),
    });
    expect(fixed?.fixedPricePeriods[3]).toMatchObject({
      amountDkkExMoms: 1.31408,
      region: "DK2",
      fromUtcMs: Date.parse("2026-09-30T22:00:00.000Z"),
    });
  });

  it("sums global fixed-product add-ons into regional base periods and skips add-on-only windows", () => {
    const parsed = parseStromligningCompanies([
      {
        name: "NRGi",
        verified: true,
        products: [
          {
            id: "nrgi_kvartal_klima",
            name: "NRGi Kvartal Klimatilvalg",
            productType: "fixed",
            custom: false,
            prices: [
              { name: "Fast pris", amount: 1.30592, region: "DK1", enabled: true },
              { name: "Fast pris", amount: 1.31408, region: "DK2", enabled: true },
              { name: "Klimatilvalg", amount: 0.01608, enabled: true },
            ],
            fees: [],
          },
        ],
      },
      {
        name: "Energi Viborg",
        verified: true,
        products: [
          {
            id: "dit_el_klima",
            name: "Dit-El - Klima-El",
            productType: "fixed",
            custom: false,
            prices: [
              {
                name: "Fast pris",
                amount: 0.904,
                region: "DK1",
                fromDate: "2023-12-31T23:00:00.000Z",
                toDate: "2024-03-31T22:00:00.000Z",
                enabled: true,
              },
              {
                name: "Fast pris",
                amount: 0.904,
                region: "DK2",
                fromDate: "2023-12-31T23:00:00.000Z",
                toDate: "2024-03-31T22:00:00.000Z",
                enabled: true,
              },
              {
                name: "Fast pris",
                amount: 1.28,
                region: "DK1",
                fromDate: "2024-03-31T22:00:00.000Z",
                enabled: true,
              },
              {
                name: "Fast pris",
                amount: 1.28,
                region: "DK2",
                fromDate: "2024-03-31T22:00:00.000Z",
                enabled: true,
              },
              { name: "Tillæg - Klima-El", amount: 0.07, enabled: true },
            ],
            fees: [],
          },
        ],
      },
      {
        name: "Ørsted",
        verified: true,
        products: [
          {
            id: "orsted_vind",
            name: "Fast MånedsEl +Vind",
            productType: "fixed",
            custom: false,
            prices: [
              {
                name: "Fast pris",
                amount: 1.72808,
                region: "DK1",
                fromDate: "2026-11-30T23:00:00.000Z",
                enabled: true,
              },
              {
                name: "Fast pris",
                amount: 1.74928,
                region: "DK2",
                fromDate: "2026-11-30T23:00:00.000Z",
                enabled: true,
              },
              {
                name: "Myndighedsbehandling",
                amount: 0.00063854,
                fromDate: "2025-12-31T23:00:00.000Z",
                enabled: true,
              },
            ],
            fees: [],
          },
        ],
      },
    ]);

    const nrgiKlima = parsed.products.find((p) => p.name === "NRGi Kvartal Klimatilvalg");
    expect(nrgiKlima?.fixedPricePeriods).toEqual([
      { amountDkkExMoms: 1.322, region: "DK1", fromUtcMs: undefined, toUtcMs: undefined, label: "Fast pris + Klimatilvalg" },
      { amountDkkExMoms: 1.33016, region: "DK2", fromUtcMs: undefined, toUtcMs: undefined, label: "Fast pris + Klimatilvalg" },
    ]);

    const ditElKlima = parsed.products.find((p) => p.name === "Dit-El - Klima-El");
    expect(ditElKlima?.fixedPricePeriods).toEqual([
      {
        amountDkkExMoms: 0.974,
        fromUtcMs: Date.parse("2023-12-31T23:00:00.000Z"),
        toUtcMs: Date.parse("2024-03-31T22:00:00.000Z"),
        label: "Fast pris + Tillæg - Klima-El",
      },
      {
        amountDkkExMoms: 1.35,
        fromUtcMs: Date.parse("2024-03-31T22:00:00.000Z"),
        toUtcMs: undefined,
        label: "Fast pris + Tillæg - Klima-El",
      },
    ]);
    expect(ditElKlima?.fixedPricePeriods.every((p) => p.amountDkkExMoms >= 0.2)).toBe(true);

    const orsted = parsed.products.find((p) => p.name === "Fast MånedsEl +Vind");
    expect(orsted?.fixedPricePeriods).toEqual([
      {
        amountDkkExMoms: 1.728719,
        region: "DK1",
        fromUtcMs: Date.parse("2026-11-30T23:00:00.000Z"),
        toUtcMs: undefined,
        label: "Fast pris + Myndighedsbehandling",
      },
      {
        amountDkkExMoms: 1.749919,
        region: "DK2",
        fromUtcMs: Date.parse("2026-11-30T23:00:00.000Z"),
        toUtcMs: undefined,
        label: "Fast pris + Myndighedsbehandling",
      },
    ]);
  });

  it("returns curated_fallback with Danish warning and benchmarks when Strømligning fails", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("timeout");
    });

    const res = await fetchProductsCatalog({
      fetchFn: fetchMock,
      cache: null,
      nowMs: Date.parse("2026-12-23T12:00:00Z"),
    });

    expect(res.source).toBe("curated_fallback");
    expect(res.warning).toBeDefined();
    expect(res.products.length).toBeGreaterThanOrEqual(8);
    expect(res.products.every((p) => p.source === "curated")).toBe(true);
    expect(res.benchmarks.length).toBeGreaterThanOrEqual(3);
    expect(res.benchmarks[0].fixedPricePeriods.some((p) => p.region === "DK1")).toBe(true);
    expect(res.benchmarks[0].fixedPricePeriods.some((p) => p.region === "DK2")).toBe(true);
  });

  it("classifies rateLockType, extracts lowest payment fee and paymentConditions, and calibrates Q4 2026 benchmark", async () => {
    const parsed = parseStromligningCompanies([
      {
        name: "Norlys",
        verified: true,
        products: [
          {
            id: "norlys_fast_1y",
            name: "FastEl 1 år",
            productType: "fixed",
            custom: false,
            bindingPeriod: "12 mdr. binding",
            paymentConditions: "  Forbrugsafregnet månedligt  ",
            prices: [
              { name: "Fast pris", amount: 1.39448, region: "DK1", enabled: true },
              { name: "Fast pris", amount: 1.41184, region: "DK2", enabled: true },
            ],
            fees: [
              { name: "Betalingsservice", amount: 5.4, feeType: "payment", frequency: "monthly", paymentsPerYear: 12 },
              { name: "Betalingskort", amount: 0, feeType: "payment", frequency: "monthly" },
              { name: "Indbetalingskort", amount: 39.2, feeType: "payment", frequency: "monthly" },
            ],
          },
        ],
      },
      {
        name: "NRGi",
        verified: true,
        products: [
          {
            id: "nrgi_kvartal",
            name: "NRGi Kvartal",
            productType: "fixed",
            custom: false,
            bindingPeriod: null,
            paymentConditions: "Forbrugsafregnet månedligt",
            prices: [
              { name: "Fast pris", amount: 1.30592, region: "DK1", enabled: true },
              { name: "Fast pris", amount: 1.31408, region: "DK2", enabled: true },
            ],
            fees: [
              { name: "Betalingsservice", amount: 6.4, feeType: "payment", frequency: "monthly" },
              { name: "MobilePay", amount: 0, feeType: "payment", frequency: "monthly", paymentsPerYear: 12 },
            ],
          },
        ],
      },
      {
        name: "AURA",
        verified: true,
        products: [
          {
            id: "aura_fastel",
            name: "FastEl",
            productType: "fixed",
            custom: false,
            bindingPeriod: null,
            prices: [
              { name: "Fast pris", amount: 1.00824, region: "DK1", toDate: "2026-09-30T22:00:00.000Z", enabled: true },
              { name: "Fast pris", amount: 1.28864, region: "DK1", fromDate: "2026-09-30T22:00:00.000Z", enabled: true },
            ],
            fees: [
              { name: "Betalingsservice", amount: 6, feeType: "payment", frequency: "monthly", paymentsPerYear: 12 },
              { name: "Indbetalingskort", amount: 39.2, feeType: "payment", frequency: "quarterly" },
            ],
          },
        ],
      },
      {
        name: "Ørsted",
        verified: true,
        products: [
          {
            id: "orsted_maned",
            name: "Fast MånedsEl +Vind",
            productType: "fixed",
            custom: false,
            bindingPeriod: "2 mdr. binding",
            prices: [
              { name: "Fast pris", amount: 1.72808, region: "DK1", fromDate: "2026-11-30T23:00:00.000Z", enabled: true },
            ],
            fees: [
              { name: "Betalingsservice", amount: 6.5, feeType: "payment", frequency: "monthly", paymentsPerYear: 12 },
            ],
          },
          {
            id: "orsted_flexpris",
            name: "Flexpris El",
            productType: "fixed",
            custom: false,
            bindingPeriod: "2 mdr. binding",
            prices: [
              {
                name: "Fast pris",
                amount: 1.68104,
                region: "DK1",
                fromDate: "2026-11-30T23:00:00.000Z",
                conditions: "Prisen fastsættes for én måned ad gangen og inkluderer Ørsteds omkostninger.",
                enabled: true,
              },
            ],
            fees: [
              { name: "Betalingsservice", amount: 6.5, feeType: "payment", frequency: "monthly", paymentsPerYear: 12 },
            ],
          },
        ],
      },
      {
        name: "Energi Viborg",
        verified: true,
        products: [
          {
            id: "dit_el",
            name: "Dit-El",
            productType: "fixed",
            custom: false,
            bindingPeriod: null,
            paymentConditions: "Acontobetaling kvartalsvis",
            prices: [{ name: "Fast pris", amount: 1.28, region: "DK1", enabled: true }],
            fees: [
              { name: "Indbetalingskort", amount: 20, feeType: "payment", frequency: "quarterly" },
              { name: "Betalingsservice", amount: 8, feeType: "payment", frequency: "quarterly", paymentsPerYear: 4 },
            ],
          },
        ],
      },
    ]);

    const byName = (name: string) => parsed.products.find((p) => p.name === name);
    expect(byName("FastEl 1 år")?.rateLockType).toBe("fixed_term");
    expect(byName("FastEl 1 år")?.paymentConditions).toBe("Forbrugsafregnet månedligt");
    expect(byName("FastEl 1 år")?.paymentFeeMonthlyDkkExMoms).toBe(0);

    expect(byName("NRGi Kvartal")?.rateLockType).toBe("quarterly");
    expect(byName("NRGi Kvartal")?.paymentFeeMonthlyDkkExMoms).toBe(0);

    expect(byName("FastEl")?.rateLockType).toBe("quarterly");
    expect(byName("FastEl")?.paymentFeeMonthlyDkkExMoms).toBe(6);

    expect(byName("Fast MånedsEl +Vind")?.rateLockType).toBe("monthly");
    expect(byName("Fast MånedsEl +Vind")?.paymentFeeMonthlyDkkExMoms).toBe(6.5);

    expect(byName("Flexpris El")?.rateLockType).toBe("monthly");

    expect(byName("Dit-El")?.rateLockType).toBe("quarterly");
    expect(byName("Dit-El")?.paymentConditions).toBe("Acontobetaling kvartalsvis");
    expect(byName("Dit-El")?.paymentFeeMonthlyDkkExMoms).toBe(2.67);

    const fallback = await fetchProductsCatalog({
      fetchFn: vi.fn<typeof fetch>(async () => {
        throw new Error("offline");
      }),
      cache: null,
    });
    expect(fallback.benchmarks.every((b) => b.rateLockType === "benchmark")).toBe(true);
    const q4Dk1 = fallback.benchmarks[0].fixedPricePeriods.find(
      (p) => p.label === "Q4 2026" && p.region === "DK1",
    );
    const q4Dk2 = fallback.benchmarks[0].fixedPricePeriods.find(
      (p) => p.label === "Q4 2026" && p.region === "DK2",
    );
    expect(q4Dk1?.amountDkkExMoms).toBe(1.38);
    expect(q4Dk2?.amountDkkExMoms).toBe(1.42);
    expect(fallback.products.find((p) => p.id === "curated_andel_fast_12")?.rateLockType).toBe(
      "fixed_term",
    );
    expect(fallback.products.find((p) => p.id === "curated_nrgi_kvartal")?.rateLockType).toBe(
      "quarterly",
    );
  });

  it("returns stromligning source plus benchmarks on successful fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SAMPLE_COMPANIES), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const res = await fetchProductsCatalog({ fetchFn: fetchMock, cache: null });
    expect(res.source).toBe("stromligning");
    expect(res.warning).toBeUndefined();
    expect(res.companyCount).toBe(1);
    expect(res.products).toHaveLength(2);
    expect(res.benchmarks.length).toBe(3);
  });

  it("flags intro products without negative subscriptions, drops fixed outliers, and sets defaultFixedProductId", async () => {
    const companies = [
      {
        name: "Andel Energi",
        verified: true,
        products: [
          {
            id: "andel_intro",
            name: "FlexEnergi Intro",
            productType: "variable",
            bindingPeriod: 0,
            fees: [
              { feeType: "subscription", amount: -80, period: "month", toPeriodMonths: 6, enabled: true },
              { feeType: "subscription", amount: 29, period: "month", fromPeriodMonths: 6, enabled: true },
            ],
            prices: [{ name: "Spotpris", variable: true, enabled: true }],
          },
        ],
      },
      {
        name: "Normal El",
        verified: true,
        products: [
          {
            id: "normal_fix_1",
            name: "Fastpris 6 mdr",
            productType: "fixed",
            fixedPriceKind: "signup",
            durationMonths: 6,
            bindingPeriod: 6,
            fees: [{ feeType: "subscription", amount: 29, period: "month", enabled: true }],
            prices: [{ name: "Fastpris", amount: 1.3, variable: false, enabled: true }],
          },
          {
            id: "normal_fix_2",
            name: "Fastpris 12 mdr",
            productType: "fixed",
            fixedPriceKind: "signup",
            durationMonths: 12,
            bindingPeriod: 12,
            fees: [{ feeType: "subscription", amount: 29, period: "month", enabled: true }],
            prices: [{ name: "Fastpris", amount: 1.35, variable: false, enabled: true }],
          },
          {
            id: "normal_fix_3",
            name: "Fastpris 24 mdr",
            productType: "fixed",
            fixedPriceKind: "period",
            durationMonths: 3,
            bindingPeriod: 0,
            fees: [{ feeType: "subscription", amount: 29, period: "month", enabled: true }],
            prices: [{ name: "Fastpris", amount: 1.4, variable: false, enabled: true }],
          },
          {
            id: "normal_fix_4",
            name: "Fastpris Standard",
            productType: "fixed",
            fixedPriceKind: "signup",
            durationMonths: 12,
            bindingPeriod: 6,
            fees: [{ feeType: "subscription", amount: 29, period: "month", enabled: true }],
            prices: [{ name: "Fastpris", amount: 1.32, variable: false, enabled: true }],
          },
        ],
      },
      {
        name: "Cheap Energy",
        verified: true,
        products: [
          {
            id: "cheap_outlier",
            name: "Fastpris 6 mnd",
            productType: "fixed",
            bindingPeriod: 6,
            fees: [{ feeType: "subscription", amount: 29, period: "month", enabled: true }],
            prices: [{ name: "Fastpris", amount: 3.99, variable: false, enabled: true }],
          },
        ],
      },
    ];

    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(companies), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const res = await fetchProductsCatalog({ fetchFn: fetchMock, cache: null });
    const intro = res.products.find((p) => p.name.includes("FlexEnergi Intro"));
    expect(intro?.isIntro).toBe(true);
    expect(intro?.introMonths).toBe(6);
    expect(intro?.subscriptionMonthlyDkkExMoms).toBe(29);
    expect(intro?.regularSubscriptionDkkMonth).toBe(29);
    expect(intro?.introSubscriptionDkkMonth).toBe(-80);

    const fix12 = res.products.find((p) => p.name === "Fastpris 12 mdr");
    expect(fix12?.fixedPriceKind).toBe("signup");
    expect(fix12?.bindingExceedsConsumerLimit).toBe(true);

    const fixQ = res.products.find((p) => p.name === "Fastpris 24 mdr");
    expect(fixQ?.fixedPriceKind).toBe("period");

    expect(res.products.some((p) => p.name === "Fastpris 6 mnd")).toBe(false);
    expect(res.excludedProducts?.some((e) => e.reason === "price_outlier")).toBe(true);
    expect(res.defaultFixedProductId).toBeTruthy();
    expect(res.benchmarks.every((b) => b.isEstimate === true)).toBe(true);
  });

  it("handles agreementFrom/agreementTo cohorts, multi-tier ENLY, fromConsumption, exit fees, unverified flags, https links, and binding units", () => {
    const nowMs = Date.parse("2026-12-24T00:00:00.000Z");
    const parsed = parseStromligningCompanies(
      [
        {
          name: "Energi Fyn",
          verified: true,
          link: "https://www.energifyn.dk/",
          products: [
            {
              id: "spotel",
              name: "SpotEL",
              productType: "variable",
              prices: [
                {
                  name: "Tillæg til spotpris",
                  amount: 0.07,
                  agreementTo: "2026-10-13T22:00:00.000Z",
                  enabled: true,
                },
                {
                  name: "Tillæg til spotpris",
                  amount: 0.08,
                  agreementFrom: "2026-10-13T22:00:00.000Z",
                  enabled: true,
                },
              ],
              fees: [
                {
                  name: "Abonnement",
                  amount: 12,
                  feeType: "subscription",
                  frequency: "monthly",
                  agreementTo: "2026-10-13T22:00:00.000Z",
                },
                {
                  name: "Abonnement",
                  amount: 16,
                  feeType: "subscription",
                  frequency: "monthly",
                  agreementFrom: "2026-10-13T22:00:00.000Z",
                },
              ],
            },
            {
              id: "fleksibel_high",
              name: "FleksibEl højt forbrug",
              productType: "variable",
              prices: [
                { name: "Tillæg til spotpris", amount: 0, toConsumption: 15000, enabled: true },
                { name: "Tillæg til spotpris", amount: 0.07, fromConsumption: 15000, enabled: true },
              ],
              fees: [],
            },
          ],
        },
        {
          name: "ENLY",
          verified: false,
          link: "javascript:alert(1)",
          products: [
            {
              id: "enly_apt",
              name: "Lejlighed",
              productType: "variable",
              maxConsumption: 3000,
              link: "http://insecure.example/offer",
              unverified: true,
              prices: [
                { name: "Tillæg til spotpris", amount: 0.008, fromConsumption: 3000, enabled: true },
                {
                  name: "Nulpris indtil 250 kWh (estimeret spotpris, elafgift, transport mv)",
                  amount: -1.12,
                  toConsumption: 3000,
                  enabled: true,
                },
              ],
              fees: [{ name: "Abonnement", amount: 311.2, feeType: "subscription", frequency: "monthly" }],
            },
          ],
        },
        {
          name: "Cheap Energy",
          verified: true,
          link: "https://user:pass@cheap.example/",
          products: [
            {
              id: "cheap_24",
              name: "Fastpris 24 mnd",
              productType: "fixed",
              bindingPeriod: "6 mdr binding",
              minConsumption: 1000,
              maxConsumption: 20000,
              prices: [
                { name: "Fast pris", amount: 1.49, minPrice: 0, maxPrice: 2.25, enabled: true },
              ],
              fees: [
                {
                  name: "Frikøb ved opsigelse før aftalens udløb",
                  amount: 1200,
                  feeType: "fee",
                  enabled: true,
                },
              ],
            },
          ],
        },
      ],
      { nowMs },
    );

    const spotEl = parsed.products.find((p) => p.name === "SpotEL");
    expect(spotEl?.surchargePeriods[0]?.amountDkkExMoms).toBe(0.08);
    expect(spotEl?.subscriptionMonthlyDkkExMoms).toBe(16);
    expect(spotEl?.companyLink).toBe("https://www.energifyn.dk/");

    const highTier = parsed.products.find((p) => p.name === "FleksibEl højt forbrug");
    expect(highTier?.surchargePeriods[0]?.amountDkkExMoms).toBe(0.07);

    const enly = parsed.products.find((p) => p.name === "Lejlighed");
    expect(enly?.surchargePeriods[0]?.amountDkkExMoms).toBe(0.008);
    expect(enly?.maxConsumptionKwh).toBe(3000);
    expect(enly?.unverified).toBe(true);
    expect(enly?.link).toBeUndefined();
    expect(enly?.companyLink).toBeUndefined();

    const cheap = parsed.products.find((p) => p.name === "Fastpris 24 mnd");
    expect(cheap?.exitFeeDkk).toBe(1200);
    expect(cheap?.minConsumptionKwh).toBe(1000);
    expect(cheap?.maxConsumptionKwh).toBe(20000);
    expect(cheap?.companyLink).toBeUndefined();
    expect(cheap?.paymentConditions).toContain("Spotgulv");
    expect(cheap?.paymentConditions).toContain("Prisloft");

    expect(parseBindingMonths("12 uger")).toBe(3);
    expect(parseBindingMonths("26 uger")).toBe(6);
    expect(parseBindingMonths("30 dage")).toBe(1);
    expect(parseBindingMonths("ingen binding")).toBeNull();
  });

  it("extends benchmark quarters into 2027 marked explicitly as estimates", async () => {
    const res = await fetchProductsCatalog({
      fetchFn: vi.fn<typeof fetch>(async () => {
        throw new Error("offline");
      }),
      cache: null,
    });
    expect(res.warning).not.toContain("(ekskl. moms)");
    const q1_2027 = res.benchmarks[0].fixedPricePeriods.find(
      (p) => p.label === "Q1 2027 (estimat)" && p.region === "DK1",
    );
    expect(q1_2027?.amountDkkExMoms).toBe(1.38);
  });
});
