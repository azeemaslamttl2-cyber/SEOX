import test from "node:test";
import assert from "node:assert/strict";

import { COMPANY_SIZES as serverSizes, ROLES as serverRoles } from "../functions/_lib/profile.js";
import { COMPANY_SIZES, ROLES } from "../src/lib/profileOptions.js";

test("client profile option lists match the server lists", () => {
  assert.deepEqual(COMPANY_SIZES, serverSizes);
  assert.deepEqual(ROLES, serverRoles);
});
