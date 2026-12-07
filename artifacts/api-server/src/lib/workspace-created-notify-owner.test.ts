import assert from "node:assert/strict";
import { test } from "node:test";
import { formatWorkspaceCreatedOwnerNotification } from "./workspace-created-notify-owner.js";

test("owner notification title and body include creator name", () => {
  const copy = formatWorkspaceCreatedOwnerNotification({
    creatorLabel: "Sahil Verma",
    workspaceName: "Retrova",
  });
  assert.equal(copy.title, "Sahil Verma created a workspace");
  assert.match(copy.message, /^Sahil Verma created workspace "Retrova"/);
  assert.doesNotMatch(copy.title, /Team member/i);
  assert.doesNotMatch(copy.message, /A team member/i);
});

test("falls back when creator label is blank", () => {
  const copy = formatWorkspaceCreatedOwnerNotification({
    creatorLabel: "  ",
    workspaceName: "Argan Products",
  });
  assert.equal(copy.title, "A team member created a workspace");
  assert.match(copy.message, /^A team member created workspace "Argan Products"/);
});
