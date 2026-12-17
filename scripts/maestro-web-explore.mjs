import { chromium } from "playwright";
import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin });
const line = await new Promise((resolve) => input.once("line", resolve));
input.close();
const { url, browser: channel, max_pages: limit } = JSON.parse(line);
const initial = new URL(url);
initial.hash = "";
const origin = initial.origin;
const queue = [initial.href];
const visited = new Set();
const browser = await chromium.launch({
  channel: channel === "chromium" ? undefined : channel,
  headless: true,
});
try {
  const context = await browser.newContext({
    acceptDownloads: false,
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) => {
    const request = route.request();
    if (!["GET", "HEAD"].includes(request.method())) return route.abort();
    if (
      request.isNavigationRequest() &&
      new URL(request.url()).origin !== origin
    )
      return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(15000);
  while (queue.length && visited.size < limit) {
    const next = queue.shift();
    if (visited.has(next)) continue;
    visited.add(next);
    await page.goto(next, { waitUntil: "domcontentloaded" });
    if(page.url() !== next && visited.has(page.url()))continue;
    visited.add(page.url());
    await page.locator("body").waitFor({state:"visible",timeout:5000});
    const snapshot = await page.evaluate(() => ({
      url: location.href,
      title: document.title.slice(0, 200),
      text: document.body.innerText.slice(0, 8000),
      elements: [...document.querySelectorAll("a,button,input,select,textarea")]
        .filter((element) => element.getClientRects().length)
        .slice(0, 100)
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          text: (
            element.innerText ||
            element.getAttribute("aria-label") ||
            element.getAttribute("placeholder") ||
            ""
          )
            .trim()
            .slice(0, 160),
          href: element.tagName === "A" ? element.href : "",
          id: element.getAttribute("data-testid") || "",
        })),
    }));
    process.stdout.write(JSON.stringify(snapshot) + "\n");
    for (const item of snapshot.elements) {
      if (!item.href) continue;
      const link = new URL(item.href);
      link.hash = "";
      if (
        ["http:", "https:"].includes(link.protocol) &&
        link.origin === origin &&
        !link.username &&
        !link.password &&
        !visited.has(link.href)
      )
        queue.push(link.href);
    }
  }
} finally {
  await browser.close();
}
