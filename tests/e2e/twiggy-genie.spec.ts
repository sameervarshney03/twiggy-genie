import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR = path.resolve(process.cwd(), "test-results", "screenshots-5a1");

test.beforeAll(() => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  });
  expect(overflow, `Horizontal overflow detected on ${label}`).toBeLessThanOrEqual(2);
}

test.describe("Twiggy Genie Phase 5A.1 refined end-to-end journey", () => {
  test("login, onboarding, discovery homepage, strict budget, timeout recovery, dark mode, cart quantity limits, high-value approval, tracking & responsive viewports", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const email = `e2e-pw-${Date.now()}@example.com`;
    const password = "StrongPassword123!";

    // 1. Login page (desktop 1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect(page.getByText(/Good food starts/i).first()).toBeVisible();
    await expect(page.getByText(/HttpOnly/i)).toHaveCount(0);
    await assertNoHorizontalOverflow(page, "login desktop");
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01-login-desktop.png"),
      fullPage: true,
    });

    // 2. Signup
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await page.getByLabel("Full name").fill("Aarav Test");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();

    // 3. Refined onboarding (no "Step 1 of 1", budget presets, accessible peanut chip)
    await page.waitForURL("**/onboarding");
    await expect(
      page.getByRole("heading", { name: "Let's get your food preferences right." }),
    ).toBeVisible();
    await expect(page.getByText(/Step 1 of 1/i)).toHaveCount(0);
    await expect(page.getByText(/city-centroid/i)).toHaveCount(0);
    await page.getByLabel(/Delivery city/i).selectOption("Bengaluru");
    await page.getByLabel(/Delivery address/i).fill("42 Indiranagar 100 Feet Road, Bengaluru");
    await page
      .getByRole("button", { name: /Vegetarian/i })
      .first()
      .click();
    await page.getByRole("button", { name: "Peanut" }).click();
    await page.getByRole("button", { name: "₹500" }).click();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02-onboarding-desktop.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: /Save & start ordering/i }).click();

    // 4. Empty chat discovery homepage (NO empty desktop cart column, personalized greeting, 4 category tiles)
    await page.waitForURL("**/chat");
    await expect(page.getByText("Hey, Aarav")).toBeVisible();
    await expect(page.getByRole("heading", { name: "What are you craving today?" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Browse categories" })).toBeVisible();
    await expect(page.getByText("Your cart")).toHaveCount(0);
    await assertNoHorizontalOverflow(page, "empty chat desktop");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "03-chat-empty-desktop.png") });

    // 5. Strict "under ₹300" search (Result-First single-step!)
    await page.getByRole("button", { name: "Spicy food under ₹300" }).click();
    await expect(page.locator("article").first()).toBeVisible({ timeout: 25_000 });
    await page.waitForURL("**/chat/*");
    const convUrl = page.url();

    // Verify EVERY returned card under "Spicy food under ₹300" is strictly < ₹300!
    const cardPrices = await page.locator("article").evaluateAll((els) =>
      els.map((el) => {
        const match = el.textContent?.match(/₹([\d,]+)/);
        return match ? Number(match[1]!.replace(/,/g, "")) : NaN;
      }),
    );
    expect(cardPrices.length).toBeGreaterThan(0);
    for (const p of cardPrices) {
      expect(p, `Expected dish price under ₹300, got ₹${p}`).toBeLessThan(300);
    }

    // Add first dish -> desktop cart reveals smoothly & card shows inline quantity stepper!
    const firstCard = page.locator("article").first();
    await firstCard.getByRole("button", { name: /Add .* to cart/i }).click();
    await expect(page.getByRole("button", { name: "Review order" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(firstCard.getByRole("button", { name: /Increase quantity of/i })).toBeVisible();
    await page.waitForTimeout(420);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "04-chat-results-cart-desktop.png") });

    // Verify clicking "+" past ₹300 active cart limit is deterministically BLOCKED!
    await firstCard.getByRole("button", { name: /Increase quantity of/i }).click();
    await expect(page.getByText(/exceeds active explicit budget limit/i).first()).toBeVisible({
      timeout: 15_000,
    });

    // Clear cart so we can run a separate high-value (>₹2,000) order test cleanly
    await page.getByRole("button", { name: "Clear" }).click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByText("Your cart")).toHaveCount(0, { timeout: 15_000 });

    // 6. Timeout-after-recommendations recovery WITH strict under ₹300 preserved!
    const composer = page.getByLabel("Message Twiggy Genie");
    await composer.fill("Compare timeout recovery spicy veg under ₹300");
    await composer.press("Enter");
    await expect(page.getByText("Showing verified catalogue results")).toBeVisible({
      timeout: 25_000,
    });

    // Verify ALL cards from the timeout-recovery turn ALSO obey strict < ₹300!
    const recoveryPrices = await page.locator("article").evaluateAll((els) =>
      els.map((el) => {
        const match = el.textContent?.match(/₹([\d,]+)/);
        return match ? Number(match[1]!.replace(/,/g, "")) : NaN;
      }),
    );
    expect(recoveryPrices.length).toBeGreaterThan(0);
    for (const p of recoveryPrices) {
      expect(p, `Expected recovery dish price under ₹300, got ₹${p}`).toBeLessThan(300);
    }

    // 7. Dark mode visual check (confirm dark mode preserves data identically!)
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "05-chat-dark-desktop.png") });
    await page.getByRole("button", { name: /Switch to light theme/i }).click();

    // 8. Start a fresh unconstrained search for the high-value (>₹2,000) two-round approval flow
    await page.getByRole("button", { name: "New chat" }).click();
    await page.waitForURL("**/chat");
    await page.getByRole("button", { name: "South Indian" }).click();
    await expect(page.locator("article").first()).toBeVisible({ timeout: 25_000 });
    await page
      .locator("article")
      .first()
      .getByRole("button", { name: /Add .* to cart/i })
      .click();
    await expect(page.getByRole("button", { name: "Review order" })).toBeVisible({
      timeout: 15_000,
    });

    const plusBtn = page
      .locator("aside")
      .last()
      .getByRole("button", { name: /Increase quantity of/i })
      .first();
    for (let i = 0; i < 16; i++) {
      const text = await page.locator("aside").last().innerText();
      if (/extra confirmation/i.test(text)) break;
      await plusBtn.click();
      await expect(plusBtn).toBeEnabled({ timeout: 10_000 });
      await page.waitForTimeout(180);
    }

    // 9. Review order -> Round 1 consumer copy -> Round 2 "One more confirmation" -> Place order
    await page.getByRole("button", { name: "Review order" }).click();
    const approvalCard = page.getByRole("region", { name: "Order approval summary" });
    await expect(approvalCard).toBeVisible({ timeout: 20_000 });
    await expect(approvalCard.getByText("Review your order")).toBeVisible();
    await expect(approvalCard.getByText(/Round 1|Cart v/i)).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "06-approval-card-desktop.png") });

    await approvalCard.getByRole("button", { name: "Confirm order" }).click();
    await expect(page.getByRole("heading", { name: "One more confirmation" })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: /Confirm & place order/i }).click();

    // 10. Order placed -> Live tracking page (clean customer copy, no Haversine/0s/15s) -> Cancel
    await page.getByRole("link", { name: "Track order" }).click();
    await page.waitForURL("**/orders/*");
    await expect(page.getByText("Demo mode · Order updates are accelerated.")).toBeVisible();
    await expect(page.getByText(/Haversine|0s\/15s/i)).toHaveCount(0);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "07-order-tracking-desktop.png"),
      fullPage: true,
    });

    await page.getByRole("button", { name: "Cancel order" }).click();
    await page.getByRole("button", { name: "Confirm cancel" }).click();
    await expect(page.getByText("This order was cancelled")).toBeVisible({ timeout: 15_000 });

    // 11. Restore original constrained conversation across reload & check responsive viewports
    await page.goto(convUrl);
    await page.reload();
    await expect(page.getByText("Showing verified catalogue results")).toBeVisible();

    for (const vp of [
      { width: 1280, height: 720, file: null },
      { width: 1024, height: 768, file: null },
      { width: 768, height: 1024, file: "08-chat-tablet-768.png" },
      { width: 390, height: 844, file: "09-chat-mobile-390.png" },
      { width: 360, height: 800, file: "10-chat-mobile-360.png" },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      await assertNoHorizontalOverflow(page, `chat ${vp.width}x${vp.height}`);
      if (vp.file) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, vp.file) });
      }
    }

    // No broken images across rendered cards
    const brokenImages = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("img"))
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.getAttribute("src"));
    });
    expect(brokenImages, `Broken images found: ${brokenImages.join(", ")}`).toEqual([]);

    const fatalConsoleErrors = consoleErrors.filter(
      (e) =>
        !/favicon/i.test(e) &&
        !/Failed to load resource: the server responded with a status of 401/i.test(e) &&
        !/Failed to load resource: the server responded with a status of 409/i.test(e),
    );
    expect(fatalConsoleErrors, `Console errors: ${fatalConsoleErrors.join(" | ")}`).toEqual([]);
  });

  test("regression: empty model output never displays 'Done!' and 'show me food' retains Healthy + spicy preference", async ({
    page,
  }) => {
    const email = `e2e-pw-empty-${Date.now()}@example.com`;
    const password = "StrongPassword123!";

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/signup");
    await page.getByLabel("Full name").fill("Riya Test");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();

    await page.waitForURL("**/onboarding");
    await page.getByLabel(/Delivery city/i).selectOption("Delhi");
    await page.getByRole("button", { name: /Non-vegetarian/i }).click();
    await page.getByRole("button", { name: "₹500" }).click();
    await page.getByRole("button", { name: /Save & start ordering/i }).click();

    await page.waitForURL("**/chat");
    const composer = page.getByLabel("Message Twiggy Genie");
    // Unresolved modifier ("comforting") hits the empty mock model to verify NO false "Done!"
    await composer.fill("i want something comforting and spicy which is good for health");
    await composer.press("Enter");

    await expect(page.getByText(/Healthy cuisine/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Done! Let me know what you'd like to do next\./i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible({
      timeout: 15_000,
    });

    await composer.fill("show me food");
    await composer.press("Enter");
    await expect(page.locator("article").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Paneer Tikka Salad|Sprouts Chaat/i).first()).toBeVisible();
  });
});
