import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSafeDish,
  normalizeAllergen,
  parseOptionalFiniteNumber,
  travelMinutes
} from "../src/safety/commerce.js";
import { resolveMcpUrl } from "../src/agent/route.js";

test("blocks tree_nut dish when profile lists 'tree nuts'", () => {
  assert.throws(
    () =>
      assertSafeDish(
        { name: "Kaju Katli", veg_type: "veg", allergens: ["tree_nut"], available: true },
        { diet: "veg", allergens: ["tree nuts"] }
      ),
    /Allergen restriction/
  );
});

test("blocks tree_nut dish when profile lists 'Tree-Nut'", () => {
  assert.equal(normalizeAllergen("Tree-Nut"), "tree nut");
  assert.equal(normalizeAllergen("tree_nut"), "tree nut");
  assert.equal(normalizeAllergen("peanuts"), "peanut");
  assert.throws(
    () =>
      assertSafeDish(
        { name: "Badam Halwa", veg_type: "veg", allergens: ["tree_nut"], available: true },
        { diet: "veg", allergens: ["Tree-Nut"] }
      ),
    /Allergen restriction/
  );
});

test("blocks dish with missing veg_type for eggetarian profile", () => {
  assert.throws(
    () =>
      assertSafeDish(
        { name: "Mystery Curry", allergens: [], available: true },
        { diet: "eggetarian", allergens: [] }
      ),
    /Dietary restriction/
  );
});

test("allows egg dish for eggetarian profile", () => {
  assert.doesNotThrow(() =>
    assertSafeDish(
      { name: "Egg Curry", veg_type: "egg", allergens: ["egg"], available: true },
      { diet: "eggetarian", allergens: [] }
    )
  );
});

test("blocks dish with non-string element in allergens array", () => {
  assert.throws(
    () =>
      assertSafeDish(
        { name: "Bad Data Dish", veg_type: "veg", allergens: [null], available: true },
        { diet: "veg", allergens: ["peanut"] }
      ),
    /unknown/
  );
});

test("parseOptionalFiniteNumber rejects NaN and handles blanks", () => {
  assert.equal(parseOptionalFiniteNumber(undefined, "maxPrice"), undefined);
  assert.equal(parseOptionalFiniteNumber("", "maxPrice"), undefined);
  assert.equal(parseOptionalFiniteNumber("250", "maxPrice"), 250);
  assert.throws(() => parseOptionalFiniteNumber("abc", "maxPrice"), /valid number/);
});

test("travelMinutes computes positive ETA for known city and fallback for unknown", () => {
  const known = travelMinutes({ lat: 13.04221, lng: 77.61355 }, { city: "Bengaluru" });
  assert.ok(known > 5 && known < 120);
  const fallback = travelMinutes({ lat: 13.04221, lng: 77.61355 }, { city: "Atlantis" });
  assert.equal(fallback, 25);
});

test("resolveMcpUrl handles Render URLs and localhost correctly", () => {
  const prevUrl = process.env.MCP_SERVER_URL;
  const prevHost = process.env.MCP_SERVER_HOST;
  const prevPort = process.env.MCP_SERVER_PORT;
  try {
    process.env.MCP_SERVER_URL = "https://twiggy-genie-mcp.onrender.com";
    delete process.env.MCP_SERVER_HOST;
    assert.equal(resolveMcpUrl(), "https://twiggy-genie-mcp.onrender.com/mcp");

    process.env.MCP_SERVER_URL = "http://localhost:3001/mcp/";
    assert.equal(resolveMcpUrl(), "http://localhost:3001/mcp");

    delete process.env.MCP_SERVER_URL;
    process.env.MCP_SERVER_HOST = "twiggy-genie-mcp.onrender.com";
    assert.equal(resolveMcpUrl(), "https://twiggy-genie-mcp.onrender.com/mcp");

    delete process.env.MCP_SERVER_HOST;
    assert.equal(resolveMcpUrl(), "http://localhost:3001/mcp");
  } finally {
    if (prevUrl === undefined) delete process.env.MCP_SERVER_URL;
    else process.env.MCP_SERVER_URL = prevUrl;
    if (prevHost === undefined) delete process.env.MCP_SERVER_HOST;
    else process.env.MCP_SERVER_HOST = prevHost;
    if (prevPort === undefined) delete process.env.MCP_SERVER_PORT;
    else process.env.MCP_SERVER_PORT = prevPort;
  }
});
