// A helper's own name and sticker: node --test src/components/helper-names.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { HELPER_STICKERS, helperLook, uniqueHelperName } from "./helper-names.ts";
import { STICKER_NAMES } from "./stickers.ts";

const name = (text) => helperLook(text).name;

test("the four pages of one swarm each get their own short name", () => {
  assert.equal(name("Build index.html home page"), "Home Builder");
  assert.equal(name("Build menu.html menu page"), "Menu Builder");
  assert.equal(name("Build about.html story page"), "Story Builder");
  assert.equal(name("Build contact.html contact page"), "Contact Builder");
});

test("the verb picks the role and the object picks the first word", () => {
  assert.equal(name("Fix login redirect bug"), "Login Redirect Fixer");
  assert.equal(name("Research competitor pricing"), "Pricing Researcher");
  assert.equal(name("Review the checkout flow"), "Checkout Reviewer");
  assert.equal(name("Deploy the site to Vercel"), "Vercel Shipper");
  assert.equal(name("Check the API routes"), "API Routes Checker");
  assert.equal(name("Translate the menu to Tagalog"), "Menu Translator");
  assert.equal(name("Explain how auth works"), "Auth Explainer");
  assert.equal(name("Write the shared stylesheet"), "Stylesheet Writer");
});

test("writing tests makes a tester, and the test words are not repeated", () => {
  assert.equal(name("Write unit tests for the auth module"), "Auth Tester");
  assert.equal(name("Testing the login form"), "Login Form Tester");
});

test("looking for bugs makes a hunter", () => {
  assert.equal(name("Hunt memory leaks in the worker"), "Memory Leak Hunter");
  assert.equal(name("Find the login bug"), "Login Bug Hunter");
  assert.equal(name("Check for errors in the checkout flow"), "Checkout Error Hunter");
});

test("a long brief is named by its first object, not by its last detail", () => {
  assert.equal(name("Create the responsive hero section with animated gradient background and call to action buttons"), "Hero Builder");
  assert.equal(name("Search the codebase for TODO comments"), "TODO Comments Scout");
});

test("a second verb, or a verb of being, ends the object", () => {
  assert.equal(name("Explore the auth module and report how sessions are stored"), "Auth Scout");
  assert.equal(name("Find where user permissions are checked"), "Permissions Scout");
  assert.equal(name("Investigate why the build is slow"), "Build Researcher");
  assert.equal(name("Run the test suite and report failures"), "Test Suite Runner");
  assert.equal(name("Update dependencies and fix breaking changes"), "Dependencies Updater");
});

test("the word before a page, section or module is the subject", () => {
  assert.equal(name("Make the about page responsive"), "About Builder");
  assert.equal(name("Implement the cart drawer component"), "Cart Drawer Builder");
  assert.equal(name("Review the pull request changes"), "PR Reviewer");
});

test("a docs helper is told apart by what it documents", () => {
  assert.equal(name("Write the docs for the CLI"), "CLI Docs Writer");
  assert.equal(name("Write the docs for the API"), "API Docs Writer");
  assert.equal(name("Write the docs"), "Docs Writer");
  assert.equal(name("Create README for the CLI"), "CLI README Writer");
});

test("an adjective alone never names a helper", () => {
  assert.equal(name("Delete unused files in src"), "Src Cleaner");
  assert.equal(name("Optimize images in the assets folder"), "Images Optimizer");
});

test("file names only name a helper when nothing else does", () => {
  assert.equal(name("Edit style.css"), "Style Editor");
  assert.equal(name("Refactor src/utils/date.ts"), "Date Refiner");
});

test("a gerund, quotes and a full stop do not change the name", () => {
  assert.equal(name("Building the footer"), "Footer Builder");
  assert.equal(name('Build "pricing" page.'), "Pricing Builder");
  assert.equal(name("Update the css and html"), "CSS HTML Updater");
});

test("a brief with no verb still gets a name, and an empty one is just a helper", () => {
  assert.equal(name("Pricing table"), "Pricing Table Helper");
  assert.equal(name(""), "Helper");
  assert.equal(name("   "), "Helper");
  assert.equal(helperLook("Pricing table").sticker, "robot");
});

test("no name is long, whatever the brief says", () => {
  const long = "Investigate the intermittent authentication synchronization infrastructure misconfiguration";
  assert.ok(name(long).length <= 26, name(long));
  assert.ok(name("Build the internationalization configuration management dashboard page").length <= 26);
});

test("the sticker fits the work and exists on the sheet", () => {
  assert.equal(helperLook("Build the home page").sticker, "hammer");
  assert.equal(helperLook("Check the API routes").sticker, "clipboard");
  assert.equal(helperLook("Search the codebase for TODO comments").sticker, "binoculars");
  for (const sticker of HELPER_STICKERS) assert.ok(STICKER_NAMES.has(sticker), `${sticker} is not on the sticker sheet`);
});

test("two helpers with one name are told apart by a number", () => {
  assert.equal(uniqueHelperName([], "Home Builder"), "Home Builder");
  assert.equal(uniqueHelperName(["Home Builder"], "Home Builder"), "Home Builder 2");
  assert.equal(uniqueHelperName(["Home Builder", "Home Builder 2"], "Home Builder"), "Home Builder 3");
  assert.equal(uniqueHelperName(["Menu Builder"], "Home Builder"), "Home Builder");
});

test("helpers wear stickers of their own job", () => {
  assert.equal(helperLook("Build the home page").sticker, "hammer");
  assert.equal(helperLook("Write the menu page with prices").sticker, "quill");
  assert.equal(helperLook("Find photos of taho for the gallery").sticker, "binoculars");
  assert.equal(helperLook("Check the site on phone screens").sticker, "clipboard");
  assert.equal(helperLook("Fix the login bug").sticker, "wrench");
});
