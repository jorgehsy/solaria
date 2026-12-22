import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { FAKE_GITHUB } from "../playwright.config.ts";

/** Black holes and pipeline cards (ADR 0007) on the fake repo `acme/maps`: PR 21 closes issue 7. */
const post = (path: string, body: unknown) => fetch(`${FAKE_GITHUB}${path}`, { method: "POST", body: JSON.stringify(body) });
const reset = () => post("/__repo", { repo: "acme/maps", reset: true });
test.beforeEach(reset);
test.afterEach(reset);

const good = { id: 1, number: 1, branch: "other", jobs: [{ name: "lint" }, { name: "tests" }, { name: "gate" }] };
const lint = { name: "lint", status: "completed" };

async function hoverIssue(page: Page, n: number) {
  await expect(page.locator(".lab-map")).toHaveCount(1);
  await page.keyboard.press("/");
  await page.getByRole("combobox", { name: "Search for an issue or Map" }).fill(`#${n}`);
  await page.getByRole("option").first().click();
  await expect(async () => {
    await page.mouse.move(720, 450);
    await page.mouse.move(721, 451);
    await expect(page.locator(".tip")).toContainText(`acme/maps #${n}`, { timeout: 500 });
  }).toPass({ timeout: 8000 });
}

// Each test has its own run ids: the server never reads a finished run's jobs again.
/** The black hole beside the only Galaxy: its first spot is to the right, level with the centre. */
async function findHole(page: Page): Promise<boolean> {
  for (let x = 740; x < 1430; x += 14) {
    await page.mouse.move(x, 447);
    await page.waitForTimeout(40);
    if (await page.locator(".tip.has-ci").count()) return true;
  }
  return false;
}

test("a black hole shows a running pipeline, stays when it fails and its card says why", async ({ page }) => {
  await post("/__runs", { repo: "acme/maps", runs: [good, {
    id: 3, number: 3, branch: "pr-21", status: "in_progress",
    jobs: [lint, { name: "tests", status: "in_progress" }],
  }] });
  await page.goto("/");
  await expect(page.locator(".lab-map")).toHaveCount(1);
  await expect(async () => expect(await findHole(page)).toBe(true)).toPass({ timeout: 15_000 });
  const tip = page.locator(".tip");
  await expect(tip).toContainText("acme/maps #21");
  await expect(tip.locator(".ci-stages li.is-running")).toContainText("tests");
  await post("/__runs", { repo: "acme/maps", runs: [good, {
    id: 3, number: 3, branch: "pr-21", conclusion: "failure",
    jobs: [lint, { name: "tests", conclusion: "failure" }],
  }] });
  await expect(tip.locator(".ci-status.is-failed")).toBeVisible();
  await expect(tip.locator(".ci-stages li.is-failed")).toContainText("tests");
});

test("a black hole is gone once its pipeline passes", async ({ page }) => {
  const run = { id: 4, number: 4, branch: "pr-21" };
  await post("/__runs", { repo: "acme/maps", runs: [good, { ...run, status: "in_progress", jobs: [lint, { name: "tests", status: "in_progress" }] }] });
  await page.goto("/");
  await expect(page.locator(".lab-map")).toHaveCount(1);
  await expect(async () => expect(await findHole(page)).toBe(true)).toPass({ timeout: 15_000 });
  await post("/__runs", { repo: "acme/maps", runs: [good, { ...run, jobs: [lint, { name: "tests" }] }] });
  // The pointer has not moved: the card closes with its black hole.
  await expect(page.locator(".tip.on")).toHaveCount(0);
  expect(await findHole(page)).toBe(false);
});

test("the open card follows a pipeline from running to failed", async ({ page }) => {
  await post("/__runs", { repo: "acme/maps", runs: [good, {
    id: 2, number: 2, branch: "pr-21", status: "in_progress",
    jobs: [lint, { name: "tests", status: "in_progress", steps: [{ name: "Install", status: "completed" }, { name: "Unit tests", status: "in_progress" }, { name: "Upload", status: "queued" }] }],
  }] });
  await page.goto("/");
  await hoverIssue(page, 7);
  const tip = page.locator(".tip");
  await expect(tip.locator(".ci-stages li")).toHaveCount(3);
  await expect(tip.locator(".ci-stages li.is-running")).toContainText("tests");
  await expect(tip.locator(".ci-step")).toContainText("Unit tests");
  // GitHub has not listed the gate yet: it comes from the last good run.
  await expect(tip.locator(".ci-stages li.is-waiting")).toContainText("gate");

  await post("/__runs", { repo: "acme/maps", runs: [good, {
    id: 2, number: 2, branch: "pr-21", conclusion: "failure",
    jobs: [lint, { name: "tests", conclusion: "failure", steps: [{ name: "Install" }, { name: "Unit tests", conclusion: "failure" }] }],
  }] });
  // The pointer has not moved: the card changes by itself.
  await expect(tip.locator(".ci-stages li.is-failed")).toContainText("tests");
  await expect(tip.locator(".ci-status.is-failed")).toBeVisible();
});

test("a token without Actions read shows the issue with no pipeline", async ({ page }) => {
  await post("/__runs", { repo: "acme/maps", denied: true });
  await page.goto("/");
  await hoverIssue(page, 7);
  await expect(page.locator(".tip")).toContainText("In review");
  await expect(page.locator(".tip .ci")).toHaveCount(0);
});

test("the demo panel runs a simulated pipeline that fails", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".lab-map")).toHaveCount(1);
  await page.keyboard.press("d");
  // Two clicks for the two open pull requests, so the one closing issue 7 is among them.
  for (let i = 0; i < 2; i++) await page.locator("button[data-ev=pipelineFail]").click();
  await page.keyboard.press("d");
  await hoverIssue(page, 7);
  await expect(page.locator(".tip .ci-name")).toHaveText("Simulated CI");
  await expect(page.locator(".tip .ci-status.is-failed")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".tip .ci-stages li.is-failed")).toContainText("unit tests");
});
