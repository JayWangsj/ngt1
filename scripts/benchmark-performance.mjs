import { chromium } from "@playwright/test";
import { performance } from "node:perf_hooks";

const origins = process.argv.slice(2).map((value) => new URL(value));
if (
  origins.length !== 2 ||
  origins.some(
    (url) =>
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(url.hostname),
  )
)
  throw new Error("Provide two local HTTP performance server URLs.");
const warmups = Number(process.env.NGT_BENCH_WARMUPS ?? 5);
const samples = Number(process.env.NGT_BENCH_SAMPLES ?? 30);
if (
  !Number.isInteger(warmups) ||
  warmups < 0 ||
  !Number.isInteger(samples) ||
  samples < 1
)
  throw new Error("Invalid benchmark sample counts.");

const routes = {
  dashboard: "/",
  orders: "/orders?month=all",
  customers: "/customers",
  inventory: "/inventory",
  prices: "/prices",
  retail: "/retail",
  data: "/settings/data",
};
const scenarios = Object.fromEntries(
  Object.entries(routes).map(([name, path]) => [
    name,
    {
      path,
      measure: async (page, url) => {
        const response = await page.goto(url.href, { waitUntil: "load" });
        if (!response?.ok())
          throw new Error(`Navigation HTTP ${response?.status()}`);
        return page.evaluate(
          () => performance.getEntriesByType("navigation")[0].loadEventStart,
        );
      },
    },
  ]),
);
function interaction(path, action) {
  return {
    path,
    prepare: async (page, url) => {
      const response = await page.goto(url.href);
      if (!response?.ok())
        throw new Error(`Preparation HTTP ${response?.status()}`);
    },
    measure: async (page) => {
      const start = performance.now();
      await action(page);
      return performance.now() - start;
    },
  };
}
scenarios.customerDetail = interaction(
  "/customers?q=393300000001",
  async (page) => {
    const row = page.locator("[data-customer] a").first();
    const expected = (await row.locator("span").first().innerText()).trim();
    await row.click();
    await page.waitForFunction((name) => {
      const panel = document.querySelector("[data-customer-detail]");
      const input = panel?.querySelector("input");
      return (
        panel?.getAttribute("aria-busy") === "false" &&
        input?.value.trim() === name &&
        !input.disabled &&
        !input.closest("[inert]")
      );
    }, expected);
  },
);
scenarios.orderSearch = interaction("/orders?month=all", async (page) => {
  await page
    .getByPlaceholder(
      "Numero, cliente, telefono, dispositivo, IMEI o intervento",
    )
    .fill("long-tail-101");
  await page.waitForURL((url) => url.searchParams.get("q") === "long-tail-101");
  await page
    .locator(".order-code-link")
    .filter({ hasText: "00000000101" })
    .first()
    .waitFor();
});
scenarios.unpaid = interaction("/orders", async (page) => {
  await page.locator('a[href*="view=unpaid"]').first().click();
  await page.waitForURL((url) => url.searchParams.get("view") === "unpaid");
  await page.locator(".order-list-body tr").first().waitFor();
  await page.locator(".order-pagination").waitFor();
});

const selected =
  process.env.NGT_BENCH_CASES?.split(",") ?? Object.keys(scenarios);
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
};
const browser = await chromium.launch();
try {
  const pages = await Promise.all(
    origins.map(() =>
      browser.newPage({ viewport: { width: 1600, height: 1000 } }),
    ),
  );
  for (const page of pages) {
    page.setDefaultTimeout(20_000);
    await page.addInitScript(() => {
      window.__ngtBenchLongTasks = [];
      new PerformanceObserver((entries) => {
        window.__ngtBenchLongTasks.push(
          ...entries.getEntries().map((entry) => entry.duration),
        );
      }).observe({ type: "longtask", buffered: true });
    });
  }
  for (const name of selected) {
    console.error(`Measuring ${name}`);
    const scenario = scenarios[name];
    if (!scenario) throw new Error(`Unknown scenario ${name}`);
    const results = [[], []];
    const telemetry = [[], []];
    const errors = [0, 0];
    for (let i = 0; i < warmups + samples; i++) {
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const page = pages[index];
        const url = new URL(scenario.path, origins[index]);
        try {
          await scenario.prepare?.(page, url);
          const elapsed = await scenario.measure(page, url);
          if (i >= warmups) {
            results[index].push(elapsed);
            telemetry[index].push(
              await page.evaluate(() => {
                const navigation =
                  performance.getEntriesByType("navigation")[0];
                return {
                  htmlBytes: navigation?.decodedBodySize ?? 0,
                  longTasks: window.__ngtBenchLongTasks?.length ?? 0,
                };
              }),
            );
          }
        } catch (error) {
          if (i >= warmups) errors[index]++;
          console.error(`${name} [${index}]: ${error.message}`);
        }
      }
    }
    const report = results.map((times, index) => ({
      samples: times.length,
      errors: errors[index],
      medianMs: percentile(times, 0.5),
      p95Ms: percentile(times, 0.95),
      htmlBytesMedian: percentile(
        telemetry[index].map((x) => x.htmlBytes),
        0.5,
      ),
      longTasksMedian: percentile(
        telemetry[index].map((x) => x.longTasks),
        0.5,
      ),
    }));
    console.log(
      JSON.stringify({
        scenario: name,
        baseline: report[0],
        candidate: report[1],
      }),
    );
    if (errors.some(Boolean)) process.exitCode = 1;
  }
} finally {
  await browser.close();
}
