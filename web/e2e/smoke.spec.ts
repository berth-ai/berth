import { expect, test, type Page } from "@playwright/test";

const NORMAL = "http://127.0.0.1:7691";
const SETUP = "http://127.0.0.1:7692";
const RECOVERY = "http://127.0.0.1:7693";

// Expected by design: the terminal and IDE proxies answer 502, a failed
// sign-in 401, a vanished job 404, and a save on a stale revision 409.
const EXPECTED = /Failed to load resource: the server responded with a status of (401|404|409|502)/;

/** watch collects CSP violations, console errors and uncaught errors. */
async function watch(page: Page): Promise<string[]> {
  const problems: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI} in ${e.sourceFile}`);
    });
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !EXPECTED.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

async function signIn(page: Page, base = NORMAL) {
  await page.goto(`${base}/login`);
  await page.getByLabel("User").fill("dev");
  await page.getByLabel("Password").fill("dev password");
  await page.getByRole("button", { name: "Sign in" }).click();
  // The nav collapses behind "Menu" below 900 px; main shows at every width.
  await expect(page.getByRole("main")).toBeVisible();
}

const h1 = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });

test("a wrong password says so", async ({ page }) => {
  const problems = await watch(page);
  await page.goto(`${NORMAL}/login`);
  await page.getByLabel("User").fill("dev");
  await page.getByLabel("Password").fill("wrong password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Wrong user name or password.")).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveValue("");
  await page.waitForTimeout(1100); // the limiter's first backoff, before later sign-ins
  expect(problems).toEqual([]);
});

test("every page renders inside the CSP", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  for (const [hash, heading] of [
    ["#/", "Overview"],
    ["#/workspaces", "Workspaces"],
    ["#/agents", "Agents"],
    ["#/agents/agent-cli", "Example Agent"],
    ["#/mcp", "MCP servers"],
    ["#/skills", "Skills"],
    ["#/subagents", "Subagents"],
    ["#/tools", "Tools"],
    ["#/tools?tab=yours", "Tools"],
    ["#/tools?tab=presets", "Tools"],
    ["#/updates", "Updates"],
    ["#/orca", "Orca"],
    ["#/accounts", "Accounts"],
    ["#/settings", "Settings"],
    ["#/activity", "Activity"],
  ] as const) {
    await page.goto(`${NORMAL}/${hash}`);
    await expect(h1(page, heading)).toBeVisible();
  }
  await page.goto(`${NORMAL}/#/terminal`);
  await expect(
    page.frameLocator('iframe[title="Terminal"]').getByText("The terminal is not running"),
  ).toBeVisible();
  // A right click in the terminal goes to tmux, not the browser menu.
  const rightClick = (shiftKey: boolean) =>
    page
      .frameLocator('iframe[title="Terminal"]')
      .locator("body")
      .evaluate(
        (body, shiftKey) =>
          !body.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true, shiftKey }),
          ),
        shiftKey,
      );
  await expect.poll(() => rightClick(false)).toBe(true);
  expect(await rightClick(true)).toBe(false);
  await page.goto(`${NORMAL}/#/ide`);
  await expect(page.getByText("The IDE is off")).toBeVisible();
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(problems).toEqual([]);
});

test("a job runs to completion and shows its log", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page
    .getByRole("status")
    .filter({ hasText: "Update available" })
    .getByRole("link", { name: "Review" })
    .click();
  await expect(h1(page, "Updates")).toBeVisible();
  await page.getByRole("button", { name: "Update all" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Install 3 updates?" });
  await expect(
    dialog.getByText(
      /Example Agent 2\.1\.0 → 2\.2\.0, node 24\.21\.0 → 24\.22\.2, gh 2\.101\.0 → 2\.103\.3/,
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Update all" }).click();
  await expect(page.getByRole("link", { name: /Agent update…/ })).toBeVisible();
  await expect(page.getByText("Updates installed.")).toBeVisible({ timeout: 15_000 });
  // Majors are left for the operator to pick, so the banner is gone.
  const agents = page.getByRole("table", { name: "Agent packages" });
  await expect(agents.getByRole("row").filter({ hasText: "Example Agent" })).toContainText(
    "your pick",
  );
  await expect(agents.getByRole("row").filter({ hasText: "Files MCP" })).toContainText(
    "Major update",
  );
  await page.goto(`${NORMAL}/#/`);
  await expect(page.getByRole("status").filter({ hasText: "Update available" })).toHaveCount(0);
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await page.getByRole("link", { name: "Agent update", exact: true }).first().click();
  await expect(h1(page, "Agent update")).toBeVisible();
  await expect(page.getByRole("log")).toContainText("done");
  await expect(page.getByText("Succeeded")).toBeVisible();
  expect(problems).toEqual([]);
});

test("one pinned entity moves to a picked version and back to the image", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/updates`);
  // An earlier test updated everything: start again from the image.
  const back = page.getByRole("button", { name: "Use the image's versions" });
  if (await back.isEnabled()) {
    await back.click();
    await page
      .getByRole("alertdialog", { name: "Return everything to the image?" })
      .getByRole("button", { name: "Use the image's versions" })
      .click();
    await expect(page.getByText("Everything follows the image.")).toBeVisible({ timeout: 15_000 });
  }
  const tools = page.getByRole("table", { name: "Base tools" });
  const node = tools.getByRole("row").filter({ hasText: "node" });
  await expect(node).not.toContainText("your pick");
  await expect(node).toContainText("24.22.2");
  await node.getByRole("button", { name: "More for node" }).click();
  await page.getByRole("menuitem", { name: "Pick a version…" }).click();
  const pick = page.getByRole("dialog", { name: "Pick a version of node" });
  await expect(pick.getByRole("combobox", { name: "Version" })).toContainText("24.22.2");
  await pick.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("alertdialog", { name: "Move node to 24.22.2?" })
    .getByRole("button", { name: "Install" })
    .click();
  await expect(page.getByText("node is at 24.22.2.")).toBeVisible({ timeout: 15_000 });
  await expect(node).toContainText("your pick");
  await expect(page.getByText("node 24.22.2 · installed")).toBeVisible();

  const mcp = page
    .getByRole("table", { name: "Agent packages" })
    .getByRole("row")
    .filter({ hasText: "Files MCP" });
  await mcp.getByRole("button", { name: "Update Files MCP to 1.0.0" }).click();
  const major = page.getByRole("alertdialog", { name: "Move Files MCP to 1.0.0?" });
  await expect(major.getByText(/This is a major version/)).toBeVisible();
  await major.getByRole("button", { name: "Install" }).click();
  await expect(page.getByText("Files MCP is at 1.0.0.")).toBeVisible({ timeout: 15_000 });

  await node.getByRole("button", { name: "More for node" }).click();
  await page.getByRole("menuitem", { name: "Use the image's version" }).click();
  await page
    .getByRole("alertdialog", { name: "Use the image's node?" })
    .getByRole("button", { name: "Use the image's" })
    .click();
  await expect(page.getByText("node follows the image.")).toBeVisible({ timeout: 15_000 });
  await expect(node).not.toContainText("your pick");
  expect(problems).toEqual([]);
});

test("M3 locations still open their pages", async ({ page }) => {
  await signIn(page);
  await page.goto(`${NORMAL}/#settings`);
  await expect(h1(page, "Settings")).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = "agents";
  });
  await expect(h1(page, "Agents")).toBeVisible();
  await page.goto("about:blank");
  await page.goto(`${NORMAL}/#activity/1`);
  await expect(page).toHaveURL(/#\/activity\/1$/);
});

test("dialogs, selects, autocompletes and toasts stay inside the CSP", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/tools?tab=yours`);
  await page.getByRole("button", { name: "Add tool" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tool").fill("terr");
  await page.getByRole("option", { name: "terraform" }).click();
  await dialog.getByLabel("Version").click();
  await page.getByRole("option", { name: "1.0.0" }).click();
  await dialog.getByRole("button", { name: "Add tool" }).click();
  await expect(page.getByText("terraform 1.0.0 installed.")).toBeVisible({ timeout: 15_000 });
  expect(problems).toEqual([]);
});

test("a user tool upgrades in place and an MCP server switches off", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  // An unknown tab falls back to Built-in.
  await page.goto(`${NORMAL}/#/tools?tab=junk`);
  await expect(page.getByRole("table", { name: "Built-in tools" })).toBeVisible();

  await page.goto(`${NORMAL}/#/tools?tab=yours`);
  const row = page.getByRole("row").filter({ hasText: "terraform" });
  await expect(row.getByText("Update available")).toBeVisible();
  await row.getByRole("button", { name: "Upgrade" }).click();
  await expect(page.getByText("terraform 2.0.0 installed.")).toBeVisible({ timeout: 15_000 });
  await expect(row.getByText("Installed", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Upgrade" })).toHaveCount(0);

  await page.goto(`${NORMAL}/#/mcp`);
  const mcp = page.getByRole("row").filter({ hasText: "Files MCP" });
  await expect(mcp.getByText("None needed")).toBeVisible();
  await expect(mcp.getByRole("button", { name: /Manage/ })).toHaveCount(0);
  await mcp.getByRole("switch", { name: "Turn off Files MCP" }).click();
  await expect(page.getByText(/Files MCP is off\./)).toBeVisible();
  await expect(mcp.getByRole("switch", { name: "Turn on Files MCP" })).not.toBeChecked();
  await mcp.getByRole("switch", { name: "Turn on Files MCP" }).click();
  await expect(page.getByText(/Files MCP is on\./)).toBeVisible();

  await page.goto(`${NORMAL}/#/updates`);
  await page.getByRole("button", { name: "Package versions for 3f9c2a7d" }).click();
  await expect(
    page.getByRole("table", { name: "Agent set history" }).getByText("@example/agent-cli"),
  ).toBeVisible();
  await page.goto(`${NORMAL}/#/agents`);
  await page.getByRole("link", { name: "Manage Example Agent" }).click();
  await expect(page).toHaveURL(/#\/agents\/agent-cli$/);
  await expect(page.getByLabel("EXAMPLE_API_KEY")).toBeVisible();
  expect(problems).toEqual([]);
});

test("nothing scrolls sideways at 400 px", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await signIn(page);
  for (const [hash, text] of [
    ["#/", "Overview"],
    ["#/workspaces", "Workspaces"],
    ["#/agents", "Agents"],
    ["#/agents/agent-cli", "example-large-2"],
    ["#/mcp", "MCP servers"],
    ["#/skills", "Skills"],
    ["#/subagents", "Subagents"],
    ["#/tools", "Tools"],
    ["#/tools?tab=yours", "Your tools"],
    ["#/accounts", "Accounts"],
    ["#/settings", "Settings"],
    ["#/activity", "Activity"],
    ["#/terminal", "Open in new tab"],
  ] as const) {
    await page.goto(`${NORMAL}/${hash}`);
    await expect(
      page.getByText(text, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, hash).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
});

test("a conflicting save keeps this tab's edit and the other change", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/settings`);
  await page.getByRole("switch", { name: "IDE" }).click();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toContainText(
    "Starts the IDE.",
  );
  // Another tab changes the time zone meanwhile.
  const headers = { "X-Berth-Panel": "1" };
  const config = async () =>
    (
      await (
        await page.request.post(`${NORMAL}/api/verbs/config.get`, { data: {}, headers })
      ).json()
    ).config;
  const other = await page.request.post(`${NORMAL}/api/verbs/config.apply`, {
    data: { base_revision: (await config()).revision, patch: { runtime: { tz: "Europe/Rome" } } },
    headers,
  });
  expect(other.ok()).toBe(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Settings changed elsewhere/)).toBeVisible();
  await expect(page.getByRole("switch", { name: "IDE" })).toBeChecked();
  await expect(page.getByLabel("Time zone")).toHaveValue("Europe/Rome");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved; started the ide.")).toBeVisible();
  const after = await config();
  expect(after.frontends.ide.enabled).toBe(true);
  expect(after.runtime.tz).toBe("Europe/Rome");
  expect(problems).toEqual([]);
});

test("the setup wizard creates the login", async ({ page }) => {
  const problems = await watch(page);
  // The link pasted into a tab already on /setup changes only the fragment.
  await page.goto(`${SETUP}/setup`);
  await expect(page.getByText(/link/i).first()).toBeVisible();
  await page.goto(`${SETUP}/setup#token=dev-token`);
  await expect(page).toHaveURL(`${SETUP}/setup`);
  await page.getByLabel("User").fill("dev");
  await page.getByLabel("Password", { exact: true }).fill("dev password");
  await page.getByLabel("Repeat password").fill("dev password");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Create login" }).click();
  await expect(page.getByRole("heading", { name: "Optional extras" })).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "Berth is ready" })).toBeVisible();
  await page.getByRole("button", { name: "Open Berth" }).click();
  await expect(h1(page, "Overview")).toBeVisible();
  expect(problems).toEqual([]);
});

test("recovery mode offers a reset", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page, RECOVERY);
  await expect(h1(page, "Berth needs attention")).toBeVisible();
  await page.getByRole("button", { name: "Reset to defaults" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset to defaults" }).click();
  await expect(h1(page, "Overview")).toBeVisible();
  expect(problems).toEqual([]);
});

test("an MCP server is added, narrowed, edited and removed", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/mcp`);
  await page.getByRole("button", { name: "Add server" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Id").fill("linear");
  await dialog.getByLabel("URL").fill("http://mcp.example.com/mcp");
  await dialog.getByRole("button", { name: "Add server" }).click();
  await expect(dialog.getByText("Use https unless the host is localhost.")).toBeVisible();
  await dialog.getByLabel("URL").fill("https://mcp.example.com/mcp");
  await dialog.getByLabel("Auth").click();
  await page.getByRole("option", { name: "Bearer token" }).click();
  await dialog.getByLabel("Token").fill("tok-123");
  await dialog.getByRole("button", { name: "Add server" }).click();
  await expect(
    page.getByText(/linear added\. MCP registrations update in the background\./),
  ).toBeVisible();

  const row = page.getByRole("row").filter({ hasText: "mcp.example.com" });
  await expect(row.getByText("HTTP", { exact: true })).toBeVisible();
  await expect(row.getByText("Set", { exact: true })).toBeVisible();
  // A new server reaches no agent until one is picked.
  const choose = row.getByRole("button", { name: "Choose agents for linear" });
  await expect(choose).toHaveText("Not attached");
  await choose.click();
  await page.getByRole("checkbox", { name: "Example Agent" }).click();
  await expect(choose).toHaveText("Example Agent");
  await page.getByRole("checkbox", { name: /^All agents/ }).click();
  await expect(choose).toHaveText("All agents");
  await page.getByRole("checkbox", { name: /^All agents/ }).click();
  await page.getByRole("checkbox", { name: "Other Agent" }).click();
  await expect(choose).toHaveText("Example Agent");
  await page.keyboard.press("Escape");

  await row.getByRole("button", { name: "Edit linear" }).click();
  await expect(dialog.getByLabel("Id")).toBeDisabled();
  await dialog.getByLabel("URL").fill("https://mcp2.example.com/mcp");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/linear saved\./)).toBeVisible();

  const edited = page.getByRole("row").filter({ hasText: "mcp2.example.com" });
  await edited.getByRole("button", { name: "Remove linear" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText(/linear removed\./)).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "mcp2.example.com" })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("a skill source is added, attached, updated and removed", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/skills`);
  // Toasts are role=dialog too, so dialogs are found by name.
  const add = page.getByRole("dialog", { name: "Add a skill source" });

  // The suggested source opens already found; attach everything at once.
  await page.getByRole("button", { name: "Add anthropics/skills" }).click();
  await expect(add.getByText("10 skills at")).toBeVisible();
  await add.getByRole("checkbox", { name: "Attach all to all agents" }).click();
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(
    page.getByText(/anthropics-skills added; 10 skills attached to all agents\./),
  ).toBeVisible();
  await expect(page).toHaveURL(/#\/skills\/anthropics-skills$/);
  await expect(page.getByRole("heading", { name: "anthropics/skills" })).toBeVisible();

  // Any repository: a bad ref, then the skills with a broken one.
  await page.goto(`${NORMAL}/#/skills`);
  await expect(page.getByRole("button", { name: "Add anthropics/skills" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add source" }).click();
  await add.getByLabel("Repository").fill("acme/eng-skills");
  await add.getByLabel("Ref").fill("missing");
  await add.getByRole("button", { name: "Find skills" }).click();
  await expect(add.getByText("Ref missing not found in that repository")).toBeVisible();
  await add.getByLabel("Ref").fill("main");
  await add.getByRole("button", { name: "Find skills" }).click();
  await expect(add.getByText("2 skills at")).toBeVisible();
  await expect(add.getByText("SKILL.md has no description")).toBeVisible();
  await expect(add.getByLabel("Id")).toHaveValue("acme-eng-skills");
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(page.getByText(/acme-eng-skills added\./)).toBeVisible();
  await expect(page).toHaveURL(/#\/skills\/acme-eng-skills$/);

  // changelog for Example Agent only (Other Agent reads its folder); release-notes for all.
  // The picker starts with nothing ticked.
  await page.getByRole("button", { name: "Attach changelog" }).click();
  const picker = page.getByRole("dialog", { name: "Attach changelog" });
  await expect(picker.getByRole("button", { name: "Attach" })).toBeDisabled();
  await picker.getByRole("checkbox", { name: /^Example Agent/ }).click();
  await expect(picker.getByText("Through Example Agent")).toBeVisible();
  await picker.getByRole("button", { name: "Attach" }).click();
  await expect(page.getByText(/changelog is attached to Example Agent, Other Agent/)).toBeVisible();
  const changelog = page.getByRole("row").filter({ hasText: "Keep CHANGELOG.md" });
  await expect(changelog.getByText(/^Example Agent, Other Agent/)).toBeVisible();
  await page.getByRole("button", { name: "Attach release-notes" }).click();
  const notesPicker = page.getByRole("dialog", { name: "Attach release-notes" });
  await notesPicker
    .getByRole("checkbox", { name: /^All agents, including ones added later/ })
    .click();
  await notesPicker.getByRole("button", { name: "Attach" }).click();
  await expect(page.getByText(/release-notes is attached to all agents\./)).toBeVisible();
  await page.getByRole("switch", { name: "Turn off release-notes" }).click();
  await expect(page.getByText(/release-notes is off\./)).toBeVisible();

  // Change ref: v2 drops changelog, which is attached.
  await page.getByRole("button", { name: "Change ref" }).click();
  const update = page.getByRole("dialog", { name: "Change ref for acme-eng-skills" });
  await update.getByLabel("Ref").fill("v2");
  await update.getByRole("button", { name: "Preview" }).click();
  await expect(
    update.getByRole("region", { name: "Removed" }).getByText("changelog", { exact: true }),
  ).toBeVisible();
  await expect(update.getByRole("region", { name: "Added" }).getByText("triage")).toBeVisible();
  await expect(update.getByText(/changelog is attached and will be missing/)).toBeVisible();
  await update.getByRole("button", { name: "Update to 89abcdef0123" }).click();
  await expect(
    page.getByText(
      /acme-eng-skills updated to 89abcdef0123\. changelog is no longer in the source/,
    ),
  ).toBeVisible();

  // The missing skill keeps its row until it is detached.
  await expect(page.getByText("Missing from 89abcdef0123")).toBeVisible();
  await page.getByRole("button", { name: "Detach changelog" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Detach" }).click();
  await expect(page.getByText(/changelog detached\./)).toBeVisible();
  await expect(page.getByRole("button", { name: "Detach changelog" })).toHaveCount(0);

  // Update with nothing new.
  await page.getByRole("button", { name: "Update", exact: true }).click();
  const again = page.getByRole("dialog", { name: "Update acme-eng-skills" });
  await expect(again.getByText(/Already up to date/)).toBeVisible();
  // The footer's Close, not the dialog's own close button.
  await again.getByRole("button", { name: "Close" }).and(again.getByText("Close")).click();

  // The source page links to the repository and narrows its skills.
  await expect(
    page.getByRole("link", { name: /^https:\/\/github\.com\/acme\/eng-skills/ }),
  ).toHaveAttribute("href", "https://github.com/acme/eng-skills");
  await page.getByLabel("Search skills").fill("triage");
  await expect(page.getByRole("row").filter({ hasText: "release-notes" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Attached \d/ }).click();
  await expect(page.getByText('No skill matches "triage".')).toBeVisible();
  await page.getByRole("button", { name: "Show all skills" }).click();
  await expect(page.getByRole("row").filter({ hasText: "release-notes" })).toBeVisible();

  // Back to Skills; a click on a source's row opens it.
  await page.getByRole("link", { name: "Skills", exact: true }).first().click();
  await expect(page).toHaveURL(/#\/skills$/);
  await page
    .getByRole("row")
    .filter({ hasText: "acme-eng-skills" })
    .getByText(/^\d+ skills? ·/)
    .click();
  await expect(page).toHaveURL(/#\/skills\/acme-eng-skills$/);

  // All skills lists attachments across sources and links to them.
  await page.goto(`${NORMAL}/#/skills?view=flat`);
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "release-notes" })
      .getByRole("link", { name: "acme-eng-skills" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "xlsx" })
      .getByRole("link", { name: "anthropics-skills" }),
  ).toBeVisible();
  // A skill's name opens its source, searched for it.
  await page.getByRole("link", { name: "release-notes", exact: true }).click();
  await expect(page).toHaveURL(/#\/skills\/acme-eng-skills\?q=release-notes/);
  await expect(page.getByLabel("Search skills")).toHaveValue("release-notes");

  // Remove both; with skills attached, the id is typed first.
  for (const id of ["acme-eng-skills", "anthropics-skills"]) {
    await page.goto(`${NORMAL}/#/skills/${id}`);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    const remove = page.getByRole("dialog", { name: `Remove ${id}?` });
    await expect(remove.getByRole("button", { name: "Remove source" })).toBeDisabled();
    await remove.getByLabel(`Type ${id} to confirm`).fill(id);
    await remove.getByRole("button", { name: "Remove source" }).click();
    await expect(page.getByText(new RegExp(`${id} removed\\.`))).toBeVisible();
    await expect(page).toHaveURL(/#\/skills$/);
  }
  await expect(page.getByRole("button", { name: "Add anthropics/skills" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("skill sources are checked for updates and updated together", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  const add = page.getByRole("dialog", { name: "Add a skill source" });
  // A branch that moved upstream: Check for updates finds it, Update all takes it.
  await page.goto(`${NORMAL}/#/skills`);
  await page.getByRole("button", { name: "Add source" }).click();
  await add.getByLabel("Repository").fill("acme/eng-skills");
  await add.getByLabel("Ref").fill("nightly");
  await add.getByRole("button", { name: "Find skills" }).click();
  await expect(add.getByText("2 skills at")).toBeVisible();
  await add.getByLabel("Id").fill("nightly");
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(page.getByText(/nightly added\./)).toBeVisible();
  await page.goto(`${NORMAL}/#/skills`);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByText("1 source has new commits.")).toBeVisible();
  const nightly = page.getByRole("row").filter({ hasText: "nightly · /" });
  await expect(nightly.getByText("Update available")).toBeVisible();
  await page.getByRole("button", { name: "Update all (1)" }).click();
  const all = page.getByRole("alertdialog", { name: "Update 1 source?" });
  await expect(all.getByText("nightly: 0123456789ab → 89abcdef0123")).toBeVisible();
  await all.getByRole("button", { name: "Update all" }).click();
  await expect(page.getByText(/Updated nightly\./)).toBeVisible();
  await expect(nightly.getByText("Up to date")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Update all/ })).toHaveCount(0);

  // Remove it again.
  await page.goto(`${NORMAL}/#/skills/nightly`);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Remove nightly?" })
    .getByRole("button", { name: "Remove source" })
    .click();
  await expect(page.getByText(/nightly removed\./)).toBeVisible();
  expect(problems).toEqual([]);
});

test("agents sign in with a pasted code and a device code, and sign out", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/agents`);
  const card = (name: string) =>
    page.locator("[data-slot=card]").filter({ has: page.getByText(name, { exact: true }) });
  // The status is an icon; its words are its name and open on demand.
  const status = card("Example Agent").getByRole("button", { name: "Signed out" });
  await expect(status).toBeVisible();
  await status.click();
  await expect(page.getByText("Sign in from Manage.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Manage Example Agent" }).click();
  await expect(h1(page, "Example Agent")).toBeVisible();
  await page.getByRole("button", { name: "Sign in Example Agent with Example account" }).click();
  // Toasts are dialogs too; name the sign-in one.
  const dialog = page.getByRole("dialog", { name: /^Sign in to / });
  await expect(dialog.getByText("Sign in to Example Agent · Example account")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Open example.com/authorize" })).toBeVisible();
  await dialog.getByLabel("Code").fill("wrong");
  await dialog.getByRole("button", { name: "Submit code" }).click();
  await expect(
    dialog.getByText(/That code didn't work\. Open the sign-in page again/),
  ).toBeVisible();
  await dialog.getByLabel("Code").fill("  good-code ");
  await dialog.getByRole("button", { name: "Submit code" }).click();
  await expect(page.getByText("Example Agent: signed in as you@example.org.")).toBeVisible();
  await expect(page.getByText("you@example.org", { exact: true })).toBeVisible();

  await page.goto(`${NORMAL}/#/agents/other-cli`);
  await expect(h1(page, "Other Agent")).toBeVisible();
  await page.getByRole("button", { name: "Sign in Other Agent with GitHub Copilot" }).click();
  await expect(dialog.getByText("WXYZ-1234")).toBeVisible();
  await expect(page.getByText("Other Agent: signed in as you@example.org.")).toBeVisible();

  await page.getByRole("button", { name: "Sign in Other Agent with ChatGPT" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // The cards sum the sign-ins: Other Agent is signed in through one method.
  await page.goto(`${NORMAL}/#/agents`);
  for (const name of ["Other Agent", "Example Agent"])
    await expect(
      card(name).getByRole("button", { name: "Signed in as you@example.org" }),
    ).toBeVisible();

  await page.goto(`${NORMAL}/#/agents/agent-cli`);
  await page.getByRole("button", { name: "Sign Example Agent out of Example account" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Example Agent is signed out of Example account.")).toBeVisible();
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test("agents show their usage on the cards and on their page", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/agents`);
  const card = (name: string) =>
    page.locator("[data-slot=card]").filter({ has: page.getByText(name, { exact: true }) });
  await expect(card("Example Agent").getByRole("definition").first()).toHaveText("1.4M tokens");
  await expect(card("Example Agent").getByRole("definition").last()).toHaveText("8.3M tokens");
  await expect(
    card("Example Agent").getByText("14 sessions this week · active 12 min ago"),
  ).toBeVisible();
  await expect(card("Other Agent").getByText("Not used in the last 7 days")).toBeVisible();

  await page.getByRole("link", { name: "Manage Example Agent" }).click();
  const models = page.getByRole("table", { name: "Usage by model" });
  await expect(models.getByRole("row").filter({ hasText: "example-large-2" })).toContainText(
    "7.6M",
  );
  const days = page.getByRole("list", { name: "Tokens per day" }).getByRole("listitem");
  await expect(days).toHaveCount(7);
  await days.last().focus();
  await expect(page.getByText("· 1.4M tokens")).toBeVisible();
  // Off: the page says so and hides the sign-in, and the card shows Off.
  await page.getByRole("switch", { name: "Turn off Example Agent" }).click();
  await expect(page.getByText(/Example Agent is off\. Turn it on/)).toBeVisible();
  await expect(page.locator("[data-slot=card-title]", { hasText: /^Sign-in$/ })).toHaveCount(0);
  await page.getByRole("switch", { name: "Turn on Example Agent" }).click();
  await expect(page.locator("[data-slot=card-title]", { hasText: /^Sign-in$/ })).toBeVisible();

  await page.goto(`${NORMAL}/#/agents/nope`);
  await expect(h1(page, "Agent not found")).toBeVisible();
  expect(problems).toEqual([]);
});

test("code hosts sign in with a device code and a token, and sign out", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/accounts`);
  await expect(h1(page, "Accounts")).toBeVisible();

  await page.getByRole("button", { name: "Sign in to GitHub" }).click();
  await expect(page.getByText("ABCD-1234")).toBeVisible();
  await expect(page.getByText("GitHub: signed in.")).toBeVisible();
  await page.getByRole("button", { name: "Sign out of GitHub" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Signed out of GitHub.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in to GitHub" })).toBeVisible();

  await page.getByRole("textbox", { name: "Server", exact: true }).fill("https://codeberg.org");
  await expect(page.getByRole("link", { name: "Create a token on codeberg.org" })).toHaveAttribute(
    "href",
    "https://codeberg.org/user/settings/applications",
  );
  await page.getByLabel("Access token").fill("bad");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("invalid username, password or token")).toBeVisible();
  await page.getByLabel("Access token").fill("good");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Gitea: signed in to codeberg.org.")).toBeVisible();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  await expect(page.getByRole("heading", { name: "Add a server" })).toBeVisible();

  // A signed-in host is offered first for its own git identity.
  await page.getByRole("button", { name: "Add a host identity" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Host")).toHaveValue("codeberg.org");
  await dialog.getByLabel("Name").fill("Ada Codeberg");
  await dialog.getByLabel("Email").fill("ada@example.org");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Commits on codeberg.org now use Ada Codeberg.")).toBeVisible();
  await expect(page.getByText("Ada Codeberg <ada@example.org>")).toBeVisible();
  await page.getByRole("button", { name: "Remove the identity for codeberg.org" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("codeberg.org uses your git identity again.")).toBeVisible();
  await expect(page.getByText("Ada Codeberg <ada@example.org>")).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out of codeberg.org" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Signed out of codeberg.org.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out of codeberg.org" })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("a registry agent is added, gets a sign-in and is removed", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/agents`);
  await expect(h1(page, "Agents")).toBeVisible();
  await page.getByRole("button", { name: "Add agent" }).click();
  // Base UI toasts are dialogs too: scope by name.
  const dialog = page.getByRole("dialog", { name: "Add an agent" });
  await expect(dialog.getByText("GitHub Copilot CLI")).toBeVisible();
  await dialog.getByRole("button", { name: "Add GitHub Copilot CLI" }).click();
  await expect(page.getByText("GitHub Copilot CLI added. Sign in from its page.")).toBeVisible();
  await expect(dialog).toBeHidden();
  const card = page
    .locator("[data-slot=card]")
    .filter({ has: page.getByText("GitHub Copilot CLI", { exact: true }) });
  await card.getByRole("button", { name: "Signed out" }).click();
  await expect(page.getByText("Added from the registry; Manage can remove it.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByText("Usage isn't tracked for this agent.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add agent" })).toBeHidden();

  await page.getByRole("link", { name: "Manage GitHub Copilot CLI" }).click();
  await expect(page).toHaveURL(/#\/agents\/copilot$/);
  await expect(
    page.getByRole("button", { name: "Sign in GitHub Copilot CLI with GitHub" }),
  ).toBeVisible();
  await expect(page.getByText(/Berth can't read GitHub Copilot CLI's usage yet/)).toBeVisible();
  await page.getByRole("button", { name: "Remove GitHub Copilot CLI" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove GitHub Copilot CLI?" });
  await expect(confirm.getByText("~/.copilot")).toBeVisible();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(h1(page, "Agents")).toBeVisible();
  await expect(card).toBeHidden();
  await expect(page.getByRole("button", { name: "Add agent" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("Overview keeps a workspace menu focused during a status poll", async ({ page }) => {
  const problems = await watch(page);
  const ids = Array.from("abcdefg", (letter) => "project-" + letter);
  await page.route("**/api/verbs/config.get", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.config.workspaces = Object.fromEntries(ids.map((id) => [id, { path: id, repo: "" }]));
    await route.fulfill({ response, json: data });
  });
  let running = false;
  await page.route("**/api/verbs/workspaces.status", async (route) => {
    const workspaces = Object.fromEntries(
      ids.map((id) => [id, { exists: true, session: running && id === "project-g" }]),
    );
    await route.fulfill({ json: { workspaces } });
  });
  await signIn(page);
  await expect(page.getByRole("link", { name: "All workspaces (7)" })).toBeVisible();
  const trigger = page.getByRole("button", { name: "Launch in project-f" });
  await trigger.press("Enter");
  const shell = page.getByRole("menuitem", { name: "Shell" });
  await shell.focus();
  running = true;
  await page.waitForResponse((r) => r.url().endsWith("/workspaces.status"));
  await expect(shell).toBeFocused();
  await expect(trigger).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Resume project-g" })).toBeVisible();
  await expect(trigger).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("workspace dialogs keep long cleanup reports reachable on a short screen", async ({
  page,
}) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(NORMAL + "/#/workspaces");
  await page.getByRole("button", { name: "Add workspace" }).click();
  const add = page.getByRole("dialog", { name: "Add a workspace" });
  await add.getByLabel("Repository").fill("acme/cleanup");
  await page.setViewportSize({ width: 375, height: 420 });
  await add.getByText("Edit").click();
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.getByRole("button", { name: "Clone", exact: true }).click();
  await page.getByRole("button", { name: "More actions for acme-cleanup" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  const dialog = page.getByRole("dialog", { name: /Delete the folder/ });
  await dialog.getByLabel(/Type .* to confirm/).fill("github.com/acme/cleanup");
  await page.route("**/api/jobs/*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.job?.verb === "workspaces.forget" && data.job.state === "succeeded") {
      data.job.state = "failed";
      data.job.result = {
        error: {
          code: "delete_incomplete",
          message: "Cleanup incomplete",
          left: Array.from({ length: 50 }, (_, i) => "locked/file-" + i),
        },
      };
    }
    await route.fulfill({ response, json: data });
  });
  await dialog.getByRole("button", { name: "Delete folder" }).click();
  await expect(dialog.getByText("locked/file-49")).toBeAttached();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(h1(page, "Workspaces")).toBeVisible();
  expect(problems).toEqual([]);
});

test("a workspace is cloned, launched and forgotten", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/workspaces`);
  await expect(page.getByText(/No workspaces yet\./)).toBeVisible();

  // Toasts are role=dialog too, so dialogs are found by name.
  const add = page.getByRole("dialog", { name: "Add a workspace" });
  await page.getByRole("button", { name: "Add workspace" }).click();
  await add.getByLabel("Repository").fill("acme/private");
  await add.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(add.getByText(/Repository not found, or it is private\./)).toBeVisible();
  await add.getByLabel("Repository").fill("acme/api");
  await expect(add.getByText("/workspaces/github.com/acme/api")).toBeVisible();
  await expect(add.getByText("ws-acme-api")).toBeVisible();
  await add.getByText("Edit").click();
  await expect(add.getByLabel("Folder")).toHaveValue("github.com/acme/api");
  await expect(add.getByLabel("Id")).toHaveValue("acme-api");
  await add.getByRole("button", { name: "Clone", exact: true }).click();

  // The new workspace's page opens on its Overview.
  await expect(h1(page, "acme-api")).toBeVisible();
  await expect(page.getByText("main · 2 changes")).toBeVisible();
  await expect(page.getByText("ws-acme-api")).toBeVisible();

  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const selector = page.getByRole("combobox", { name: "Workspace view" });
    for (const label of [
      "Overview",
      "Terminal",
      "Skills",
      "Subagents",
      "MCP",
      "Env",
      "Instructions",
    ]) {
      if (width < 640) {
        await selector.focus();
        await expect(selector).toBeFocused();
        await page.keyboard.press("Enter");
        await page.getByRole("option", { name: label, exact: true }).click();
        await expect(selector).toContainText(label);
      } else {
        const buttons = page.getByLabel("Workspace view").getByRole("button");
        const button = buttons.filter({ hasText: label });
        await button.focus();
        await expect(button).toBeFocused();
        await page.keyboard.press("Space");
        await expect(button).toHaveAttribute("aria-pressed", "true");
        expect(
          await buttons.evaluateAll((nodes) =>
            nodes.every(
              (n, i) =>
                n.scrollWidth <= n.clientWidth &&
                (!i ||
                  nodes[i - 1]!.getBoundingClientRect().right <= n.getBoundingClientRect().left),
            ),
          ),
        ).toBe(true);
      }
    }
    await expect(page).toHaveURL(/tab=instructions/);
  }
  await page.reload();
  await expect(page.getByRole("button", { name: "Instructions", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.goBack();
  await expect(h1(page, "Workspaces")).toBeVisible();
  await page.goto(NORMAL + "/#/workspaces/acme-api?tab=invalid");
  await expect(page.getByRole("button", { name: "Overview", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Launching an agent opens the Terminal tab on the workspace's session.
  await page.getByRole("button", { name: "Launch in acme-api" }).click();
  await page.getByRole("menuitem", { name: "Example Agent" }).click();
  await expect(page).toHaveURL(/tab=terminal/);
  await expect(page.getByRole("list", { name: "Windows" }).getByText("example")).toBeVisible();
  await expect(
    page
      .frameLocator('iframe[title="Terminal for acme-api"]')
      .getByText("The terminal is not running"),
  ).toBeVisible();

  // The list shows the session; Forget keeps the folder and empties the list.
  await page.getByRole("link", { name: "Workspaces", exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: "acme-api" });
  await expect(row.getByText("main · 2 changes")).toBeVisible();
  await expect(row.getByText("Running")).toBeVisible();
  let launches = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/workspaces.launch")) launches++;
  });
  await row.getByRole("button", { name: "Resume acme-api" }).click();
  const windows = page.getByRole("list", { name: "Windows" }).getByRole("listitem");
  await expect(windows).toHaveCount(1);
  expect(launches).toBe(0);
  await page.getByRole("button", { name: "New window in acme-api" }).click();
  await page.getByRole("menuitem", { name: "Shell" }).click();
  await expect(windows).toHaveCount(2);
  expect(launches).toBe(1);
  await page.goBack();
  await row.getByRole("button", { name: "Manage" }).click();
  const menu = page.getByRole("button", { name: /More actions for/ });
  await menu.click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("menuitem", { name: "Forget", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Forget" }).click();
  await expect(page.getByText(/acme-api forgotten; its folder stays\./)).toBeVisible();
  await expect(h1(page, "Workspaces")).toBeVisible();
  await expect(page.getByText(/No workspaces yet\./)).toBeVisible();
  expect(problems).toEqual([]);
});

test("adopt an existing non-Git workspace and forget it", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(NORMAL + "/#/workspaces");
  await page.getByRole("button", { name: "Add workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a workspace" });
  await dialog.getByText("Use existing folder").click();
  await dialog.getByRole("radio", { name: "scratch" }).check();
  await dialog.getByRole("button", { name: "Add workspace" }).click();
  await expect(h1(page, "scratch")).toBeVisible();
  await page.getByRole("button", { name: "More actions for scratch" }).click();
  await page.getByRole("menuitem", { name: "Forget" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Forget" }).click();
  await expect(page.getByText(/No workspaces yet/)).toBeVisible();
  expect(problems).toEqual([]);
});

test("skills and MCP servers are attached to a workspace", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);

  // A cloned workspace (its .mcp.json is tracked by git in the fake).
  await page.goto(`${NORMAL}/#/workspaces`);
  await page.getByRole("button", { name: "Add workspace" }).click();
  const addWs = page.getByRole("dialog", { name: "Add a workspace" });
  await addWs.getByLabel("Repository").fill("acme/api");
  await addWs.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(h1(page, "acme-api")).toBeVisible();

  // A source; changelog goes, linked, to the workspace only.
  await page.goto(`${NORMAL}/#/skills`);
  await page.getByRole("button", { name: "Add source" }).click();
  const addSrc = page.getByRole("dialog", { name: "Add a skill source" });
  await addSrc.getByLabel("Repository").fill("acme/eng-skills");
  await addSrc.getByRole("button", { name: "Find skills" }).click();
  await addSrc.getByRole("button", { name: "Add source" }).click();
  await expect(page).toHaveURL(/#\/skills\/acme-eng-skills$/);
  await page.getByRole("button", { name: "Attach changelog" }).click();
  const picker = page.getByRole("dialog", { name: "Attach changelog" });
  await picker.getByRole("checkbox", { name: /^acme-api/ }).click();
  await expect(picker.getByRole("group", { name: "How acme-api gets changelog" })).toBeVisible();
  await picker.getByRole("button", { name: "Attach" }).click();
  await expect(page.getByText(/changelog is attached to acme-api\./)).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "Keep CHANGELOG.md" }).getByText("acme-api"),
  ).toBeVisible();

  // The workspace's Skills tab; release-notes, vendored, has local edits in the fake.
  await page.goto(`${NORMAL}/#/workspaces/acme-api?tab=skills`);
  const changelog = page.getByRole("row").filter({ hasText: "changelog" });
  await expect(changelog.getByText("Linked")).toBeVisible();
  const attachVendored = async () => {
    await page.getByRole("button", { name: "Attach skill…" }).click();
    const dialog = page.getByRole("dialog", { name: "Attach a skill to acme-api" });
    await dialog.getByLabel("Search skills").fill("release");
    await dialog.getByRole("button", { name: "Vendor" }).click();
    await dialog.getByRole("button", { name: "Attach release-notes from acme-eng-skills" }).click();
    // The first attach's toast may still show: look at the newest.
    await expect(page.getByText(/release-notes is vendored into acme-api\./).last()).toBeVisible();
  };
  await attachVendored();
  const notes = page.getByRole("row").filter({ hasText: "release-notes" });
  await expect(notes.getByText("Local edits")).toBeVisible();

  // Stop managing: Berth lets go and the row goes.
  await notes.getByRole("button", { name: "Stop managing release-notes" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop managing" }).click();
  await expect(page.getByText(/release-notes in acme-api is yours now/)).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "release-notes" })).toHaveCount(0);

  // Again, then Overwrite: the copy becomes Berth's again.
  await attachVendored();
  await expect(notes.getByText("Local edits")).toBeVisible();
  await notes.getByRole("button", { name: "Overwrite release-notes" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Overwrite" }).click();
  await expect(page.getByText(/Berth replaces release-notes in acme-api/)).toBeVisible();
  await expect(notes.getByText("Vendored")).toBeVisible();

  // The MCP tab: Files MCP in this workspace; a tracked file and trust notes.
  await page.getByRole("button", { name: "MCP", exact: true }).click();
  await page.getByRole("switch", { name: "Add Files MCP to acme-api" }).click();
  await expect(page.getByText(/Files MCP is attached to acme-api\./)).toBeVisible();
  const files = page.getByRole("list", { name: "Project files" });
  await expect(files.getByText(".mcp.json")).toBeVisible();
  await expect(files.getByText(/Tracked by git: Berth's entries show in git diff\./)).toBeVisible();
  await expect(
    page.getByText("Other Agent trusts this folder while a server is attached here."),
  ).toBeVisible();
  await page.goto(`${NORMAL}/#/mcp`);
  await expect(page.getByRole("button", { name: "Choose agents for Files MCP" })).toHaveText(
    "acme-api",
  );

  // Forget drops every reference; then remove the source.
  await page.goto(`${NORMAL}/#/workspaces/acme-api`);
  await page.getByRole("button", { name: /More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Forget", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Forget" }).click();
  await expect(page.getByText(/acme-api forgotten; its folder stays\./)).toBeVisible();
  await page.goto(`${NORMAL}/#/mcp`);
  await expect(page.getByRole("button", { name: "Choose agents for Files MCP" })).toHaveText(
    "Not attached",
  );
  // changelog reached only acme-api, so forgetting it detached the skill.
  await page.goto(`${NORMAL}/#/skills/acme-eng-skills`);
  await expect(
    page.getByRole("row").filter({ hasText: "Keep CHANGELOG.md" }).getByText("Not attached"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  // Nothing is attached any more, so Remove does not ask for the id.
  const remove = page.getByRole("dialog", { name: "Remove acme-eng-skills?" });
  await expect(
    remove.getByText("Nothing from it is attached; Berth forgets the source."),
  ).toBeVisible();
  await remove.getByRole("button", { name: "Remove source" }).click();
  await expect(page).toHaveURL(/#\/skills$/);
  expect(problems).toEqual([]);
});

test("a subagent source is added and attached to an agent and a workspace", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/workspaces`);
  await page.getByRole("button", { name: "Add workspace" }).click();
  const addWs = page.getByRole("dialog", { name: "Add a workspace" });
  await addWs.getByLabel("Repository").fill("acme/web");
  await addWs.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(h1(page, "acme-web")).toBeVisible();

  // The path picks the format; a definition that sets hooks is marked.
  await page.goto(`${NORMAL}/#/subagents`);
  await page.getByRole("button", { name: "Add source" }).click();
  const add = page.getByRole("dialog", { name: "Add a subagent source" });
  await add.getByLabel("Repository").fill("acme/agents");
  await add.getByLabel("Path").fill(".claude/agents");
  await expect(add.getByLabel("Format")).toHaveText(/Claude Code \(claude-md\)/);
  await add.getByRole("button", { name: "Find subagents" }).click();
  await expect(add.getByText("2 subagents at")).toBeVisible();
  await expect(add.getByText("hooks, permissionMode")).toBeVisible();
  await add.getByRole("checkbox", { name: "Attach all to every agent that reads them" }).click();
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(
    page.getByText(/acme-agents added; 1 subagent attached to all agents\. Held back planner/),
  ).toBeVisible();
  await expect(page).toHaveURL(/#\/subagents\/acme-agents$/);

  // Only the agent of its format can take it, and risky keys need a tick.
  await page.getByRole("button", { name: "Attach planner" }).click();
  const picker = page.getByRole("dialog", { name: "Attach planner" });
  await expect(picker.getByText("Reads codex-toml definitions")).toBeVisible();
  await picker.getByRole("checkbox", { name: /^Example Agent/ }).click();
  await expect(picker.getByRole("button", { name: "Attach" })).toBeDisabled();
  await picker.getByRole("checkbox", { name: /^I trust these keys/ }).click();
  await picker.getByRole("button", { name: "Attach" }).click();
  await expect(page.getByText(/planner is attached to Example Agent\./)).toBeVisible();

  // The agent's page lists both.
  await page.goto(`${NORMAL}/#/agents/agent-cli`);
  const mine = page.getByRole("table", { name: "Subagents of Example Agent" });
  await expect(mine.getByRole("link", { name: "planner" })).toBeVisible();
  await expect(mine.getByRole("link", { name: "reviewer" })).toBeVisible();

  // The workspace's Subagents tab links reviewer into the agent's folder.
  await page.goto(`${NORMAL}/#/workspaces/acme-web?tab=subagents`);
  await page.getByRole("button", { name: "Attach subagent…" }).click();
  const dialog = page.getByRole("dialog", { name: "Attach a subagent to acme-web" });
  await dialog.getByRole("button", { name: "Attach reviewer from acme-agents" }).click();
  await expect(page.getByText(/reviewer is linked into acme-web\./)).toBeVisible();
  const reviewer = page.getByRole("row").filter({ hasText: "reviewer" });
  await expect(reviewer.getByText("Linked")).toBeVisible();
  await expect(reviewer.getByText(".example/agents/reviewer.md")).toBeVisible();

  // Forget the workspace, then remove the source, typing its id.
  await page.goto(`${NORMAL}/#/workspaces/acme-web`);
  await page.getByRole("button", { name: /More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Forget", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Forget" }).click();
  await expect(page.getByText(/acme-web forgotten; its folder stays\./)).toBeVisible();
  await page.goto(`${NORMAL}/#/subagents/acme-agents`);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  const remove = page.getByRole("dialog", { name: "Remove acme-agents?" });
  await remove.getByLabel("Type acme-agents to confirm").fill("acme-agents");
  await remove.getByRole("button", { name: "Remove source" }).click();
  await expect(page).toHaveURL(/#\/subagents$/);
  expect(problems).toEqual([]);
});

test("a workspace's instructions are edited and shared, and its env is set", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/workspaces`);
  await page.getByRole("button", { name: "Add workspace" }).click();
  const add = page.getByRole("dialog", { name: "Add a workspace" });
  await add.getByLabel("Repository").fill("acme/api");
  await add.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(h1(page, "acme-api")).toBeVisible();

  // CLAUDE.md is written, then shared: it has its own content, so it is merged.
  await page.goto(`${NORMAL}/#/workspaces/acme-api?tab=instructions`);
  await page.getByLabel("CLAUDE.md", { exact: true }).fill("# Claude rules\n");
  await page.getByRole("button", { name: "Save CLAUDE.md" }).click();
  await expect(page.getByText("CLAUDE.md saved.")).toBeVisible();
  await page.getByRole("switch", { name: "Agents in acme-api share AGENTS.md" }).click();
  await expect(page.getByText(/CLAUDE.md has its own content/)).toBeVisible();
  await page.getByRole("button", { name: "Append to AGENTS.md and replace" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Append and replace" }).click();
  await expect(page.getByText("CLAUDE.md now shares AGENTS.md.")).toBeVisible();
  await expect(page.getByText("Shares AGENTS.md", { exact: true })).toBeVisible();
  await expect(page.getByLabel("AGENTS.md", { exact: true })).toHaveValue("# Claude rules\n");

  // A save over a file changed on disk keeps the draft.
  await page.getByLabel("AGENTS.md", { exact: true }).fill("<<drift>>");
  await page.getByRole("button", { name: "Save AGENTS.md" }).click();
  await expect(page.getByText(/changed on disk since you opened it/)).toBeVisible();
  await expect(page.getByLabel("AGENTS.md", { exact: true })).toHaveValue("<<drift>>");
  await page.getByRole("button", { name: "Discard my edits" }).click();
  await expect(page.getByLabel("AGENTS.md", { exact: true })).toHaveValue("# Claude rules\n");

  // Env: a plain variable and a secret; the secret is replaced, cleared and removed.
  await page.goto(`${NORMAL}/#/workspaces/acme-api?tab=env`);
  await page.getByRole("button", { name: "Add variable" }).click();
  let dialog = page.getByRole("dialog", { name: "Add a variable to acme-api" });
  await dialog.getByLabel("Name").fill("log_level");
  await dialog.getByLabel("Value").fill("debug");
  await dialog.getByRole("button", { name: "Add variable" }).click();
  await expect(
    page.getByRole("row").filter({ hasText: "LOG_LEVEL" }).getByText("debug"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add variable" }).click();
  dialog = page.getByRole("dialog", { name: "Add a variable to acme-api" });
  await dialog.getByLabel("Name").fill("STRIPE_KEY");
  await dialog.getByRole("checkbox", { name: "Secret" }).click();
  await dialog.getByLabel("Value").fill("sk_test_123");
  await dialog.getByRole("button", { name: "Add variable" }).click();
  const secret = page.getByRole("row").filter({ hasText: "STRIPE_KEY" });
  await expect(secret.getByText("Set", { exact: true })).toBeVisible();
  await expect(page.getByText("sk_test_123")).toHaveCount(0);
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.getByText("sk_test_123")).toHaveCount(0);
  await page.getByRole("link", { name: "Env: 2" }).click();
  await secret.getByRole("button", { name: "Clear STRIPE_KEY" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear" }).click();
  await expect(secret.getByText(/Not set/)).toBeVisible();
  await secret.getByRole("button", { name: "Remove STRIPE_KEY" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("row").filter({ hasText: "STRIPE_KEY" })).toHaveCount(0);

  await page.getByRole("button", { name: "Restart session" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restart session" }).click();
  await expect(page.getByText("ws-acme-api restarted.")).toBeVisible();
  expect(problems).toEqual([]);
});

test("Orca is switched on and pairs a phone", async ({ page }) => {
  const problems = await watch(page);
  await signIn(page);
  await page.goto(`${NORMAL}/#/orca`);
  await expect(page.getByText("The Orca server is off")).toBeVisible();
  await page.getByRole("link", { name: "Open Settings" }).click();
  await page.getByRole("switch", { name: "Orca" }).click();
  await expect(page.getByLabel("Pairing address")).toBeVisible();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toContainText("Starts Orca.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^Saved/)).toBeVisible();
  await page.goto(`${NORMAL}/#/orca`);
  await expect(h1(page, "Orca")).toBeVisible();
  const paired = page.getByRole("list", { name: "Paired devices" });
  await expect(paired.getByText("Work laptop")).toBeVisible();
  await expect(paired.getByText("Not connected yet")).toBeVisible();
  await page.getByRole("button", { name: "Pair a phone" }).click();
  await expect(page.getByRole("img", { name: "Pairing QR code for a phone" })).toBeVisible();
  await expect(page.getByText("orca://pair?code=dev")).toBeVisible();
  await expect(page.getByText(/only this host can pair/)).toBeVisible();

  // A workspace's Overview says whether Orca has it; the fake adds it on
  // Sync now.
  await page.goto(`${NORMAL}/#/workspaces`);
  const add = page.getByRole("dialog", { name: "Add a workspace" });
  await page.getByRole("button", { name: "Add workspace" }).click();
  await add.getByLabel("Repository").fill("acme/web");
  await add.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(h1(page, "acme-web")).toBeVisible();
  await expect(page.getByText("Not in Orca")).toBeVisible();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText(/^In Orca/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync now" })).toHaveCount(0);
  expect(problems).toEqual([]);
});
