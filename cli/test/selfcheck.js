"use strict";

// Run with:  node test/selfcheck.js
const assert = require("assert");
const { mask, resolveRef } = require("../lib/accounts");

assert.strictEqual(mask("cfat_0123456789abcdef0123456789abcdef0123456789abcd"), "cfat_012…abcd");
assert.strictEqual(mask("short"), "*****");
assert.strictEqual(mask(""), "");

const accounts = [{ account_id: "aaa111" }, { account_id: "bbb222" }];
assert.strictEqual(resolveRef(accounts, "1"), 0);
assert.strictEqual(resolveRef(accounts, "2"), 1);
assert.strictEqual(resolveRef(accounts, "bbb222"), 1);
assert.strictEqual(resolveRef(accounts, "bbb"), 1);
assert.throws(() => resolveRef(accounts, "nope"), /No account matches/);
assert.throws(() => resolveRef(accounts, "3"), /No account matches/);
assert.throws(() => resolveRef(accounts, ""), /Missing account reference/);

console.log("selfcheck passed");
