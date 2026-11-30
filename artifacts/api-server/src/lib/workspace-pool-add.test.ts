import assert from "node:assert/strict";
import { describe, it } from "node:test";

/**
 * Pure expectation for Fund ADD semantics (mirrors UI + API contract).
 * Funded = previous funded + sum(deltas); unassigned = previous unassigned + sum(deltas).
 */
function applyAddFunding(args: {
  funded: number;
  toMembers: number;
  unassigned: number;
  addAudit: number;
  addAi: number;
  addImages: number;
}) {
  const addTotal = args.addAudit + args.addAi + args.addImages;
  return {
    funded: args.funded + addTotal,
    toMembers: args.toMembers,
    unassigned: args.unassigned + addTotal,
  };
}

describe("workspace fund ADD semantics", () => {
  it("adds 300 on top of remaining 18 after member assignment from 30", () => {
    // Fund 30 → assign 12 to member → unassigned 18, funded 30
    const afterAssign = { funded: 30, toMembers: 12, unassigned: 18 };
    const afterAdd = applyAddFunding({
      ...afterAssign,
      addAudit: 100,
      addAi: 100,
      addImages: 100,
    });
    assert.equal(afterAdd.funded, 330);
    assert.equal(afterAdd.toMembers, 12);
    assert.equal(afterAdd.unassigned, 318);
  });

  it("does not replace leftover unassigned the way SET did (312/300 bug)", () => {
    const afterAssign = { funded: 30, toMembers: 12, unassigned: 18 };
    const setStyleBug = {
      funded: 12 + 300,
      toMembers: 12,
      unassigned: 300,
    };
    const addStyle = applyAddFunding({
      ...afterAssign,
      addAudit: 100,
      addAi: 100,
      addImages: 100,
    });
    assert.notEqual(addStyle.funded, setStyleBug.funded);
    assert.equal(addStyle.funded - setStyleBug.funded, 18);
  });
});
