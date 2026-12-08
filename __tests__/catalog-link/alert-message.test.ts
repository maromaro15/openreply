import { describe, expect, it } from "vitest";
import { buildCatalogEmailAlert, buildCatalogTelegramAlert } from "../../lib/alerts/message";

const content = {
  brandName: '<img src=x onerror="alert(1)"> Nova & Deco',
  count: 3,
  link: "https://amitec-reply.tech/facebook/products/review?brand=abc",
};

describe("the catalog alert", () => {
  it("says the brand and how many wait, in Arabic, with the review link as the button", () => {
    const { html, button } = buildCatalogTelegramAlert(content);
    expect(html).toContain("كاتالوج جديد");
    expect(html).toContain("3 منتوج يستنى المراجعة");
    expect(button).toEqual({ text: "راجع المنتوجات", url: content.link });
    expect(html).not.toContain(content.link);
  });

  it("escapes the brand name, so it cannot inject markup into Telegram or the email", () => {
    const { html } = buildCatalogTelegramAlert(content);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("Nova &amp; Deco");
    const email = buildCatalogEmailAlert(content);
    expect(email.html).not.toContain("<img");
    expect(email.subject).toContain("كاتالوج جديد");
    expect(email.html).toContain("راجع المنتوجات");
    expect(email.text).toContain(content.link);
  });

  it("puts the link in the text when Telegram would refuse it as a button (a local address)", () => {
    const { html, button } = buildCatalogTelegramAlert({ ...content, link: "http://localhost:3410/facebook/products/review?brand=abc" });
    expect(button).toBeNull();
    expect(html).toContain("http://localhost:3410/facebook/products/review?brand=abc");
  });

  it("stays within Telegram's limit whatever the name", () => {
    const { html } = buildCatalogTelegramAlert({ ...content, brandName: "&".repeat(5000) });
    expect(html.length).toBeLessThanOrEqual(4096);
  });
});
