import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

test.use({ channel: "chrome" });

test("operations requires credentials and carries only bounded operational data", async ({
  request,
}) => {
  const url = "/api/v1/operations";
  expect(
    (await request.get(url, { headers: { "X-API-Key": "" } })).status(),
  ).toBe(401);
  const response = await request.get(url);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["x-trace-id"]).toMatch(/^[a-f0-9]{32}$/);
  const body = await response.json();
  expect(body.schema).toBe("blackbox.operations.v1");
  expect(body.orders.length).toBeLessThanOrEqual(50);
  for (const order of body.orders)
    expect(Object.keys(order).sort()).toEqual([
      "created",
      "id",
      "status",
      "version",
    ]);
});

test("development console connects, refreshes and clears the local session", async ({
  browser,
  baseURL,
}) => {
  const page = await browser.newPage({ baseURL });
  await page.goto("/live.html");
  await page.fill("#key", process.env.BLACKBOX_API_KEY!);
  await page.click("#connect");
  await expect(page.locator("#status")).toContainText("Connected");
  await expect(page.locator("#key")).toHaveValue("");
  await page.click("#refresh");
  await page.click("#stop");
  await expect(page.locator("#session")).toBeHidden();
  await expect(page.locator("#orderlist")).toBeEmpty();
  await page.close();
});

test("recorded orders, recovery, delivery decisions and mobile layout", async ({
  browser,
}) => {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(resolve("../../demo/index.html")).href);
  await expect(page.locator("#orderlist button")).toHaveCount(12);
  await page.locator("#scrub").press("Home");
  await expect(page.locator("#queue")).toHaveText("28");
  await page.locator("#scrub").press("End");
  await expect(page.locator("#receipts")).toHaveText("28");
  await page.click("[data-view=broker]");
  await page.locator("#exceptions button").first().click();
  await expect(page.locator("#requestIds")).toContainText("Dispatch failed");
  await page.click("#conflict");
  await expect(page.locator("#decision")).toContainText("quarantined");
  await page.selectOption("#mode", "offset");
  await expect(page.locator("#effects")).toHaveText("3");
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 880 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await page.close();
});
