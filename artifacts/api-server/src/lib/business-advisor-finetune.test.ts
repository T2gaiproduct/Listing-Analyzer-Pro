import assert from "node:assert/strict";
import {
  chatToFineTuneExample,
  examplesToJsonl,
  redactFineTuneText,
  validateFineTuneExample,
} from "./business-advisor-finetune.js";

function testRedact(): void {
  const out = redactFineTuneText("Contact me at seller@example.com or +1 415 555 0100 key sk-abc1234567890xyz");
  assert.match(out, /\[email\]/);
  assert.match(out, /\[phone\]/);
  assert.match(out, /\[secret\]/);
  assert.equal(
    redactFineTuneText("product-explorer-listings-2026-12-10.xlsx").includes("2026-12-10"),
    true,
  );
}

function testSkipNoiseAndBuildExample(): void {
  const example = chatToFineTuneExample([
    { role: "user", content: "analyze above img" },
    { role: "assistant", content: "Reused an existing completed upload for image (3).png (same checksum)." },
    { role: "user", content: "what is this" },
    {
      role: "assistant",
      content: "This image is an Amazon Echo Dot listing audit. Score 83. Improve keywords and images.",
    },
  ]);
  assert.ok(example);
  assert.equal(example!.messages[0]!.role, "system");
  assert.equal(example!.messages.at(-1)!.role, "assistant");
  assert.equal(
    example!.messages.some((m) => /same checksum/i.test(m.content)),
    false,
  );
  assert.equal(validateFineTuneExample(example!), null);
}

function testRejectEmptyChat(): void {
  assert.equal(chatToFineTuneExample([{ role: "user", content: "hi" }]), null);
  assert.equal(
    chatToFineTuneExample([
      { role: "assistant", content: "Saved to this workspace's memory." },
    ]),
    null,
  );
}

function testJsonl(): void {
  const example = chatToFineTuneExample([
    { role: "user", content: "How can I improve ACOS?" },
    { role: "assistant", content: "Pause high-ACOS keywords and raise bids on converting terms." },
  ]);
  assert.ok(example);
  const jsonl = examplesToJsonl([example!]);
  const parsed = JSON.parse(jsonl.trim());
  assert.ok(Array.isArray(parsed.messages));
}

testRedact();
testSkipNoiseAndBuildExample();
testRejectEmptyChat();
testJsonl();
console.log("business-advisor-finetune.test.ts: ok");
